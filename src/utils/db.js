'use strict';

const { notFound } = require('./errors');

// Load a document within the caller's scope; anything not visible is reported as 404.
async function findScoped(query, message = 'Not found') {
  const doc = await query;
  if (!doc) throw notFound(message);
  return doc;
}

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

module.exports = { findScoped, escapeRegex };
