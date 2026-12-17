'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const announcementSchema = new Schema(
  {
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', default: null, index: true },
    author: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    audience: {
      kind: { type: String, enum: ['students', 'mentors'], required: true },
      opportunity: { type: Schema.Types.ObjectId, ref: 'Opportunity', default: null },
    },
    title: { type: String, required: true, maxlength: 160 },
    body: { type: String, required: true, maxlength: 4000 },
    recipientCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Announcement', announcementSchema);
