'use strict';

const Task = require('../models/Task');
const Submission = require('../models/Submission');
const DailyReport = require('../models/DailyReport');
const Evaluation = require('../models/Evaluation');
const Violation = require('../models/Violation');
const Placement = require('../models/Placement');
const Student = require('../models/Student');
const User = require('../models/User');
const asyncHandler = require('../utils/asyncHandler');
const { computeAndStore } = require('../services/resultService');
const { workingDaysBetween } = require('../utils/dates');
const { notify } = require('../services/notificationService');
const { assertTransition } = require('../services/stateMachines');
const { badRequest, conflict, forbidden, notFound } = require('../utils/errors');
const { requireFields, text, toDate, toNumber, objectId, oneOf, paging } = require('../utils/validate');
const { audit } = require('../utils/audit');
const { findScoped } = require('../utils/db');
const { loadPlacement } = require('./placementController');

const REPORT_LATE_WORKING_DAYS = 1; // reports are due by the next working day (M14-BR4)

// ---- Tasks (mentor) ----
const taskView = (t) => ({
  id: String(t._id), placementId: String(t.placement), title: t.title, description: t.description,
  maxScore: t.maxScore, weight: t.weight, dueDate: t.dueDate, allowLateSubmission: t.allowLateSubmission, status: t.status,
});

// POST /api/placements/:id/tasks
const createTask = asyncHandler(async (req, res) => {
  requireFields(req.body, ['title', 'maxScore', 'dueDate']);
  const p = await loadPlacement(req.actor, req.params.id);
  if (p.status !== 'Active') throw conflict('Tasks can only be added to active placements', 'PLACEMENT_NOT_ACTIVE');
  if (req.actor.role === 'mentor' && String(p.mentor) !== req.actor.mentorId) throw notFound('Placement not found');
  const weight = toNumber(req.body.weight ?? 1, 'weight', { min: 0, max: 100 });
  const used = await Task.aggregate([{ $match: { placement: p._id } }, { $group: { _id: null, total: { $sum: '$weight' } } }]);
  const usedTotal = used[0] ? used[0].total : 0;
  if (usedTotal + weight > 100) throw conflict('Task weights for this placement cannot exceed 100%', 'WEIGHT_LIMIT', { usedTotal, weight });
  const task = await Task.create({
    placement: p._id,
    mentor: p.mentor,
    company_id: p.company_id,
    title: text(req.body.title, 'title', { max: 160 }),
    description: text(req.body.description || '', 'description', { max: 4000, optional: true }),
    maxScore: toNumber(req.body.maxScore, 'maxScore', { min: 1, max: 1000 }),
    weight,
    dueDate: toDate(req.body.dueDate, 'dueDate'),
    allowLateSubmission: req.body.allowLateSubmission === true,
  });
  await audit({ actor: req.actor, action: 'TASK_CREATED', entity: 'Task', entityId: task._id });
  res.status(201).json(taskView(task));
});

// GET /api/placements/:id/tasks
const listTasks = asyncHandler(async (req, res) => {
  const p = await loadPlacement(req.actor, req.params.id);
  const tasks = await Task.find({ placement: p._id }).sort({ dueDate: 1 });
  res.json({ items: tasks.map(taskView) });
});

// ---- Submissions (student) ----
// Each resubmission is kept as a new version; grading uses the latest version (M14-BR1).
// POST /api/tasks/:id/submissions  { kind: link|text|file, value }
const submitTask = asyncHandler(async (req, res) => {
  const task = await findScoped(Task.findById(objectId(req.params.id)), 'Task not found');
  const p = await Placement.findOne({ _id: task.placement, student: req.actor.studentId, status: 'Active' });
  if (!p) throw notFound('Task not found');
  if (task.status !== 'Open') throw conflict('This task is closed', 'TASK_CLOSED');
  const late = new Date() > task.dueDate;
  if (late && !task.allowLateSubmission) throw conflict('The deadline has passed', 'DEADLINE_PASSED');

  const kind = oneOf(req.body.kind, ['link', 'text', 'file'], 'kind');
  const value = text(req.body.value, 'value', { max: kind === 'text' ? 20000 : 2000 });
  if (kind === 'link' && !/^https:\/\//i.test(value)) throw badRequest('Links must use https://', 'INVALID_LINK');

  const sub = await Submission.findOneAndUpdate(
    { task: task._id, student: req.actor.studentId },
    { $setOnInsert: { task: task._id, student: req.actor.studentId, placement: p._id } },
    { upsert: true, new: true }
  );
  if (sub.score !== undefined && sub.score !== null && sub.gradedAt) {
    throw conflict('This task has already been graded', 'ALREADY_GRADED');
  }
  sub.versions.push({ n: sub.versions.length + 1, kind, value, submittedAt: new Date(), late });
  await sub.save();
  res.status(201).json({ id: String(sub._id), version: sub.versions.length, late });
});

// GET /api/tasks/:id/submissions  (mentor / company admin)
const listSubmissions = asyncHandler(async (req, res) => {
  const task = await findScoped(Task.findOne({ _id: objectId(req.params.id), company_id: req.actor.companyId }), 'Task not found');
  const subs = await Submission.find({ task: task._id });
  res.json({ items: subs.map((s) => ({ id: String(s._id), studentId: String(s.student), score: s.score, latestVersion: s.versions.length, gradedAt: s.gradedAt })) });
});

// POST /api/submissions/:id/grade  { score, feedback }  (mentor of the placement)
const gradeSubmission = asyncHandler(async (req, res) => {
  const sub = await findScoped(Submission.findById(objectId(req.params.id)), 'Submission not found');
  const task = await Task.findById(sub.task);
  if (req.actor.role === 'mentor' && String(task.mentor) !== req.actor.mentorId) throw notFound('Submission not found');
  if (req.actor.role === 'student') throw forbidden('Students cannot grade', 'ROLE_FORBIDDEN');
  if (!sub.versions.length) throw conflict('Nothing submitted yet', 'NOT_SUBMITTED');
  const sentToCollege = await Evaluation.exists({ placement: task.placement, status: { $in: ['Sent_To_College', 'Approved'] } });
  if (sentToCollege) throw conflict('Results are with the College; grades are locked', 'RESULT_LOCKED');
  const score = toNumber(req.body.score, 'score', { min: 0, max: task.maxScore });
  const feedback = text(req.body.feedback || '', 'feedback', { max: 4000, optional: true });
  if (score < task.maxScore / 2 && !feedback) throw badRequest('Written feedback is required for a score below 50%', 'FEEDBACK_REQUIRED');
  const isRegrade = sub.gradedAt != null;
  const reason = isRegrade ? text(req.body.reason, 'reason', { max: 1000 }) : null;
  sub.gradeHistory.push({ score: sub.score ?? null, gradedBy: sub.gradedBy ?? null, at: sub.gradedAt ?? null });
  sub.score = score;
  sub.feedback = feedback;
  sub.gradedBy = req.actor.id;
  sub.gradedAt = new Date();
  await sub.save();
  await audit({ actor: req.actor, action: 'SUBMISSION_GRADED', entity: 'Submission', entityId: sub._id, after: { score, reason } });
  if (isRegrade) {
    // A changed grade re-notifies the student (M15-BR7)
    const student = await Student.findById(sub.student).select('user').lean();
    if (student && student.user) {
      await notify({ userIds: [student.user], category: 'grade_changed', title: 'Your grade was changed', body: `${task.title}: ${reason}`, link: `/tasks/${task._id}` });
    }
  }
  res.json({ id: String(sub._id), score: sub.score, gradedAt: sub.gradedAt });
});

// ---- Daily reports (student, mentor review) ----
// POST /api/reports  { date, summary, hoursWorked }
const submitReport = asyncHandler(async (req, res) => {
  requireFields(req.body, ['date', 'summary', 'hoursWorked']);
  const date = toDate(req.body.date, 'date');
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const p = await Placement.findOne({ student: req.actor.studentId, status: 'Active' });
  if (!p) throw conflict('You have no active placement', 'NO_ACTIVE_PLACEMENT');
  if (day < new Date(p.startDate.toISOString().slice(0, 10)) || day > p.endDate) throw badRequest('Date is outside the training period', 'OUTSIDE_TRAINING_PERIOD');
  const late = workingDaysBetween(day, new Date()) > REPORT_LATE_WORKING_DAYS;

  let report;
  try {
    report = await DailyReport.create({
      placement: p._id,
      student: req.actor.studentId,
      date: day,
      summary: text(req.body.summary, 'summary', { max: 4000 }),
      hoursWorked: toNumber(req.body.hoursWorked, 'hoursWorked', { min: 0, max: 24 }),
      status: late ? 'PendingLateApproval' : 'Pending',
      submittedLate: late,
    });
  } catch (err) {
    if (err.code === 11000) throw conflict('A report for this date already exists', 'DUPLICATE_REPORT');
    throw err;
  }
  res.status(201).json({ id: String(report._id), status: report.status, submittedLate: late });
});

// POST /api/reports/:id/review  { decision: approve|return|approveLate, feedback }  (mentor)
const reviewReport = asyncHandler(async (req, res) => {
  const r = await findScoped(DailyReport.findById(objectId(req.params.id)), 'Report not found');
  const p = await Placement.findById(r.placement);
  if (req.actor.role === 'mentor' && String(p.mentor) !== req.actor.mentorId) throw notFound('Report not found');
  if (r.locked) throw conflict('Approved reports are locked', 'REPORT_LOCKED');
  const decision = oneOf(req.body.decision, ['approve', 'return', 'approveLate'], 'decision');
  if (decision === 'approveLate' && !r.submittedLate) throw conflict('This report is not late', 'INVALID_STATE');
  if (decision === 'approve' && r.submittedLate) throw conflict('Late reports need approveLate', 'LATE_APPROVAL_REQUIRED');
  r.status = decision === 'return' ? 'Returned' : 'Approved';
  r.mentorFeedback = text(req.body.feedback || '', 'feedback', { max: 2000, optional: true });
  r.reviewedBy = req.actor.id;
  r.reviewedAt = new Date();
  if (r.status === 'Approved') r.locked = true;
  await r.save();
  await audit({ actor: req.actor, action: `REPORT_${r.status.toUpperCase()}`, entity: 'DailyReport', entityId: r._id });
  res.json({ id: String(r._id), status: r.status, locked: r.locked });
});

// GET /api/placements/:id/reports
const listReports = asyncHandler(async (req, res) => {
  const p = await loadPlacement(req.actor, req.params.id);
  const { page, limit, skip } = paging(req.query);
  const [items, total] = await Promise.all([
    DailyReport.find({ placement: p._id }).sort({ date: -1 }).skip(skip).limit(limit),
    DailyReport.countDocuments({ placement: p._id }),
  ]);
  res.json({ page, limit, total, items: items.map((r) => ({ id: String(r._id), date: r.date, status: r.status, hoursWorked: r.hoursWorked, submittedLate: r.submittedLate })) });
});

// ---- Evaluations (mentor computes, College approves) ----
// POST /api/placements/:id/evaluation/compute
const computeEvaluation = asyncHandler(async (req, res) => {
  const p = await loadPlacement(req.actor, req.params.id);
  if (req.actor.role === 'mentor' && String(p.mentor) !== req.actor.mentorId) throw notFound('Placement not found');
  const ev = await computeAndStore(p);
  res.json({ id: String(ev._id), status: ev.status, breakdown: ev.breakdown, computedScore: ev.computedScore, finalScore: ev.finalScore, isPassed: ev.isPassed });
});

// POST /api/evaluations/:id/adjust  { adjustment, reason }  (College only, reason mandatory)
const adjustEvaluation = asyncHandler(async (req, res) => {
  const ev = await findScoped(Evaluation.findById(objectId(req.params.id)), 'Evaluation not found');
  if (ev.status === 'Approved') throw conflict('Approved results are locked', 'RESULT_LOCKED');
  ev.collegeAdjustment = toNumber(req.body.adjustment, 'adjustment', { min: -50, max: 50 });
  ev.adjustmentReason = text(req.body.reason, 'reason', { max: 1000 });
  ev.finalScore = Math.min(100, Math.max(0, ev.computedScore + ev.collegeAdjustment));
  await ev.save();
  await audit({ actor: req.actor, action: 'EVALUATION_ADJUSTED', entity: 'Evaluation', entityId: ev._id, after: { adjustment: ev.collegeAdjustment, reason: ev.adjustmentReason } });
  res.json({ id: String(ev._id), finalScore: ev.finalScore });
});

// POST /api/evaluations/:id/approve  (College). Approved results are locked.
const approveEvaluation = asyncHandler(async (req, res) => {
  const ev = await findScoped(Evaluation.findById(objectId(req.params.id)), 'Evaluation not found');
  assertTransition('evaluation', ev.status, 'Approved');
  ev.status = 'Approved';
  ev.approvedBy = req.actor.id;
  ev.approvedAt = new Date();
  await ev.save();
  const student = await Student.findById(ev.student).select('user');
  if (student && student.user) await notify({ userIds: [student.user], category: 'result_published', title: 'Your result is published', link: '/results' });
  await audit({ actor: req.actor, action: 'EVALUATION_APPROVED', entity: 'Evaluation', entityId: ev._id, after: { finalScore: ev.finalScore, isPassed: ev.isPassed } });
  res.json({ id: String(ev._id), status: ev.status, finalScore: ev.finalScore, isPassed: ev.isPassed });
});

// ---- Violations (mentor reports, College resolves) ----
// POST /api/placements/:id/violations  { severity, description }
const reportViolation = asyncHandler(async (req, res) => {
  requireFields(req.body, ['severity', 'description']);
  const p = await loadPlacement(req.actor, req.params.id);
  const v = await Violation.create({
    placement: p._id,
    student: p.student,
    company_id: p.company_id,
    severity: oneOf(req.body.severity, ['Low', 'Medium', 'High'], 'severity'),
    description: text(req.body.description, 'description', { max: 4000 }),
    reportedBy: req.actor.id,
  });
  if (v.severity === 'High') {
    const admins = await User.find({ role: 'admin', status: 'Active' }).select('_id');
    await notify({ userIds: admins.map((a) => a._id), category: 'violation_high', title: 'High-severity violation reported', link: `/violations/${v._id}` });
    v.status = 'Escalated';
    v.escalatedAt = new Date();
    await v.save();
  }
  await audit({ actor: req.actor, action: 'VIOLATION_REPORTED', entity: 'Violation', entityId: v._id, after: { severity: v.severity } });
  res.status(201).json({ id: String(v._id), status: v.status });
});

module.exports = {
  createTask, listTasks, submitTask, listSubmissions, gradeSubmission,
  submitReport, reviewReport, listReports,
  computeEvaluation, adjustEvaluation, approveEvaluation, reportViolation,
};
