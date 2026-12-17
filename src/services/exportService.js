'use strict';

const fs = require('fs');
const path = require('path');
const config = require('../config');
const logger = require('../utils/logger');
const ExportJob = require('../models/ExportJob');
const Student = require('../models/Student');
const Placement = require('../models/Placement');
const { kpis } = require('./kpiService');
const { toCsv } = require('./csvService');
const { studentIdsForCompany } = require('./recipients');
const { badRequest } = require('../utils/errors');
const User = require('../models/User');
const { sendMail } = require('./mailer');

const EMAIL_DELIVERY_ROWS = 50000; // larger exports are sent as an emailed link, never inline
const EXPORT_TYPES = ['students', 'placements', 'kpis'];

const dateOnly = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

// Allowlisted columns only. Contact details and national IDs are never exported.
const COLUMNS = {
  students: [
    { header: 'University ID', get: (s) => s.universityId },
    { header: 'First name', get: (s) => s.firstName },
    { header: 'Last name', get: (s) => s.lastName },
    { header: 'Track', get: (s) => s.track },
    { header: 'Department', get: (s) => s.department },
    { header: 'At risk', get: (s) => (s.isAtRisk ? 'yes' : 'no') },
  ],
  placements: [
    { header: 'Placement ID', get: (p) => String(p._id) },
    { header: 'Status', get: (p) => p.status },
    { header: 'Track', get: (p) => p.track },
    { header: 'Start', get: (p) => dateOnly(p.startDate) },
    { header: 'End', get: (p) => dateOnly(p.endDate) },
  ],
};

// scope: companyId null = College (everything). Company scope is enforced here, not in the caller.
async function buildRows(type, companyId) {
  if (type === 'students') {
    const filter = { isArchived: false };
    if (companyId) filter._id = { $in: await studentIdsForCompany(companyId) };
    const rows = await Student.find(filter).sort({ universityId: 1 }).lean();
    return { columns: COLUMNS.students, rows };
  }
  if (type === 'placements') {
    const filter = companyId ? { company_id: companyId } : {};
    const rows = await Placement.find(filter).sort({ startDate: -1 }).lean();
    return { columns: COLUMNS.placements, rows };
  }
  if (type === 'kpis') {
    const k = await kpis({ companyId: companyId || null });
    const keys = Object.keys(k).filter((key) => k[key] === null || typeof k[key] !== 'object');
    return { columns: keys.map((key) => ({ header: key, get: (r) => r[key] })), rows: [k] };
  }
  throw badRequest('Unknown export type', 'INVALID_VALUE');
}

async function emailExportLink(job) {
  const user = await User.findById(job.requestedBy).select('account').lean();
  if (!user) return;
  const link = `${config.publicBaseUrl}/api/exports/${job._id}/download`;
  await sendMail({
    to: user.account,
    subject: 'Your Opream export is ready',
    text: `Your export (${job.rowCount} rows) is ready. Sign in and download it here: ${link}`,
  }).catch((err) => logger.error('export_email_failed', { id: String(job._id), message: err.message }));
}

function exportPath(job) {
  return path.join(path.resolve(config.storage.dir), 'exports', `${job._id}.csv`);
}

// Claims queued jobs one at a time (atomic status flip), so two runners never process the same job.
async function processQueuedExports(limit = 5) {
  let done = 0;
  for (let i = 0; i < limit; i += 1) {
    const job = await ExportJob.findOneAndUpdate({ status: 'Queued' }, { $set: { status: 'Running' } }, { sort: { createdAt: 1 }, new: true });
    if (!job) break;
    try {
      const { columns, rows } = await buildRows(job.type, job.company_id ? String(job.company_id) : null);
      const dir = path.dirname(exportPath(job));
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(exportPath(job), toCsv(columns, rows), { mode: 0o600 });
      job.status = 'Done';
      job.delivery = rows.length > EMAIL_DELIVERY_ROWS ? 'email' : 'inline';
      job.rowCount = rows.length;
      job.filePath = path.relative(path.resolve(config.storage.dir), exportPath(job));
      job.completedAt = new Date();
    } catch (err) {
      job.status = 'Failed';
      job.error = 'Export could not be completed';
      logger.error('export_failed', { id: String(job._id), message: err.message });
    }
    await job.save();
    if (job.status === 'Done' && job.delivery === 'email') await emailExportLink(job);
    done += 1;
  }
  return done;
}

module.exports = { buildRows, processQueuedExports, exportPath, COLUMNS, EXPORT_TYPES };
