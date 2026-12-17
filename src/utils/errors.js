'use strict';

class AppError extends Error {
  constructor(status, message, code, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code || 'ERROR';
    this.details = details;
  }
}

const badRequest = (msg, code = 'BAD_REQUEST', details) => new AppError(400, msg, code, details);
const unauthorized = (msg = 'Unauthorized', code = 'UNAUTHORIZED') => new AppError(401, msg, code);
const forbidden = (msg = 'Forbidden', code = 'FORBIDDEN') => new AppError(403, msg, code);
// Out-of-scope records always answer 404 so existence is never leaked.
const notFound = (msg = 'Not found', code = 'NOT_FOUND') => new AppError(404, msg, code);
const conflict = (msg, code = 'CONFLICT', details) => new AppError(409, msg, code, details);

module.exports = { AppError, badRequest, unauthorized, forbidden, notFound, conflict };
