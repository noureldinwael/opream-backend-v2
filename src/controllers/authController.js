'use strict';

const bcrypt = require('bcryptjs');
const config = require('../config');
const User = require('../models/User');
const Company = require('../models/Company');
const asyncHandler = require('../utils/asyncHandler');
const { badRequest, unauthorized, forbidden, AppError } = require('../utils/errors');
const { randomToken, sha256, safeEqual } = require('../utils/tokens');
const { requireFields, text } = require('../utils/validate');
const { signAccess, signRefresh, verifyRefresh } = require('../services/tokenService');
const { sendMail } = require('../services/mailer');
const { audit } = require('../utils/audit');

const BCRYPT_ROUNDS = 12;
// Dummy hash so unknown accounts take the same time as real ones (no account enumeration)
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);


function validatePassword(pw, confirm) {
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 50) {
    throw badRequest(
      'Password must be between 8 and 50 characters',
      'WEAK_PASSWORD'
    );
  }

  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) {
    throw badRequest(
      'Password must contain letters and digits',
      'WEAK_PASSWORD'
    );
  }

  if (pw !== confirm) {
    throw badRequest(
      'Password confirmation does not match',
      'PASSWORD_MISMATCH'
    );
  }
}


function publicUser(user) {
  return { id: String(user._id), name: `${user.firstName} ${user.lastName}`, role: user.role, companyId: user.company_id ? String(user.company_id) : null };
}

async function issueTokens(user, { remember }) {
  const refreshToken = signRefresh(user, { remember });
  await User.updateOne({ _id: user._id }, { $set: { refreshTokenHash: sha256(refreshToken) } });
  return {
    accessToken: signAccess(user),
    refreshToken,
    tokenType: 'Bearer',
    expiresIn: 30 * 60,
    user: publicUser(user),
  };
}

// POST /api/auth/login
const login = asyncHandler(async (req, res) => {
  requireFields(req.body, ['account', 'password']);
  const account = String(req.body.account).trim().toLowerCase();
  const user = await User.findOne({ account }).select('+password +loginAttempts +lockUntil');

  if (!user) {
    await bcrypt.compare(String(req.body.password), DUMMY_HASH);
    throw unauthorized('Invalid account or password', 'INVALID_CREDENTIALS');
  }

  if (user.lockUntil && user.lockUntil > new Date()) {
    throw new AppError(423, 'Account is temporarily locked. Try again later.', 'ACCOUNT_LOCKED', {
      retryAfterSeconds: Math.ceil((user.lockUntil - Date.now()) / 1000),
    });
  }

  const ok = user.password && (await bcrypt.compare(String(req.body.password), user.password));
  if (!ok) {
    user.loginAttempts = (user.loginAttempts || 0) + 1;
    if (user.loginAttempts >= config.auth.maxFailedLogins) {
      user.lockUntil = new Date(Date.now() + config.auth.lockMinutes * 60_000);
      user.loginAttempts = 0;
    }
    await user.save();
    throw unauthorized('Invalid account or password', 'INVALID_CREDENTIALS');
  }

  // Correct password: now it is safe to reveal state-specific messages
  if (user.status === 'Pending') throw forbidden('Account is not activated yet. Check your email for the activation link.', 'PENDING_ACTIVATION');
  if (user.status === 'Suspended') throw forbidden('Account is suspended. Contact the College.', 'ACCOUNT_SUSPENDED');

  if (user.company_id) {
    const company = await Company.findById(user.company_id).select('contract.status');
    if (!company || !company.contract || company.contract.status !== 'Active') {
      throw forbidden('The company contract is not active', 'CONTRACT_INACTIVE');
    }
  }

  user.loginAttempts = 0;
  user.lockUntil = null;
  await user.save();

  const remember = req.body.rememberMe === true;
  const tokens = await issueTokens(user, { remember });
  await audit({ actor: { id: user._id, role: user.role, ip: req.ip, companyId: user.company_id }, action: 'LOGIN', entity: 'User', entityId: user._id });
  res.json(tokens);
});

// POST /api/auth/refresh  (rotating refresh tokens; reuse of an old token is rejected)
const refresh = asyncHandler(async (req, res) => {
  requireFields(req.body, ['refreshToken']);
  const claims = verifyRefresh(req.body.refreshToken);
  const user = await User.findById(claims.sub).select('+refreshTokenHash status role firstName lastName company_id');
  if (!user || user.status !== 'Active' || !user.refreshTokenHash || !safeEqual(user.refreshTokenHash, sha256(req.body.refreshToken))) {
    throw unauthorized('Session is no longer valid', 'INVALID_REFRESH');
  }
  res.json(await issueTokens(user, { remember: claims.rm === true }));
});

// POST /api/auth/logout

// POST /api/auth/logout
const logout = asyncHandler(async (req, res) => {
  requireFields(req.body, ['refreshToken']);

  let claims;

  try {
    claims = verifyRefresh(req.body.refreshToken);
  } catch (err) {
    return res.status(204).end();
  }

  // Revoke only if this is the currently stored refresh token
  await User.updateOne(
    {
      _id: claims.sub,
      refreshTokenHash: sha256(req.body.refreshToken),
    },
    {
      $set: { refreshTokenHash: null },
    }
  );

  return res.status(204).end();
});


// POST /api/auth/forgot-password  (always 202: never reveals whether the account exists)
const forgotPassword = asyncHandler(async (req, res) => {
  const account = String(req.body.account || req.body.email || '').trim().toLowerCase();
  if (account) {
    const user = await User.findOne({ account, status: 'Active' }).select('_id account firstName');
    if (user) {
      const token = randomToken();
      await User.updateOne(
        { _id: user._id },
        { $set: { passwordResetTokenHash: sha256(token), passwordResetExpires: new Date(Date.now() + config.auth.resetTtlMinutes * 60_000) } }
      );
      const link = `${config.appUrl}/reset-password?token=${token}`;
      sendMail({
        to: user.account,
        subject: 'Reset your password',
        text: `Hello ${user.firstName}, use this link within ${config.auth.resetTtlMinutes} minutes:\n${link}\nIf you did not ask for this, ignore this email.`,
      }).catch(() => {});
    }
  }
  res.status(202).json({ message: 'If the account exists, a reset link has been sent.' });
});

// POST /api/auth/reset-password  (single use, invalidates existing sessions)
const resetPassword = asyncHandler(async (req, res) => {
  requireFields(req.body, ['token', 'password', 'confirmPassword']);
  validatePassword(req.body.password, req.body.confirmPassword);
  const user = await User.findOne({
    passwordResetTokenHash: sha256(req.body.token),
    passwordResetExpires: { $gt: new Date() },
  }).select('+passwordResetTokenHash');
  if (!user) throw badRequest('Reset link is invalid or has expired', 'INVALID_RESET_TOKEN');

  user.password = await bcrypt.hash(req.body.password, BCRYPT_ROUNDS);
  user.passwordResetTokenHash = null;
  user.passwordResetExpires = null;
  user.refreshTokenHash = null;
  user.loginAttempts = 0;
  user.lockUntil = null;
  user.passwordChangedAt = new Date();
  await user.save();
  await audit({ actor: { id: user._id, role: user.role }, action: 'PASSWORD_RESET', entity: 'User', entityId: user._id });
  res.json({ message: 'Password updated. Please sign in.' });
});

// POST /api/auth/activate  (first password for invited users: students, mentors, company admins)
const activate = asyncHandler(async (req, res) => {
  requireFields(req.body, ['token', 'password', 'confirmPassword']);
  validatePassword(req.body.password, req.body.confirmPassword);
  const user = await User.findOne({
    activationTokenHash: sha256(req.body.token),
    activationExpires: { $gt: new Date() },
    status: 'Pending',
  }).select('+activationTokenHash');
  if (!user) throw badRequest('Activation link is invalid or has expired', 'INVALID_ACTIVATION_TOKEN');

  user.password = await bcrypt.hash(req.body.password, BCRYPT_ROUNDS);
  user.status = 'Active';
  user.activationTokenHash = null;
  user.activationExpires = null;
  await user.save();
  await audit({ actor: { id: user._id, role: user.role }, action: 'ACCOUNT_ACTIVATED', entity: 'User', entityId: user._id });
  res.json({ message: 'Account activated. You can sign in now.' });
});

// Creates an invited user and emails the activation link (72h, single use)
async function createInvitedUser({ firstName, lastName, account, role, companyId = null }) {
  const token = randomToken();
  const user = await User.create({
    firstName,
    lastName,
    account: account.toLowerCase(),
    role,
    company_id: companyId,
    status: 'Pending',
    activationTokenHash: sha256(token),
    activationExpires: new Date(Date.now() + config.auth.activationTtlHours * 3600_000),
  });
  const link = `${config.appUrl}/activate?token=${token}`;
  await sendMail({
    to: user.account,
    subject: 'Activate your Opream account',
    text: `Hello ${firstName}, activate your account within ${config.auth.activationTtlHours} hours:\n${link}`,
  });
  return user;
}

// GET /api/auth/me
const me = asyncHandler(async (req, res) => {
  const user = await User.findById(req.actor.id).select('firstName lastName account role company_id');
  res.json({ ...publicUser(user), account: user.account, student: req.actor.studentId, mentor: req.actor.mentorId });
});

module.exports = { login, refresh, logout, forgotPassword, resetPassword, activate, me, createInvitedUser, validatePassword, text, BCRYPT_ROUNDS };
