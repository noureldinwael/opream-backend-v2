'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;
const ROLES = ['admin', 'company_admin', 'mentor', 'student'];

const userSchema = new Schema(
  {
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, required: true, trim: true },
    account: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, select: false, default: null },
    role: { type: String, enum: ROLES, required: true },
    // Tenant key for company-scoped roles (company_admin, mentor). Null for admin and student.
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', default: null, index: true },
    status: { type: String, enum: ['Pending', 'Active', 'Suspended'], default: 'Pending' },

    loginAttempts: { type: Number, default: 0 },
    lockUntil: { type: Date, default: null },

    refreshTokenHash: { type: String, select: false, default: null },
    activationTokenHash: { type: String, select: false, default: null },
    activationExpires: { type: Date, select: false, default: null },
    passwordResetTokenHash: { type: String, select: false, default: null },
    passwordResetExpires: { type: Date, select: false, default: null },
    passwordChangedAt: { type: Date, default: null },

    notificationPrefs: { type: Map, of: Boolean, default: {} },
  },
  { timestamps: true }
);

userSchema.statics.ROLES = ROLES;

module.exports = mongoose.model('User', userSchema);
