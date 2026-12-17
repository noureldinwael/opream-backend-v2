'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

const PLACEMENT_STATUSES = [
  'Pending_College_Approval', 'Active', 'Rejected', 'Cancelled', 'Terminated', 'Completed', 'Transferred',
];

const placementSchema = new Schema(
  {
    student: { type: Schema.Types.ObjectId, ref: 'Student', required: true, index: true },
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    opportunity: { type: Schema.Types.ObjectId, ref: 'Opportunity', default: null },
    season: { type: Schema.Types.ObjectId, ref: 'Season', default: null },
    mentor: { type: Schema.Types.ObjectId, ref: 'Mentor', required: true, index: true },
    track: { type: String, required: true },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    status: { type: String, enum: PLACEMENT_STATUSES, default: 'Pending_College_Approval', index: true },

    // Frozen at placement time (M03-BR7)
    attendanceThreshold: { type: Number, default: 75 },
    passThreshold: { type: Number, default: 60 },

    rejectionReason: { type: String, default: null },
    cancelReason: { type: String, default: null },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    approvedAt: { type: Date, default: null },

    // Transfer chain keeps history; attendance and tasks stay attached to the chain (M11-BR6)
    previousPlacement: { type: Schema.Types.ObjectId, ref: 'Placement', default: null },
    transferredTo: { type: Schema.Types.ObjectId, ref: 'Placement', default: null },
  },
  { timestamps: true }
);

// At most one Active placement per student (M11-BR2)
placementSchema.index(
  { student: 1 },
  { unique: true, partialFilterExpression: { status: 'Active' }, name: 'one_active_placement_per_student' }
);

placementSchema.statics.STATUSES = PLACEMENT_STATUSES;

module.exports = mongoose.model('Placement', placementSchema);
