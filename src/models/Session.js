'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const sessionSchema = new Schema(
  {
    placement: { type: Schema.Types.ObjectId, ref: 'Placement', required: true, index: true },
    mentor: { type: Schema.Types.ObjectId, ref: 'Mentor', required: true, index: true },
    branch: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    title: { type: String, required: true, trim: true },
    startTime: { type: Date, required: true },
    endTime: { type: Date, required: true },
    location: {
      type: { type: String, enum: ['Point'], default: 'Point' },
      coordinates: { type: [Number], required: true }, // [lng, lat]
    },
    geofenceRadius: { type: Number, default: 100, min: 50, max: 1000 },
    recurrenceGroupId: { type: String, default: null, index: true },
    status: { type: String, enum: ['Scheduled', 'Ongoing', 'Completed', 'Cancelled'], default: 'Scheduled' },
    cancellationReason: { type: String, default: null },
    cancelledAt: { type: Date, default: null },
  },
  { timestamps: true }
);

sessionSchema.index({ location: '2dsphere' });
sessionSchema.index({ mentor: 1, startTime: 1 });
sessionSchema.index({ branch: 1, startTime: 1 });

sessionSchema.add({
  absentProcessed: { type: Boolean, default: false, index: true },
});

module.exports = mongoose.model('Session', sessionSchema);
