'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const violationSchema = new Schema(
  {
    placement: { type: Schema.Types.ObjectId, ref: 'Placement', required: true, index: true },
    student: { type: Schema.Types.ObjectId, ref: 'Student', required: true },
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    severity: { type: String, enum: ['Low', 'Medium', 'High'], required: true },
    description: { type: String, required: true },
    reportedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: ['Open', 'Escalated', 'Resolved'], default: 'Open' },
    escalatedAt: { type: Date, default: null },
    resolution: { type: String, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Violation', violationSchema);
