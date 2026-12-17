'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const attendanceSchema = new Schema(
  {
    session: { type: Schema.Types.ObjectId, ref: 'Session', required: true, index: true },
    student: { type: Schema.Types.ObjectId, ref: 'Student', required: true, index: true },
    placement: { type: Schema.Types.ObjectId, ref: 'Placement', required: true, index: true },
    status: { type: String, enum: ['Present', 'Late', 'Absent', 'Excused'], default: 'Absent' },
    checkInTime: { type: Date, default: null },
    checkOutTime: { type: Date, default: null },
    checkInLocation: {
      type: { type: String, enum: ['Point'], default: 'Point' },
      coordinates: { type: [Number], default: undefined },
    },
    distanceMeters: { type: Number, default: null },
    accuracyMeters: { type: Number, default: null },
    isMockLocation: { type: Boolean, default: false },
    deviceId: { type: String, default: null },
    markedBy: { type: String, enum: ['QR_GPS', 'Manual', 'System'], default: 'QR_GPS' },
    manualReason: { type: String, default: null },

    excuse: {
      reason: { type: String, default: null },
      submittedAt: { type: Date, default: null },
      status: { type: String, enum: ['None', 'Pending', 'Approved', 'Rejected'], default: 'None' },
      decidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    },
    correction: {
      requestedAt: { type: Date, default: null },
      reason: { type: String, default: null },
      requestedStatus: { type: String, enum: ['Present', 'Late', 'Absent', 'Excused', null], default: null },
      status: { type: String, enum: ['None', 'Pending', 'Approved', 'Rejected'], default: 'None' },
      decidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    },
  },
  { timestamps: true }
);

attendanceSchema.index({ session: 1, student: 1 }, { unique: true });
attendanceSchema.index({ session: 1, deviceId: 1 });

module.exports = mongoose.model('Attendance', attendanceSchema);
