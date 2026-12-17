'use strict';

const config = require('../config');

// Security headers normally provided by helmet (not installed in this environment).
function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  res.removeHeader('X-Powered-By');
  if (config.isProd) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

// Attach a request id for log correlation
function requestId(req, res, next) {
  req.id = (req.headers['x-request-id'] && String(req.headers['x-request-id']).slice(0, 64)) || require('crypto').randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
}

module.exports = { securityHeaders, requestId };
