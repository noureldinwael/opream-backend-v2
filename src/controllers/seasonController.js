'use strict';

const Season = require('../models/Season');
const Placement = require('../models/Placement');
const asyncHandler = require('../utils/asyncHandler');
const { assertTransition } = require('../services/stateMachines');
const { badRequest, conflict } = require('../utils/errors');
const { requireFields, toDate, toNumber, text, objectId, paging } = require('../utils/validate');
const { audit } = require('../utils/audit');
const { findScoped } = require('../utils/db');

const view = (s) => ({
  id: String(s._id),
  title: s.title,
  status: s.status,
  startDate: s.startDate,
  endDate: s.endDate,
  maxApplicationsPerStudent: s.maxApplicationsPerStudent,
  attendanceThreshold: s.attendanceThreshold,
  passThreshold: s.passThreshold,
  closedAt: s.closedAt,
});

function seasonFields(body, existing = {}) {
  const startDate = body.startDate !== undefined ? toDate(body.startDate, 'startDate') : existing.startDate;
  const endDate = body.endDate !== undefined ? toDate(body.endDate, 'endDate') : existing.endDate;
  if (!startDate || !endDate || endDate <= startDate) throw badRequest('endDate must be after startDate', 'INVALID_DATE_RANGE');
  return {
    title: body.title !== undefined ? text(body.title, 'title', { max: 120 }) : existing.title,
    startDate,
    endDate,
    maxApplicationsPerStudent: body.maxApplicationsPerStudent !== undefined
      ? toNumber(body.maxApplicationsPerStudent, 'maxApplicationsPerStudent', { min: 1, max: 20, int: true })
      : (existing.maxApplicationsPerStudent || 3),
    attendanceThreshold: body.attendanceThreshold !== undefined
      ? toNumber(body.attendanceThreshold, 'attendanceThreshold', { min: 0, max: 100 })
      : (existing.attendanceThreshold ?? 75),
    passThreshold: body.passThreshold !== undefined
      ? toNumber(body.passThreshold, 'passThreshold', { min: 0, max: 100 })
      : (existing.passThreshold ?? 60),
  };
}

// GET /api/seasons
const listSeasons = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const filter = req.query.status ? { status: req.query.status } : {};
  const [items, total] = await Promise.all([
    Season.find(filter).sort({ startDate: -1 }).skip(skip).limit(limit),
    Season.countDocuments(filter),
  ]);
  res.json({ page, limit, total, items: items.map(view) });
});

// POST /api/seasons (College admin)
const createSeason = asyncHandler(async (req, res) => {
  requireFields(req.body, ['title', 'startDate', 'endDate']);
  const season = await Season.create({ ...seasonFields(req.body), status: 'Draft' });
  await audit({ actor: req.actor, action: 'SEASON_CREATED', entity: 'Season', entityId: season._id, after: view(season) });
  res.status(201).json(view(season));
});

// GET /api/seasons/:id
const getSeason = asyncHandler(async (req, res) => {
  res.json(view(await findScoped(Season.findById(objectId(req.params.id)), 'Season not found')));
});

// PATCH /api/seasons/:id  (Draft only: thresholds and dates are frozen once published)
const updateSeason = asyncHandler(async (req, res) => {
  const season = await findScoped(Season.findById(objectId(req.params.id)), 'Season not found');
  if (season.status !== 'Draft') throw conflict('Only Draft seasons can be edited', 'SEASON_NOT_DRAFT');
  const before = view(season);
  Object.assign(season, seasonFields(req.body, season.toObject()));
  await season.save();
  await audit({ actor: req.actor, action: 'SEASON_UPDATED', entity: 'Season', entityId: season._id, before, after: view(season) });
  res.json(view(season));
});

// POST /api/seasons/:id/publish  (M03-BR2: only one published season at a time)
const publishSeason = asyncHandler(async (req, res) => {
  const season = await findScoped(Season.findById(objectId(req.params.id)), 'Season not found');
  assertTransition('season', season.status, 'Published');
  try {
    season.status = 'Published';
    await season.save();
  } catch (err) {
    if (err.code === 11000) throw conflict('Another season is already published', 'ANOTHER_SEASON_PUBLISHED');
    throw err;
  }
  await audit({ actor: req.actor, action: 'SEASON_PUBLISHED', entity: 'Season', entityId: season._id });
  res.json(view(season));
});

// POST /api/seasons/:id/close  { force?: true, reason? }  (M03-BR6)
const closeSeason = asyncHandler(async (req, res) => {
  const season = await findScoped(Season.findById(objectId(req.params.id)), 'Season not found');
  assertTransition('season', season.status, 'Closed');
  const active = await Placement.countDocuments({ season: season._id, status: 'Active' });
  if (active > 0) {
    if (req.body.force !== true) {
      throw conflict(`Season has ${active} active placement(s). Close with force and a reason to proceed.`, 'SEASON_HAS_ACTIVE_PLACEMENTS', { active });
    }
    text(req.body.reason, 'reason', { max: 500 });
  }
  season.status = 'Closed';
  season.closedAt = new Date();
  await season.save();
  await audit({ actor: req.actor, action: 'SEASON_CLOSED', entity: 'Season', entityId: season._id, after: { forced: active > 0, reason: req.body.reason || null } });
  res.json(view(season));
});

// POST /api/seasons/:id/archive
const archiveSeason = asyncHandler(async (req, res) => {
  const season = await findScoped(Season.findById(objectId(req.params.id)), 'Season not found');
  assertTransition('season', season.status, 'Archived');
  season.status = 'Archived';
  await season.save();
  await audit({ actor: req.actor, action: 'SEASON_ARCHIVED', entity: 'Season', entityId: season._id });
  res.json(view(season));
});

module.exports = { listSeasons, createSeason, getSeason, updateSeason, publishSeason, closeSeason, archiveSeason, view };
