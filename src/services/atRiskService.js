'use strict';

const config = require('../config');
const Task = require('../models/Task');
const Submission = require('../models/Submission');
const DailyReport = require('../models/DailyReport');
const Evaluation = require('../models/Evaluation');
const Student = require('../models/Student');
const Mentor = require('../models/Mentor');
const User = require('../models/User');
const { placementChainIds } = require('./placementService');
const { attendanceSummary } = require('./attendanceService');
const { notify } = require('./notificationService');
const { workingDaysBetween } = require('../utils/dates');

// At-risk rules (M17-BR6): attendance below threshold, task completion < 60%,
// report compliance < 70%, or evaluation below the pass mark.
async function evaluateAtRisk(placement, now = new Date()) {
  const reasons = [];
  const metrics = {};

  const att = await attendanceSummary(placement);
  metrics.attendance = att.percentage;
  if (att.percentage !== null && att.percentage < placement.attendanceThreshold) {
    reasons.push(`attendance ${att.percentage}% < ${placement.attendanceThreshold}%`);
  }

  const chain = await placementChainIds(placement._id);
  const tasks = await Task.find({ placement: { $in: chain } }).select('_id');
  if (tasks.length) {
    const subs = await Submission.find({ student: placement.student, task: { $in: tasks.map((t) => t._id) } }).select('versions');
    const completed = subs.filter((s) => s.versions && s.versions.length).length;
    metrics.taskCompletion = Math.round((completed / tasks.length) * 100);
    if (metrics.taskCompletion < 60) reasons.push(`task completion ${metrics.taskCompletion}% < 60%`);
  }

  const end = placement.endDate < now ? placement.endDate : now;
  const expectedDays = workingDaysBetween(placement.startDate, end);
  if (expectedDays > 0) {
    const approved = await DailyReport.countDocuments({ placement: { $in: chain }, student: placement.student, status: 'Approved' });
    metrics.reportCompliance = Math.min(100, Math.round((approved / expectedDays) * 100));
    if (metrics.reportCompliance < 70) reasons.push(`report compliance ${metrics.reportCompliance}% < 70%`);
  }

  const evaluation = await Evaluation.findOne({ placement: placement._id });
  if (evaluation && evaluation.status !== 'Draft' && !evaluation.isPassed) {
    reasons.push('evaluation below pass mark');
  }

  const student = await Student.findById(placement.student);
  if (!student) return { atRisk: false, reasons, metrics };

  const wasAtRisk = student.isAtRisk;
  const atRisk = reasons.length > 0;
  student.isAtRisk = atRisk;
  student.atRiskReason = atRisk ? reasons.join('; ') : null;
  student.atRiskSince = atRisk && !wasAtRisk ? now : (atRisk ? student.atRiskSince : null);
  await student.save();

  if (atRisk && !wasAtRisk) await alertAtRisk(placement, student, reasons);
  return { atRisk, reasons, metrics };
}

async function alertAtRisk(placement, student, reasons) {
  const mentor = await Mentor.findById(placement.mentor).select('user');
  const admins = await User.find({ role: 'admin', status: 'Active' }).select('_id');
  const companyAdmins = await User.find({ role: 'company_admin', company_id: placement.company_id, status: 'Active' }).select('_id');
  const recipients = [
    ...(mentor && mentor.user ? [mentor.user] : []),
    ...(student.user ? [student.user] : []),
    ...admins.map((u) => u._id),
    ...companyAdmins.map((u) => u._id),
  ];
  await notify({
    userIds: recipients,
    category: 'at_risk',
    title: 'Trainee flagged at risk',
    body: reasons.join('; '),
    link: `/placements/${placement._id}`,
  });
}

async function refreshAllActive() {
  const Placement = require('../models/Placement');
  const placements = await Placement.find({ status: 'Active' });
  let flagged = 0;
  for (const p of placements) {
    try {
      const r = await evaluateAtRisk(p);
      if (r.atRisk) flagged += 1;
    } catch (err) {
      // One bad record must not stop the whole run
      require('../utils/logger').error('at_risk_failed', { placement: String(p._id), message: err.message });
    }
  }
  return { checked: placements.length, atRisk: flagged, threshold: config.attendance.checkInGraceMinutes };
}

module.exports = { evaluateAtRisk, refreshAllActive };
