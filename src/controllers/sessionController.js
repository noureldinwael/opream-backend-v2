'use strict';

const Session = require('../models/Session');
const Placement = require('../models/Placement');
const Mentor = require('../models/Mentor');
const Branch = require('../models/Branch');
const Student = require('../models/Student');
const User = require('../models/User');
const asyncHandler = require('../utils/asyncHandler');
const { notify } = require('../services/notificationService');
const { studentPlacementIds } = require('../services/placementService');
const { badRequest, conflict } = require('../utils/errors');
const { requireFields, text, toDate, toNumber, objectId, paging } = require('../utils/validate');
const { audit } = require('../utils/audit');
const { findScoped } = require('../utils/db');
const { loadPlacement } = require('./placementController');

const view = (s) => ({
  id: String(s._id),
  placementId: String(s.placement),
  mentorId: String(s.mentor),
  branchId: String(s.branch),
  title: s.title,
  startTime: s.startTime,
  endTime: s.endTime,
  location: { lng: s.location.coordinates[0], lat: s.location.coordinates[1] },
  geofenceRadius: s.geofenceRadius,
  status: s.status,
  recurrenceGroupId: s.recurrenceGroupId,
  cancellationReason: s.cancellationReason,
});

// Mentor and branch double-booking (M12-BR2, M12-BR3)
async function assertFree({ mentorId, branchId, start, end, excludeId }) {
  const window = { status: { $ne: 'Cancelled' }, startTime: { $lt: end }, endTime: { $gt: start }, _id: { $ne: excludeId || null } };
  if (await Session.exists({ ...window, mentor: mentorId })) throw conflict('Mentor already has an overlapping session', 'MENTOR_OVERLAP');
  if (await Session.exists({ ...window, branch: branchId })) throw conflict('The branch is already booked at this time', 'BRANCH_OVERLAP');
}

// Resolve the placement and the branch for a new session. Mentors can only schedule their own placements.
async function resolveContext(actor, placementId, branchId) {
  const placement = await loadPlacement(actor, placementId);
  if (placement.status !== 'Active') throw conflict('Sessions can only be scheduled for active placements', 'PLACEMENT_NOT_ACTIVE');
  if (actor.role === 'mentor' && String(placement.mentor) !== actor.mentorId) throw conflict('Not your placement', 'ROLE_FORBIDDEN');
  let branch;
  if (branchId) {
    branch = await findScoped(Branch.findOne({ _id: objectId(branchId, 'branchId'), company_id: placement.company_id, isActive: true }), 'Branch not found');
  } else {
    const mentor = await Mentor.findById(placement.mentor).select('branch_id');
    branch = await Branch.findById(mentor.branch_id);
  }
  return { placement, branch };
}

function sessionWindow(placement, start, end) {
  if (start < placement.startDate || end > placement.endDate) {
    throw badRequest('Session must be within the placement training period', 'OUTSIDE_TRAINING_PERIOD');
  }
}

// POST /api/sessions
const createSession = asyncHandler(async (req, res) => {
  requireFields(req.body, ['placementId', 'title', 'startTime', 'endTime']);
  const start = toDate(req.body.startTime, 'startTime');
  const end = toDate(req.body.endTime, 'endTime');
  if (end <= start) throw badRequest('endTime must be after startTime', 'INVALID_DATE_RANGE');
  const { placement, branch } = await resolveContext(req.actor, req.body.placementId, req.body.branchId);
  sessionWindow(placement, start, end);
  await assertFree({ mentorId: placement.mentor, branchId: branch._id, start, end });

  const lng = req.body.longitude ?? branch.location.coordinates[0];
  const lat = req.body.latitude ?? branch.location.coordinates[1];
  const session = await Session.create({
    placement: placement._id,
    mentor: placement.mentor,
    branch: branch._id,
    company_id: placement.company_id,
    title: text(req.body.title, 'title', { max: 160 }),
    startTime: start,
    endTime: end,
    location: { type: 'Point', coordinates: [toNumber(lng, 'longitude', { min: -180, max: 180 }), toNumber(lat, 'latitude', { min: -90, max: 90 })] },
    geofenceRadius: req.body.radius !== undefined ? toNumber(req.body.radius, 'radius', { min: 50, max: 1000 }) : branch.geofenceRadius,
  });
  await audit({ actor: req.actor, action: 'SESSION_CREATED', entity: 'Session', entityId: session._id, after: { startTime: start } });
  res.status(201).json(view(session));
});

// POST /api/sessions/recurring  { placementId, title, startTime, durationMinutes, weeks, branchId?, ... }
// All occurrences are validated first; nothing is written unless every one of them is valid (M12).
const createRecurringSession = asyncHandler(async (req, res) => {
  requireFields(req.body, ['placementId', 'title', 'startTime']);
  const weeks = toNumber(req.body.weeks ?? 1, 'weeks', { min: 1, max: 26, int: true });
  const duration = toNumber(req.body.durationMinutes ?? 60, 'durationMinutes', { min: 15, max: 480, int: true });
  const first = toDate(req.body.startTime, 'startTime');
  const { placement, branch } = await resolveContext(req.actor, req.body.placementId, req.body.branchId);
  const groupId = require('crypto').randomUUID();
  const docs = [];
  for (let i = 0; i < weeks; i += 1) {
    const start = new Date(first.getTime() + i * 7 * 24 * 3600_000);
    const end = new Date(start.getTime() + duration * 60_000);
    sessionWindow(placement, start, end);
    await assertFree({ mentorId: placement.mentor, branchId: branch._id, start, end });
    docs.push({
      placement: placement._id,
      mentor: placement.mentor,
      branch: branch._id,
      company_id: placement.company_id,
      title: text(req.body.title, 'title', { max: 160 }),
      startTime: start,
      endTime: end,
      location: { type: 'Point', coordinates: [branch.location.coordinates[0], branch.location.coordinates[1]] },
      geofenceRadius: branch.geofenceRadius,
      recurrenceGroupId: groupId,
    });
  }
  const created = await Session.insertMany(docs);
  await audit({ actor: req.actor, action: 'SESSIONS_RECURRING_CREATED', entity: 'Session', entityId: groupId, after: { count: created.length } });
  res.status(201).json({ groupId, count: created.length, items: created.map(view) });
});

// GET /api/sessions?from=&to=&placementId=
const listSessions = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const filter = {};
  if (req.actor.role === 'student') filter.placement = { $in: await studentPlacementIds(req.actor.studentId) };
  else if (req.actor.role === 'mentor') Object.assign(filter, { mentor: req.actor.mentorId });
  else if (req.actor.role !== 'admin') filter.company_id = req.actor.companyId;
  if (req.query.placementId) filter.placement = objectId(req.query.placementId, 'placementId');
  if (req.query.from || req.query.to) {
    filter.startTime = {};
    if (req.query.from) filter.startTime.$gte = toDate(req.query.from, 'from');
    if (req.query.to) filter.startTime.$lte = toDate(req.query.to, 'to');
  }
  const [items, total] = await Promise.all([
    Session.find(filter).sort({ startTime: 1 }).skip(skip).limit(limit),
    Session.countDocuments(filter),
  ]);
  res.json({ page, limit, total, items: items.map(view) });
});

// PATCH /api/sessions/:id  (only scheduled sessions that have not started)
const updateSession = asyncHandler(async (req, res) => {
  const s = await findScoped(Session.findById(objectId(req.params.id)), 'Session not found');
  const { placement } = await resolveContext(req.actor, s.placement, null);
  if (s.status !== 'Scheduled' || s.startTime <= new Date()) throw conflict('Only upcoming scheduled sessions can be changed', 'NOT_EDITABLE');
  const start = req.body.startTime ? toDate(req.body.startTime, 'startTime') : s.startTime;
  const end = req.body.endTime ? toDate(req.body.endTime, 'endTime') : s.endTime;
  if (end <= start) throw badRequest('endTime must be after startTime', 'INVALID_DATE_RANGE');
  sessionWindow(placement, start, end);
  await assertFree({ mentorId: s.mentor, branchId: s.branch, start, end, excludeId: s._id });
  if (req.body.title) s.title = text(req.body.title, 'title', { max: 160 });
  s.startTime = start;
  s.endTime = end;
  await s.save();
  await audit({ actor: req.actor, action: 'SESSION_UPDATED', entity: 'Session', entityId: s._id, after: { startTime: start, endTime: end } });
  res.json(view(s));
});

// POST /api/sessions/:id/cancel  { reason }
const cancelSession = asyncHandler(async (req, res) => {
  const s = await findScoped(Session.findById(objectId(req.params.id)), 'Session not found');
  await resolveContext(req.actor, s.placement, null);
  if (s.status !== 'Scheduled') throw conflict('Only scheduled sessions can be cancelled', 'INVALID_STATE');
  s.status = 'Cancelled';
  s.cancellationReason = text(req.body.reason, 'reason', { max: 500 });
  s.cancelledAt = new Date();
  await s.save();
  const placement = await Placement.findById(s.placement).select('student');
  const student = await Student.findById(placement.student).select('user');
  if (student && student.user) await notify({ userIds: [student.user], category: 'session_cancelled', title: 'Session cancelled', body: `${s.title}: ${s.cancellationReason}` });
  await audit({ actor: req.actor, action: 'SESSION_CANCELLED', entity: 'Session', entityId: s._id, after: { reason: s.cancellationReason } });
  res.json(view(s));
});

module.exports = {
  createSession,
  createRecurringSession,
  listSessions,
  updateSession,
  cancelSession,
  resolveContext,
  view,
};
