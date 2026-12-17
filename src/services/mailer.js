'use strict';

const config = require('../config');
const logger = require('../utils/logger');

let transport = null;
let warned = false;

// Uses nodemailer when it is installed and SMTP_URL is set. Otherwise:
//  - production: throws (email is required for activation and password reset)
//  - development: logs the message so the flow can be tested locally
function getTransport() {
  if (transport !== null) return transport;
  if (config.mail.smtpUrl) {
    try {
      // eslint-disable-next-line global-require, import/no-unresolved
      const nodemailer = require('nodemailer');
      transport = nodemailer.createTransport(config.mail.smtpUrl);
      return transport;
    } catch (err) {
      logger.error('mailer_unavailable', { reason: 'nodemailer not installed' });
    }
  }
  transport = false;
  return transport;
}

async function sendMail({ to, subject, text }) {
  const t = getTransport();
  if (t) {
    await t.sendMail({ from: config.mail.from, to, subject, text });
    return { delivered: true };
  }
  if (config.isProd) {
    throw new Error('No mail transport configured (SMTP_URL / nodemailer)');
  }
  if (!warned) {
    warned = true;
    logger.warn('mailer_dev_outbox', { note: 'Emails are logged, not sent. Set SMTP_URL to send.' });
  }
  logger.info('mail_outbox', { to, subject, text });
  return { delivered: false };
}

module.exports = { sendMail };
