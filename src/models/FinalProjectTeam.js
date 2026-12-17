'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const finalProjectTeamSchema = new Schema(
  {
    project: { type: Schema.Types.ObjectId, ref: 'FinalProject', required: true, index: true },
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    name: { type: String, required: true, trim: true },
    members: {
      type: [{
        student: { type: Schema.Types.ObjectId, ref: 'Student', required: true },
        placement: { type: Schema.Types.ObjectId, ref: 'Placement', required: true },
        // Individual adjustment in percent, limited to +/-20 (M18-BR5)
        adjustmentPct: { type: Number, default: 0, min: -20, max: 20 },
        adjustmentReason: { type: String, default: null },
      }],
      default: [],
    },
    lockedAt: { type: Date, default: null }, // membership locks after the first milestone (M18-BR3)
    submission: {
      url: { type: String, default: null },
      submittedAt: { type: Date, default: null },
      submittedBy: { type: Schema.Types.ObjectId, ref: 'Student', default: null },
    },
    score: { type: Number, min: 0, max: 100, default: null },
    feedback: { type: String, default: null },
    gradedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

finalProjectTeamSchema.index({ project: 1, 'members.student': 1 });

module.exports = mongoose.model('FinalProjectTeam', finalProjectTeamSchema);
