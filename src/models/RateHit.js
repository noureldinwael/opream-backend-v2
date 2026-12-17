'use strict';

const mongoose = require('mongoose');

// Shared fixed-window counters for the Mongo rate-limit store (RATE_LIMIT_STORE=mongo).
// Documents are removed by the TTL index once their window has ended.
const rateHitSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    count: { type: Number, default: 0 },
    resetAt: { type: Date, required: true },
  },
  { versionKey: false }
);

rateHitSchema.index({ resetAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('RateHit', rateHitSchema);
