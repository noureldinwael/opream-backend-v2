'use strict';

const mongoose = require('mongoose');
const { badRequest } = require('./errors');

const isObjectId = (v) => mongoose.isValidObjectId(v) && String(new mongoose.Types.ObjectId(v)) === String(v);

function objectId(v, name = 'id') {
  if (!isObjectId(v)) throw badRequest(`Invalid ${name}`, 'INVALID_ID');
  return String(v);
}

function requireFields(obj, fields) {
  const missing = fields.filter((f) => obj[f] === undefined || obj[f] === null || obj[f] === '');
  if (missing.length) throw badRequest(`Missing required fields: ${missing.join(', ')}`, 'MISSING_FIELDS', { missing });
}

function toDate(v, name) {
  const d = v instanceof Date ? v : new Date(v);
  if (v === undefined || v === null || Number.isNaN(d.getTime())) throw badRequest(`Invalid date: ${name}`, 'INVALID_DATE');
  return d;
}

function toNumber(v, name, { min, max, int = false } = {}) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || Number.isNaN(n)) throw badRequest(`${name} must be a number`, 'INVALID_NUMBER');
  if (int && !Number.isInteger(n)) throw badRequest(`${name} must be an integer`, 'INVALID_NUMBER');
  if (min !== undefined && n < min) throw badRequest(`${name} must be >= ${min}`, 'OUT_OF_RANGE');
  if (max !== undefined && n > max) throw badRequest(`${name} must be <= ${max}`, 'OUT_OF_RANGE');
  return n;
}

function oneOf(v, allowed, name) {
  if (!allowed.includes(v)) throw badRequest(`${name} must be one of: ${allowed.join(', ')}`, 'INVALID_VALUE');
  return v;
}

function text(v, name, { max = 2000, min = 0, optional = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optional) return undefined;
    throw badRequest(`${name} is required`, 'MISSING_FIELDS');
  }
  const s = String(v).trim();
  if (s.length < min) throw badRequest(`${name} is too short`, 'INVALID_VALUE');
  if (s.length > max) throw badRequest(`${name} is too long (max ${max})`, 'INVALID_VALUE');
  return s;
}

// Pagination: ?page=1&limit=20 (limit capped at 100)
function paging(query) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 20));
  return { page, limit, skip: (page - 1) * limit };
}

module.exports = { isObjectId, objectId, requireFields, toDate, toNumber, oneOf, text, paging };
