'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

// College <-> Company conversation. Restricted threads are visible only to participants (M20-BR4).
const threadSchema = new Schema(
  {
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    subject: { type: String, required: true, trim: true },
    participants: { type: [Schema.Types.ObjectId], ref: 'User', default: [] },
    restricted: { type: Boolean, default: false },
    isTicket: { type: Boolean, default: false },
    ticketStatus: { type: String, enum: ['Open', 'InProgress', 'Resolved'], default: 'Open' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    lastMessageAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Thread', threadSchema);
