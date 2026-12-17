'use strict';

const FinalProject = require('../models/FinalProject');
const FinalProjectTeam = require('../models/FinalProjectTeam');
const Certificate = require('../models/Certificate');
const Evaluation = require('../models/Evaluation');
const Placement = require('../models/Placement');
const Student = require('../models/Student');
const Opportunity = require('../models/Opportunity');
const Company = require('../models/Company');
const asyncHandler = require('../utils/asyncHandler');
const { notify } = require('../services/notificationService');
const { badRequest, conflict, forbidden, notFound } = require('../utils/errors');
const { requireFields, text, toDate, toNumber, objectId, oneOf } = require('../utils/validate');
const { audit } = require('../utils/audit');
const { findScoped } = require('../utils/db');
const { companyScope } = require('../middlewares/auth');
const { certificatePdf } = require('../services/certificateService');
const crypto = require('crypto');

// ---- Projects (company admin) ----
// POST /api/final-projects  { opportunityId, title, description, deadline, rubric:[{name,weight}], milestones:[{title,dueDate}] }
const createProject = asyncHandler(async (req, res) => {
  requireFields(req.body, ['opportunityId', 'title', 'deadline']);
  const opp = await findScoped(Opportunity.findOne({ _id: objectId(req.body.opportunityId, 'opportunityId'), ...companyScope(req.actor) }).select('_id company_id track'), 'Opportunity not found');
  const rubric = Array.isArray(req.body.rubric) ? req.body.rubric.map((r, i) => ({
    name: text(r.name, `rubric[${i}].name`, { max: 120 }),
    weight: toNumber(r.weight, `rubric[${i}].weight`, { min: 0, max: 100 }),
  })) : [];
  const total = rubric.reduce((a, r) => a + r.weight, 0);
  if (rubric.length && Math.abs(total - 100) > 0.01) throw badRequest('Rubric weights must add up to 100', 'INVALID_RUBRIC', { total });
  const project = await FinalProject.create({
    company_id: opp.company_id,
    opportunity: opp._id,
    track: opp.track,
    title: text(req.body.title, 'title', { max: 160 }),
    description: text(req.body.description || '', 'description', { max: 8000, optional: true }),
    deadline: toDate(req.body.deadline, 'deadline'),
    rubric,
    milestones: Array.isArray(req.body.milestones) ? req.body.milestones.map((m) => ({ title: text(m.title, 'milestone.title', { max: 160 }), dueDate: toDate(m.dueDate, 'milestone.dueDate') })) : [],
  });
  await audit({ actor: req.actor, action: 'PROJECT_CREATED', entity: 'FinalProject', entityId: project._id });
  res.status(201).json({ id: String(project._id), deadline: project.deadline });
});

// ---- Teams (students) ----
// POST /api/final-projects/:id/teams  { name, memberStudentIds }  - members must be in the same track and live

// POST /api/teams/:id/lock  (team locks membership before the project deadline)

// POST /api/teams/:id/submission  { kind: link|file, value }  (locked teams only; one submission, replaceable until deadline)

// POST /api/teams/:id/grade  { score, feedback }  (mentor or company admin)

// ---- Certificates ----
// Certificate number is random and unguessable, so verification cannot enumerate students.
// POST /api/placements/:id/certificate  (College only; requires an approved passing evaluation)
const issueCertificate = asyncHandler(async (req, res) => {
  const p = await findScoped(Placement.findById(objectId(req.params.id)), 'Placement not found');
  if (!['Completed'].includes(p.status)) throw conflict('Certificates are issued after the placement is completed', 'NOT_COMPLETED');
  const ev = await Evaluation.findOne({ placement: p._id, status: 'Approved', isPassed: true });
  if (!ev) throw conflict('An approved passing result is required', 'RESULT_NOT_APPROVED');
  if (await Certificate.exists({ placement: p._id, status: 'Valid' })) throw conflict('A certificate already exists', 'ALREADY_ISSUED');
  const cert = await Certificate.create({
    student: p.student,
    placement: p._id,
    evaluation: ev._id,
    certificateNumber: `CERT-${new Date().getUTCFullYear()}-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,
    issuedAt: new Date(),
    approvedBy: req.actor.id,
    status: 'Active',
  });
  await audit({ actor: req.actor, action: 'CERTIFICATE_ISSUED', entity: 'Certificate', entityId: cert._id });
  res.status(201).json({ id: String(cert._id), certificateNumber: cert.certificateNumber });
});

// GET /api/certificates/:id/pdf  (student owner, or College)
const certificatePdfDownload = asyncHandler(async (req, res) => {
  const cert = await findScoped(Certificate.findById(objectId(req.params.id)), 'Certificate not found');
  if (req.actor.role === 'student' && String(cert.student) !== String(req.actor.studentId)) throw notFound('Certificate not found');
  if (req.actor.role === 'company_admin' || req.actor.role === 'mentor') throw notFound('Certificate not found');
  if (cert.status !== 'Active') throw conflict('Certificate is revoked', 'REVOKED');
  const student = await Student.findById(cert.student).select('firstName lastName');
  const pdf = await certificatePdf({ name: `${student.firstName} ${student.lastName}`, certificateNumber: cert.certificateNumber, issuedAt: cert.issuedAt });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${cert.certificateNumber}.pdf"`);
  res.end(pdf);
});

// GET /api/certificates/verify/:number  (public; returns only validity, never personal data beyond the name on the certificate)

// POST /api/certificates/:id/revoke  { reason }  (College)
const revokeCertificate = asyncHandler(async (req, res) => {
  const cert = await findScoped(Certificate.findById(objectId(req.params.id)), 'Certificate not found');
  if (cert.status !== 'Active') throw conflict('Certificate is not active', 'INVALID_STATE');
  cert.status = 'Revoked';
  cert.revokedAt = new Date();
  cert.revocationReason = text(req.body.reason, 'reason', { max: 1000 });
  await cert.save();
  await audit({ actor: req.actor, action: 'CERTIFICATE_REVOKED', entity: 'Certificate', entityId: cert._id, after: { reason: cert.revocationReason } });
  res.json({ id: String(cert._id), status: cert.status });
});

// Team members are stored as { student, placement, adjustmentPct, adjustmentReason } (see FinalProjectTeam model).
async function memberRecord(studentId) {
  const placement = await Placement.findOne({ student: studentId, status: 'Active' }).select('_id').lean();
  if (!placement) throw badRequest('Every team member needs an active placement', 'INVALID_MEMBERS');
  return { student: studentId, placement: placement._id, adjustmentPct: 0, adjustmentReason: null };
}

const isMember = (team, studentId) => team.members.some((m) => String(m.student) === String(studentId));

// Students must be live, unarchived, on the project's track and not already in another team of this project.
async function assertTeamCandidates(ids, project, exceptTeamId = null) {
  const students = await Student.find({ _id: { $in: ids }, track: project.track, isArchived: false }).select('_id').lean();
  if (students.length !== ids.length) throw badRequest('All members must be active students in this track', 'INVALID_MEMBERS');
  const clash = await FinalProjectTeam.findOne({ project: project._id, 'members.student': { $in: ids }, ...(exceptTeamId ? { _id: { $ne: exceptTeamId } } : {}) }).select('_id').lean();
  if (clash) throw conflict('A student is already in a team for this project', 'ALREADY_IN_TEAM');
}

const createTeam = asyncHandler(async (req, res) => {
  requireFields(req.body, ['name']);
  const project = await findScoped(FinalProject.findById(objectId(req.params.id)), 'Project not found');
  const me = await Student.findById(req.actor.studentId).select('track');
  if (!me || me.track !== project.track) throw forbidden('This project is for another track', 'TRACK_MISMATCH');
  const memberIds = [String(req.actor.studentId), ...(req.body.memberStudentIds || []).map((x) => String(objectId(x, 'memberStudentIds')))];
  const unique = [...new Set(memberIds)];
  if (unique.length > 5) throw badRequest('A team can have at most 5 members', 'TEAM_TOO_LARGE');
  await assertTeamCandidates(unique, project);
  const members = [];
  for (const id of unique) members.push(await memberRecord(id));
  const team = await FinalProjectTeam.create({ project: project._id, company_id: project.company_id, name: text(req.body.name, 'name', { max: 120 }), members });
  res.status(201).json({ id: String(team._id), members: members.length });
});

const lockTeam = asyncHandler(async (req, res) => {
  const team = await findScoped(FinalProjectTeam.findById(objectId(req.params.id)), 'Team not found');
  if (!isMember(team, req.actor.studentId)) throw notFound('Team not found');
  const project = await FinalProject.findById(team.project);
  if (new Date() > project.deadline) throw conflict('The deadline has passed', 'DEADLINE_PASSED');
  if (team.lockedAt) throw conflict('Team is already locked', 'ALREADY_LOCKED');
  team.lockedAt = new Date();
  await team.save();
  res.json({ id: String(team._id), lockedAt: team.lockedAt });
});

const submitProject = asyncHandler(async (req, res) => {
  const team = await findScoped(FinalProjectTeam.findById(objectId(req.params.id)), 'Team not found');
  if (!isMember(team, req.actor.studentId)) throw notFound('Team not found');
  if (!team.lockedAt) throw conflict('Lock the team before submitting', 'TEAM_NOT_LOCKED');
  const project = await FinalProject.findById(team.project);
  if (new Date() > project.deadline) throw conflict('The deadline has passed', 'DEADLINE_PASSED');
  oneOf(req.body.kind, ['link'], 'kind');
  const value = text(req.body.value, 'value', { max: 2000 });
  if (!/^https:\/\//i.test(value)) throw badRequest('Links must use https://', 'INVALID_LINK');
  team.submission = { url: value, submittedAt: new Date(), submittedBy: req.actor.studentId };
  await team.save();
  res.json({ id: String(team._id), submittedAt: team.submission.submittedAt });
});

// PATCH /api/teams/:id/members  { memberStudentIds, reason? }
// Before the lock a member can change the team. After the first milestone only a Company Admin can, with a reason (M18-BR3).
const changeMembers = asyncHandler(async (req, res) => {
  const team = await findScoped(FinalProjectTeam.findById(objectId(req.params.id)), 'Team not found');
  const isCompanyAdmin = req.actor.role === 'company_admin';
  if (!isCompanyAdmin && !isMember(team, req.actor.studentId)) throw notFound('Team not found');
  if (team.lockedAt) {
    if (!isCompanyAdmin) throw conflict('Team membership is locked after the first milestone', 'TEAM_LOCKED');
    text(req.body.reason, 'reason', { max: 1000 });
  }
  if (!Array.isArray(req.body.memberStudentIds)) throw badRequest('memberStudentIds must be an array', 'INVALID_VALUE');
  const ids = [...new Set(req.body.memberStudentIds.map((x) => String(objectId(x, 'memberStudentIds'))))];
  if (!ids.length || ids.length > 5) throw badRequest('A team needs 1 to 5 members', 'TEAM_SIZE');
  const project = await FinalProject.findById(team.project);
  await assertTeamCandidates(ids, project, team._id);
  const before = team.members.map((m) => String(m.student));
  const members = [];
  for (const id of ids) {
    const kept = team.members.find((m) => String(m.student) === id);
    members.push(kept ? kept.toObject() : await memberRecord(id));
  }
  team.members = members;
  await team.save();
  await audit({ actor: req.actor, action: 'TEAM_MEMBERS_CHANGED', entity: 'FinalProjectTeam', entityId: team._id, before: { members: before }, after: { members: ids, reason: req.body.reason || null } });
  res.json({ id: String(team._id), members: ids.length });
});

// POST /api/teams/:id/members/:studentId/adjustment  { adjustmentPct, reason }  (±20, justification mandatory: M18-BR5)
const adjustMember = asyncHandler(async (req, res) => {
  const team = await findScoped(FinalProjectTeam.findById(objectId(req.params.id)), 'Team not found');
  const studentId = String(objectId(req.params.studentId, 'studentId'));
  const member = team.members.find((m) => String(m.student) === studentId);
  if (!member) throw notFound('Member not found');
  const pct = toNumber(req.body.adjustmentPct, 'adjustmentPct', { min: -20, max: 20 });
  const reason = text(req.body.reason, 'reason', { max: 1000 });
  member.adjustmentPct = pct;
  member.adjustmentReason = reason;
  await team.save();
  await audit({ actor: req.actor, action: 'TEAM_MEMBER_ADJUSTED', entity: 'FinalProjectTeam', entityId: team._id, after: { studentId, adjustmentPct: pct, reason } });
  res.json({ id: String(team._id), studentId, adjustmentPct: pct });
});

// POST /api/final-projects/:id/milestones/:index/complete
// Completing the first milestone locks membership of every team in the project.
const completeMilestone = asyncHandler(async (req, res) => {
  const project = await findScoped(FinalProject.findOne({ _id: objectId(req.params.id), company_id: req.actor.companyId }), 'Project not found');
  const index = toNumber(req.params.index, 'index', { min: 0, max: 1000, int: true });
  const milestone = project.milestones[index];
  if (!milestone) throw notFound('Milestone not found');
  if (milestone.completedAt) throw conflict('Milestone already completed', 'ALREADY_COMPLETED');
  milestone.completedAt = new Date();
  await project.save();
  let teamsLocked = 0;
  if (project.milestones.filter((x) => x.completedAt).length === 1) {
    const locked = await FinalProjectTeam.updateMany({ project: project._id, lockedAt: null }, { $set: { lockedAt: new Date() } });
    teamsLocked = locked.modifiedCount;
  }
  await audit({ actor: req.actor, action: 'MILESTONE_COMPLETED', entity: 'FinalProject', entityId: project._id, after: { index, teamsLocked } });
  res.json({ id: String(project._id), milestone: index, completedAt: milestone.completedAt, teamsLocked });
});

// POST /api/teams/:id/grade  { rubricScores: [{ name, score }] } or { score }
// With rubricScores the total is computed on the server from the project rubric (M18 server-computed scoring).
const gradeTeam = asyncHandler(async (req, res) => {
  const team = await findScoped(FinalProjectTeam.findOne({ _id: objectId(req.params.id), company_id: req.actor.companyId }), 'Team not found');
  if (!team.submission || !team.submission.submittedAt) throw conflict('Nothing submitted', 'NOT_SUBMITTED');
  let score;
  if (Array.isArray(req.body.rubricScores)) {
    const project = await FinalProject.findById(team.project).lean();
    if (!project.rubric.length) throw badRequest('This project has no rubric', 'NO_RUBRIC');
    let total = 0;
    for (const criterion of project.rubric) {
      const entry = req.body.rubricScores.find((x) => x && x.name === criterion.name);
      if (!entry) throw badRequest(`Missing rubric score: ${criterion.name}`, 'MISSING_RUBRIC_SCORE');
      total += (toNumber(entry.score, `rubricScores.${criterion.name}`, { min: 0, max: 100 }) * criterion.weight) / 100;
    }
    score = Math.round(total * 100) / 100;
  } else {
    score = toNumber(req.body.score, 'score', { min: 0, max: 100 });
  }
  team.score = score;
  team.feedback = text(req.body.feedback || '', 'feedback', { max: 4000, optional: true });
  team.gradedBy = req.actor.id;
  await team.save();
  await audit({ actor: req.actor, action: 'PROJECT_GRADED', entity: 'FinalProjectTeam', entityId: team._id, after: { score: team.score } });
  const members = team.members.map((m) => ({
    studentId: String(m.student),
    adjustmentPct: m.adjustmentPct,
    individualScore: Math.round(Math.min(100, Math.max(0, score * (1 + m.adjustmentPct / 100))) * 100) / 100,
  }));
  res.json({ id: String(team._id), score: team.score, members });
});

// GET /api/certificates/verify/:number  (public, minimum fields only: M19-BR9)
const verifyCertificate = asyncHandler(async (req, res) => {
  const number = String(req.params.number || '').toUpperCase();
  const cert = /^CERT-\d{4}-[A-F0-9]{16}$/.test(number) ? await Certificate.findOne({ certificateNumber: number }).select('status issuedAt revokedAt') : null;
  if (!cert) return res.json({ valid: false });
  res.json({
    valid: cert.status === 'Valid',
    issuedAt: cert.issuedAt,
    status: cert.status === 'Revoked' ? 'Revoked' : 'Valid',
    revokedAt: cert.status === 'Revoked' ? cert.revokedAt : undefined,
  });
});

module.exports = {
  createProject,
  createTeam,
  lockTeam,
  submitProject,
  gradeTeam,
  changeMembers,
  adjustMember,
  completeMilestone,
  issueCertificate,
  certificatePdfDownload,
  verifyCertificate,
  revokeCertificate,
};
