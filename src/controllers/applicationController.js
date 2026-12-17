'use strict';

const Application = require('../models/Application');
const Opportunity = require('../models/Opportunity');
const Season = require('../models/Season');
const Student = require('../models/Student');
const Offer = require('../models/Offer');
const asyncHandler = require('../utils/asyncHandler');
const admission = require('../services/admissionService');
const { assertTransition } = require('../services/stateMachines');
const { badRequest, conflict, forbidden } = require('../utils/errors');
const { requireFields, text, paging, objectId, oneOf, toNumber } = require('../utils/validate');
const { audit } = require('../utils/audit');
const { findScoped } = require('../utils/db');
const { companyScope } = require('../middlewares/auth');
const { escapeRegex } = require('../utils/db');
const { notify } = require('../services/notificationService');
const User = require('../models/User');

const ACTIVE_APPLICATION_STATUSES = ['Pending', 'Waitlisted', 'Offered', 'Accepted'];

// Applicant card for companies BEFORE acceptance: national ID, mobile and personal email are never included (M07-BR7).
function applicantView(app, student) {
  const base = {
    applicationId: String(app._id),
    status: app.status,
    trackTitle: app.trackTitle,
    rating: app.rating,
    appliedAt: app.createdAt,
    rejectionCode: app.rejectionCode,
    student: student ? {
      id: String(student._id),
      firstName: student.firstName,
      lastName: student.lastName,
      universityId: student.universityId,
      department: student.department,
      track: student.track,
    } : null,
    notes: (app.notes || []).map((n) => ({ text: n.text, at: n.at })),
  };
  if (student && app.status === 'Accepted') base.student.academicEmail = student.academicEmail;
  return base;
}

// POST /api/applications  (student)
const applyToOpportunity = asyncHandler(async (req, res) => {
  requireFields(req.body, ['opportunityId', 'trackId']);
  const studentId = req.actor.studentId;
  const student = await Student.findById(studentId).select('department isEligible isArchived');
  if (!student.isEligible) throw forbidden('You are not eligible for training this season', 'NOT_ELIGIBLE');

  const opp = await findScoped(Opportunity.findById(objectId(req.body.opportunityId, 'opportunityId')), 'Opportunity not found');
  if (opp.status !== 'Published') throw conflict('This opportunity is not open for applications', 'NOT_PUBLISHED');
  const season = await findScoped(Season.findById(opp.season_id), 'Season not found');
  if (season.status !== 'Published') throw conflict('The season is not open for applications', 'SEASON_NOT_PUBLISHED');

  if (opp.eligibility.departments.length && !opp.eligibility.departments.includes(student.department)) {
    throw forbidden('Your department is not eligible for this opportunity', 'DEPARTMENT_NOT_ELIGIBLE');
  }
  const track = opp.tracks.find((t) => String(t._id) === String(req.body.trackId));
  if (!track) throw badRequest('Track does not belong to this opportunity', 'INVALID_TRACK');

  const already = await Application.findOne({ student: studentId, opportunity: opp._id }).select('_id');
  if (already) throw conflict('You already applied to this opportunity (on any track)', 'DUPLICATE_APPLICATION');
  const accepted = await Application.exists({ student: studentId, season: season._id, status: 'Accepted' });
  if (accepted) throw conflict('You already accepted a placement this season', 'ALREADY_PLACED');

  const active = await Application.countDocuments({ student: studentId, season: season._id, status: { $in: ACTIVE_APPLICATION_STATUSES } });
  if (active >= season.maxApplicationsPerStudent) {
    throw conflict(`Application limit reached (${season.maxApplicationsPerStudent} per season)`, 'APPLICATION_LIMIT');
  }

  let app;
  try {
    app = await Application.create({
      student: studentId,
      opportunity: opp._id,
      season: season._id,
      track: track._id,
      trackTitle: track.title,
      status: 'Pending',
    });
  } catch (err) {
    if (err.code === 11000) throw conflict('You already applied to this opportunity', 'DUPLICATE_APPLICATION');
    throw err;
  }

  // Re-count after the write: two parallel requests cannot both exceed the cap
  const recount = await Application.countDocuments({ student: studentId, season: season._id, status: { $in: ACTIVE_APPLICATION_STATUSES } });
  if (recount > season.maxApplicationsPerStudent) {
    await Application.deleteOne({ _id: app._id });
    throw conflict(`Application limit reached (${season.maxApplicationsPerStudent} per season)`, 'APPLICATION_LIMIT');
  }

  await audit({ actor: req.actor, action: 'APPLICATION_SUBMITTED', entity: 'Application', entityId: app._id, after: { opportunity: String(opp._id), track: track.title } });
  res.status(201).json({ id: String(app._id), status: app.status, opportunityId: String(opp._id), trackTitle: app.trackTitle });
});

// GET /api/applications/mine  (student timeline)
const myApplications = asyncHandler(async (req, res) => {
  const items = await Application.find({ student: req.actor.studentId }).sort({ createdAt: -1 }).populate('opportunity', 'title status');
  res.json({
    items: items.map((a) => ({
      id: String(a._id),
      opportunity: a.opportunity ? { id: String(a.opportunity._id), title: a.opportunity.title } : null,
      trackTitle: a.trackTitle,
      status: a.status,
      rejectionCode: a.rejectionCode,
      rejectionNote: a.rejectionNote,
      timeline: [{ at: a.createdAt, status: 'Submitted' }, { at: a.updatedAt, status: a.status }],
    })),
  });
});

// POST /api/applications/:id/withdraw  (student)
const withdrawApplication = asyncHandler(async (req, res) => {
  const app = await findScoped(Application.findOne({ _id: objectId(req.params.id), student: req.actor.studentId }), 'Application not found');
  assertTransition('application', app.status, 'Withdrawn');
  if (app.status === 'Offered') {
    const offer = await Offer.findOne({ application: app._id, status: 'Pending' });
    if (offer) await admission.closeOffer(offer, 'Withdrawn');
  }
  app.status = 'Withdrawn';
  await app.save();
  await audit({ actor: req.actor, action: 'APPLICATION_WITHDRAWN', entity: 'Application', entityId: app._id });
  res.json({ id: String(app._id), status: app.status });
});

// Scoped load for company staff: the application's opportunity must belong to the caller's company
async function loadCompanyApplication(actor, id) {
  const app = await findScoped(Application.findById(objectId(id)), 'Application not found');
  const opp = await Opportunity.findOne({ _id: app.opportunity, ...companyScope(actor) }).select('company_id');
  if (!opp) throw require('../utils/errors').notFound('Application not found');
  return app;
}

// GET /api/applications/board?opportunityId=&status=&q=&page=  (company admin)
const applicantBoard = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const oppFilter = { ...companyScope(req.actor) };
  if (req.query.opportunityId) oppFilter._id = objectId(req.query.opportunityId, 'opportunityId');
  const opps = await Opportunity.find(oppFilter).select('_id');
  const filter = { opportunity: { $in: opps.map((o) => o._id) } };
  if (req.query.status) filter.status = oneOf(req.query.status, ['Pending', 'Waitlisted', 'Offered', 'Accepted', 'Rejected', 'Withdrawn'], 'status');
  const [apps, total] = await Promise.all([
    Application.find(filter).sort({ createdAt: 1 }).skip(skip).limit(limit),
    Application.countDocuments(filter),
  ]);
  let students = await Student.find({ _id: { $in: apps.map((a) => a.student) } });
  if (req.query.q) {
    const rx = new RegExp(escapeRegex(String(req.query.q).slice(0, 80)), 'i');
    students = students.filter((s) => rx.test(`${s.firstName} ${s.lastName} ${s.universityId}`));
  }
  const byId = new Map(students.map((s) => [String(s._id), s]));
  res.json({ page, limit, total, items: apps.map((a) => applicantView(a, byId.get(String(a.student)))) });
});

// POST /api/applications/:id/decision  { decision: accept|waitlist|reject, rejectionCode?, note? }
const decideApplication = asyncHandler(async (req, res) => {
  const app = await loadCompanyApplication(req.actor, req.params.id);
  const decision = oneOf(req.body.decision, ['accept', 'waitlist', 'reject'], 'decision');
  const updated = await admission.decide({
    application: app,
    decision,
    actor: req.actor,
    rejectionCode: req.body.rejectionCode ? oneOf(req.body.rejectionCode, Application.REJECTION_CODES, 'rejectionCode') : null,
    note: req.body.note ? text(req.body.note, 'note', { max: 500 }) : null,
  });
  if (decision === 'accept') {
    const offer = await Offer.findOne({ application: app._id, status: 'Pending' });
    if (offer) await admission.notifyStudentOfOffer(offer);
  }
  await audit({ actor: req.actor, action: `APPLICATION_${decision.toUpperCase()}`, entity: 'Application', entityId: app._id, after: { status: updated.status, rejectionCode: updated.rejectionCode } });
  res.json({ id: String(updated._id), status: updated.status });
});

// POST /api/applications/bulk-decision  { ids: [], decision, rejectionCode?, note? }
const bulkDecision = asyncHandler(async (req, res) => {
  if (!Array.isArray(req.body.ids) || req.body.ids.length === 0 || req.body.ids.length > 200) {
    throw badRequest('ids must contain 1-200 application ids', 'INVALID_VALUE');
  }
  const decision = oneOf(req.body.decision, ['accept', 'waitlist', 'reject'], 'decision');
  const results = [];
  for (const id of req.body.ids) {
    try {
      const app = await loadCompanyApplication(req.actor, id);
      await admission.decide({
        application: app,
        decision,
        actor: req.actor,
        rejectionCode: req.body.rejectionCode || null,
        note: req.body.note || null,
      });
      results.push({ id, ok: true });
    } catch (err) {
      results.push({ id, ok: false, error: err.code || 'ERROR', message: err.message });
    }
  }
  res.json({ processed: results.length, succeeded: results.filter((r) => r.ok).length, results });
});

// POST /api/applications/:id/notes  { text }
const addNote = asyncHandler(async (req, res) => {
  const app = await loadCompanyApplication(req.actor, req.params.id);
  app.notes.push({ by: req.actor.id, text: text(req.body.text, 'text', { max: 1000 }) });
  await app.save();
  res.status(201).json({ notes: app.notes.length });
});

// PATCH /api/applications/:id/rating  { rating: 1-5 }
const rateApplication = asyncHandler(async (req, res) => {
  const app = await loadCompanyApplication(req.actor, req.params.id);
  app.rating = toNumber(req.body.rating, 'rating', { min: 1, max: 5, int: true });
  await app.save();
  res.json({ id: String(app._id), rating: app.rating });
});

// ---------- Offers (admissions) ----------

// GET /api/offers/mine  (student)
const myOffers = asyncHandler(async (req, res) => {
  const offers = await Offer.find({ student: req.actor.studentId }).sort({ createdAt: -1 }).populate('opportunity', 'title');
  res.json({
    items: offers.map((o) => ({
      id: String(o._id),
      opportunity: o.opportunity ? o.opportunity.title : null,
      status: o.status,
      expiresAt: o.expiresAt,
      secondsLeft: o.status === 'Pending' ? Math.max(0, Math.floor((o.expiresAt - Date.now()) / 1000)) : 0,
    })),
  });
});

async function ownOffer(req) {
  return findScoped(Offer.findOne({ _id: objectId(req.params.id), student: req.actor.studentId }), 'Offer not found');
}

// POST /api/offers/:id/accept
const acceptOffer = asyncHandler(async (req, res) => {
  const offer = await ownOffer(req);
  if (offer.expiresAt <= new Date() && offer.status === 'Pending') {
    await admission.closeOffer(offer, 'Expired');
    throw conflict('This offer has expired', 'OFFER_EXPIRED');
  }
  await admission.acceptOffer(offer);
  await audit({ actor: req.actor, action: 'OFFER_ACCEPTED', entity: 'Offer', entityId: offer._id });
  res.json({ id: String(offer._id), status: offer.status });
});

// POST /api/offers/:id/decline
const declineOffer = asyncHandler(async (req, res) => {
  const offer = await ownOffer(req);
  await admission.closeOffer(offer, 'Declined');
  await audit({ actor: req.actor, action: 'OFFER_DECLINED', entity: 'Offer', entityId: offer._id });
  res.json({ id: String(offer._id), status: offer.status });
});

// GET /api/admissions/monitor?opportunityId=  (College read-only view, M10)
const admissionsMonitor = asyncHandler(async (req, res) => {
  const filter = req.query.opportunityId ? { opportunity: objectId(req.query.opportunityId, 'opportunityId') } : {};
  const counts = await Application.aggregate([{ $match: filter }, { $group: { _id: '$status', count: { $sum: 1 } } }]);
  const opps = req.query.opportunityId ? [await Opportunity.findById(req.query.opportunityId)] : await Opportunity.find({ status: 'Published' }).limit(100);
  const seats = [];
  for (const o of opps.filter(Boolean)) seats.push({ opportunityId: String(o._id), title: o.title, tracks: await admission.seatBoard(o._id) });
  res.json({ applications: Object.fromEntries(counts.map((c) => [c._id, c.count])), seats });
});

// GET /api/opportunities/:id/seats  (company admin / college)
const seatBoard = asyncHandler(async (req, res) => {
  await findScoped(Opportunity.findOne({ _id: objectId(req.params.id), ...companyScope(req.actor) }), 'Opportunity not found');
  res.json({ tracks: await admission.seatBoard(req.params.id) });
});

module.exports = {
  applyToOpportunity,
  myApplications,
  withdrawApplication,
  applicantBoard,
  decideApplication,
  bulkDecision,
  addNote,
  rateApplication,
  myOffers,
  acceptOffer,
  declineOffer,
  admissionsMonitor,
  seatBoard,
};
