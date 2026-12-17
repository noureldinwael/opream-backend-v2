'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const questionSchema = new Schema({
  questionText: { type: String, required: true },
  type: { type: String, enum: ['MCQ', 'TrueFalse', 'ShortAnswer'], required: true },
  options: { type: [String], default: [] },
  // Never sent to students. Stripped in controllers/examController.js
  correctAnswer: { type: String, default: null },
  points: { type: Number, default: 1, min: 0 },
});

const examSchema = new Schema(
  {
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    opportunity: { type: Schema.Types.ObjectId, ref: 'Opportunity', required: true, index: true },
    title: { type: String, required: true, trim: true },
    durationMinutes: { type: Number, required: true, min: 1 },
    status: { type: String, enum: ['Draft', 'Published'], default: 'Draft' },
    questions: { type: [questionSchema], select: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Exam', examSchema);
