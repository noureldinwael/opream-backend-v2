'use strict';

const jwt = require('jsonwebtoken');
const config = require('../config');
const User = require('../models/User');
const Company = require('../models/Company');
const Student = require('../models/Student');
const Mentor = require('../models/Mentor');
const asyncHandler = require('../utils/asyncHandler');
const { unauthorized, forbidden } = require('../utils/errors');

// Verifies the access token AND re-checks account state on every request, so a suspended
// user or a suspended/expired company loses access immediately (M01-BR1, M04-BR3).
const protect = asyncHandler(async (req, res, next) => {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) throw unauthorized('Authentication required', 'NO_TOKEN');

  let claims;
  try {
    claims = jwt.verify(header.slice(7), config.jwt.accessSecret, { algorithms: ['HS256'] });
  } catch (err) {
    throw unauthorized('Invalid or expired token', 'INVALID_TOKEN');
  }
  if (claims.typ !== 'access') throw unauthorized('Invalid token type', 'INVALID_TOKEN');

  const user = await User.findById(claims.sub).select('role status company_id passwordChangedAt firstName lastName');
  if (!user || user.status !== 'Active') throw unauthorized('Account is not active', 'INACTIVE_ACCOUNT');
  if (user.passwordChangedAt && claims.iat * 1000 < user.passwordChangedAt.getTime()) {
    throw unauthorized('Session was revoked', 'TOKEN_REVOKED');
  }

  const actor = {
    id: String(user._id),
    name: `${user.firstName} ${user.lastName}`,
    role: user.role,
    companyId: user.company_id ? String(user.company_id) : null,
    studentId: null,
    mentorId: null,
    ip: req.ip,
  };

  if (actor.companyId) {
    const company = await Company.findById(actor.companyId).select('contract.status');
    if (!company || !company.contract || company.contract.status !== 'Active') {
      throw forbidden('The company contract is not active', 'CONTRACT_INACTIVE');
    }
  }

  if (user.role === 'student') {
    const student = await Student.findOne({ user: user._id }).select('isArchived');
    if (!student || student.isArchived) throw forbidden('No active student record is linked to this account', 'NO_STUDENT_RECORD');
    actor.studentId = String(student._id);
  }

  if (user.role === 'mentor') {
    const mentor = await Mentor.findOne({ user: user._id }).select('isActive');
    if (!mentor || !mentor.isActive) throw forbidden('Mentor account is deactivated', 'MENTOR_INACTIVE');
    actor.mentorId = String(mentor._id);
  }

  req.actor = actor;
  next();
});

const authorize = (...roles) => (req, res, next) => {
  if (!req.actor || !roles.includes(req.actor.role)) {
    return next(forbidden('You do not have permission for this action', 'ROLE_FORBIDDEN'));
  }
  return next();
};

// Tenant filter for company-scoped roles. College admins see everything.
const companyScope = (actor) => (actor.role === 'admin' ? {} : { company_id: actor.companyId });

module.exports = { protect, authorize, companyScope };
