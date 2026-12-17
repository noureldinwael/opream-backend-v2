'use strict';

const path = require('path');
const DeviceToken = require('../models/DeviceToken');
const logger = require('../utils/logger');

let cached; // undefined = not tried yet, false = disabled, object = messaging client

function getMessaging() {
  if (cached !== undefined) return cached || null;
  const credPath = process.env.FCM_SERVICE_ACCOUNT_JSON_PATH;
  if (!credPath) {
    cached = false;
    return null;
  }
  try {
    const admin = require('firebase-admin');
    if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(require(path.resolve(credPath))) });
    cached = admin.messaging();
  } catch (err) {
    logger.warn('push_disabled', { reason: err.code || err.message });
    cached = false;
  }
  return cached || null;
}

const DEAD_TOKEN_CODES = /registration-token-not-registered|invalid-registration-token/;

async function sendPush(userIds, { category, title, body = '', link = null }) {
  const messaging = getMessaging();
  if (!messaging || !userIds.length) return 0;
  const tokens = await DeviceToken.find({ user: { $in: userIds } }).select('token').lean();
  if (!tokens.length) return 0;
  const res = await messaging.sendEachForMulticast({
    tokens: tokens.map((t) => t.token),
    notification: { title, body },
    data: { category, link: link || '' },
  });
  const dead = [];
  res.responses.forEach((r, i) => {
    if (!r.success && DEAD_TOKEN_CODES.test(r.error?.code || '')) dead.push(tokens[i].token);
  });
  if (dead.length) await DeviceToken.deleteMany({ token: { $in: dead } });
  return res.successCount;
}

module.exports = { sendPush };
