'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const seasonSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    status: { type: String, enum: ['Draft', 'Published', 'Closed', 'Archived'], default: 'Draft' },
    maxApplicationsPerStudent: { type: Number, default: 3, min: 1 },
    // Thresholds are copied onto each placement when it is created (M03-BR7)
    attendanceThreshold: { type: Number, default: 75, min: 0, max: 100 },
    passThreshold: { type: Number, default: 60, min: 0, max: 100 },
    closedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// At most one Published season at any time (M03-BR2)
seasonSchema.index({ status: 1 }, { unique: true, partialFilterExpression: { status: 'Published' } });

module.exports = mongoose.model('Season', seasonSchema);
