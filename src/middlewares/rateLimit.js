'use strict';

const config = require('../config');
const logger = require('../utils/logger');
const { AppError } = require('../utils/errors');

function memoryStore(windowMs) {
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, windowMs);
  if (timer.unref) timer.unref();
  return {
    async hit(key) {
      const now = Date.now();
      let entry = hits.get(key);
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + windowMs };
        hits.set(key, entry);
      }
      entry.count += 1;
      return { count: entry.count, resetAt: entry.resetAt };
    },
  };
}

function mongoStore(windowMs) {
  // Required lazily so unit tests that never touch the database do not load Mongoose models.
  // eslint-disable-next-line global-require
  const RateHit = require('../models/RateHit');
  const attempt = async (key, now, windowEnd) => RateHit.findOneAndUpdate(
    { key },
    [{
      $set: {
        count: { $cond: [{ $gt: ['$resetAt', now] }, { $add: ['$count', 1] }, 1] },
        resetAt: { $cond: [{ $gt: ['$resetAt', now] }, '$resetAt', windowEnd] },
      },
    }],
    { upsert: true, new: true, lean: true }
  );
  return {
    async hit(key) {
      const now = new Date();
      const windowEnd = new Date(now.getTime() + windowMs);
      let doc;
      try {
        doc = await attempt(key, now, windowEnd);
      } catch (err) {
        if (err.code !== 11000) throw err;
        doc = await attempt(key, now, windowEnd); // concurrent first hit created the document: retry as an update
      }
      return { count: doc.count, resetAt: doc.resetAt.getTime() };
    },
  };
}


function rateLimit({
  windowMs,
  max,
  keyFn,
  name,
  key,
  failClosed = false,
}) {
  const ns = name || key || 'rate_limit';
  const store = config.rateLimit.store === 'mongo'
    ? mongoStore(windowMs)
    : memoryStore(windowMs);

  return async (req, res, next) => {
    let hit;

    try {
      hit = await store.hit(`${ns}:${keyFn ? keyFn(req) : req.ip}`);
    } catch (err) {
      logger.error('rate_limit_store_error', {
        store: config.rateLimit.store,
        message: err.message,
      });

      if (failClosed) {
        return next(
          new AppError(
            503,
            'Authentication temporarily unavailable',
            'RATE_LIMIT_UNAVAILABLE'
          )
        );
      }

      return next();
    }

    const now = Date.now();

    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader(
      'RateLimit-Remaining',
      String(Math.max(0, max - hit.count))
    );

    if (hit.count > max) {
      res.setHeader(
        'Retry-After',
        String(Math.max(1, Math.ceil((hit.resetAt - now) / 1000)))
      );

      return next(
        new AppError(429, 'Too many requests, slow down', 'RATE_LIMITED')
      );
    }

    return next();
  };
}


module.exports = { rateLimit };
