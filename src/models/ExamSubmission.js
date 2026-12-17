'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const examSubmissionSchema = new Schema(
  {
    exam: { type: Schema.Types.ObjectId, ref: 'Exam', required: true, index: true },
    student: { type: Schema.Types.ObjectId, ref: 'Student', required: true },
    startedAt: { type: Date, required: true },
    // Server-authoritative deadline: startedAt + duration (+ small latency grace)
    deadline: { type: Date, required: true },
    answers: {
      type: [{ questionId: Schema.Types.ObjectId, studentAnswer: String, savedAt: Date }],
      default: [],
    },
    // Manual scores for ShortAnswer questions, keyed by questionId
    manualScores: {
      type: [{ questionId: Schema.Types.ObjectId, score: Number, gradedBy: Schema.Types.ObjectId }],
      default: [],
    },
    autoScore: { type: Number, default: 0 },
    score: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ['InProgress', 'Submitted', 'AutoSubmitted', 'PendingReview', 'Graded'],
      default: 'InProgress',
    },
    submittedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// One attempt per student per exam; blocks double-start races (TC-M08 double click)
examSubmissionSchema.index({ exam: 1, student: 1 }, { unique: true });

module.exports = mongoose.model('ExamSubmission', examSubmissionSchema);
