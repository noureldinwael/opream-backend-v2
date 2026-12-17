'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const dailyReportSchema = new Schema(
  {
    placement: { type: Schema.Types.ObjectId, ref: 'Placement', required: true, index: true },
    student: { type: Schema.Types.ObjectId, ref: 'Student', required: true },
    date: { type: Date, required: true }, // normalized to UTC midnight
    summary: { type: String, required: true },
    hoursWorked: { type: Number, required: true, min: 0, max: 24 },
    status: {
      type: String,
      enum: ['Pending', 'PendingLateApproval', 'Approved', 'Returned'],
      default: 'Pending',
    },
    submittedLate: { type: Boolean, default: false },
    mentorFeedback: { type: String, default: null },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    locked: { type: Boolean, default: false }, // approved reports cannot be edited (M16-BR4)
  },
  { timestamps: true }
);

// One report per student per date (M16)
dailyReportSchema.index({ student: 1, date: 1 }, { unique: true });

module.exports = mongoose.model('DailyReport', dailyReportSchema);
