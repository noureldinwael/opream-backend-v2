'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

// College-level student record. Linked to a login (User role: student) through `user`.
const studentSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User' }, // sparse-unique: leave unset until linked
    universityId: { type: String, required: true, trim: true },
    nationalId: { type: String, required: true, trim: true },
    academicEmail: { type: String, required: true, lowercase: true, trim: true },
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, required: true, trim: true },
    department: { type: String, default: '' },
    track: { type: String, default: '' },
    // Sensitive contact data: never returned before College approval of a placement (M11-BR3)
    mobile: {
  type: String,
  required: true,
  trim: true,
  match: /^01\d{9}$/,
},
    personalEmail: { type: String, default: '' },

    isEligible: { type: Boolean, default: true },
    eligibilityReason: { type: String, default: '' },
    isArchived: { type: Boolean, default: false },
    archivedAt: { type: Date, default: null },

    isAtRisk: { type: Boolean, default: false },
    atRiskReason: { type: String, default: null },
    atRiskSince: { type: Date, default: null },
  },
  { timestamps: true }
);

// System-wide uniqueness (M02-BR2)
studentSchema.index({ user: 1 }, { unique: true, sparse: true });
studentSchema.index({ universityId: 1 }, { unique: true });
studentSchema.index({ nationalId: 1 }, { unique: true });
studentSchema.index({ academicEmail: 1 }, { unique: true });

module.exports = mongoose.model('Student', studentSchema);
