'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const finalProjectSchema = new Schema(
  {
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    opportunity: { type: Schema.Types.ObjectId, ref: 'Opportunity', default: null },
    track: { type: String, required: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, required: true },
    deadline: { type: Date, required: true },
    // Rubric weights must sum to 100 (M18 validation)
    rubric: {
      type: [{ name: { type: String, required: true }, weight: { type: Number, required: true, min: 0, max: 100 } }],
      default: [],
    },
    milestones: {
      type: [{
        title: { type: String, required: true },
        dueDate: { type: Date, required: true },
        completedAt: { type: Date, default: null },
      }],
      default: [],
    },
    extensions: {
      type: [{ teamId: Schema.Types.ObjectId, newDeadline: Date, reason: String, grantedBy: Schema.Types.ObjectId }],
      default: [],
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model('FinalProject', finalProjectSchema);
