'use strict';

const config = require('../config');
const Task = require('../models/Task');
const Submission = require('../models/Submission');
const FinalProject = require('../models/FinalProject');
const FinalProjectTeam = require('../models/FinalProjectTeam');
const Evaluation = require('../models/Evaluation');
const { placementChainIds } = require('./placementService');
const { attendanceSummary } = require('./attendanceService');
const { conflict } = require('../utils/errors');

const round2 = (n) => Math.round(n * 100) / 100;
const clamp = (n, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, n));

// Computes every component from stored data. Client-supplied totals are never used (M17-BR3, M19).
// Returns { missing: [...] } when the result cannot be computed yet.
async function computeComponents(placement) {
  const { weights, passScore } = config.scoring;
  const missing = [];
  const components = {};

  // 1) Tasks (weighted, every task must be graded)
  const chain = await placementChainIds(placement._id);
  const tasks = await Task.find({ placement: { $in: chain } });
  if (tasks.length) {
    const subs = await Submission.find({ student: placement.student, task: { $in: tasks.map((t) => t._id) } });
    let points = 0;
    let weightSum = 0;
    let submitted = 0;
    for (const t of tasks) {
      weightSum += t.weight;
      const s = subs.find((x) => String(x.task) === String(t._id));
      if (s && s.versions && s.versions.length) submitted += 1;
      if (!s || s.score === null || s.score === undefined) {
        missing.push(`ungraded task: ${t.title}`);
      } else {
        points += (s.score / t.maxScore) * t.weight;
      }
    }
    components.tasks = weightSum > 0 ? (points / weightSum) * 100 : 0;
    components.taskCompletion = (submitted / tasks.length) * 100;
  }

  // 2) Final project (only when the track has a project; member adjustment applied)
  const project = await FinalProject.findOne({ company_id: placement.company_id, track: placement.track }).sort({ createdAt: -1 });
  if (project) {
    const team = await FinalProjectTeam.findOne({ project: project._id, 'members.student': placement.student });
    if (!team || team.score === null || team.score === undefined) {
      missing.push('final project score');
    } else {
      const member = team.members.find((m) => String(m.student) === String(placement.student));
      components.project = clamp(team.score * (1 + (member ? member.adjustmentPct : 0) / 100));
    }
  }

  // 3) Mentor behaviour (rubric criteria, 1-5 each)
  const evaluation = await Evaluation.findOne({ placement: placement._id });
  if (!evaluation || !evaluation.criteria || evaluation.criteria.length === 0) {
    missing.push('mentor behaviour criteria');
  } else {
    const avg = evaluation.criteria.reduce((a, c) => a + c.score, 0) / evaluation.criteria.length;
    components.behaviour = (avg / 5) * 100;
  }

  // 4) Attendance is a pass gate, not a weighted component (M19-BR2)
  const att = await attendanceSummary(placement);
  if (att.percentage === null) missing.push('attendance: no completed sessions yet');

  return { components, missing, attendance: att.percentage, weights, passScore, evaluation };
}

function weightedTotal(components, weights) {
  const parts = [
    ['tasks', weights.tasks],
    ['project', weights.project],
    ['behaviour', weights.behaviour],
  ].filter(([key]) => components[key] !== undefined && components[key] !== null);
  const weightSum = parts.reduce((a, [, w]) => a + w, 0);
  if (!weightSum) return 0;
  return parts.reduce((a, [key, w]) => a + components[key] * w, 0) / weightSum;
}

// Computes and stores the evaluation. Blocks while anything is missing (M19 "incomplete result").
async function computeAndStore(placement) {
  const result = await computeComponents(placement);
  if (result.missing.length) {
    const err = conflict('Result cannot be computed yet', 'INCOMPLETE_RESULT');
    err.details = { missing: result.missing };
    throw err;
  }

  const existing = await Evaluation.findOne({ placement: placement._id });
  if (existing && existing.status === 'Approved') {
    throw conflict('An approved result cannot be recomputed', 'RESULT_LOCKED');
  }
  if (existing && existing.status === 'Sent_To_College') {
    throw conflict('The result is with the College and cannot be recomputed', 'RESULT_IN_REVIEW');
  }

  const computedScore = round2(weightedTotal(result.components, result.weights));
  const adjustment = existing ? existing.collegeAdjustment : 0;
  const finalScore = round2(clamp(computedScore + adjustment));
  const isPassed = finalScore >= result.passScore && result.attendance >= placement.attendanceThreshold;

  const doc = existing || new Evaluation({ placement: placement._id, student: placement.student, company_id: placement.company_id });
  doc.criteria = doc.criteria && doc.criteria.length ? doc.criteria : (result.evaluation ? result.evaluation.criteria : []);
  doc.breakdown = {
    tasks: round2(result.components.tasks || 0),
    project: round2(result.components.project || 0),
    behaviour: round2(result.components.behaviour || 0),
    attendance: result.attendance,
  };
  doc.computedScore = computedScore;
  doc.finalScore = finalScore;
  doc.isPassed = isPassed;
  doc.status = isPassed ? (doc.status === 'Returned' ? 'Returned' : 'Draft') : 'Failed';
  doc.computedAt = new Date();
  await doc.save();
  return doc;
}

module.exports = { computeComponents, computeAndStore, weightedTotal, round2, clamp };
