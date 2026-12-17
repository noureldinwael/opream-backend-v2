'use strict';

const Notification = require('../models/Notification');
const User = require('../models/User');
const { sendMail } = require('./mailer');
const logger = require('../utils/logger');
const realtime = require('./realtime');
const { sendPush } = require('./pushService');

// Categories that users can never switch off (M21-BR2)
const CRITICAL_CATEGORIES = new Set([
  'placement_approved', 'placement_rejected', 'certificate_issued', 'result_published',
  'account_activation', 'password_reset', 'contract_expiry', 'at_risk', 'violation_escalated',
]);

async function notify({ userIds, category, title, body = '', link = null, email = false }) {
  const ids = [...new Set((userIds || []).filter(Boolean).map(String))];
  if (!ids.length) return 0;

  const critical = CRITICAL_CATEGORIES.has(category);
  const users = await User.find({ _id: { $in: ids } }).select('notificationPrefs account firstName');
  const recipients = users.filter((u) => critical || !u.notificationPrefs || u.notificationPrefs.get(category) !== false);

  if (recipients.length) {
    await Notification.insertMany(
      recipients.map((u) => ({ user: u._id, category, critical, title, body, link })),
      { ordered: false }
    );
  }

  const recipientIds = recipients.map((u) => u._id);
  realtime.publish(recipientIds, 'notification', { category, critical, title, link });
  sendPush(recipientIds, { category, title, body, link }).catch((err) => logger.error('push_failed', { category, message: err.message }));

  if (email) {
    for (const u of recipients) {
      sendMail({ to: u.account, subject: title, text: `${body}\n${link || ''}`.trim() }).catch((err) => {
        logger.error('mail_failed', { category, message: err.message });
      });
    }
  }
  return recipients.length;
}

module.exports = { notify, CRITICAL_CATEGORIES };
