'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const OPPORTUNITY_STATUSES = [
  'Draft', 'Pending Approval', 'Returned', 'Rejected', 'Published', 'Paused', 'Closed',
];

const trackSchema = new Schema({
  title: { type: String, required: true, trim: true },
  seats: { type: Number, required: true, min: 1 },
  mentor: { type: Schema.Types.ObjectId, ref: 'Mentor', default: null },
});

const opportunitySchema = new Schema(
  {
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    season_id: { type: Schema.Types.ObjectId, ref: 'Season', required: true, index: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    tracks: { type: [trackSchema], validate: (v) => v.length > 0 },
    totalSeats: { type: Number, required: true, min: 1 },
    eligibility: {
      departments: { type: [String], default: [] }, // empty = open to all departments
    },
    status: { type: String, enum: OPPORTUNITY_STATUSES, default: 'Draft', index: true },
    collegeNotes: { type: String, default: '' },
    publishedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

opportunitySchema.statics.STATUSES = OPPORTUNITY_STATUSES;

module.exports = mongoose.model('Opportunity', opportunitySchema);
