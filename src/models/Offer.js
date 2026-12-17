'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const offerSchema = new Schema(
  {
    application: { type: Schema.Types.ObjectId, ref: 'Application', required: true, unique: true },
    student: { type: Schema.Types.ObjectId, ref: 'Student', required: true, index: true },
    opportunity: { type: Schema.Types.ObjectId, ref: 'Opportunity', required: true },
    season: { type: Schema.Types.ObjectId, ref: 'Season', required: true },
    track: { type: Schema.Types.ObjectId, required: true },
    status: {
      type: String,
      enum: ['Pending', 'Accepted', 'Declined', 'Expired', 'Withdrawn'],
      default: 'Pending',
      index: true,
    },
    expiresAt: { type: Date, required: true },
    decidedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// A student can hold only one accepted offer per season (M10-BR6)
offerSchema.index(
  { student: 1, season: 1 },
  { unique: true, partialFilterExpression: { status: 'Accepted' } }
);

module.exports = mongoose.model('Offer', offerSchema);
