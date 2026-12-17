'use strict';

const cron = require('node-cron');
const logger = require('../utils/logger');
const Session = require('../models/Session');
const Attendance = require('../models/Attendance');
const Placement = require('../models/Placement');
const { expirePendingOffers } = require('../services/admissionService');
const { runContractExpiry } = require('../services/contractService');
const { refreshAllActive } = require('../services/atRiskService');
const { completeFinishedPlacements } = require('../controllers/placementController');
const { processQueuedExports } = require('../services/exportService');
const { archivePreviousMonth, auditRetentionReport } = require('../services/auditArchive');

const os = require('os');
const crypto = require('crypto');
const JobLock = require('../models/JobLock');
const config = require('../config');

// Each job runs on one instance at a time: an in-process guard stops overlapping ticks, and a
// database lease (JobLock) stops two instances from running the same job at once.
const running = new Set();
const OWNER = `${os.hostname()}:${process.pid}:${crypto.randomUUID()}`;

async function acquireLease(name, ttlMs) {
  const now = new Date();
  try {
    await JobLock.findOneAndUpdate(
      { name, $or: [{ lockedUntil: { $lte: now } }, { lockedUntil: null }] },
      { $set: { owner: OWNER, lockedUntil: new Date(now.getTime() + ttlMs) } },
      { upsert: true, new: true }
    );
    return true;
  } catch (err) {
    if (err.code === 11000) return false; // lease held by another instance
    throw err;
  }
}

async function releaseLease(name) {
  await JobLock.updateOne({ name, owner: OWNER }, { $set: { lockedUntil: new Date() } });
}

function guarded(name, fn) {
  return async () => {
    if (running.has(name)) return logger.warn(`job ${name} skipped: previous run still active`);
    running.add(name);
    const started = Date.now();
    let leased = false;
    try {
      leased = await acquireLease(name, config.jobLock.ttlMs);
      if (!leased) return logger.info(`job ${name} skipped: running on another instance`);
      const result = await fn();
      logger.info(`job ${name} ok`, { ms: Date.now() - started, result });
    } catch (err) {
      logger.error(`job ${name} failed`, { message: err.message });
    } finally {
      if (leased) await releaseLease(name).catch(() => {});
      running.delete(name);
    }
    return undefined;
  };
}

// Sessions that ended more than 30 minutes ago: students with no record become Absent (M13-BR6).
async function markAbsentForEndedSessions(now = new Date()) {
  const cutoff = new Date(now.getTime() - 30 * 60_000);
  const sessions = await Session.find({ status: { $ne: 'Cancelled' }, endTime: { $lte: cutoff }, absentProcessed: { $ne: true } }).limit(200);
  let created = 0;
  for (const s of sessions) {
    const placements = await Placement.find({ _id: s.placement, status: 'Active' }).select('student placement');
    for (const p of placements) {
      const exists = await Attendance.exists({ session: s._id, student: p.student });
      if (!exists) {
        await Attendance.create({ session: s._id, placement: p._id, student: p.student, status: 'Absent', markedBy: 'System' });
        created += 1;
      }
    }
    s.absentProcessed = true;
    await s.save();
  }
  return created;
}

function start() {
  if (process.env.JOBS_ENABLED === 'false') {
    logger.info('background jobs disabled (JOBS_ENABLED=false)');
    return [];
  }
  const tasks = [
    cron.schedule('*/5 * * * *', guarded('attendance-absent', () => markAbsentForEndedSessions())),
    cron.schedule('*/30 * * * *', guarded('at-risk', () => refreshAllActive())),
    cron.schedule('0 1 * * *', guarded('contract-expiry', () => runContractExpiry())),
    cron.schedule('*/15 * * * *', guarded('offer-expiry', () => expirePendingOffers())),
    cron.schedule('30 1 * * *', guarded('placement-completion', () => completeFinishedPlacements())),
    cron.schedule('* * * * *', guarded('export-jobs', () => processQueuedExports())),
    cron.schedule('0 3 2 * *', guarded('audit-archive', async () => ({ archive: await archivePreviousMonth(), retention: await auditRetentionReport() }))),
  ];
  logger.info('background jobs scheduled', { count: tasks.length });
  return tasks;
}

module.exports = { start, markAbsentForEndedSessions };
