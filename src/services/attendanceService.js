'use strict';

const Session = require('../models/Session');
const Attendance = require('../models/Attendance');
const UsedQrToken = require('../models/UsedQrToken');
const config = require('../config');
const { placementChainIds } = require('./placementService');
const { getDistanceInMeters } = require('../utils/geo');
const { badRequest, conflict } = require('../utils/errors');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const PRESENT_STATUSES = ['Present', 'Late', 'Excused'];

// Rotating QR: a signed token valid for one rotation window. Each token can be redeemed once (replay protection).
function issueQr(session) {
  const rotation = config.attendance.qrRotationSeconds;
  const jti = crypto.randomUUID();
  const token = jwt.sign(
    { typ: 'qr', sid: String(session._id), jti },
    config.qrSecret,
    { algorithm: 'HS256', expiresIn: rotation }
  );
  return { token, jti, expiresAt: new Date(Date.now() + rotation * 1000), rotatesEverySeconds: rotation };
}

function verifyQr(token, sessionId) {
  let claims;
  try {
    claims = jwt.verify(token, config.qrSecret, { algorithms: ['HS256'], clockTolerance: 2 });
  } catch (err) {
    throw badRequest('QR code is invalid or expired', 'INVALID_QR');
  }
  if (claims.typ !== 'qr' || claims.sid !== String(sessionId)) {
    throw badRequest('QR code does not belong to this session', 'INVALID_QR');
  }
  return claims;
}

// Returns true if this student may use the token. Same student re-scanning is idempotent.
async function redeemQr({ jti, sessionId, studentId, expiresAt }) {
  const existing = await UsedQrToken.findOne({ jti }).select('student');
  if (existing) {
    if (String(existing.student) === String(studentId)) return true;
    throw conflict('This QR code was already used', 'QR_REPLAYED');
  }
  try {
    await UsedQrToken.create({ jti, session: sessionId, student: studentId, expiresAt: new Date(expiresAt.getTime() + 60_000) });
  } catch (err) {
    if (err.code === 11000) throw conflict('This QR code was already used', 'QR_REPLAYED');
    throw err;
  }
  return true;
}

function evaluateGeofence(session, { latitude, longitude, accuracy }) {
  if (accuracy !== undefined && accuracy !== null && Number(accuracy) > config.attendance.maxAccuracyMeters) {
    throw badRequest(`GPS accuracy is too low (${Math.round(Number(accuracy))}m). Move to an open area and retry.`, 'LOW_ACCURACY');
  }
  const [lng, lat] = session.location.coordinates;
  const distance = getDistanceInMeters(Number(latitude), Number(longitude), lat, lng);
  return { distance: Math.round(distance), inside: distance <= session.geofenceRadius };
}

// Attendance percentage over sessions that have already ended (cancelled sessions excluded)
async function attendanceSummary(placement) {
  const chain = await placementChainIds(placement._id);
  const sessions = await Session.find({
    placement: { $in: chain },
    status: { $ne: 'Cancelled' },
    endTime: { $lte: new Date() },
  }).select('_id');
  const occurred = sessions.length;
  if (occurred === 0) return { occurred: 0, present: 0, absent: 0, percentage: null };

  const records = await Attendance.find({
    student: placement.student,
    session: { $in: sessions.map((s) => s._id) },
  }).select('status');
  const present = records.filter((r) => PRESENT_STATUSES.includes(r.status)).length;
  return {
    occurred,
    present,
    absent: occurred - present,
    percentage: Math.round((present / occurred) * 100),
  };
}

// Attendance state after the window closes: no record = Absent
function statusForCheckIn(session, now = new Date()) {
  const lateAfter = new Date(session.startTime.getTime() + config.attendance.checkInGraceMinutes * 60_000);
  return now > lateAfter ? 'Late' : 'Present';
}

function checkInWindowOpen(session, now = new Date()) {
  const opens = new Date(session.startTime.getTime() - config.attendance.checkInOpenBeforeMinutes * 60_000);
  return now >= opens && now <= session.endTime;
}

module.exports = {
  issueQr,
  verifyQr,
  redeemQr,
  evaluateGeofence,
  attendanceSummary,
  statusForCheckIn,
  checkInWindowOpen,
  PRESENT_STATUSES,
};
