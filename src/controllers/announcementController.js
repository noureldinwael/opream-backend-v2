'use strict';

const Announcement = require('../models/Announcement');
const Opportunity = require('../models/Opportunity');
const asyncHandler = require('../utils/asyncHandler');
const { notify } = require('../services/notificationService');
const { resolveRecipients } = require('../services/recipients');
const { badRequest, notFound } = require('../utils/errors');
const { requireFields, text, objectId, oneOf, paging } = require('../utils/validate');
const { audit } = require('../utils/audit');

const view = (a) => ({
  id: String(a._id),
  companyId: a.company_id ? String(a.company_id) : null,
  audience: { kind: a.audience.kind, opportunityId: a.audience.opportunity ? String(a.audience.opportunity) : null },
  title: a.title,
  body: a.body,
  recipientCount: a.recipientCount,
  createdAt: a.createdAt,
});

// POST /api/announcements  { audience: { kind: students|mentors, opportunityId? }, title, body, companyId? (admin only) }
// Company admins can only target their own students and mentors (M21-BR6, TC-M21-003).
const createAnnouncement = asyncHandler(async (req, res) => {
  requireFields(req.body, ['audience', 'title', 'body']);
  const kind = oneOf(req.body.audience.kind, ['students', 'mentors'], 'audience.kind');
  const companyId = req.actor.role === 'admin'
    ? (req.body.companyId ? objectId(req.body.companyId, 'companyId') : null)
    : req.actor.companyId;

  let opportunityId = null;
  if (req.body.audience.opportunityId) {
    if (kind !== 'students') throw badRequest('Only student audiences can target an opportunity', 'INVALID_AUDIENCE');
    opportunityId = objectId(req.body.audience.opportunityId, 'audience.opportunityId');
    const scope = companyId ? { _id: opportunityId, company_id: companyId } : { _id: opportunityId };
    // Another company's opportunity looks the same as a missing one
    if (!(await Opportunity.exists(scope))) throw notFound('Opportunity not found');
  }

  const userIds = await resolveRecipients({ companyId, kind, opportunityId });
  if (!userIds.length) throw badRequest('This audience has no recipients', 'EMPTY_AUDIENCE');

  const announcement = await Announcement.create({
    company_id: companyId,
    author: req.actor.id,
    audience: { kind, opportunity: opportunityId },
    title: text(req.body.title, 'title', { max: 160 }),
    body: text(req.body.body, 'body', { max: 4000 }),
  });
  announcement.recipientCount = await notify({
    userIds,
    category: 'announcement',
    title: announcement.title,
    body: announcement.body,
    link: `/announcements/${announcement._id}`,
  });
  await announcement.save();
  await audit({ actor: req.actor, action: 'ANNOUNCEMENT_SENT', entity: 'Announcement', entityId: announcement._id, after: { kind, recipients: announcement.recipientCount } });
  res.status(201).json(view(announcement));
});

// GET /api/announcements  (College: all; company: its own)
const listAnnouncements = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const filter = req.actor.role === 'admin' ? {} : { company_id: req.actor.companyId };
  const [items, total] = await Promise.all([
    Announcement.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    Announcement.countDocuments(filter),
  ]);
  res.json({ page, limit, total, items: items.map(view) });
});

module.exports = { createAnnouncement, listAnnouncements };
