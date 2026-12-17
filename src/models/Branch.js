'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const branchSchema = new Schema(
  {
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    name: { type: String, required: true, trim: true },
    location: {
      type: { type: String, enum: ['Point'], default: 'Point' },
      coordinates: { type: [Number], required: true, validate: (v) => v.length === 2 }, // [lng, lat]
    },
    geofenceRadius: { type: Number, required: true, min: 50, max: 1000 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

branchSchema.index({ location: '2dsphere' });

module.exports = mongoose.model('Branch', branchSchema);
