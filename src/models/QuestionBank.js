'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

// Reusable exam questions owned by a company. Exams copy questions from here when they are created.
const questionBankSchema = new Schema(
  {
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    subject: { type: String, default: '', trim: true, maxlength: 120 },
    questionText: { type: String, required: true },
    type: { type: String, enum: ['MCQ', 'TrueFalse', 'ShortAnswer'], required: true },
    options: { type: [String], default: [] },
    correctAnswer: { type: String, default: null }, // never returned to students
    points: { type: Number, default: 1, min: 0 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('QuestionBank', questionBankSchema);
