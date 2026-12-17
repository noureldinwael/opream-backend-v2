'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

// Each rotating QR token (jti) can be redeemed once. Documents expire with the token.
const usedQrTokenSchema = new Schema({
  jti: { type: String, required: true, unique: true },
  session: { type: Schema.Types.ObjectId, ref: 'Session', required: true },
  student: { type: Schema.Types.ObjectId, ref: 'Student', required: true },
  expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
});

module.exports = mongoose.model('UsedQrToken', usedQrTokenSchema);
