'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

// Messages are never hard-deleted. Retraction hides the body but keeps the original (M20-BR3).
const messageSchema = new Schema(
  {
    thread: { type: Schema.Types.ObjectId, ref: 'Thread', required: true, index: true },
    sender: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    body: { type: String, required: true, maxlength: 4000 },
    retracted: { type: Boolean, default: false },
    retractedAt: { type: Date, default: null },
    originalBody: { type: String, default: null, select: false },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Message', messageSchema);
