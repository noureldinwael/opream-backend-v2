'use strict';

const Attendance = require('../models/Attendance');
const Session = require('../models/Session');
const Placement = require('../models/Placement');
const Student = require('../models/Student');
const Mentor = require('../models/Mentor');
const User = require('../models/User');
const asyncHandler = require('../utils/asyncHandler');
const config = require('../config');
const att = require('../services/attendanceService');
const { notify } = require('../services/notificationService');
const { badRequest, conflict, forbidden, notFound } = require('../utils/errors');
const { requireFields, text, objectId, oneOf } = require('../utils/validate');
const { audit } = require('../utils/audit');
const { findScoped } = require('../utils/db');
const { companyScope } = require('../middlewares/auth');

const HOUR = 3600_000;
const CORRECTION_WINDOW_DAYS = 7;   // corrections after this need College approval (M13-BR12)
const EXCUSE_WINDOW_HOURS = 72;     // excuses after this are rejected (M13-BR9)

// Scoped session load: company staff see their company's sessions, mentors only their own
async function loadSession(actor, id) {
  const s = await findScoped(Session.findById(objectId(id, 'sessionId')), 'Session not found');
  if (actor.role !== 'admin' && String(s.company_id) !== actor.companyId) throw notFound('Session not found');
  if (actor.role === 'mentor' && String(s.mentor) !== actor.mentorId) throw notFound('Session not found');
  return s;
}

async function placementOfStudent(session, studentId) {
  const p = await Placement.findById(session.placement).select('student');
  if (!p || String(p.student) !== String(studentId)) throw notFound('Student is not on this session');
  return p;
}

// GET /api/sessions/:id/qr  (mentor or company admin; rotating every 30s)
const sessionQr = asyncHandler(async (req, res) => {
  const s = await loadSession(req.actor, req.params.id);
  if (s.status === 'Cancelled') throw conflict('Session is cancelled', 'INVALID_STATE');
  if (!att.checkInWindowOpen(s)) throw conflict('Check-in is not open for this session', 'CHECKIN_CLOSED');
  const qr = att.issueQr(s);
  res.json({ sessionId: String(s._id), qrToken: qr.token, expiresAt: qr.expiresAt, rotatesEverySeconds: qr.rotatesEverySeconds });
});

// POST /api/attendance/check-in  (student): valid QR AND inside the geofence, both required (M13-BR2)
const checkIn = asyncHandler(async (req, res) => {
  requireFields(req.body, ['sessionId', 'qrToken', 'latitude', 'longitude']);
  const session = await findScoped(Session.findById(objectId(req.body.sessionId, 'sessionId')), 'Session not found');
  const placement = await placementOfStudent(session, req.actor.studentId);
  if (session.status === 'Cancelled') throw conflict('Session was cancelled', 'INVALID_STATE');
  if (!att.checkInWindowOpen(session)) throw conflict('Check-in is closed for this session', 'CHECKIN_CLOSED');

  const claims = att.verifyQr(req.body.qrToken, session._id);
  const geo = att.evaluateGeofence(session, req.body);
  if (!geo.inside) {
    throw badRequest(`You are ${geo.distance}m away (allowed ${session.geofenceRadius}m)`, 'OUTSIDE_GEOFENCE', { distance: geo.distance });
  }
  if (req.body.isMockLocation === true) {
    await audit({ actor: req.actor, action: 'ATTENDANCE_FLAGGED_MOCK_LOCATION', entity: 'Session', entityId: session._id });
    throw forbidden('Mock location detected. Disable mock-location apps and retry.', 'MOCK_LOCATION');
  }

  // Shared device across two students in one session is flagged for review (M13-BR13)
  if (req.body.deviceId) {
    const other = await Attendance.findOne({ session: session._id, deviceId: String(req.body.deviceId), student: { $ne: req.actor.studentId } }).select('_id');
    if (other) await audit({ actor: req.actor, action: 'ATTENDANCE_DEVICE_SHARED', entity: 'Session', entityId: session._id, after: { deviceId: req.body.deviceId } });
  }

  const existing = await Attendance.findOne({ session: session._id, student: req.actor.studentId });
  if (existing && existing.markedBy === 'Manual') return res.json({ status: existing.status, message: 'Already recorded by the mentor' });
  if (existing && existing.checkInTime) return res.json({ status: existing.status, message: 'Already checked in' });

  await att.redeemQr({ jti: claims.jti, sessionId: session._id, studentId: req.actor.studentId, expiresAt: new Date(claims.exp * 1000) });

  const status = att.statusForCheckIn(session);
  const record = await Attendance.findOneAndUpdate(
    { session: session._id, student: req.actor.studentId },
    {
      $setOnInsert: { placement: placement._id },
      $set: {
        status,
        checkInTime: new Date(),
        checkInLocation: { type: 'Point', coordinates: [Number(req.body.longitude), Number(req.body.latitude)] },
        distanceMeters: geo.distance,
        accuracyMeters: req.body.accuracy ?? null,
        isMockLocation: false,
        deviceId: req.body.deviceId ? String(req.body.deviceId) : null,
        markedBy: 'QR_GPS',
      },
    },
    { upsert: true, new: true }
  );
  res.json({ status: record.status, checkInTime: record.checkInTime, distanceMeters: record.distanceMeters });
});

// POST /api/attendance/check-out  (student; inside the geofence, window closes 15 minutes after the session)
const checkOut = asyncHandler(async (req, res) => {
  requireFields(req.body, ['sessionId', 'latitude', 'longitude']);
  const session = await findScoped(Session.findById(objectId(req.body.sessionId, 'sessionId')), 'Session not found');
  await placementOfStudent(session, req.actor.studentId);
  const now = new Date();
  if (now > new Date(session.endTime.getTime() + 15 * 60_000)) throw conflict('Check-out window is closed', 'CHECKOUT_CLOSED');
  const record = await findScoped(Attendance.findOne({ session: session._id, student: req.actor.studentId }), 'You have not checked in to this session');
  if (!record.checkInTime) throw conflict('You have not checked in to this session', 'NOT_CHECKED_IN');
  if (record.checkOutTime) throw conflict('Already checked out', 'ALREADY_CHECKED_OUT');
  const geo = att.evaluateGeofence(session, req.body);
  if (!geo.inside) throw badRequest('You must be inside the training location to check out', 'OUTSIDE_GEOFENCE', { distance: geo.distance });
  record.checkOutTime = now;
  await record.save();
  res.json({ checkOutTime: record.checkOutTime });
});

// POST /api/attendance/manual  (mentor / company admin; reason and audit mandatory: M13-BR8)
const manualMark = asyncHandler(async (req, res) => {
  requireFields(req.body, ['sessionId', 'studentId', 'status', 'reason']);
  const session = await loadSession(req.actor, req.body.sessionId);
  await placementOfStudent(session, objectId(req.body.studentId, 'studentId'));
  const status = oneOf(req.body.status, ['Present', 'Late', 'Absent', 'Excused'], 'status');
  const reason = text(req.body.reason, 'reason', { max: 500 });
  const record = await Attendance.findOneAndUpdate(
    { session: session._id, student: req.body.studentId },
    {
      $setOnInsert: { placement: session.placement },
      $set: { status, markedBy: 'Manual', manualReason: reason, checkInTime: status === 'Absent' ? null : new Date() },
    },
    { upsert: true, new: true }
  );
  await audit({ actor: req.actor, action: 'ATTENDANCE_MANUAL', entity: 'Attendance', entityId: record._id, after: { status, reason } });
  res.json({ id: String(record._id), status: record.status, markedBy: record.markedBy });
});

// POST /api/attendance/excuses  (student, within 72h of the session)
const submitExcuse = asyncHandler(async (req, res) => {
  requireFields(req.body, ['sessionId', 'reason']);
  const session = await findScoped(Session.findById(objectId(req.body.sessionId, 'sessionId')), 'Session not found');
  await placementOfStudent(session, req.actor.studentId);
  if (Date.now() - session.endTime.getTime() > EXCUSE_WINDOW_HOURS * HOUR) {
    throw conflict('The excuse window (72 hours) is closed for this session', 'EXCUSE_WINDOW_CLOSED');
  }
  const record = await Attendance.findOneAndUpdate(
    { session: session._id, student: req.actor.studentId },
    {
      $setOnInsert: { placement: session.placement, status: 'Absent' },
      $set: { excuse: { reason: text(req.body.reason, 'reason', { max: 1000 }), submittedAt: new Date(), status: 'Pending', decidedBy: null } },
    },
    { upsert: true, new: true }
  );
  await audit({ actor: req.actor, action: 'EXCUSE_SUBMITTED', entity: 'Attendance', entityId: record._id });
  res.status(201).json({ id: String(record._id), excuse: record.excuse.status });
});

// POST /api/attendance/:id/excuse/decision  { decision: approve|reject }
const decideExcuse = asyncHandler(async (req, res) => {
  const record = await findScoped(Attendance.findById(objectId(req.params.id)), 'Attendance not found');
  await loadSession(req.actor, record.session);
  if (record.excuse.status !== 'Pending') throw conflict('No pending excuse', 'INVALID_STATE');
  const decision = oneOf(req.body.decision, ['approve', 'reject'], 'decision');
  record.excuse.status = decision === 'approve' ? 'Approved' : 'Rejected';
  record.excuse.decidedBy = req.actor.id;
  if (decision === 'approve') record.status = 'Excused';
  await record.save();
  await audit({ actor: req.actor, action: `EXCUSE_${record.excuse.status.toUpperCase()}`, entity: 'Attendance', entityId: record._id });
  res.json({ id: String(record._id), status: record.status, excuse: record.excuse.status });
});

// POST /api/attendance/corrections  { sessionId, studentId, requestedStatus, reason }
// Within 7 days of the session: applied directly. Later: stored as Pending for College approval (M13-BR12).
const requestCorrection = asyncHandler(async (req, res) => {
  requireFields(req.body, ['sessionId', 'studentId', 'requestedStatus', 'reason']);
  const session = await loadSession(req.actor, req.body.sessionId);
  await placementOfStudent(session, objectId(req.body.studentId, 'studentId'));
  const requestedStatus = oneOf(req.body.requestedStatus, ['Present', 'Late', 'Absent', 'Excused'], 'requestedStatus');
  const reason = text(req.body.reason, 'reason', { max: 500 });
  const late = Date.now() - session.endTime.getTime() > CORRECTION_WINDOW_DAYS * 24 * HOUR;

  const record = await Attendance.findOneAndUpdate(
    { session: session._id, student: req.body.studentId },
    { $setOnInsert: { placement: session.placement } },
    { upsert: true, new: true }
  );
  if (late && req.actor.role !== 'admin') {
    record.correction = { requestedAt: new Date(), reason, requestedStatus, status: 'Pending', decidedBy: null };
    await record.save();
    await audit({ actor: req.actor, action: 'CORRECTION_REQUESTED', entity: 'Attendance', entityId: record._id, after: { requestedStatus, reason } });
    return res.status(202).json({ id: String(record._id), correction: 'Pending', message: 'Late correction needs College approval' });
  }
  record.status = requestedStatus;
  record.markedBy = 'Manual';
  record.manualReason = reason;
  record.correction = { requestedAt: new Date(), reason, requestedStatus, status: 'Approved', decidedBy: req.actor.id };
  await record.save();
  await audit({ actor: req.actor, action: 'ATTENDANCE_CORRECTED', entity: 'Attendance', entityId: record._id, after: { status: requestedStatus, reason } });
  return res.json({ id: String(record._id), status: record.status, correction: 'Approved' });
});

// POST /api/attendance/:id/correction/decision  (College admin)  { decision: approve|reject }
const decideCorrection = asyncHandler(async (req, res) => {
  const record = await findScoped(Attendance.findById(objectId(req.params.id)), 'Attendance not found');
  if (record.correction.status !== 'Pending') throw conflict('No pending correction', 'INVALID_STATE');
  const decision = oneOf(req.body.decision, ['approve', 'reject'], 'decision');
  record.correction.status = decision === 'approve' ? 'Approved' : 'Rejected';
  record.correction.decidedBy = req.actor.id;
  if (decision === 'approve') {
    record.status = record.correction.requestedStatus;
    record.markedBy = 'Manual';
  }
  await record.save();
  await audit({ actor: req.actor, action: `CORRECTION_${record.correction.status.toUpperCase()}`, entity: 'Attendance', entityId: record._id });
  res.json({ id: String(record._id), status: record.status, correction: record.correction.status });
});

// GET /api/sessions/:id/attendance  (mentor / company)
const sessionRoster = asyncHandler(async (req, res) => {
  const s = await loadSession(req.actor, req.params.id);
  const records = await Attendance.find({ session: s._id }).select('student status checkInTime checkOutTime markedBy excuse correction');
  res.json({ items: records.map((r) => ({ id: String(r._id), studentId: String(r.student), status: r.status, checkInTime: r.checkInTime, checkOutTime: r.checkOutTime, markedBy: r.markedBy, excuse: r.excuse.status, correction: r.correction.status })) });
});

module.exports = {
  sessionQr,
  checkIn,
  checkOut,
  manualMark,
  submitExcuse,
  decideExcuse,
  requestCorrection,
  decideCorrection,
  sessionRoster,
};
