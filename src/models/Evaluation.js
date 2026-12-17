'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

// One evaluation per placement. Totals are always computed server-side (M17-BR3).
const evaluationSchema = new Schema(
  {
    placement: { type: Schema.Types.ObjectId, ref: 'Placement', required: true, unique: true },
    student: { type: Schema.Types.ObjectId, ref: 'Student', required: true },
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    criteria: {
      type: [{
        name: { type: String, required: true },
        score: { type: Number, required: true, min: 1, max: 5 },
        comment: { type: String, default: null },
      }],
      default: [],
    },
    breakdown: {
      tasks: { type: Number, default: 0 },
      project: { type: Number, default: 0 },
      behaviour: { type: Number, default: 0 },
      attendance: { type: Number, default: 0 },
    },
    computedScore: { type: Number, default: 0 },
    collegeAdjustment: { type: Number, default: 0 },
    adjustmentReason: { type: String, default: null },
    finalScore: { type: Number, default: 0 },
    isPassed: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ['Draft', 'Sent_To_College', 'Returned', 'Approved', 'Failed'],
      default: 'Draft',
    },
    computedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

evaluationSchema.add({
  approvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  approvedAt: { type: Date, default: null },
});

module.exports = mongoose.model('Evaluation', evaluationSchema);
