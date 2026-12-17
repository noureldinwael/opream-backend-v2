'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const interviewSchema = new Schema(
  {
    application: { type: Schema.Types.ObjectId, ref: 'Application', required: true, index: true },
    opportunity: { type: Schema.Types.ObjectId, ref: 'Opportunity', required: true },
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    student: { type: Schema.Types.ObjectId, ref: 'Student', required: true, index: true },
    interviewer: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    scheduledAt: { type: Date, required: true },
    durationMinutes: { type: Number, default: 30, min: 5 },
    status: { type: String, enum: ['Scheduled', 'Completed', 'Cancelled'], default: 'Scheduled' },
    studentConfirmed: { type: Boolean, default: false },
    // Student may request one reschedule only (M09-BR5)
    rescheduleRequest: {
      used: { type: Boolean, default: false },
      proposedAt: { type: Date, default: null },
      reason: { type: String, default: null },
    },
    evaluation: {
      score: { type: Number, default: null },
      notes: { type: String, default: null },
      submittedAt: { type: Date, default: null },
      submittedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    },
  },
  { timestamps: true }
);

interviewSchema.index({ interviewer: 1, scheduledAt: 1 });

module.exports = mongoose.model('Interview', interviewSchema);
