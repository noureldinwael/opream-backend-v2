'use strict';

const Branch = require('../models/Branch');
const Mentor = require('../models/Mentor');
const Placement = require('../models/Placement');
const User = require('../models/User');
const asyncHandler = require('../utils/asyncHandler');
const { badRequest, conflict, forbidden } = require('../utils/errors');
const { requireFields, text, toNumber, objectId, paging } = require('../utils/validate');
const { audit } = require('../utils/audit');
const { findScoped } = require('../utils/db');
const { companyScope } = require('../middlewares/auth');
const { createInvitedUser } = require('./authController');
const { loadCompany } = require('./companyController');

// ---------- Branches ----------

const branchView = (b) => ({
  id: String(b._id),
  companyId: String(b.company_id),
  name: b.name,
  location: { lng: b.location.coordinates[0], lat: b.location.coordinates[1] },
  geofenceRadius: b.geofenceRadius,
  isActive: b.isActive,
});

function parseLocation(body) {
  requireFields(body, ['longitude', 'latitude', 'geofenceRadius']);
  return {
    type: 'Point',
    coordinates: [
      toNumber(body.longitude, 'longitude', { min: -180, max: 180 }),
      toNumber(body.latitude, 'latitude', { min: -90, max: 90 }),
    ],
  };
}

// GET /api/branches
const listBranches = asyncHandler(async (req, res) => {
  const filter = { ...companyScope(req.actor) };
  if (req.query.companyId) filter.company_id = objectId(req.query.companyId, 'companyId');
  const items = await Branch.find(filter).sort({ name: 1 });
  res.json({ items: items.map(branchView) });
});

// POST /api/branches  (company admin, own company)
const createBranch = asyncHandler(async (req, res) => {
  const company = await loadCompany(req.actor, req.actor.companyId);
  requireFields(req.body, ['name']);
  const radius = toNumber(req.body.geofenceRadius, 'geofenceRadius', { min: 50, max: 1000 });
  const branch = await Branch.create({
    company_id: company._id,
    name: text(req.body.name, 'name', { max: 120 }),
    location: parseLocation(req.body),
    geofenceRadius: radius,
  });
  await audit({ actor: req.actor, action: 'BRANCH_CREATED', entity: 'Branch', entityId: branch._id, after: branchView(branch) });
  res.status(201).json(branchView(branch));
});

// PATCH /api/branches/:id
const updateBranch = asyncHandler(async (req, res) => {
  const branch = await findScoped(Branch.findOne({ _id: objectId(req.params.id), ...companyScope(req.actor) }), 'Branch not found');
  const before = branchView(branch);
  if (req.body.name !== undefined) branch.name = text(req.body.name, 'name', { max: 120 });
  if (req.body.geofenceRadius !== undefined) branch.geofenceRadius = toNumber(req.body.geofenceRadius, 'geofenceRadius', { min: 50, max: 1000 });
  if (req.body.longitude !== undefined || req.body.latitude !== undefined) {
    const lng = req.body.longitude ?? branch.location.coordinates[0];
    const lat = req.body.latitude ?? branch.location.coordinates[1];
    branch.location = parseLocation({ longitude: lng, latitude: lat, geofenceRadius: branch.geofenceRadius });
  }
  if (req.body.isActive !== undefined) branch.isActive = Boolean(req.body.isActive);
  await branch.save();
  await audit({ actor: req.actor, action: 'BRANCH_UPDATED', entity: 'Branch', entityId: branch._id, before, after: branchView(branch) });
  res.json(branchView(branch));
});

// ---------- Mentors ----------

async function mentorView(m, user) {
  const activePlacements = await Placement.countDocuments({ mentor: m._id, status: 'Active' });
  return {
    id: String(m._id),
    userId: user ? String(user._id) : null,
    name: user ? `${user.firstName} ${user.lastName}` : null,
    account: user ? user.account : null,
    branchId: String(m.branch_id),
    tracks: m.tracks,
    isActive: m.isActive,
    assignedStudents: activePlacements,
  };
}

// GET /api/mentors
const listMentors = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const filter = { ...companyScope(req.actor) };
  if (req.query.companyId) filter.company_id = objectId(req.query.companyId, 'companyId');
  const [items, total] = await Promise.all([
    Mentor.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('user', 'firstName lastName account'),
    Mentor.countDocuments(filter),
  ]);
  const out = await Promise.all(items.map((m) => mentorView(m, m.user)));
  res.json({ page, limit, total, items: out });
});

// POST /api/mentors/invite  (company admin)
const inviteMentor = asyncHandler(async (req, res) => {
  const company = await loadCompany(req.actor, req.actor.companyId);
  requireFields(req.body, ['firstName', 'lastName', 'email', 'branchId']);
  const branch = await findScoped(Branch.findOne({ _id: objectId(req.body.branchId, 'branchId'), company_id: company._id, isActive: true }), 'Branch not found');
  const email = text(req.body.email, 'email', { max: 254 }).toLowerCase();
  if (await User.exists({ account: email })) throw conflict('An account with this email already exists', 'DUPLICATE');
  const tracks = Array.isArray(req.body.tracks) ? req.body.tracks.map((t) => text(t, 'track', { max: 120 })) : [];

  const user = await createInvitedUser({
    firstName: text(req.body.firstName, 'firstName', { max: 60 }),
    lastName: text(req.body.lastName, 'lastName', { max: 60 }),
    account: email,
    role: 'mentor',
    companyId: company._id,
  });
  const mentor = await Mentor.create({ user: user._id, company_id: company._id, branch_id: branch._id, tracks });
  await audit({ actor: req.actor, action: 'MENTOR_INVITED', entity: 'Mentor', entityId: mentor._id, after: { branchId: String(branch._id), tracks } });
  res.status(201).json(await mentorView(mentor, user));
});

// PATCH /api/mentors/:id  (tracks and branch)
const updateMentor = asyncHandler(async (req, res) => {
  const mentor = await findScoped(Mentor.findOne({ _id: objectId(req.params.id), ...companyScope(req.actor) }), 'Mentor not found');
  const before = { tracks: mentor.tracks, branchId: String(mentor.branch_id) };
  if (Array.isArray(req.body.tracks)) mentor.tracks = req.body.tracks.map((t) => text(t, 'track', { max: 120 }));
  if (req.body.branchId) {
    const branch = await findScoped(Branch.findOne({ _id: objectId(req.body.branchId, 'branchId'), company_id: mentor.company_id }), 'Branch not found');
    mentor.branch_id = branch._id;
  }
  await mentor.save();
  await audit({ actor: req.actor, action: 'MENTOR_UPDATED', entity: 'Mentor', entityId: mentor._id, before, after: { tracks: mentor.tracks, branchId: String(mentor.branch_id) } });
  const user = await User.findById(mentor.user).select('firstName lastName account');
  res.json(await mentorView(mentor, user));
});

// POST /api/mentors/:id/deactivate  { replacementMentorId? }
// A mentor with active placements cannot be deactivated unless students are reassigned (M05-BR4).
const deactivateMentor = asyncHandler(async (req, res) => {
  const mentor = await findScoped(Mentor.findOne({ _id: objectId(req.params.id), ...companyScope(req.actor) }), 'Mentor not found');
  const active = await Placement.find({ mentor: mentor._id, status: 'Active' }).select('_id');
  if (active.length) {
    if (!req.body.replacementMentorId) {
      throw conflict(`Mentor has ${active.length} active placement(s). Choose a replacement mentor first.`, 'MENTOR_HAS_STUDENTS', { active: active.length });
    }
    const replacement = await findScoped(Mentor.findOne({ _id: objectId(req.body.replacementMentorId, 'replacementMentorId'), company_id: mentor.company_id, isActive: true }), 'Replacement mentor not found');
    await Placement.updateMany({ mentor: mentor._id, status: 'Active' }, { $set: { mentor: replacement._id } });
    const Session = require('../models/Session');
    await Session.updateMany({ mentor: mentor._id, status: 'Scheduled', startTime: { $gte: new Date() } }, { $set: { mentor: replacement._id } });
  }
  mentor.isActive = false;
  await mentor.save();
  await User.updateOne({ _id: mentor.user }, { $set: { status: 'Suspended', refreshTokenHash: null } });
  await audit({ actor: req.actor, action: 'MENTOR_DEACTIVATED', entity: 'Mentor', entityId: mentor._id, after: { reassignedTo: req.body.replacementMentorId || null, reassigned: active.length } });
  res.json({ id: String(mentor._id), isActive: false, reassigned: active.length });
});

module.exports = {
  listBranches, createBranch, updateBranch,
  listMentors, inviteMentor, updateMentor, deactivateMentor,
  forbidden,
};
