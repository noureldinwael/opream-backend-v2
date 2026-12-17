'use strict';

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config');
const { sha256 } = require('../utils/tokens');
const { unauthorized } = require('../utils/errors');

const ALG = { algorithm: 'HS256' };

function signAccess(user) {
  return jwt.sign({ sub: String(user._id), role: user.role, typ: 'access' }, config.jwt.accessSecret, {
    ...ALG,
    expiresIn: config.jwt.accessTtl,
  });
}

function signRefresh(user, { remember = false } = {}) {
  return jwt.sign(
    { sub: String(user._id), typ: 'refresh', rm: remember, jti: crypto.randomUUID() },
    config.jwt.refreshSecret,
    { ...ALG, expiresIn: remember ? config.jwt.refreshTtlRemember : config.jwt.refreshTtlDefault }
  );
}

function verifyRefresh(token) {
  try {
    const claims = jwt.verify(token, config.jwt.refreshSecret, { algorithms: ['HS256'] });
    if (claims.typ !== 'refresh') throw new Error('wrong type');
    return claims;
  } catch (err) {
    throw unauthorized('Invalid or expired refresh token', 'INVALID_REFRESH');
  }
}

// Signed, short-lived, user-bound download links for materials (M14-BR3)
function signDownload({ materialId, userId, ttlSeconds = config.storage.signedUrlTtlSeconds }) {
  const payload = Buffer.from(JSON.stringify({ mid: String(materialId), uid: String(userId), exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString('base64url');
  const sig = crypto.createHmac('sha256', config.downloadSecret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyDownload(token) {
  const [payload, sig] = String(token || '').split('.');
  if (!payload || !sig) throw unauthorized('Invalid download link', 'INVALID_LINK');
  const expected = crypto.createHmac('sha256', config.downloadSecret).update(payload).digest('base64url');
  const ok = sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  if (!ok) throw unauthorized('Invalid download link', 'INVALID_LINK');
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (data.exp < Math.floor(Date.now() / 1000)) throw unauthorized('Download link expired', 'LINK_EXPIRED');
  return data;
}

module.exports = { signAccess, signRefresh, verifyRefresh, signDownload, verifyDownload, sha256 };
