'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const materialSchema = new Schema(
  {
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    opportunity: { type: Schema.Types.ObjectId, ref: 'Opportunity', required: true, index: true },
    title: { type: String, required: true, trim: true },
    kind: { type: String, enum: ['file', 'link'], required: true },
    link: { type: String, default: null },
    storageKey: { type: String, default: null },
    mimeType: { type: String, default: null },
    sizeBytes: { type: Number, default: 0 },
    sha256: { type: String, default: null },
    visibleFrom: { type: Date, default: Date.now },
    scanStatus: { type: String, enum: ['Pending', 'Clean', 'Infected', 'Skipped'], default: 'Pending' },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    archived: { type: Boolean, default: false },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Material', materialSchema);
