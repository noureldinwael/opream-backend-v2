'use strict';

const fs = require('fs');
const ExportJob = require('../models/ExportJob');
const asyncHandler = require('../utils/asyncHandler');
const { notFound, conflict, badRequest } = require('../utils/errors');
const { requireFields, oneOf, objectId } = require('../utils/validate');
const { audit } = require('../utils/audit');
const { findScoped } = require('../utils/db');
const { EXPORT_TYPES, exportPath } = require('../services/exportService');

const view = (j) => ({
  id: String(j._id),
  type: j.type,
  status: j.status,
  rowCount: j.rowCount,
  completedAt: j.completedAt,
  error: j.error || null,
  delivery: j.delivery,
});

// Only the requester (or College) can see or download an export
async function ownJob(actor, id) {
  const job = await findScoped(ExportJob.findById(objectId(id)), 'Export not found');
  if (actor.role !== 'admin' && String(job.requestedBy) !== String(actor.id)) throw notFound('Export not found');
  return job;
}

// POST /api/exports  { type: students|placements|kpis }  -> 202, processed by the export job
const createExport = asyncHandler(async (req, res) => {
  requireFields(req.body, ['type']);
  const type = oneOf(req.body.type, EXPORT_TYPES, 'type');
  const job = await ExportJob.create({
    requestedBy: req.actor.id,
    company_id: req.actor.role === 'admin' ? null : req.actor.companyId,
    type,
    status: 'Queued',
  });
  await audit({ actor: req.actor, action: 'EXPORT_REQUESTED', entity: 'ExportJob', entityId: job._id, after: { type } });
  res.status(202).json(view(job));
});

// GET /api/exports/:id
const getExport = asyncHandler(async (req, res) => {
  res.json(view(await ownJob(req.actor, req.params.id)));
});

// GET /api/exports/:id/download
const downloadExport = asyncHandler(async (req, res) => {
  const job = await ownJob(req.actor, req.params.id);
  if (job.status !== 'Done') throw conflict('The export is not ready', 'NOT_READY');
  const file = exportPath(job);
  if (!fs.existsSync(file)) throw conflict('The export file is no longer available', 'FILE_MISSING');
  await audit({ actor: req.actor, action: 'EXPORT_DOWNLOADED', entity: 'ExportJob', entityId: job._id });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${job.type}-${job._id}.csv"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(fs.readFileSync(file));
});

module.exports = { createExport, getExport, downloadExport, badRequest };
