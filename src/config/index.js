'use strict';

require('dotenv').config();
const crypto = require('crypto');

const env = process.env.NODE_ENV || 'development';
const isProd = env === 'production';

// Secrets: required in production, generated per-process (with a warning) in development.
function secret(name, { devDefault } = {}) {
  if (process.env[name]) return process.env[name];
  if (isProd) throw new Error(`Missing required environment variable: ${name}`);
  if (devDefault) return devDefault;
  // eslint-disable-next-line no-console
  console.warn(`[config] ${name} not set; using a random per-process value (dev only)`);
  return crypto.randomBytes(32).toString('hex');
}

const config = {
  env,
  isProd,
  port: Number(process.env.PORT) || 5000,
  mongoUri: process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/opream',
  corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()),
  appUrl: process.env.APP_URL || 'http://localhost:3000',
  publicBaseUrl: process.env.PUBLIC_BASE_URL || process.env.APP_URL || 'http://localhost:5000',
  trustProxy: process.env.TRUST_PROXY === 'true',
  rateLimit: {
    authMax: Number(process.env.AUTH_RATE_LIMIT) || 20, // login-type requests per 15 minutes per IP
    apiMax: Number(process.env.API_RATE_LIMIT) || 300, // all API requests per minute per IP
    store: process.env.RATE_LIMIT_STORE === 'mongo' ? 'mongo' : 'memory', // 'mongo' shares counters across instances
  },

  jobLock: {
    ttlMs: Number(process.env.JOB_LOCK_TTL_MS) || 10 * 60_000, // a crashed instance releases its job lock after this
  },

  audit: {
    retentionMonths: Number(process.env.AUDIT_RETENTION_MONTHS) || 84, // reporting threshold only: entries are never purged (SW-BR8)
  },

  websocket: {
    authTimeoutMs: 5000,
    maxSocketsPerUser: 5,
  },
  downloadTtlSeconds: 600,

  jwt: {
    accessSecret: secret('JWT_SECRET'),
    refreshSecret: secret('JWT_REFRESH_SECRET'),
    accessTtl: '30m',
    refreshTtlDefault: '12h',
    refreshTtlRemember: '30d',
  },

  // Separate keys per purpose (never reuse JWT_SECRET for QR or download links).
  qrSecret: secret('QR_SECRET'),
  downloadSecret: secret('DOWNLOAD_SECRET'),

  auth: {
    maxFailedLogins: 5,
    lockMinutes: 15,
    activationTtlHours: 72,
    resetTtlMinutes: 10,
  },

  attendance: {
    qrRotationSeconds: 30,
    checkInGraceMinutes: 15,   // after this, check-in is marked Late
    checkInOpenBeforeMinutes: 10,
    maxAccuracyMeters: 50,     // GPS fix worse than this is rejected
  },

  storage: {
    dir: process.env.STORAGE_DIR || 'storage',
    maxUploadBytes: 25 * 1024 * 1024,
    signedUrlTtlSeconds: 600,
    scanMode: process.env.SCAN_MODE || 'none', // 'none' (dev only) | 'external'
  },

  mail: {
    smtpUrl: process.env.SMTP_URL || null,      // used only if nodemailer is installed
    from: process.env.MAIL_FROM || 'Opream <no-reply@example.com>',
  },

  seed: {
    adminEmail: process.env.ADMIN_EMAIL || null,
    adminPassword: process.env.ADMIN_PASSWORD || null,
  },

  admissions: {
    offerTtlDays: 7,        // accepted-by-college offers expire if the student does not answer
    autoPromote: true,      // promote the first waitlisted student when a seat is released (M10)
  },

  scoring: {
    // Weights for the final result (sum to 100)
    weights: { tasks: 50, project: 30, behaviour: 20 },
    passScore: 60,
    minCriterionScoreForComment: 3,
  },
};

module.exports = config;
