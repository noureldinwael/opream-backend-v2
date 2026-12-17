'use strict';

const Placement = require('../models/Placement');
const Student = require('../models/Student');
const Mentor = require('../models/Mentor');
const Application = require('../models/Application');
const Opportunity = require('../models/Opportunity');
const Season = require('../models/Season');
const User = require('../models/User');
const Company = require('../models/Company');
const asyncHandler = require('../utils/asyncHandler');
const { assertTransition } = require('../services/stateMachines');
const { attendanceSummary } = require('../services/attendanceService');
const { notify } = require('../services/notificationService');
const { badRequest, conflict, forbidden, notFound } = require('../utils/errors');
const { requireFields, text, toDate, objectId, paging, oneOf } = require('../utils/validate');
const { audit } = require('../utils/audit');
const { findScoped } = require('../utils/db');
const config = require('../config');

// Contact data is released to the company only after College approval (M11-BR3).
// National ID is never returned to companies.
const REVEALED_STATUSES = ['Active', 'Completed', 'Transferred', 'Terminated', 'Cancelled'];

function studentView(student, { reveal }) {
  if (!student) return null;
  const base = {
    id: String(student._id),
    universityId: student.universityId,
    firstName: student.firstName,
    lastName: student.lastName,
    department: student.department,
    track: student.track,
  };
  if (reveal) {
    base.academicEmail = student.academicEmail;
    base.mobile = student.mobile;
    base.personalEmail = student.personalEmail;
  }
  return base;
}

function placementView(p, student, actor) {
  // Students always see their own details; companies see contact data only after approval
  const reveal = actor.role === 'admin' || actor.role === 'student' || REVEALED_STATUSES.includes(p.status);
  return {
    id: String(p._id),
    status: p.status,
    track: p.track,
    startDate: p.startDate,
    endDate: p.endDate,
    companyId: String(p.company_id),
    mentorId: String(p.mentor),
    opportunityId: p.opportunity ? String(p.opportunity) : null,
    attendanceThreshold: p.attendanceThreshold,
    passThreshold: p.passThreshold,
    rejectionReason: p.rejectionReason,
    cancelReason: p.cancelReason,
    previousPlacement: p.previousPlacement ? String(p.previousPlacement) : null,
    transferredTo: p.transferredTo ? String(p.transferredTo) : null,
    student: studentView(student, { reveal }),
  };
}

// Access rule: admin all; company roles their company; student only their own placements
function accessFilter(actor) {
  if (actor.role === 'admin') return {};
  if (actor.role === 'student') return { student: actor.studentId };
  if (actor.role === 'mentor') return { company_id: actor.companyId, mentor: actor.mentorId };
  return { company_id: actor.companyId };
}

async function loadPlacement(actor, id) {
  return findScoped(Placement.findOne({ _id: objectId(id), ...accessFilter(actor) }), 'Placement not found');
}

async function assertMentorInCompany(mentorId, companyId) {
  const mentor = await Mentor.findOne({ _id: objectId(mentorId, 'mentorId'), company_id: companyId, isActive: true }).select('_id');
  if (!mentor) throw badRequest('Mentor is not an active mentor of this company', 'INVALID_MENTOR');
  return mentor;
}

// POST /api/placements  (company admin proposes; College approves)
const createPlacement = asyncHandler(async (req, res) => {
  requireFields(req.body, ['studentId', 'mentorId', 'track', 'startDate', 'endDate']);
  const companyId = req.actor.companyId;
  const student = await findScoped(Student.findById(objectId(req.body.studentId, 'studentId')), 'Student not found');
  if (student.isArchived) throw conflict('Student is archived', 'STUDENT_ARCHIVED');
  if (!student.isEligible) throw conflict('Student is not eligible for training', 'NOT_ELIGIBLE');

  const startDate = toDate(req.body.startDate, 'startDate');
  const endDate = toDate(req.body.endDate, 'endDate');
  if (endDate <= startDate) throw badRequest('endDate must be after startDate', 'INVALID_DATE_RANGE');

  await assertMentorInCompany(req.body.mentorId, companyId);
  if (await Placement.exists({ student: student._id, status: 'Active' })) {
    throw conflict('Student already has an active placement', 'STUDENT_ALREADY_ACTIVE');
  }

  let opportunity = null;
  let season = null;
  if (req.body.opportunityId) {
    opportunity = await findScoped(Opportunity.findOne({ _id: objectId(req.body.opportunityId, 'opportunityId'), company_id: companyId }), 'Opportunity not found');
    const accepted = await Application.exists({ student: student._id, opportunity: opportunity._id, status: 'Accepted' });
    if (!accepted) throw conflict('Student has not accepted an offer for this opportunity', 'NO_ACCEPTED_APPLICATION');
    season = await Season.findById(opportunity.season_id);
  } else if (req.body.seasonId) {
    season = await findScoped(Season.findById(objectId(req.body.seasonId, 'seasonId')), 'Season not found');
  } else {
    season = await Season.findOne({ status: 'Published' });
  }

  let placement;
  try {
    placement = await Placement.create({
      student: student._id,
      company_id: companyId,
      opportunity: opportunity ? opportunity._id : null,
      season: season ? season._id : null,
      mentor: req.body.mentorId,
      track: text(req.body.track, 'track', { max: 120 }),
      startDate,
      endDate,
      status: 'Pending_College_Approval',
      attendanceThreshold: season ? season.attendanceThreshold : 75,
      passThreshold: season ? season.passThreshold : config.scoring.passScore,
    });
  } catch (err) {
    if (err.code === 11000) throw conflict('Student already has an active placement', 'STUDENT_ALREADY_ACTIVE');
    throw err;
  }

  const admins = await User.find({ role: 'admin', status: 'Active' }).select('_id');
  await notify({ userIds: admins.map((a) => a._id), category: 'placement_requested', title: 'Placement awaiting approval', link: `/placements/${placement._id}` });
  await audit({ actor: req.actor, action: 'PLACEMENT_CREATED', entity: 'Placement', entityId: placement._id, after: { studentId: String(student._id), mentorId: req.body.mentorId } });
  res.status(201).json(placementView(placement, student, req.actor));
});

// GET /api/placements
const listPlacements = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const filter = { ...accessFilter(req.actor) };
  if (req.query.status) filter.status = oneOf(req.query.status, Placement.STATUSES, 'status');
  const [items, total] = await Promise.all([
    Placement.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    Placement.countDocuments(filter),
  ]);
  const students = await Student.find({ _id: { $in: items.map((p) => p.student) } });
  const byId = new Map(students.map((s) => [String(s._id), s]));
  res.json({ page, limit, total, items: items.map((p) => placementView(p, byId.get(String(p.student)), req.actor)) });
});

// GET /api/placements/:id
const getPlacement = asyncHandler(async (req, res) => {
  const p = await loadPlacement(req.actor, req.params.id);
  const student = await Student.findById(p.student);
  res.json(placementView(p, student, req.actor));
});

async function notifyParties(p, category, title, body) {
  const mentor = await Mentor.findById(p.mentor).select('user');
  const student = await Student.findById(p.student).select('user');
  const companyAdmins = await User.find({ role: 'company_admin', company_id: p.company_id }).select('_id');
  await notify({
    userIds: [
      ...(mentor && mentor.user ? [mentor.user] : []),
      ...(student && student.user ? [student.user] : []),
      ...companyAdmins.map((u) => u._id),
    ],
    category,
    title,
    body: body || '',
    link: `/placements/${p._id}`,
  });
}

// POST /api/placements/:id/approve  (College)
const approvePlacement = asyncHandler(async (req, res) => {
  const p = await findScoped(Placement.findById(objectId(req.params.id)), 'Placement not found');
  assertTransition('placement', p.status, 'Active');
  const company = await findScoped(Company.findById(p.company_id), 'Company not found');
  if (!company.contract || company.contract.status !== 'Active') throw conflict('The company contract is not active', 'CONTRACT_INACTIVE');
  p.status = 'Active';
  p.approvedBy = req.actor.id;
  p.approvedAt = new Date();
  try {
    await p.save();
  } catch (err) {
    if (err.code === 11000) throw conflict('Student already has an active placement', 'STUDENT_ALREADY_ACTIVE');
    throw err;
  }
  await notifyParties(p, 'placement_approved', 'Placement approved');
  await audit({ actor: req.actor, action: 'PLACEMENT_APPROVED', entity: 'Placement', entityId: p._id, after: { status: 'Active' } });
  const student = await Student.findById(p.student);
  res.json(placementView(p, student, req.actor));
});

// POST /api/placements/:id/reject  { reason }
const rejectPlacement = asyncHandler(async (req, res) => {
  const p = await findScoped(Placement.findById(objectId(req.params.id)), 'Placement not found');
  assertTransition('placement', p.status, 'Rejected');
  p.status = 'Rejected';
  p.rejectionReason = text(req.body.reason, 'reason', { max: 1000 });
  await p.save();
  await notifyParties(p, 'placement_rejected', 'Placement rejected', p.rejectionReason);
  await audit({ actor: req.actor, action: 'PLACEMENT_REJECTED', entity: 'Placement', entityId: p._id, after: { reason: p.rejectionReason } });
  res.json({ id: String(p._id), status: p.status });
});

// POST /api/placements/:id/terminate | /cancel  { reason }  (College only: M17-BR9)
const endPlacement = (target, action) => asyncHandler(async (req, res) => {
  const p = await findScoped(Placement.findById(objectId(req.params.id)), 'Placement not found');
  assertTransition('placement', p.status, target);
  p.cancelReason = text(req.body.reason, 'reason', { max: 1000 });
  p.status = target;
  await p.save();
  await notifyParties(p, 'placement_ended', `Placement ${target.toLowerCase()}`, p.cancelReason);
  await audit({ actor: req.actor, action, entity: 'Placement', entityId: p._id, after: { reason: p.cancelReason } });
  res.json({ id: String(p._id), status: p.status });
});

// POST /api/placements/:id/transfer  { newMentorId, newCompanyId?, track?, reason }  (M11-BR6, history kept)
const transferPlacement = asyncHandler(async (req, res) => {
  const old = await findScoped(Placement.findById(objectId(req.params.id)), 'Placement not found');
  assertTransition('placement', old.status, 'Transferred');
  const reason = text(req.body.reason, 'reason', { max: 1000 });
  const newCompanyId = req.body.newCompanyId ? objectId(req.body.newCompanyId, 'newCompanyId') : old.company_id;
  await findScoped(Company.findById(newCompanyId), 'Company not found');
  const mentor = await assertMentorInCompany(req.body.newMentorId, newCompanyId);

  // Close the old record first so the one-active-placement rule is respected during the switch
  old.status = 'Transferred';
  old.cancelReason = `Transferred: ${reason}`;
  await old.save();
  let created;
  try {
    created = await Placement.create({
      student: old.student,
      company_id: newCompanyId,
      opportunity: old.opportunity,
      season: old.season,
      mentor: mentor._id,
      track: req.body.track ? text(req.body.track, 'track', { max: 120 }) : old.track,
      startDate: new Date(),
      endDate: old.endDate,
      status: 'Active',
      attendanceThreshold: old.attendanceThreshold,
      passThreshold: old.passThreshold,
      previousPlacement: old._id,
      approvedBy: req.actor.id,
      approvedAt: new Date(),
    });
  } catch (err) {
    old.status = 'Active';
    old.cancelReason = null;
    await old.save();
    throw err;
  }
  old.transferredTo = created._id;
  await old.save();
  await audit({ actor: req.actor, action: 'PLACEMENT_TRANSFERRED', entity: 'Placement', entityId: old._id, before: { status: 'Active' }, after: { newPlacementId: String(created._id), reason } });
  res.json({ previous: { id: String(old._id), status: old.status }, current: { id: String(created._id), status: created.status } });
});

// Used by the daily job: Active placements past their end date become Completed
async function completeFinishedPlacements(now = new Date()) {
  const due = await Placement.find({ status: 'Active', endDate: { $lte: now } });
  for (const p of due) {
    p.status = 'Completed';
    await p.save();
    await notifyParties(p, 'placement_completed', 'Placement completed');
  }
  return due.length;
}

// GET /api/placements/:id/attendance
const placementAttendance = asyncHandler(async (req, res) => {
  const p = await loadPlacement(req.actor, req.params.id);
  res.json({ placementId: String(p._id), ...(await attendanceSummary(p)), attendanceThreshold: p.attendanceThreshold });
});

module.exports = {
  createPlacement,
  listPlacements,
  getPlacement,
  approvePlacement,
  rejectPlacement,
  terminatePlacement: endPlacement('Terminated',
  'PLACEMENT_TERMINATED'),
  cancelPlacement: endPlacement('Cancelled',
  'PLACEMENT_CANCELLED'),
  transferPlacement,
  placementAttendance,
  loadPlacement,
  completeFinishedPlacements,
};
