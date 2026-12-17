'use strict';

const Opportunity = require('../models/Opportunity');
const Season = require('../models/Season');
const Mentor = require('../models/Mentor');
const Student = require('../models/Student');
const asyncHandler = require('../utils/asyncHandler');
const { assertTransition } = require('../services/stateMachines');
const { ensureTrackSeats } = require('../services/admissionService');
const { notify } = require('../services/notificationService');
const TrackSeat = require('../models/TrackSeat');
const { badRequest, conflict, forbidden } = require('../utils/errors');
const { requireFields, text, toNumber, paging, objectId } = require('../utils/validate');
const { audit } = require('../utils/audit');
const { findScoped } = require('../utils/db');
const { companyScope } = require('../middlewares/auth');
const { loadCompany } = require('./companyController');

const ACTIVE_SEAT_STATUSES = ['Pending Approval', 'Published', 'Paused'];

const view = (o) => ({
  id: String(o._id),
  companyId: String(o.company_id),
  seasonId: String(o.season_id),
  title: o.title,
  description: o.description,
  status: o.status,
  totalSeats: o.totalSeats,
  tracks: o.tracks.map((t) => ({ id: String(t._id), title: t.title, seats: t.seats, mentorId: t.mentor ? String(t.mentor) : null })),
  eligibility: o.eligibility,
  collegeNotes: o.collegeNotes,
  publishedAt: o.publishedAt,
});

// Student-facing shape: no college notes, no internal mentor ids
const studentView = (o) => ({
  id: String(o._id),
  title: o.title,
  description: o.description,
  totalSeats: o.totalSeats,
  tracks: o.tracks.map((t) => ({ id: String(t._id), title: t.title, seats: t.seats })),
  eligibility: o.eligibility,
});

// Seats committed by a company in a season must stay within the contract's agreed capacity (M04-BR8, M06-BR4)
async function assertCapacity(opportunity, company) {
  const others = await Opportunity.aggregate([
    { $match: { company_id: company._id, season_id: opportunity.season_id, status: { $in: ACTIVE_SEAT_STATUSES }, _id: { $ne: opportunity._id } } },
    { $group: { _id: null, seats: { $sum: '$totalSeats' } } },
  ]);
  const committed = (others[0] ? others[0].seats : 0) + opportunity.totalSeats;
  const capacity = company.contract.agreedCapacity;
  if (committed > capacity) {
    throw conflict(`Published seats (${committed}) would exceed the contract capacity (${capacity})`, 'CAPACITY_EXCEEDED', { committed, capacity });
  }
}

function parseTracks(tracks) {
  if (!Array.isArray(tracks) || tracks.length === 0) throw badRequest('At least one track is required', 'MISSING_FIELDS');
  return tracks.map((t) => ({
    title: text(t.title, 'track title', { max: 120 }),
    seats: toNumber(t.seats, 'track seats', { min: 1, max: 10000, int: true }),
    mentor: t.mentorId ? objectId(t.mentorId, 'mentorId') : null,
  }));
}

async function assertMentorsBelongTo(tracks, companyId) {
  for (const t of tracks) {
    if (!t.mentor) continue;
    const mentor = await Mentor.findOne({ _id: t.mentor, company_id: companyId, isActive: true }).select('_id');
    if (!mentor) throw badRequest(`Mentor for track "${t.title}" is not an active mentor of this company`, 'INVALID_MENTOR');
  }
}

// GET /api/opportunities
const listOpportunities = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const filter = {};
  if (req.actor.role === 'student') {
    const student = await Student.findById(req.actor.studentId).select('department');
    const season = await Season.findOne({ status: 'Published' }).select('_id');
    filter.status = 'Published';
    filter.season_id = season ? season._id : null;
    filter.$or = [{ 'eligibility.departments': { $size: 0 } }, { 'eligibility.departments': student ? student.department : '__none__' }];
  } else {
    Object.assign(filter, companyScope(req.actor));
    if (req.query.status) filter.status = req.query.status;
  }
  if (req.query.seasonId) filter.season_id = objectId(req.query.seasonId, 'seasonId');
  const [items, total] = await Promise.all([
    Opportunity.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    Opportunity.countDocuments(filter),
  ]);
  res.json({ page, limit, total, items: items.map((o) => (req.actor.role === 'student' ? studentView(o) : view(o))) });
});

// GET /api/opportunities/:id
const getOpportunity = asyncHandler(async (req, res) => {
  const filter = { _id: objectId(req.params.id) };
  if (req.actor.role === 'student') filter.status = 'Published';
  else Object.assign(filter, companyScope(req.actor));
  const o = await findScoped(Opportunity.findOne(filter), 'Opportunity not found');
  res.json(req.actor.role === 'student' ? studentView(o) : view(o));
});

// POST /api/opportunities  (company admin, Draft)
const createOpportunity = asyncHandler(async (req, res) => {
  requireFields(req.body, ['seasonId', 'title', 'tracks']);
  const company = await loadCompany(req.actor, req.actor.companyId);
  const season = await findScoped(Season.findById(objectId(req.body.seasonId, 'seasonId')), 'Season not found');
  if (season.status !== 'Published') throw conflict('Opportunities can only be created for the published season', 'SEASON_NOT_PUBLISHED');
  const tracks = parseTracks(req.body.tracks);
  await assertMentorsBelongTo(tracks, company._id);
  const o = await Opportunity.create({
    company_id: company._id,
    season_id: season._id,
    title: text(req.body.title, 'title', { max: 160 }),
    description: text(req.body.description, 'description', { max: 4000, optional: true }) || '',
    tracks,
    totalSeats: tracks.reduce((a, t) => a + t.seats, 0),
    eligibility: { departments: Array.isArray(req.body.departments) ? req.body.departments.map((d) => text(d, 'department', { max: 120 })) : [] },
    status: 'Draft',
  });
  await audit({ actor: req.actor, action: 'OPPORTUNITY_CREATED', entity: 'Opportunity', entityId: o._id, after: { totalSeats: o.totalSeats } });
  res.status(201).json(view(o));
});

// PATCH /api/opportunities/:id  (only Draft or Returned)
const updateOpportunity = asyncHandler(async (req, res) => {
  const o = await findScoped(Opportunity.findOne({ _id: objectId(req.params.id), ...companyScope(req.actor) }), 'Opportunity not found');
  if (!['Draft', 'Returned'].includes(o.status)) throw conflict('Only Draft or Returned opportunities can be edited', 'NOT_EDITABLE');
  const before = view(o);
  if (req.body.title !== undefined) o.title = text(req.body.title, 'title', { max: 160 });
  if (req.body.description !== undefined) o.description = text(req.body.description, 'description', { max: 4000, optional: true }) || '';
  if (req.body.tracks !== undefined) {
    const tracks = parseTracks(req.body.tracks);
    const company = await loadCompany(req.actor, req.actor.companyId);
    await assertMentorsBelongTo(tracks, company._id);
    o.tracks = tracks;
    o.totalSeats = tracks.reduce((a, t) => a + t.seats, 0);
  }
  if (Array.isArray(req.body.departments)) o.eligibility = { departments: req.body.departments.map((d) => text(d, 'department', { max: 120 })) };
  await o.save();
  await audit({ actor: req.actor, action: 'OPPORTUNITY_UPDATED', entity: 'Opportunity', entityId: o._id, before, after: view(o) });
  res.json(view(o));
});

// POST /api/opportunities/:id/submit  (every track needs a mentor; seats within contract capacity)
const submitOpportunity = asyncHandler(async (req, res) => {
  const o = await findScoped(Opportunity.findOne({ _id: objectId(req.params.id), ...companyScope(req.actor) }), 'Opportunity not found');
  assertTransition('opportunity', o.status, 'Pending Approval');
  const unassigned = o.tracks.filter((t) => !t.mentor).map((t) => t.title);
  if (unassigned.length) throw badRequest('Every track needs a mentor before submission', 'TRACK_WITHOUT_MENTOR', { tracks: unassigned });
  const company = await loadCompany(req.actor, req.actor.companyId);
  await assertCapacity(o, company);
  o.status = 'Pending Approval';
  await o.save();
  await audit({ actor: req.actor, action: 'OPPORTUNITY_SUBMITTED', entity: 'Opportunity', entityId: o._id });
  res.json(view(o));
});

// POST /api/opportunities/:id/approve  (College publishes it; re-checks capacity)
const approveOpportunity = asyncHandler(async (req, res) => {
  const o = await findScoped(Opportunity.findById(objectId(req.params.id)), 'Opportunity not found');
  assertTransition('opportunity', o.status, 'Published');
  const company = await findScoped(require('../models/Company').findById(o.company_id), 'Company not found');
  if (company.contract.status !== 'Active') throw conflict('The company contract is not active', 'CONTRACT_INACTIVE');
  await assertCapacity(o, company);
  o.status = 'Published';
  o.publishedAt = new Date();
  if (req.body.notes) o.collegeNotes = text(req.body.notes, 'notes', { max: 2000, optional: true }) || '';
  await o.save();
  await ensureTrackSeats(o);

  const trackTitles = (await TrackSeat.find({ opportunity: o._id }).select('trackTitle').lean()).map((t) => t.trackTitle);
  const students = await Student.find({
    isArchived: false,
    user: { $exists: true },
    ...(trackTitles.length ? { track: { $in: trackTitles } } : {}),
    ...(o.eligibility.departments.length ? { department: { $in: o.eligibility.departments } } : {}),
  }).select('user');
  await notify({
    userIds: students.map((s) => s.user),
    category: 'opportunity_published',
    title: `New opportunity: ${o.title}`,
    link: `/opportunities/${o._id}`,
  });
  await audit({ actor: req.actor, action: 'OPPORTUNITY_PUBLISHED', entity: 'Opportunity', entityId: o._id });
  res.json(view(o));
});

// POST /api/opportunities/:id/return  { notes }  (notes mandatory)
const returnOpportunity = asyncHandler(async (req, res) => {
  const o = await findScoped(Opportunity.findById(objectId(req.params.id)), 'Opportunity not found');
  assertTransition('opportunity', o.status === 'Pending Approval' ? 'Pending Approval' : o.status, 'Returned');
  o.status = 'Returned';
  o.collegeNotes = text(req.body.notes, 'notes', { max: 2000 });
  await o.save();
  await notify({ userIds: await companyAdminIds(o.company_id), category: 'opportunity_returned', title: `Opportunity returned: ${o.title}`, body: o.collegeNotes });
  await audit({ actor: req.actor, action: 'OPPORTUNITY_RETURNED', entity: 'Opportunity', entityId: o._id, after: { notes: o.collegeNotes } });
  res.json(view(o));
});

// POST /api/opportunities/:id/reject  { notes }
const rejectOpportunity = asyncHandler(async (req, res) => {
  const o = await findScoped(Opportunity.findById(objectId(req.params.id)), 'Opportunity not found');
  assertTransition('opportunity', o.status, 'Rejected');
  o.status = 'Rejected';
  o.collegeNotes = text(req.body.notes, 'notes', { max: 2000 });
  await o.save();
  await audit({ actor: req.actor, action: 'OPPORTUNITY_REJECTED', entity: 'Opportunity', entityId: o._id, after: { notes: o.collegeNotes } });
  res.json(view(o));
});

// POST /api/opportunities/:id/pause | /resume | /close
const changeState = (target, action) => asyncHandler(async (req, res) => {
  const o = await findScoped(Opportunity.findById(objectId(req.params.id)), 'Opportunity not found');
  const isAdmin = req.actor.role === 'admin';
  if (!isAdmin && String(o.company_id) !== req.actor.companyId) throw forbidden('Not allowed', 'ROLE_FORBIDDEN');
  assertTransition('opportunity', o.status, target);
  o.status = target;
  await o.save();
  await audit({ actor: req.actor, action, entity: 'Opportunity', entityId: o._id });
  res.json(view(o));
});

async function companyAdminIds(companyId) {
  const User = require('../models/User');
  return (await User.find({ role: 'company_admin', company_id: companyId }).select('_id')).map((u) => u._id);
}

module.exports = {
  listOpportunities,
  getOpportunity,
  createOpportunity,
  updateOpportunity,
  submitOpportunity,
  approveOpportunity,
  returnOpportunity,
  rejectOpportunity,
  pauseOpportunity: changeState('Paused', 'OPPORTUNITY_PAUSED'),
  resumeOpportunity: changeState('Published', 'OPPORTUNITY_RESUMED'),
  closeOpportunity: changeState('Closed', 'OPPORTUNITY_CLOSED'),
  view,
};
