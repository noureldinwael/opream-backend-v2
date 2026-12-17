'use strict';

const Material = require('../models/Material');
const Application = require('../models/Application');
const Opportunity = require('../models/Opportunity');
const Company = require('../models/Company');
const asyncHandler = require('../utils/asyncHandler');
const storage = require('../services/storageService');
const { signDownload, verifyDownload } = require('../services/tokenService');
const config = require('../config');
const { conflict, forbidden, notFound, badRequest, AppError } = require('../utils/errors');
const { requireFields, text, objectId, oneOf } = require('../utils/validate');
const { audit } = require('../utils/audit');
const { findScoped } = require('../utils/db');
const { companyScope } = require('../middlewares/auth');

const view = (m) => ({
  id: String(m._id),
  opportunityId: String(m.opportunity),
  title: m.title,
  kind: m.kind,
  link: m.kind === 'link' ? m.link : undefined,
  mimeType: m.mimeType,
  sizeBytes: m.sizeBytes,
  scanStatus: m.scanStatus,
  visibleFrom: m.visibleFrom,
  archived: m.archived,
});

// POST /api/materials  (company admin)  { opportunityId, title, kind: file|link, link?, dataBase64?, mimeType?, visibleFrom? }
const createMaterial = asyncHandler(async (req, res) => {
  requireFields(req.body, ['opportunityId', 'title', 'kind']);
  const opp = await findScoped(Opportunity.findOne({ _id: objectId(req.body.opportunityId, 'opportunityId'), ...companyScope(req.actor) }).select('_id company_id'), 'Opportunity not found');
  const kind = oneOf(req.body.kind, ['file', 'link'], 'kind');
  const base = {
    company_id: opp.company_id,
    opportunity: opp._id,
    title: text(req.body.title, 'title', { max: 160 }),
    kind,
    visibleFrom: req.body.visibleFrom ? new Date(req.body.visibleFrom) : new Date(),
    uploadedBy: req.actor.id,
  };
  if (kind === 'link') {
    const url = text(req.body.link, 'link', { max: 2000 });
    if (!/^https:\/\//i.test(url)) throw badRequest('Links must use https://', 'INVALID_LINK');
    Object.assign(base, { link: url, scanStatus: 'Skipped' });
  } else {
    // Quota check before writing: an estimate from the base64 length, then the exact size reserved atomically.
    const company = await Company.findById(opp.company_id).select('storageQuotaBytes storageUsedBytes').lean();
    const estimate = Math.ceil(String(req.body.dataBase64 || '').length * 0.75);
    if (company && company.storageUsedBytes + estimate > company.storageQuotaBytes) {
      throw new AppError(413, 'Storage quota exceeded for this company', 'QUOTA_EXCEEDED', { quotaBytes: company.storageQuotaBytes, usedBytes: company.storageUsedBytes });
    }
    const saved = storage.saveFile({ dataBase64: req.body.dataBase64, mimeType: req.body.mimeType });
    const reserved = await Company.updateOne(
      { _id: opp.company_id, $expr: { $lte: [{ $add: ['$storageUsedBytes', saved.sizeBytes] }, '$storageQuotaBytes'] } },
      { $inc: { storageUsedBytes: saved.sizeBytes } }
    );
    if (!reserved.modifiedCount) {
      storage.removeFile(saved.storageKey);
      throw new AppError(413, 'Storage quota exceeded for this company', 'QUOTA_EXCEEDED');
    }
    Object.assign(base, { ...saved, mimeType: req.body.mimeType, scanStatus: storage.initialScanStatus() });
  }
  const material = await Material.create(base);
  await audit({ actor: req.actor, action: 'MATERIAL_UPLOADED', entity: 'Material', entityId: material._id, after: { kind, title: base.title } });
  res.status(201).json(view(material));
});

// Students see material only for opportunities they are live on, once visible and scan-clean.
async function visibleFor(actor, opportunityId) {
  if (actor.role !== 'student') return null;
  const live = await Application.exists({ student: actor.studentId, opportunity: opportunityId, status: { $in: ['Pending', 'Waitlisted', 'Offered', 'Accepted'] } });
  return live ? { visibleFrom: { $lte: new Date() }, scanStatus: { $in: ['Clean', 'Skipped'] }, archived: false } : null;
}

// GET /api/opportunities/:id/materials
const listMaterials = asyncHandler(async (req, res) => {
  const oppId = objectId(req.params.id, 'opportunityId');
  const filter = { opportunity: oppId };
  if (req.actor.role === 'student') {
    const extra = await visibleFor(req.actor, oppId);
    if (!extra) throw notFound('Opportunity not found');
    Object.assign(filter, extra);
  } else if (req.actor.role !== 'admin') {
    filter.company_id = req.actor.companyId;
  }
  const items = await Material.find(filter).sort({ createdAt: -1 });
  res.json({ items: items.map(view) });
});

// GET /api/materials/:id/download-link  -> short-lived signed URL (10 min, bound to the user)
const downloadLink = asyncHandler(async (req, res) => {
  const m = await findScoped(Material.findById(objectId(req.params.id)), 'Material not found');
  if (req.actor.role === 'student') {
    const extra = await visibleFor(req.actor, m.opportunity);
    if (!extra) throw notFound('Material not found');
  } else if (req.actor.role !== 'admin' && String(m.company_id) !== req.actor.companyId) {
    throw notFound('Material not found');
  }
  if (m.kind !== 'file') throw badRequest('Links do not need a download', 'NOT_A_FILE');
  if (m.scanStatus === 'Pending') throw conflict('The file is still being scanned', 'SCAN_PENDING');
  if (m.scanStatus === 'Infected') throw forbidden('This file was blocked by the malware scan', 'INFECTED');
  const token = signDownload({ materialId: String(m._id), userId: req.actor.id });
  res.json({ url: `/api/materials/${m._id}/file?token=${token}`, expiresInSeconds: config.downloadTtlSeconds || 600 });
});

// GET /api/materials/:id/file?token=  (token must match the caller and the material)
const streamFile = asyncHandler(async (req, res) => {
  const claims = verifyDownload(String(req.query.token || ''));
  if (!claims || claims.mid !== req.params.id || claims.uid !== String(req.actor.id)) throw forbidden('Download link is invalid or expired', 'LINK_INVALID');
  const m = await findScoped(Material.findById(objectId(req.params.id)), 'Material not found');
  const buf = storage.readFile(m.storageKey);
  res.setHeader('Content-Type', m.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="material-${m._id}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Length', buf.length);
  res.end(buf);
});

// POST /api/materials/:id/scan-result  { status: Clean|Infected }  (scanner webhook, admin only)
const recordScanResult = asyncHandler(async (req, res) => {
  const m = await findScoped(Material.findById(objectId(req.params.id)), 'Material not found');
  m.scanStatus = oneOf(req.body.status, ['Clean', 'Infected'], 'status');
  await m.save();
  await audit({ actor: req.actor, action: 'MATERIAL_SCANNED', entity: 'Material', entityId: m._id, after: { scanStatus: m.scanStatus } });
  res.json(view(m));
});

// DELETE /api/materials/:id  (soft archive, keeps the audit trail)
const archiveMaterial = asyncHandler(async (req, res) => {
  const m = await findScoped(Material.findOne({ _id: objectId(req.params.id), ...companyScope(req.actor) }), 'Material not found');
  const wasArchived = m.archived;
  m.archived = true;
  await m.save();
  if (!wasArchived && m.sizeBytes) {
    // Archived files stop counting against the quota (the bytes stay on disk until retention is decided).
    await Company.updateOne({ _id: m.company_id }, { $inc: { storageUsedBytes: -m.sizeBytes } });
  }
  await audit({ actor: req.actor, action: 'MATERIAL_ARCHIVED', entity: 'Material', entityId: m._id });
  res.json(view(m));
});

module.exports = { createMaterial, listMaterials, downloadLink, streamFile, recordScanResult, archiveMaterial };
