'use strict';

const mongoose = require('mongoose');
const crypto = require('crypto');

const { Schema } = mongoose;

const certificateSchema = new Schema(
  {
    student: { type: Schema.Types.ObjectId, ref: 'Student', required: true },
    placement: { type: Schema.Types.ObjectId, ref: 'Placement', required: true, unique: true },
    evaluation: { type: Schema.Types.ObjectId, ref: 'Evaluation', required: true },
    certificateNumber: {
      type: String,
      unique: true,
      default: () => `CERT-${crypto.randomBytes(5).toString('hex').toUpperCase()}`,
    },
    issuedAt: { type: Date, default: Date.now },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: ['Valid', 'Revoked'], default: 'Valid' },
    revokedAt: { type: Date, default: null },
    revocationReason: { type: String, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Certificate', certificateSchema);
