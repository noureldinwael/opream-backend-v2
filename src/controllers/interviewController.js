'use strict';

const Interview = require('../models/Interview');
const Application = require('../models/Application');
const Opportunity = require('../models/Opportunity');
const Student = require('../models/Student');
const User = require('../models/User');
const asyncHandler = require('../utils/asyncHandler');
const { notify } = require('../services/notificationService');
const { buildIcs } = require('../services/icsService');
const { badRequest, conflict, forbidden, notFound } = require('../utils/errors');
const { requireFields, text, toDate, toNumber, objectId, paging } = require('../utils/validate');
const { audit } = require('../utils/audit');
const { findScoped } = require('../utils/db');
const { companyScope } = require('../middlewares/auth');

const view = (i) => ({
  id: String(i._id),
  applicationId: String(i.application),
  opportunityId: String(i.opportunity),
  studentId: String(i.student),
  interviewerId: String(i.interviewer),
  scheduledAt: i.scheduledAt,
  durationMinutes: i.durationMinutes,
  status: i.status,
  studentConfirmed: i.studentConfirmed,
  rescheduleRequested: i.rescheduleRequest.used,
  evaluation: i.evaluation && i.evaluation.submittedAt ? { score: i.evaluation.score, submittedAt: i.evaluation.submittedAt } : null,
});

// Overlap rules: interviewer cannot be double-booked; a student cannot be in two interviews at once.
// Conflict messages never reveal another company's identity (M09-BR3).
async function assertNoOverlap({ interviewerId, studentId, start, end, excludeId }) {
  const base = { status: 'Scheduled', scheduledAt: { $lt: end }, _id: { $ne: excludeId || null } };
  const overlapExpr = (field) => ({ $expr: { $gt: [{ $add: ['$scheduledAt', { $multiply: ['$durationMinutes', 60000] }] }, start] } });
  if (await Interview.exists({ ...base, interviewer: interviewerId, ...overlapExpr() })) {
    throw conflict('The interviewer is busy at this time', 'INTERVIEWER_BUSY');
  }
  if (studentId && (await Interview.exists({ ...base, student: studentId, ...overlapExpr() }))) {
    throw conflict('The student has another interview at this time', 'STUDENT_BUSY');
  }
}

// POST /api/interviews  (company admin)
const scheduleInterview = asyncHandler(async (req, res) => {
  requireFields(req.body, ['applicationId', 'interviewerId', 'scheduledAt']);
  const app = await findScoped(Application.findById(objectId(req.body.applicationId, 'applicationId')), 'Application not found');
  const opp = await findScoped(Opportunity.findOne({ _id: app.opportunity, ...companyScope(req.actor) }).select('company_id title'), 'Application not found');
  if (!['Pending', 'Waitlisted'].includes(app.status)) throw conflict('Interviews are only for applications under review', 'NOT_IN_REVIEW');

  const interviewer = await findScoped(User.findOne({ _id: objectId(req.body.interviewerId, 'interviewerId'), company_id: opp.company_id, role: { $in: ['company_admin', 'mentor'] }, status: 'Active' }).select('_id'), 'Interviewer not found');
  const start = toDate(req.body.scheduledAt, 'scheduledAt');
  const duration = toNumber(req.body.durationMinutes ?? 30, 'durationMinutes', { min: 5, max: 240, int: true });
  const end = new Date(start.getTime() + duration * 60_000);
  if (start <= new Date()) throw badRequest('Interview must be scheduled in the future', 'INVALID_DATE');
  await assertNoOverlap({ interviewerId: interviewer._id, studentId: app.student, start, end });

  const interview = await Interview.create({
    application: app._id,
    opportunity: opp._id,
    company_id: opp.company_id,
    student: app.student,
    interviewer: interviewer._id,
    scheduledAt: start,
    durationMinutes: duration,
  });
  const student = await Student.findById(app.student).select('user');
  if (student && student.user) {
    await notify({ userIds: [student.user], category: 'interview_scheduled', title: 'Interview scheduled', body: `${opp.title}: ${start.toISOString()}`, link: `/interviews/${interview._id}` });
  }
  await audit({ actor: req.actor, action: 'INTERVIEW_SCHEDULED', entity: 'Interview', entityId: interview._id, after: { scheduledAt: start } });
  res.status(201).json(view(interview));
});

// GET /api/interviews  (role-scoped)
const listInterviews = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const filter = {};
  if (req.actor.role === 'student') filter.student = req.actor.studentId;
  else if (req.actor.role === 'mentor' || req.actor.role === 'company_admin') {
    Object.assign(filter, req.actor.role === 'company_admin' ? { company_id: req.actor.companyId } : { interviewer: req.actor.id });
  }
  if (req.query.status) filter.status = req.query.status;
  const [items, total] = await Promise.all([
    Interview.find(filter).sort({ scheduledAt: 1 }).skip(skip).limit(limit),
    Interview.countDocuments(filter),
  ]);
  res.json({ page, limit, total, items: items.map(view) });
});

async function ownInterview(req, role) {
  const filter = { _id: objectId(req.params.id) };
  if (role === 'student') filter.student = req.actor.studentId;
  else if (req.actor.role !== 'admin') filter.company_id = req.actor.companyId;
  return findScoped(Interview.findOne(filter), 'Interview not found');
}

// POST /api/interviews/:id/confirm  (student)
const confirmInterview = asyncHandler(async (req, res) => {
  const i = await ownInterview(req, 'student');
  if (i.status !== 'Scheduled') throw conflict('Only scheduled interviews can be confirmed', 'INVALID_STATE');
  i.studentConfirmed = true;
  await i.save();
  res.json(view(i));
});

// POST /api/interviews/:id/reschedule-request  (student, one request only; M09-BR5)  { proposedAt, reason }
const requestReschedule = asyncHandler(async (req, res) => {
  const i = await ownInterview(req, 'student');
  if (i.status !== 'Scheduled') throw conflict('Only scheduled interviews can be rescheduled', 'INVALID_STATE');
  if (i.rescheduleRequest.used) throw conflict('A reschedule request was already used for this interview', 'RESCHEDULE_USED');
  i.rescheduleRequest = {
    used: true,
    proposedAt: req.body.proposedAt ? toDate(req.body.proposedAt, 'proposedAt') : null,
    reason: text(req.body.reason, 'reason', { max: 500 }),
  };
  await i.save();
  await notify({ userIds: await companyAdmins(i.company_id), category: 'interview_reschedule', title: 'Interview reschedule requested', body: i.rescheduleRequest.reason, link: `/interviews/${i._id}` });
  res.json(view(i));
});

async function companyAdmins(companyId) {
  return (await User.find({ role: 'company_admin', company_id: companyId }).select('_id')).map((u) => u._id);
}

// POST /api/interviews/:id/reschedule  (company admin sets the new time)
const applyReschedule = asyncHandler(async (req, res) => {
  const i = await ownInterview(req, 'company');
  if (i.status !== 'Scheduled') throw conflict('Only scheduled interviews can be rescheduled', 'INVALID_STATE');
  const start = toDate(req.body.scheduledAt, 'scheduledAt');
  const duration = i.durationMinutes;
  await assertNoOverlap({ interviewerId: i.interviewer, studentId: i.student, start, end: new Date(start.getTime() + duration * 60_000), excludeId: i._id });
  i.scheduledAt = start;
  i.studentConfirmed = false;
  await i.save();
  const student = await Student.findById(i.student).select('user');
  if (student && student.user) await notify({ userIds: [student.user], category: 'interview_scheduled', title: 'Interview time changed', body: start.toISOString(), link: `/interviews/${i._id}` });
  await audit({ actor: req.actor, action: 'INTERVIEW_RESCHEDULED', entity: 'Interview', entityId: i._id, after: { scheduledAt: start } });
  res.json(view(i));
});

// POST /api/interviews/:id/complete  (interviewer or company admin; evaluation is mandatory, M09-BR8)
const completeInterview = asyncHandler(async (req, res) => {
  const i = await ownInterview(req, 'company');
  const isInterviewer = String(i.interviewer) === req.actor.id;
  if (!isInterviewer && req.actor.role !== 'company_admin') throw notFound('Interview not found');
  if (i.status !== 'Scheduled') throw conflict('Interview is not scheduled', 'INVALID_STATE');
  if (req.body.score === undefined || req.body.score === null || req.body.notes === undefined || String(req.body.notes).trim() === '') {
    throw badRequest('An evaluation (score and notes) is required before completing the interview', 'EVALUATION_REQUIRED');
  }
  const score = toNumber(req.body.score, 'score', { min: 0, max: 100 });
  i.evaluation = { score, notes: text(req.body.notes, 'notes', { max: 4000 }), submittedAt: new Date(), submittedBy: req.actor.id };
  i.status = 'Completed';
  await i.save();
  await audit({ actor: req.actor, action: 'INTERVIEW_COMPLETED', entity: 'Interview', entityId: i._id, after: { score } });
  res.json(view(i));
});

// GET /api/interviews/:id/calendar.ics
const interviewIcs = asyncHandler(async (req, res) => {
  const role = req.actor.role === 'student' ? 'student' : 'company';
  const i = await ownInterview(req, role);
  const end = new Date(i.scheduledAt.getTime() + i.durationMinutes * 60_000);
  const body = buildIcs({ uid: String(i._id), start: i.scheduledAt, end, summary: 'Training interview' });
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="interview-${i._id}.ics"`);
  res.send(body);
});

module.exports = {
  scheduleInterview,
  listInterviews,
  confirmInterview,
  requestReschedule,
  applyReschedule,
  completeInterview,
  interviewIcs,
};
