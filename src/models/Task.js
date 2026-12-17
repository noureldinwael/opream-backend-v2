'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const taskSchema = new Schema(
  {
    placement: { type: Schema.Types.ObjectId, ref: 'Placement', required: true, index: true },
    mentor: { type: Schema.Types.ObjectId, ref: 'Mentor', required: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, required: true },
    maxScore: { type: Number, required: true, default: 100, min: 1 },
    weight: { type: Number, required: true, min: 0, max: 100 }, // percent of the placement grade
    dueDate: { type: Date, required: true },
    allowLateSubmission: { type: Boolean, default: false },
    status: { type: String, enum: ['Open', 'Closed'], default: 'Open' },
  },
  { timestamps: true }
);

taskSchema.add({
  company_id: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
});

module.exports = mongoose.model('Task', taskSchema);
