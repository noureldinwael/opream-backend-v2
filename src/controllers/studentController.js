'use strict';

const mongoose = require('mongoose');
const Student = require('../models/Student');
const config = require('../config');
const logger = require('../utils/logger');
const User = require('../models/User');
const asyncHandler = require('../utils/asyncHandler');
const { badRequest, conflict, notFound } = require('../utils/errors');
const { requireFields, text, paging, objectId } = require('../utils/validate');
const { audit } = require('../utils/audit');
const { escapeRegex, findScoped } = require('../utils/db');
const { createInvitedUser } = require('./authController');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_IMPORT_ROWS = 5000;

// Shape returned to College staff. Sensitive identifiers are included here; company-facing
// endpoints use placementController.studentView instead.
const adminView = (s) => ({
  id: String(s._id),
  universityId: s.universityId,
  nationalId: s.nationalId,
  academicEmail: s.academicEmail,
  firstName: s.firstName,
  lastName: s.lastName,
  department: s.department,
  track: s.track,
  mobile: s.mobile,
  personalEmail: s.personalEmail,
  isEligible: s.isEligible,
  eligibilityReason: s.eligibilityReason,
  isArchived: s.isArchived,
  isAtRisk: s.isAtRisk,
  atRiskReason: s.atRiskReason,
  hasLogin: Boolean(s.user),
});

function cleanRow(row) {
  return {
    universityId: text(row.universityId, 'universityId', { max: 32 }),
    nationalId: text(row.nationalId, 'nationalId', { max: 20 }),
    academicEmail: text(row.academicEmail, 'academicEmail', { max: 254 }).toLowerCase(),
    firstName: text(row.firstName, 'firstName', { max: 60 }),
    lastName: text(row.lastName, 'lastName', { max: 60 }),
    department: text(row.department, 'department', { max: 120, optional: true }) || '',
    track: text(row.track, 'track', { max: 120, optional: true }) || '',
mobile: text(row.mobile, 'mobile', { max: 11 }),
    personalEmail: text(row.personalEmail, 'personalEmail', { max: 254, optional: true }) || '',
  };
}

function validateRow(row) {
  const errors = [];
  try {
    const clean = cleanRow(row);
    if (!EMAIL.test(clean.academicEmail)) errors.push('academicEmail is not a valid email');
if (!/^\d{14}$/.test(clean.nationalId)) {
  errors.push('National ID must be exactly 14 digits');
}

if (!/^01\d{9}$/.test(clean.mobile)) {
  errors.push('Mobile number must be 11 digits and start with 01');
}    if (clean.personalEmail && !EMAIL.test(clean.personalEmail)) errors.push('personalEmail is not a valid email');
    return { clean, errors };
  } catch (err) {
    return { clean: null, errors: [err.message] };
  }
}

// GET /api/students
const listStudents = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const filter = { isArchived: req.query.archived === 'true' };
  if (req.query.department) filter.department = req.query.department;
  if (req.query.eligible !== undefined) filter.isEligible = req.query.eligible === 'true';
  if (req.query.atRisk !== undefined) filter.isAtRisk = req.query.atRisk === 'true';
  if (req.query.q) {
    const rx = new RegExp(escapeRegex(String(req.query.q).slice(0, 80)), 'i');
    filter.$or = [{ firstName: rx }, { lastName: rx }, { universityId: rx }, { academicEmail: rx }];
  }
  const [items, total] = await Promise.all([
    Student.find(filter).sort({ lastName: 1 }).skip(skip).limit(limit),
    Student.countDocuments(filter),
  ]);
  res.json({ page, limit, total, items: items.map(adminView) });
});

// POST /api/students
const createStudent = asyncHandler(async (req, res) => {
  const { clean, errors } = validateRow(req.body);
  if (errors.length) throw badRequest('Invalid student data', 'VALIDATION_ERROR', { errors });
  if (await Student.exists({ $or: [{ universityId: clean.universityId }, { nationalId: clean.nationalId }, { academicEmail: clean.academicEmail }] })) {
    throw conflict('University ID, national ID or academic email already exists', 'DUPLICATE');
  }
  const student = await Student.create(clean);
  if (req.body.createLogin === true) {
    const user = await createInvitedUser({ ...clean, account: clean.academicEmail, role: 'student' });
    student.user = user._id;
    await student.save();
  }
  await audit({ actor: req.actor, action: 'STUDENT_CREATED', entity: 'Student', entityId: student._id, after: { universityId: clean.universityId } });
  res.status(201).json(adminView(student));
});

// POST /api/students/import  { rows: [...], dryRun: true|false, createLogins: bool }
// Row-level validation: valid rows import, invalid rows are reported with their row number (M02-BR6)
// Inserts all rows in one transaction: either every valid row is saved or none is.
// Needs a MongoDB replica set. On a standalone server it falls back to a non-transactional insert,
// which production refuses, so a partial import cannot happen silently there.
async function insertStudentsAtomically(docs) {
  const session = await mongoose.startSession();
  try {
    let out = [];
    await session.withTransaction(async () => {
      out = await Student.insertMany(docs, { session, ordered: true });
    });
    return out;
  } catch (err) {
    if (err.code === 11000) throw conflict('Some students were created concurrently. Re-run the import.', 'DUPLICATE_STUDENT');
    const noTransactions = err.code === 20 || /replica set|Transaction numbers/i.test(err.message);
    if (!noTransactions) throw err;
    if (config.isProd) throw new Error('Atomic student import needs a MongoDB replica set in production');
    logger.warn('import_non_transactional', { reason: err.message });
    return Student.insertMany(docs, { ordered: false });
  } finally {
    await session.endSession();
  }
}

const importStudents = asyncHandler(async (req, res) => {
  const rows = req.body.rows;
  if (!Array.isArray(rows) || rows.length === 0) throw badRequest('rows must be a non-empty array', 'INVALID_VALUE');
  if (rows.length > MAX_IMPORT_ROWS) throw badRequest(`Import is limited to ${MAX_IMPORT_ROWS} rows`, 'TOO_MANY_ROWS');
  const dryRun = req.body.dryRun !== false; // default: preview only

  const errors = [];
  const valid = [];
  const seen = { universityId: new Set(), nationalId: new Set(), academicEmail: new Set() };

  rows.forEach((raw, idx) => {
    const rowNo = idx + 1;
    const { clean, errors: rowErrors } = validateRow(raw || {});
    const dupes = [];
    if (clean) {
      for (const key of Object.keys(seen)) {
        if (seen[key].has(clean[key])) dupes.push(`${key} duplicated in file`);
        else seen[key].add(clean[key]);
      }
    }
    const all = [...rowErrors, ...dupes];
    if (all.length) errors.push({ row: rowNo, errors: all });
    else valid.push({ rowNo, clean });
  });

  // Duplicates against existing records
  if (valid.length) {
    const existing = await Student.find({
      $or: [
        { universityId: { $in: valid.map((v) => v.clean.universityId) } },
        { nationalId: { $in: valid.map((v) => v.clean.nationalId) } },
        { academicEmail: { $in: valid.map((v) => v.clean.academicEmail) } },
      ],
    }).select('universityId nationalId academicEmail');
    const taken = new Set(existing.flatMap((e) => [e.universityId, e.nationalId, e.academicEmail]));
    for (let i = valid.length - 1; i >= 0; i -= 1) {
      const c = valid[i].clean;
      const hit = [c.universityId, c.nationalId, c.academicEmail].some((v) => taken.has(v));
      if (hit) {
        errors.push({ row: valid[i].rowNo, errors: ['already exists in the system'] });
        valid.splice(i, 1);
      }
    }
    errors.sort((a, b) => a.row - b.row);
  }

  if (dryRun) {
    return res.json({ dryRun: true, total: rows.length, valid: valid.length, invalid: errors.length, errors });
  }

  const docs = valid.map((v) => v.clean);
  const created = docs.length ? await insertStudentsAtomically(docs) : [];
  if (req.body.createLogins === true) {
    for (const s of created) {
      const user = await createInvitedUser({ ...s.toObject(), account: s.academicEmail, role: 'student' });
      await Student.updateOne({ _id: s._id }, { $set: { user: user._id } });
    }
  }
  await audit({ actor: req.actor, action: 'STUDENTS_IMPORTED', entity: 'Student', after: { imported: created.length, rejected: errors.length } });
  return res.status(201).json({ dryRun: false, total: rows.length, imported: created.length, invalid: errors.length, errors });
});

// GET /api/students/:id
const getStudent = asyncHandler(async (req, res) => {
  const s = await findScoped(Student.findById(objectId(req.params.id)), 'Student not found');
  res.json(adminView(s));
});

// PATCH /api/students/:id  (identifiers are immutable after creation)
const updateStudent = asyncHandler(async (req, res) => {
  const s = await findScoped(Student.findById(objectId(req.params.id)), 'Student not found');
  const allowed = ['firstName', 'lastName', 'department', 'track', 'mobile', 'personalEmail'];
  const before = {};
  for (const key of allowed) {
  if (req.body[key] !== undefined) {
    before[key] = s[key];

    if (key === 'mobile') {
      const mobile = text(req.body.mobile, 'mobile', { max: 11 });

      if (!/^01\d{9}$/.test(mobile)) {
        throw badRequest(
          'Mobile number must be 11 digits and start with 01',
          'VALIDATION_ERROR'
        );
      }

      s.mobile = mobile;
    } else {
      s[key] = text(req.body[key], key, { max: 254, optional: true }) || '';
    }
  }
}
  await s.save();
  await audit({ actor: req.actor, action: 'STUDENT_UPDATED', entity: 'Student', entityId: s._id, before, after: req.body });
  res.json(adminView(s));
});

// POST /api/students/:id/eligibility  { eligible, reason }  (M02-BR4)
const setEligibility = asyncHandler(async (req, res) => {
  const s = await findScoped(Student.findById(objectId(req.params.id)), 'Student not found');
  if (typeof req.body.eligible !== 'boolean') throw badRequest('eligible must be true or false', 'INVALID_VALUE');
  const reason = req.body.eligible ? '' : text(req.body.reason, 'reason', { max: 500 });
  const before = { isEligible: s.isEligible, eligibilityReason: s.eligibilityReason };
  s.isEligible = req.body.eligible;
  s.eligibilityReason = reason;
  await s.save();
  await audit({ actor: req.actor, action: 'STUDENT_ELIGIBILITY_CHANGED', entity: 'Student', entityId: s._id, before, after: { isEligible: s.isEligible, eligibilityReason: reason } });
  res.json(adminView(s));
});

// POST /api/students/:id/archive  { reason }  (records are archived, never hard-deleted: M02-BR8)
const archiveStudent = asyncHandler(async (req, res) => {
  const s = await findScoped(Student.findById(objectId(req.params.id)), 'Student not found');
  const reason = text(req.body.reason, 'reason', { max: 500 });
  if (s.isArchived) throw conflict('Student is already archived', 'ALREADY_ARCHIVED');
  s.isArchived = true;
  s.archivedAt = new Date();
  await s.save();
  if (s.user) await User.updateOne({ _id: s.user }, { $set: { status: 'Suspended', refreshTokenHash: null } });
  await audit({ actor: req.actor, action: 'STUDENT_ARCHIVED', entity: 'Student', entityId: s._id, after: { reason } });
  res.json(adminView(s));
});

module.exports = {
  insertStudentsAtomically,
  listStudents,
  createStudent,
  importStudents,
  getStudent,
  updateStudent,
  setEligibility,
  archiveStudent,
  adminView,
  validateRow,
  notFound,
};
