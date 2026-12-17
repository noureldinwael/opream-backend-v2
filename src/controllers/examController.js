'use strict';

const Exam = require('../models/Exam');
const ExamSubmission = require('../models/ExamSubmission');
const Application = require('../models/Application');
const Opportunity = require('../models/Opportunity');
const QuestionBank = require('../models/QuestionBank');
const asyncHandler = require('../utils/asyncHandler');
const { conflict, badRequest, forbidden } = require('../utils/errors');
const { requireFields, text, toNumber, objectId, oneOf } = require('../utils/validate');
const { audit } = require('../utils/audit');
const { findScoped } = require('../utils/db');
const { companyScope } = require('../middlewares/auth');

const MIN_QUESTIONS_TO_PUBLISH = 5;
const LATENCY_GRACE_MS = 60 * 1000; // allowance for network latency on submit
const ELIGIBLE_STATUSES = ['Pending', 'Waitlisted', 'Offered', 'Accepted'];

function parseQuestions(list) {
  if (!Array.isArray(list)) throw badRequest('questions must be an array', 'INVALID_VALUE');
  return list.map((q, i) => {
    const type = oneOf(q.type, ['MCQ', 'TrueFalse', 'ShortAnswer'], `questions[${i}].type`);
    const questionText = text(q.questionText, `questions[${i}].questionText`, { max: 2000 });
    const points = toNumber(q.points ?? 1, `questions[${i}].points`, { min: 0, max: 100 });
    let options = [];
    let correctAnswer = null;
    if (type === 'MCQ') {
      options = Array.isArray(q.options) ? q.options.map((o) => text(o, 'option', { max: 500 })) : [];
      if (options.length < 2) throw badRequest(`questions[${i}]: MCQ needs at least 2 options`, 'INVALID_QUESTION');
      correctAnswer = text(q.correctAnswer, `questions[${i}].correctAnswer`, { max: 500 });
      if (!options.includes(correctAnswer)) throw badRequest(`questions[${i}]: correctAnswer must be one of the options`, 'INVALID_QUESTION');
    } else if (type === 'TrueFalse') {
      options = ['True', 'False'];
      correctAnswer = oneOf(q.correctAnswer, ['True', 'False'], `questions[${i}].correctAnswer`);
    } else {
      correctAnswer = null; // graded manually
    }
    return { questionText, type, options, correctAnswer, points };
  });
}

// Student-facing view: never includes correctAnswer
function studentQuestions(exam) {
  return exam.questions.map((q) => ({ id: String(q._id), questionText: q.questionText, type: q.type, options: q.options, points: q.points }));
}

// POST /api/exams  (company admin)
const createExam = asyncHandler(async (req, res) => {
  requireFields(req.body, ['opportunityId', 'title', 'durationMinutes']);
  const opp = await findScoped(Opportunity.findOne({ _id: objectId(req.body.opportunityId, 'opportunityId'), ...companyScope(req.actor) }), 'Opportunity not found');
  let questions = req.body.questions ? parseQuestions(req.body.questions) : [];
  if (Array.isArray(req.body.bankQuestionIds) && req.body.bankQuestionIds.length) {
    const ids = [...new Set(req.body.bankQuestionIds.map((x) => String(objectId(x, 'bankQuestionIds'))))];
    const bank = await QuestionBank.find({ _id: { $in: ids }, company_id: opp.company_id }).lean();
    if (bank.length !== ids.length) throw badRequest('Some bank questions were not found', 'INVALID_VALUE');
    questions = questions.concat(bank.map((b) => ({ questionText: b.questionText, type: b.type, options: b.options, correctAnswer: b.correctAnswer, points: b.points })));
  }
  const exam = await Exam.create({
    company_id: opp.company_id,
    opportunity: opp._id,
    title: text(req.body.title, 'title', { max: 160 }),
    durationMinutes: toNumber(req.body.durationMinutes, 'durationMinutes', { min: 1, max: 480, int: true }),
    questions,
    status: 'Draft',
  });
  await audit({ actor: req.actor, action: 'EXAM_CREATED', entity: 'Exam', entityId: exam._id });
  res.status(201).json({ id: String(exam._id), status: exam.status, questions: exam.questions.length });
});

// PATCH /api/exams/:id  (Draft only; replaces the question set)
const updateExam = asyncHandler(async (req, res) => {
  const exam = await findScoped(Exam.findOne({ _id: objectId(req.params.id), ...companyScope(req.actor) }), 'Exam not found');
  if (exam.status !== 'Draft') throw conflict('Published exams cannot be edited', 'EXAM_PUBLISHED');
  if (req.body.title !== undefined) exam.title = text(req.body.title, 'title', { max: 160 });
  if (req.body.durationMinutes !== undefined) exam.durationMinutes = toNumber(req.body.durationMinutes, 'durationMinutes', { min: 1, max: 480, int: true });
  if (req.body.questions !== undefined) exam.questions = parseQuestions(req.body.questions);
  await exam.save();
  res.json({ id: String(exam._id), status: exam.status, questions: exam.questions.length });
});

// POST /api/exams/:id/publish  (at least 5 questions; M08)
const publishExam = asyncHandler(async (req, res) => {
  const exam = await findScoped(Exam.findOne({ _id: objectId(req.params.id), ...companyScope(req.actor) }), 'Exam not found');
  if (exam.questions.length < MIN_QUESTIONS_TO_PUBLISH) {
    throw badRequest(`An exam needs at least ${MIN_QUESTIONS_TO_PUBLISH} questions to be published`, 'MIN_QUESTIONS', { count: exam.questions.length });
  }
  exam.status = 'Published';
  await exam.save();
  await audit({ actor: req.actor, action: 'EXAM_PUBLISHED', entity: 'Exam', entityId: exam._id });
  res.json({ id: String(exam._id), status: exam.status });
});

// Eligibility: the student must hold a live application to the exam's opportunity
async function assertEligible(studentId, opportunityId) {
  const app = await Application.exists({ student: studentId, opportunity: opportunityId, status: { $in: ELIGIBLE_STATUSES } });
  if (!app) throw forbidden('You do not have an active application for this exam', 'NOT_ELIGIBLE');
}

// Finalizes an attempt: ShortAnswer questions go to manual review; objective ones are scored now.
async function finalize(sub, exam, answers, autoSubmitted) {
  const byQuestion = new Map(answers.map((a) => [String(a.questionId), a.studentAnswer]));
  let autoScore = 0;
  let hasShort = false;
  for (const q of exam.questions) {
    if (q.type === 'ShortAnswer') {
      hasShort = true;
      continue;
    }
    if (byQuestion.get(String(q._id)) === q.correctAnswer) autoScore += q.points;
  }
  sub.autoScore = autoScore;
  sub.score = autoScore;
  sub.submittedAt = new Date();
  sub.status = autoSubmitted ? 'AutoSubmitted' : 'Submitted';
  if (hasShort) sub.status = 'PendingReview';
  else sub.status = 'Graded';
  await sub.save();
  return sub;
}

// GET /api/exams/:id  (student: open the exam, starts the server-side timer)
const getExamForStudent = asyncHandler(async (req, res) => {
  const exam = await findScoped(Exam.findOne({ _id: objectId(req.params.id), status: 'Published' }).select('-questions.correctAnswer'), 'Exam not found');
  await assertEligible(req.actor.studentId, exam.opportunity);

  let sub = await ExamSubmission.findOne({ exam: exam._id, student: req.actor.studentId });
  const now = new Date();
  if (!sub) {
    sub = await ExamSubmission.create({
      exam: exam._id,
      student: req.actor.studentId,
      startedAt: now,
      deadline: new Date(now.getTime() + exam.durationMinutes * 60_000 + LATENCY_GRACE_MS),
      status: 'InProgress',
    });
  } else if (sub.status === 'InProgress' && sub.deadline <= now) {
    const full = await Exam.findById(exam._id);
    await finalize(sub, full, sub.answers, true);
    throw conflict('Time is over. Your answers were submitted automatically.', 'TIME_EXPIRED');
  } else if (sub.status !== 'InProgress') {
    throw conflict('You have already submitted this exam', 'ALREADY_SUBMITTED');
  }

  res.json({
    examId: String(exam._id),
    title: exam.title,
    durationMinutes: exam.durationMinutes,
    startedAt: sub.startedAt,
    deadline: sub.deadline,
    serverNow: now,
    questions: studentQuestions(exam),
    savedAnswers: sub.answers.map((a) => ({ questionId: String(a.questionId), studentAnswer: a.studentAnswer })),
  });
});

// PUT /api/exams/:id/answers  (autosave; rejected after the server deadline)
const autosaveAnswers = asyncHandler(async (req, res) => {
  const exam = await findScoped(Exam.findOne({ _id: objectId(req.params.id), status: 'Published' }).select('_id questions._id'), 'Exam not found');
  const sub = await findScoped(ExamSubmission.findOne({ exam: exam._id, student: req.actor.studentId }), 'Attempt not found');
  if (sub.status !== 'InProgress') throw conflict('This attempt is closed', 'ALREADY_SUBMITTED');
  if (sub.deadline <= new Date()) throw conflict('Time is over', 'TIME_EXPIRED');
  mergeAnswers(sub, req.body.answers, exam);
  await sub.save();
  res.json({ saved: sub.answers.length, deadline: sub.deadline });
});

function mergeAnswers(sub, answers, exam) {
  if (!Array.isArray(answers)) throw badRequest('answers must be an array', 'INVALID_VALUE');
  const valid = new Set(exam.questions.map((q) => String(q._id)));
  for (const a of answers) {
    if (!valid.has(String(a.questionId))) continue;
    const existing = sub.answers.find((x) => String(x.questionId) === String(a.questionId));
    const value = a.studentAnswer === undefined || a.studentAnswer === null ? '' : String(a.studentAnswer).slice(0, 4000);
    if (existing) {
      existing.studentAnswer = value;
      existing.savedAt = new Date();
    } else {
      sub.answers.push({ questionId: a.questionId, studentAnswer: value, savedAt: new Date() });
    }
  }
}

// POST /api/exams/:id/submit
// Atomic: only one request can move the attempt out of InProgress. Late submissions use the last saved answers only.
const submitExam = asyncHandler(async (req, res) => {
  const exam = await Exam.findOne({ _id: objectId(req.params.id), status: 'Published' });
  if (!exam) throw require('../utils/errors').notFound('Exam not found');
  const sub = await findScoped(ExamSubmission.findOne({ exam: exam._id, student: req.actor.studentId }), 'Attempt not found');
  if (sub.status !== 'InProgress') throw conflict('This attempt is already submitted', 'ALREADY_SUBMITTED');

  const late = sub.deadline <= new Date();
  if (!late) mergeAnswers(sub, req.body.answers || [], exam);

  const claimed = await ExamSubmission.findOneAndUpdate(
    { _id: sub._id, status: 'InProgress' },
    { $set: { answers: sub.answers } },
    { new: true }
  );
  if (!claimed) throw conflict('This attempt is already submitted', 'ALREADY_SUBMITTED');

  const done = await finalize(claimed, exam, claimed.answers, late);
  res.json({
    status: done.status,
    autoSubmitted: late,
    score: done.status === 'Graded' ? done.score : null,
    message: done.status === 'PendingReview' ? 'Submitted. Short answers are under review.' : 'Submitted.',
  });
});

// GET /api/exams/:id/result  (student)
const myExamResult = asyncHandler(async (req, res) => {
  const sub = await findScoped(ExamSubmission.findOne({ exam: objectId(req.params.id), student: req.actor.studentId }), 'Attempt not found');
  res.json({ status: sub.status, score: sub.status === 'Graded' ? sub.score : null });
});

// GET /api/exams/:id/submissions  (company)
const examSubmissions = asyncHandler(async (req, res) => {
  const exam = await findScoped(Exam.findOne({ _id: objectId(req.params.id), ...companyScope(req.actor) }).select('_id'), 'Exam not found');
  const subs = await ExamSubmission.find({ exam: exam._id }).sort({ submittedAt: -1 });
  res.json({ items: subs.map((s) => ({ id: String(s._id), student: String(s.student), status: s.status, autoScore: s.autoScore, score: s.score, submittedAt: s.submittedAt })) });
});

// PATCH /api/exams/submissions/:id/grade  { scores: [{ questionId, score }] }  (ShortAnswer review)
const gradeShortAnswers = asyncHandler(async (req, res) => {
  const sub = await ExamSubmission.findById(objectId(req.params.id));
  if (!sub) throw require('../utils/errors').notFound('Attempt not found');
  const exam = await findScoped(Exam.findOne({ _id: sub.exam, ...companyScope(req.actor) }), 'Attempt not found');
  if (sub.status !== 'PendingReview') throw conflict('This attempt is not waiting for review', 'NOT_PENDING_REVIEW');
  if (!Array.isArray(req.body.scores)) throw badRequest('scores must be an array', 'INVALID_VALUE');

  for (const entry of req.body.scores) {
    const q = exam.questions.find((x) => String(x._id) === String(entry.questionId));
    if (!q || q.type !== 'ShortAnswer') throw badRequest('Score refers to a question that is not a short answer', 'INVALID_QUESTION');
    const score = toNumber(entry.score, 'score', { min: 0, max: q.points });
    sub.manualScores = sub.manualScores.filter((m) => String(m.questionId) !== String(q._id));
    sub.manualScores.push({ questionId: q._id, score, gradedBy: req.actor.id });
  }
  const shortIds = exam.questions.filter((q) => q.type === 'ShortAnswer').map((q) => String(q._id));
  const graded = shortIds.every((id) => sub.manualScores.some((m) => String(m.questionId) === id));
  sub.score = sub.autoScore + sub.manualScores.reduce((a, m) => a + m.score, 0);
  if (graded) sub.status = 'Graded';
  await sub.save();
  await audit({ actor: req.actor, action: 'EXAM_GRADED', entity: 'ExamSubmission', entityId: sub._id, after: { status: sub.status, score: sub.score } });
  res.json({ id: String(sub._id), status: sub.status, score: sub.status === 'Graded' ? sub.score : null });
});

// POST /api/question-bank  { subject?, questionText, type, options?, correctAnswer?, points? }
const createBankQuestion = asyncHandler(async (req, res) => {
  requireFields(req.body, ['questionText', 'type']);
  const [q] = parseQuestions([req.body]);
  const item = await QuestionBank.create({
    company_id: req.actor.companyId,
    subject: text(req.body.subject || '', 'subject', { max: 120, optional: true }),
    questionText: q.questionText,
    type: q.type,
    options: q.options,
    correctAnswer: q.correctAnswer,
    points: q.points,
    createdBy: req.actor.id,
  });
  await audit({ actor: req.actor, action: 'QUESTION_BANK_ADDED', entity: 'QuestionBank', entityId: item._id });
  res.status(201).json({ id: String(item._id), type: item.type, subject: item.subject });
});

// GET /api/question-bank?subject=  (answers are included for company staff only)
const listBankQuestions = asyncHandler(async (req, res) => {
  const filter = { ...companyScope(req.actor) };
  if (req.query.subject) filter.subject = text(req.query.subject, 'subject', { max: 120 });
  const items = await QuestionBank.find(filter).sort({ createdAt: -1 }).limit(200).lean();
  res.json({ items: items.map((b) => ({ id: String(b._id), subject: b.subject, questionText: b.questionText, type: b.type, options: b.options, correctAnswer: b.correctAnswer, points: b.points })) });
});

module.exports = {
  createBankQuestion,
  listBankQuestions,
  createExam, updateExam, publishExam, getExamForStudent, autosaveAnswers, submitExam,
  myExamResult, examSubmissions, gradeShortAnswers, parseQuestions,
};
