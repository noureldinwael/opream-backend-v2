'use strict';

const fs = require('fs');
const path = require('path');
const config = require('../config');
const AuditLog = require('../models/AuditLog');
const logger = require('../utils/logger');

// Entries older than the retention window are reported, never purged: SW-BR8 forbids deleting audit entries.
async function auditRetentionReport(now = new Date()) {
  const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - config.audit.retentionMonths, 1));
  const overdue = await AuditLog.countDocuments({ createdAt: { $lt: cutoff } });
  if (overdue > 0) {
    logger.warn('audit_retention_exceeded', { retentionMonths: config.audit.retentionMonths, overdue, note: 'Entries are kept; retention policy needs a College decision.' });
  }
  return { retentionMonths: config.audit.retentionMonths, overdue };
}

// Monthly off-database copy of the audit log, one NDJSON file per month. Entries are copied, never deleted:
// the audit model blocks update and delete at the schema level. Existing files are skipped (idempotent).
async function archivePreviousMonth(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const label = start.toISOString().slice(0, 7);
  const dir = path.join(path.resolve(config.storage.dir), 'audit-archive');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `audit-${label}.ndjson`);
  if (fs.existsSync(file)) return { label, skipped: true };

  const tmp = `${file}.tmp`;
  const out = fs.createWriteStream(tmp, { mode: 0o600 });
  let rows = 0;
  for await (const doc of AuditLog.find({ createdAt: { $gte: start, $lt: end } }).sort({ createdAt: 1 }).lean().cursor()) {
    out.write(`${JSON.stringify(doc)}\n`);
    rows += 1;
  }
  await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
  fs.renameSync(tmp, file);
  logger.info('audit_archived', { label, rows });
  return { label, rows };
}

module.exports = { archivePreviousMonth, auditRetentionReport };
