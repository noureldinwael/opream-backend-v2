'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const REJECTION_CODES = [
  'NOT_QUALIFIED', 'DEPARTMENT_MISMATCH', 'NO_SEATS', 'INCOMPLETE_PROFILE', 'OTHER',
];

const applicationSchema = new Schema(
  {
    student: { type: Schema.Types.ObjectId, ref: 'Student', required: true, index: true },
    opportunity: { type: Schema.Types.ObjectId, ref: 'Opportunity', required: true, index: true },
    season: { type: Schema.Types.ObjectId, ref: 'Season', required: true, index: true },
    track: { type: Schema.Types.ObjectId, required: true },
    trackTitle: { type: String, required: true },
    status: {
      type: String,
      enum: ['Pending', 'Waitlisted', 'Offered', 'Accepted', 'Rejected', 'Withdrawn'],
      default: 'Pending',
      index: true,
    },
    rejectionCode: { type: String, enum: [...REJECTION_CODES, null], default: null },
    rejectionNote: { type: String, default: null },
    rating: { type: Number, min: 1, max: 5, default: null },
    notes: {
      type: [{ by: Schema.Types.ObjectId, text: String, at: { type: Date, default: Date.now } }],
      default: [],
    },
  },
  { timestamps: true }
);

// A student applies to an opportunity once, even on another track (M07-BR2)
applicationSchema.index({ student: 1, opportunity: 1 }, { unique: true });

applicationSchema.statics.REJECTION_CODES = REJECTION_CODES;

module.exports = mongoose.model('Application', applicationSchema);
