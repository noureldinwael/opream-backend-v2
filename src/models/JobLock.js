'use strict';

const mongoose = require('mongoose');

// Lease-style lock so a scheduled job runs on one instance at a time (multi-instance deployments).
const jobLockSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true },
    owner: { type: String, default: null },
    lockedUntil: { type: Date, default: null },
  },
  { versionKey: false }
);

module.exports = mongoose.model('JobLock', jobLockSchema);
