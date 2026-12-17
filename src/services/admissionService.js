'use strict';

const Application = require('../models/Application');
const Offer = require('../models/Offer');
const TrackSeat = require('../models/TrackSeat');
const config = require('../config');
const { assertTransition } = require('./stateMachines');
const { notify } = require('./notificationService');
const { conflict, badRequest } = require('../utils/errors');
const { addDays } = require('../utils/dates');

// Create/refresh one TrackSeat document per track. Called when an opportunity is published.
async function ensureTrackSeats(opportunity) {
  for (const track of opportunity.tracks) {
    await TrackSeat.updateOne(
      { opportunity: opportunity._id, track: track._id },
      { $set: { seats: track.seats }, $setOnInsert: { reserved: 0 } },
      { upsert: true }
    );
  }
}

// Atomic reservation: succeeds only if a seat is free at the moment of the write (M10-BR8)
async function reserveSeat(opportunityId, trackId) {
  const res = await TrackSeat.updateOne(
    { opportunity: opportunityId, track: trackId, $expr: { $lt: ['$reserved', '$seats'] } },
    { $inc: { reserved: 1 } }
  );
  return res.modifiedCount === 1;
}

async function releaseSeat(opportunityId, trackId) {
  await TrackSeat.updateOne(
    { opportunity: opportunityId, track: trackId, reserved: { $gt: 0 } },
    { $inc: { reserved: -1 } }
  );
}

async function seatBoard(opportunityId) {
  const seats = await TrackSeat.find({ opportunity: opportunityId }).lean();
  return seats.map((s) => ({ trackId: s.track, seats: s.seats, reserved: s.reserved, remaining: s.seats - s.reserved }));
}

// Company decision on a pending application: accept (creates an offer and reserves a seat),
// waitlist, or reject with a reason code.
async function decide({ application, decision, actor, rejectionCode, note }) {
  if (decision === 'accept') {
    assertTransition('application', application.status, 'Offered');
    const reserved = await reserveSeat(application.opportunity, application.track);
    if (!reserved) throw conflict('No seats remain on this track', 'NO_SEATS');
    try {
      await createOffer(application);
    } catch (err) {
      await releaseSeat(application.opportunity, application.track);
      throw err;
    }
    application.status = 'Offered';
  } else if (decision === 'waitlist') {
    assertTransition('application', application.status, 'Waitlisted');
    application.status = 'Waitlisted';
  } else if (decision === 'reject') {
    assertTransition('application', application.status, 'Rejected');
    if (!rejectionCode) throw badRequest('A rejection reason code is required', 'REASON_REQUIRED');
    application.status = 'Rejected';
    application.rejectionCode = rejectionCode;
    application.rejectionNote = note || null;
  } else {
    throw badRequest('decision must be accept, waitlist or reject', 'INVALID_VALUE');
  }
  application.notes.push({ by: actor.id, text: `Decision: ${decision}${note ? ` - ${note}` : ''}` });
  await application.save();
  return application;
}

async function createOffer(application) {
  return Offer.create({
    application: application._id,
    student: application.student,
    opportunity: application.opportunity,
    season: application.season,
    track: application.track,
    expiresAt: addDays(new Date(), config.admissions.offerTtlDays),
    status: 'Pending',
  });
}

async function notifyStudentOfOffer(offer) {
  const Student = require('../models/Student');
  const student = await Student.findById(offer.student).select('user');
  if (student && student.user) {
    await notify({
      userIds: [student.user],
      category: 'offer_received',
      title: 'You have a training offer',
      body: `Please respond before ${offer.expiresAt.toISOString().slice(0, 10)}`,
      link: `/offers/${offer._id}`,
    });
  }
}

async function acceptOffer(offer) {
  assertTransition('offer', offer.status, 'Accepted');
  try {
    offer.status = 'Accepted';
    offer.decidedAt = new Date();
    await offer.save();
  } catch (err) {
    if (err.code === 11000) throw conflict('You already accepted an offer this season', 'ALREADY_ACCEPTED');
    throw err;
  }
  await Application.updateOne({ _id: offer.application }, { $set: { status: 'Accepted' } });
  return offer;
}

// Declining or expiring releases the seat and promotes the next waitlisted student (M10)
async function closeOffer(offer, nextOfferStatus) {
  assertTransition('offer', offer.status, nextOfferStatus);
  offer.status = nextOfferStatus;
  offer.decidedAt = new Date();
  await offer.save();
  await Application.updateOne(
    { _id: offer.application },
    { $set: { status: 'Withdrawn', rejectionNote: `Offer ${nextOfferStatus.toLowerCase()}` } }
  );
  await releaseSeat(offer.opportunity, offer.track);
  if (config.admissions.autoPromote) await promoteFromWaitlist(offer.opportunity, offer.track);
}

async function promoteFromWaitlist(opportunityId, trackId) {
  const next = await Application.findOne({ opportunity: opportunityId, track: trackId, status: 'Waitlisted' }).sort({ createdAt: 1 });
  if (!next) return null;
  const reserved = await reserveSeat(opportunityId, trackId);
  if (!reserved) return null;
  next.status = 'Offered';
  next.notes.push({ by: null, text: 'Auto-promoted from waitlist' });
  await next.save();
  const offer = await createOffer(next);
  await notifyStudentOfOffer(offer);
  return offer;
}

// Nightly/periodic: expire pending offers past their deadline
async function expirePendingOffers(now = new Date()) {
  const due = await Offer.find({ status: 'Pending', expiresAt: { $lte: now } });
  for (const offer of due) {
    await closeOffer(offer, 'Expired');
  }
  return due.length;
}

module.exports = {
  ensureTrackSeats,
  reserveSeat,
  releaseSeat,
  seatBoard,
  decide,
  acceptOffer,
  closeOffer,
  promoteFromWaitlist,
  expirePendingOffers,
  notifyStudentOfOffer,
};
