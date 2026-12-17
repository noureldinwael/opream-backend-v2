'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const exportJobSchema = new Schema(
  {
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', default: null },
    type: { type: String, enum: ['students', 'placements', 'kpis', 'attendance', 'applications'], required: true },
    filters: { type: Schema.Types.Mixed, default: {} },
    status: { type: String, enum: ['Queued', 'Running', 'Done', 'Failed'], default: 'Queued', index: true },
    rowCount: { type: Number, default: 0 },
    filePath: { type: String, default: null },
    error: { type: String, default: null },
    delivery: { type: String, enum: ['inline', 'email'], default: 'inline' }, // email = link sent, not held inline
    completedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ExportJob', exportJobSchema);
