'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

// Mentor profile. Login identity lives in User (role: mentor).
const mentorSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    branch_id: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    tracks: { type: [String], default: [] },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Mentor', mentorSchema);
