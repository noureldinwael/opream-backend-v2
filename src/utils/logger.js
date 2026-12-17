'use strict';

// Minimal structured logger (JSON lines). Swap for pino/winston when the dependency is available.
const write = (level, msg, fields = {}) => {
  const line = JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields });
  // eslint-disable-next-line no-console
  (level === 'error' ? console.error : console.log)(line);
};

module.exports = {
  info: (msg, fields) => write('info', msg, fields),
  warn: (msg, fields) => write('warn', msg, fields),
  error: (msg, fields) => write('error', msg, fields),
};
