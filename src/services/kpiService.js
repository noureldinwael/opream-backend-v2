'use strict';

const Placement = require('../models/Placement');
const Opportunity = require('../models/Opportunity');
const Student = require('../models/Student');
const Certificate = require('../models/Certificate');
const Violation = require('../models/Violation');
const Offer = require('../models/Offer');
const Application = require('../models/Application');
const { attendanceSummary } = require('./attendanceService');

// The same function serves College and Company views. Company views pass companyId, which
// scopes every count (M22-BR2: identical KPI values for identical filters).
async function kpis({ companyId = null }) {
  const scope = companyId ? { company_id: companyId } : {};

  const placementsByStatus = await Placement.aggregate([
    { $match: scope },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]);
  const byStatus = Object.fromEntries(placementsByStatus.map((p) => [p._id, p.count]));
  const placed = (byStatus.Active || 0) + (byStatus.Completed || 0);

  const oppScope = companyId ? { company_id: companyId, status: { $in: ['Published', 'Paused', 'Closed'] } } : { status: { $in: ['Published', 'Paused', 'Closed'] } };
  const seatAgg = await Opportunity.aggregate([
    { $match: oppScope },
    { $group: { _id: null, seats: { $sum: '$totalSeats' } } },
  ]);
  const publishedSeats = seatAgg.length ? seatAgg[0].seats : 0;

  const active = await Placement.find({ ...scope, status: 'Active' }).select('_id student attendanceThreshold company_id mentor track startDate endDate status');
  let attendanceSum = 0;
  let attendanceCount = 0;
  for (const p of active) {
    const s = await attendanceSummary(p);
    if (s.percentage !== null) {
      attendanceSum += s.percentage;
      attendanceCount += 1;
    }
  }

  const studentScope = companyId
    ? { _id: { $in: active.map((p) => p.student) } }
    : {};
  const atRisk = await Student.countDocuments({ ...studentScope, isAtRisk: true });
  const certificates = await Certificate.countDocuments({ status: 'Valid', ...(companyId ? { placement: { $in: await placementIds(companyId) } } : {}) });
  const openViolations = await Violation.countDocuments({ status: { $ne: 'Resolved' }, ...scope });

  const offers = companyId ? await Offer.countDocuments({ opportunity: { $in: await oppIds(companyId) } }) : await Offer.countDocuments({});
  const accepted = companyId ? await Offer.countDocuments({ status: 'Accepted', opportunity: { $in: await oppIds(companyId) } }) : await Offer.countDocuments({ status: 'Accepted' });
  const applications = companyId ? await Application.countDocuments({ opportunity: { $in: await oppIds(companyId) } }) : await Application.countDocuments({});

  return {
    placementRate: publishedSeats ? Math.round((placed / publishedSeats) * 1000) / 10 : null,
    placementsByStatus: byStatus,
    publishedSeats,
    averageAttendance: attendanceCount ? Math.round(attendanceSum / attendanceCount) : null,
    atRiskStudents: atRisk,
    certificatesIssued: certificates,
    openViolations,
    offerAcceptanceRate: offers ? Math.round((accepted / offers) * 1000) / 10 : null,
    applications,
  };
}

async function placementIds(companyId) {
  return (await Placement.find({ company_id: companyId }).select('_id')).map((p) => p._id);
}
async function oppIds(companyId) {
  return (await Opportunity.find({ company_id: companyId }).select('_id')).map((o) => o._id);
}

module.exports = { kpis };
