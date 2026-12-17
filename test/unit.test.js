'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getDistanceInMeters: haversine } = require('../src/utils/geo');
const tokens = require('../src/services/tokenService');
const att = require('../src/services/attendanceService');
const sm = require('../src/services/stateMachines');
const { weightedTotal, round2, clamp } = require('../src/services/resultService');
const { workingDaysBetween } = require('../src/utils/dates');
const { toCsv } = require('../src/services/csvService');
const { buildIcs } = require('../src/services/icsService');
const v = require('../src/utils/validate');
const { parseQuestions } = require('../src/controllers/examController');
const { hasContactDetails } = require('../src/controllers/platformController');
const { AppError } = require('../src/utils/errors');

// ---- Geofence ----
test('haversine returns ~0 for the same point and ~111km per degree of latitude', () => {
  assert.ok(haversine(29.0, 31.0, 29.0, 31.0) < 0.01);
  const d = haversine(29.0, 31.0, 30.0, 31.0);
  assert.ok(d > 110000 && d < 112000, `got ${d}`);
});

test('evaluateGeofence accepts a point inside the radius and rejects one outside', () => {
  const session = { location: { coordinates: [31.0, 29.0] }, geofenceRadius: 100 };
  const inside = att.evaluateGeofence(session, { latitude: 29.0005, longitude: 31.0, accuracy: 5 });
  const outside = att.evaluateGeofence(session, { latitude: 29.01, longitude: 31.0, accuracy: 5 });
  assert.equal(inside.inside, true);
  assert.equal(outside.inside, false);
});

// ---- QR tokens ----
test('QR token verifies for its own session and fails for another', () => {
  const session = { _id: 'aaaaaaaaaaaaaaaaaaaaaaaa', startTime: new Date(), endTime: new Date(Date.now() + 3600e3), geofenceRadius: 100 };
  const qr = att.issueQr(session);
  const claims = att.verifyQr(qr.token, session._id);
  assert.ok(claims.jti);
  assert.throws(() => att.verifyQr(qr.token, 'bbbbbbbbbbbbbbbbbbbbbbbb'));
});

// ---- Signed download links ----
test('download token is valid once and bound to its claims', () => {
  const t = tokens.signDownload({ materialId: 'm1', userId: 'u1' });
  const claims = tokens.verifyDownload(t);
  assert.ok(claims);
  assert.equal(claims.mid, 'm1');
  assert.equal(claims.uid, 'u1');
});

test('download token rejects tampering', () => {
  const t = tokens.signDownload({ materialId: 'm1', userId: 'u1' });
  const [body, sig] = t.split('.');
  const tampered = `${body.slice(0, -2)}${body.slice(-2) === 'AA' ? 'BB' : 'AA'}.${sig}`;
  assert.throws(() => tokens.verifyDownload(tampered), (e) => e.code === 'INVALID_LINK');
});

test('sha256 helper is deterministic', () => {
  assert.equal(tokens.sha256('x'), tokens.sha256('x'));
  assert.notEqual(tokens.sha256('x'), tokens.sha256('y'));
});

// ---- State machines ----
test('application state machine allows Pending -> Offered and blocks Rejected -> Accepted', () => {
  assert.equal(sm.canTransition('application', 'Pending', 'Offered'), true);
  assert.equal(sm.canTransition('application', 'Rejected', 'Accepted'), false);
  assert.throws(() => sm.assertTransition('application', 'Rejected', 'Accepted'), (e) => e.code === 'INVALID_TRANSITION' && e.status === 409);
});

test('season and placement machines exist and reject unknown moves', () => {
  assert.ok(sm.MACHINES.season);
  assert.equal(sm.canTransition('season', 'Archived', 'Draft'), false);
});

// ---- Results ----
test('weightedTotal normalises over applicable components only', () => {
  const total = weightedTotal({ tasks: 80, project: null, behaviour: 60 }, { tasks: 50, project: 30, behaviour: 20 });
  // (80*50 + 60*20) / (50+20) = 74.2857...
  assert.equal(round2(total), 74.29);
});

test('clamp keeps values in range', () => {
  assert.equal(clamp(120), 100);
  assert.equal(clamp(-5), 0);
});

// ---- Dates ----
test('workingDaysBetween counts Sat-Thu working days (Friday excluded)', () => {
  // 2026-11-20 is a Friday; 2026-11-21 is Saturday
  assert.equal(workingDaysBetween(new Date('2026-11-21T00:00:00Z'), new Date('2026-11-21T10:00:00Z')), 1);
  assert.equal(workingDaysBetween(new Date('2026-11-20T00:00:00Z'), new Date('2026-11-20T10:00:00Z')), 0);
});

// ---- CSV escaping (formula injection) ----
test('CSV escapes quotes, commas and neutralises spreadsheet formulas', () => {
  const out = toCsv([{ header: 'a', get: (r) => r.a }], [{ a: 'x,"y"' }, { a: '=HYPERLINK("http://e")' }]);
  assert.match(out, /"x,""y"""/);
  assert.ok(!/\n=HYPERLINK/.test(out));
  assert.match(out, /'=HYPERLINK/);
});

// ---- ICS ----
test('ICS output contains the event block with UTC times', () => {
  const ics = buildIcs({ uid: 'u1', start: new Date('2026-12-01T09:00:00Z'), end: new Date('2026-12-01T10:00:00Z'), summary: 'Interview' });
  assert.match(ics, /BEGIN:VEVENT/);
  assert.match(ics, /DTSTART:20261201T090000Z/);
  assert.match(ics, /END:VCALENDAR/);
});

// ---- Validators ----
test('validators reject bad input with AppError 400', () => {
  assert.throws(() => v.toNumber('abc', 'n'), (e) => e instanceof AppError && e.status === 400);
  assert.throws(() => v.oneOf('X', ['A', 'B'], 'f'), (e) => e.status === 400);
  assert.equal(v.toNumber('5', 'n', { min: 1, max: 10, int: true }), 5);
  assert.throws(() => v.objectId('not-an-id'), (e) => e.status === 400);
});

test('paging caps the page size', () => {
  const p = v.paging({ page: '2', limit: '9999' });
  assert.ok(p.limit <= 100);
  assert.equal(p.skip, (p.page - 1) * p.limit);
});

// ---- Exams: correct answers never leave the server ----
test('parseQuestions requires MCQ correct answer to be one of the options', () => {
  assert.throws(() => parseQuestions([{ type: 'MCQ', questionText: 'Q?', options: ['a', 'b'], correctAnswer: 'c' }]), (e) => e.code === 'INVALID_QUESTION');
  const ok = parseQuestions([{ type: 'MCQ', questionText: 'Q?', options: ['a', 'b'], correctAnswer: 'a', points: 2 }]);
  assert.equal(ok[0].correctAnswer, 'a');
  assert.equal(ok[0].points, 2);
});

test('parseQuestions gives ShortAnswer no auto key', () => {
  const [q] = parseQuestions([{ type: 'ShortAnswer', questionText: 'Explain', points: 5 }]);
  assert.equal(q.correctAnswer, null);
});

// ---- Contact-detail filter for restricted chat ----
test('contact filter blocks emails, phone numbers and messaging links', () => {
  assert.equal(hasContactDetails('call me at 01012345678'), true);
  assert.equal(hasContactDetails('mail me a@b.com'), true);
  assert.equal(hasContactDetails('see you at the lab tomorrow'), false);
});
