'use strict';

const DeviceToken = require('../models/DeviceToken');
const asyncHandler = require('../utils/asyncHandler');
const { requireFields, text, oneOf } = require('../utils/validate');

// POST /api/devices  { token, platform }
const registerDevice = asyncHandler(async (req, res) => {
  requireFields(req.body, ['token', 'platform']);
  const token = text(req.body.token, 'token', { max: 4096 });
  const platform = oneOf(req.body.platform, ['android', 'ios', 'web'], 'platform');
  // A token that moves to another account is reassigned, so the previous user stops receiving pushes on it
  await DeviceToken.updateOne({ token }, { $set: { user: req.actor.id, platform, lastSeenAt: new Date() } }, { upsert: true });
  res.status(201).json({ ok: true });
});

// DELETE /api/devices/:token  (called on logout)
const removeDevice = asyncHandler(async (req, res) => {
  await DeviceToken.deleteOne({ token: String(req.params.token), user: req.actor.id });
  res.status(204).end();
});

module.exports = { registerDevice, removeDevice };
