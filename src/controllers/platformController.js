'use strict';

const Thread = require('../models/Thread');
const Message = require('../models/Message');
const Notification = require('../models/Notification');
const ExportJob = require('../models/ExportJob');
const AuditLog = require('../models/AuditLog');
const Student = require('../models/Student');
const Application = require('../models/Application');
const Placement = require('../models/Placement');
const User = require('../models/User');
const asyncHandler = require('../utils/asyncHandler');
const { kpis } = require('../services/kpiService');
const { toCsv } = require('../services/csvService');
const { notify, CRITICAL_CATEGORIES } = require('../services/notificationService');
const { badRequest, conflict, forbidden, notFound } = require('../utils/errors');
const { requireFields, text, objectId, oneOf, paging, toDate } = require('../utils/validate');
const { audit } = require('../utils/audit');
const { publish } = require('../services/realtime');
const { findScoped } = require('../utils/db');

// ---- Chat (messages are sent over REST; events are pushed over WebSocket /api/ws and SSE) ----
// Students and company staff may only talk inside threads they are a participant of.
// Restricted threads (company <-> student before placement approval) block contact details (M16-BR2).
const CONTACT_PATTERNS = [
  /[\w.+-]+@[\w-]+\.[\w.]+/,                 // email
  /(\+?\d[\d\s-]{8,}\d)/,                    // phone-like digit runs
  /(wa\.me|t\.me|telegram|whatsapp)/i,
];

function hasContactDetails(body) {
  return CONTACT_PATTERNS.some((re) => re.test(body));
}

async function participantThread(actor, id) {
  const t = await findScoped(Thread.findById(objectId(id, 'threadId')), 'Thread not found');
  const me = String(actor.id);
  const isMember = t.participants.some((p) => String(p) === me);
  if (!isMember && actor.role !== 'admin') throw notFound('Thread not found');
  return t;
}

// POST /api/threads  { subject, participantIds, isTicket? }
const createThread = asyncHandler(async (req, res) => {
  requireFields(req.body, ['subject', 'participantIds']);
  const ids = [...new Set([req.actor.id, ...req.body.participantIds.map((x) => String(objectId(x, 'participantIds')))])];
  if (ids.length < 2) throw badRequest('A thread needs at least one other participant', 'INVALID_PARTICIPANTS');
  const users = await User.find({ _id: { $in: ids }, status: 'Active' }).select('_id role company_id');
  if (users.length !== ids.length) throw badRequest('Some participants are not active', 'INVALID_PARTICIPANTS');
  // Students may only message staff of the company they are placed with, or the College
  const roles = new Set(users.map((u) => u.role));
  const restricted = roles.has('student') && !roles.has('admin');
  const thread = await Thread.create({
    company_id: req.actor.companyId || null,
    subject: text(req.body.subject, 'subject', { max: 160 }),
    participants: ids,
    restricted,
    isTicket: req.body.isTicket === true,
    ticketStatus: req.body.isTicket === true ? 'Open' : null,
    createdBy: req.actor.id,
    lastMessageAt: new Date(),
  });
  await audit({ actor: req.actor, action: 'THREAD_CREATED', entity: 'Thread', entityId: thread._id, after: { restricted } });
  res.status(201).json({ id: String(thread._id), restricted, isTicket: thread.isTicket });
});

// GET /api/threads
const listThreads = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const filter = req.actor.role === 'admin' ? {} : { participants: req.actor.id };
  const [items, total] = await Promise.all([
    Thread.find(filter).sort({ lastMessageAt: -1 }).skip(skip).limit(limit),
    Thread.countDocuments(filter),
  ]);
  res.json({ page, limit, total, items: items.map((t) => ({ id: String(t._id), subject: t.subject, restricted: t.restricted, isTicket: t.isTicket, ticketStatus: t.ticketStatus, lastMessageAt: t.lastMessageAt })) });
});

// POST /api/threads/:id/messages  { body }
const sendMessage = asyncHandler(async (req, res) => {
  const t = await participantThread(req.actor, req.params.id);
  if (t.isTicket && t.ticketStatus === 'Closed') throw conflict('This ticket is closed', 'TICKET_CLOSED');
  const body = text(req.body.body, 'body', { max: 4000 });
  if (t.restricted && hasContactDetails(body)) {
    throw badRequest('Contact details cannot be shared in this conversation until the placement is approved', 'CONTACT_BLOCKED');
  }
  const msg = await Message.create({ thread: t._id, sender: req.actor.id, body });
  t.lastMessageAt = new Date();
  await t.save();
  const recipients = t.participants.filter((p) => String(p) !== String(req.actor.id));
  await notify({ userIds: recipients, category: 'message', title: 'New message', body: t.subject, link: `/threads/${t._id}` });
  publish(recipients, 'message', { threadId: String(t._id), messageId: String(msg._id), createdAt: msg.createdAt });
  res.status(201).json({ id: String(msg._id), createdAt: msg.createdAt });
});

// GET /api/threads/:id/messages
const listMessages = asyncHandler(async (req, res) => {
  const t = await participantThread(req.actor, req.params.id);
  const msgs = await Message.find({ thread: t._id }).sort({ createdAt: 1 }).limit(500);
  res.json({
    items: msgs.map((m) => ({
      id: String(m._id),
      sender: String(m.sender),
      body: m.retracted ? null : m.body,
      retracted: m.retracted,
      createdAt: m.createdAt,
    })),
  });
});

// POST /api/messages/:id/retract  (sender only; original text kept for College audit)
const retractMessage = asyncHandler(async (req, res) => {
  const m = await findScoped(Message.findById(objectId(req.params.id)), 'Message not found');
  if (String(m.sender) !== String(req.actor.id)) throw forbidden('Only the sender can retract a message', 'ROLE_FORBIDDEN');
  if (m.retracted) throw conflict('Already retracted', 'ALREADY_RETRACTED');
  m.originalBody = m.body;
  m.body = '';
  m.retracted = true;
  m.retractedAt = new Date();
  await m.save();
  await audit({ actor: req.actor, action: 'MESSAGE_RETRACTED', entity: 'Message', entityId: m._id, before: { body: m.originalBody }, after: { retracted: true } });
  res.json({ id: String(m._id), retracted: true });
});


// POST /api/threads/:id/convert-to-ticket  (any participant; the thread keeps its history)
const convertToTicket = asyncHandler(async (req, res) => {
  const t = await participantThread(req.actor, req.params.id);
  if (t.isTicket) throw conflict('This conversation is already a ticket', 'ALREADY_TICKET');
  t.isTicket = true;
  t.ticketStatus = 'Open';
  await t.save();
  await audit({ actor: req.actor, action: 'THREAD_CONVERTED_TO_TICKET', entity: 'Thread', entityId: t._id });
  publish(t.participants.filter((p) => String(p) !== String(req.actor.id)), 'ticket', { threadId: String(t._id), ticketStatus: 'Open' });
  res.json({ id: String(t._id), isTicket: true, ticketStatus: t.ticketStatus });
});

// POST /api/threads/:id/ticket-status  { status: Open|Closed }
const setTicketStatus = asyncHandler(async (req, res) => {
  const t = await participantThread(req.actor, req.params.id);
  if (!t.isTicket) throw conflict('This conversation is not a ticket', 'NOT_TICKET');
  t.ticketStatus = oneOf(req.body.status, ['Open', 'Closed'], 'status');
  await t.save();
  await audit({ actor: req.actor, action: 'TICKET_STATUS_CHANGED', entity: 'Thread', entityId: t._id, after: { status: t.ticketStatus } });
  publish(t.participants.filter((p) => String(p) !== String(req.actor.id)), 'ticket', { threadId: String(t._id), ticketStatus: t.ticketStatus });
  res.json({ id: String(t._id), isTicket: true, ticketStatus: t.ticketStatus });
});

// ---- Notifications ----
// Critical notifications (CRITICAL_CATEGORIES) cannot be disabled by users (M16-BR5).
const listNotifications = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const filter = { user: req.actor.id };
  if (req.query.unread === 'true') filter.readAt = null;
  const [items, total, unread] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    Notification.countDocuments(filter),
    Notification.countDocuments({ user: req.actor.id, readAt: null }),
  ]);
  res.json({ page, limit, total, unread, items: items.map((n) => ({ id: String(n._id), category: n.category, title: n.title, body: n.body, link: n.link, readAt: n.readAt, createdAt: n.createdAt, critical: CRITICAL_CATEGORIES.has(n.category) })) });
});

// POST /api/notifications/read  { ids? }  (no ids = mark all)
const markNotificationsRead = asyncHandler(async (req, res) => {
  const filter = { user: req.actor.id, readAt: null };
  if (Array.isArray(req.body.ids)) filter._id = { $in: req.body.ids.map((x) => objectId(x, 'id')) };
  const r = await Notification.updateMany(filter, { $set: { readAt: new Date() } });
  res.json({ updated: r.modifiedCount });
});

// PUT /api/notifications/preferences  { category: enabled }  -- critical categories ignored
const updatePreferences = asyncHandler(async (req, res) => {
  const current = (await User.findById(req.actor.id).select('notificationPrefs')).notificationPrefs || {};
  const next = { ...current };
  for (const [cat, enabled] of Object.entries(req.body || {})) {
    if (CRITICAL_CATEGORIES.has(cat)) continue;
    next[cat] = enabled === true;
  }
  await User.updateOne({ _id: req.actor.id }, { $set: { notificationPrefs: next } });
  res.json({ notificationPrefs: next, criticalAlwaysOn: [...CRITICAL_CATEGORIES] });
});

// ---- KPIs ----
// GET /api/kpis  (admin: all companies; company roles: their company only)
const getKpis = asyncHandler(async (req, res) => {
  const companyId = req.actor.role === 'admin' ? (req.query.companyId ? objectId(req.query.companyId, 'companyId') : null) : req.actor.companyId;
  res.json(await kpis({ companyId }));
});

// ---- Audit log (College only; read-only) ----
// GET /api/audit?entity=&action=&from=&to=&page=
const listAudit = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const filter = {};
  if (req.query.entity) filter.entity = text(req.query.entity, 'entity', { max: 60 });
  if (req.query.action) filter.action = text(req.query.action, 'action', { max: 80 });
  if (req.query.entityId) filter.entityId = text(req.query.entityId, 'entityId', { max: 64 });
  if (req.query.from || req.query.to) {
    filter.createdAt = {};
    if (req.query.from) filter.createdAt.$gte = toDate(req.query.from, 'from');
    if (req.query.to) filter.createdAt.$lte = toDate(req.query.to, 'to');
  }
  const [items, total] = await Promise.all([
    AuditLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    AuditLog.countDocuments(filter),
  ]);
  res.json({ page, limit, total, items: items.map((a) => ({ id: String(a._id), at: a.createdAt, actor: a.actor, actorRole: a.actorRole, action: a.action, entity: a.entity, entityId: a.entityId, before: a.beforeValue, after: a.afterValue })) });
});

module.exports = {
  createThread, listThreads, sendMessage, listMessages, retractMessage,
  listNotifications, markNotificationsRead, updatePreferences,
  convertToTicket, setTicketStatus,
  getKpis, listAudit, hasContactDetails,
};
