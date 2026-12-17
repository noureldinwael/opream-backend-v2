'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

// Company record and its contract. Contract status machine is enforced in services/contractService.js
const companySchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    taxId: { type: String, required: true, unique: true, trim: true },
    status: {
      type: String,
      enum: ['Draft', 'Under Review', 'Approved', 'Rejected'],
      default: 'Draft',
    },
    rejectionReason: { type: String, default: null },

    contract: {
      contractNumber: { type: String, default: null },
      agreedCapacity: { type: Number, min: 0, default: 0 },
      startDate: { type: Date, default: null },
      endDate: { type: Date, default: null },
      status: {
        type: String,
        enum: ['Draft', 'Active', 'Suspended', 'Expired', 'Terminated'],
        default: 'Draft',
      },
      statusReason: { type: String, default: null },
      statusChangedAt: { type: Date, default: null },
      warningsSent: { type: [Number], default: [] }, // 30 / 14 / 7 day expiry warnings already sent
    },

    storageQuotaBytes: { type: Number, default: 500 * 1024 * 1024 },
    storageUsedBytes: { type: Number, default: 0 },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Company', companySchema);
