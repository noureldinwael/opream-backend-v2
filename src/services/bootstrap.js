'use strict';

const bcrypt = require('bcryptjs');
const User = require('../models/User');
const logger = require('../utils/logger');

// Creates the first College admin only when ADMIN_ACCOUNT and ADMIN_PASSWORD are provided and no admin exists.
// The password is never logged.
async function seedAdminIfNeeded() {
  const { ADMIN_ACCOUNT, ADMIN_PASSWORD, ADMIN_FIRST_NAME, ADMIN_LAST_NAME } = process.env;
  if (!(await User.exists({ role: 'admin' }))) {
    if (!ADMIN_ACCOUNT || !ADMIN_PASSWORD) {
      logger.warn('no admin account exists; set ADMIN_ACCOUNT and ADMIN_PASSWORD to create one');
      return false;
    }
    if (ADMIN_PASSWORD.length < 12) throw new Error('ADMIN_PASSWORD must be at least 12 characters');
    await User.create({
      firstName: ADMIN_FIRST_NAME || 'College',
      lastName: ADMIN_LAST_NAME || 'Admin',
      account: ADMIN_ACCOUNT.trim().toLowerCase(),
      password: await bcrypt.hash(ADMIN_PASSWORD, 12),
      role: 'admin',
      status: 'Active',
    });
    logger.info('initial admin account created');
    return true;
  }
  return false;
}

module.exports = { seedAdminIfNeeded };
