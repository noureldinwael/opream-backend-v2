'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

// One document per opportunity track. Seat reservation is an atomic conditional $inc,
// so concurrent accepts can never oversubscribe a track (M10-BR8).
const trackSeatSchema = new Schema(
  {
    opportunity: { type: Schema.Types.ObjectId, ref: 'Opportunity', required: true },
    track: { type: Schema.Types.ObjectId, required: true },
    seats: { type: Number, required: true, min: 0 },
    reserved: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true }
);

trackSeatSchema.index({ opportunity: 1, track: 1 }, { unique: true });

module.exports = mongoose.model('TrackSeat', trackSeatSchema);
