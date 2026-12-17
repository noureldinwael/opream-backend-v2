'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const submissionSchema = new Schema(
  {
    task: { type: Schema.Types.ObjectId, ref: 'Task', required: true },
    student: { type: Schema.Types.ObjectId, ref: 'Student', required: true },
    // Every resubmission is kept as a version (never overwritten)
    versions: {
      type: [{
        kind: { type: String, enum: ['link', 'text', 'file'], required: true },
        content: { type: String, required: true },
        submittedAt: { type: Date, default: Date.now },
        isLate: { type: Boolean, default: false },
      }],
      default: [],
    },
    score: { type: Number, default: null, min: 0 },
    feedback: { type: String, default: null },
    gradeHistory: {
      type: [{
        score: Number,
        feedback: String,
        by: Schema.Types.ObjectId,
        reason: String,
        at: { type: Date, default: Date.now },
      }],
      default: [],
    },
    gradedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    gradedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

submissionSchema.index({ task: 1, student: 1 }, { unique: true });

submissionSchema.add({
  placement: { type: Schema.Types.ObjectId, ref: 'Placement', required: true, index: true },
});

module.exports = mongoose.model('Submission', submissionSchema);
