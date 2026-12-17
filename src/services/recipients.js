'use strict';

const Application = require('../models/Application');
const Placement = require('../models/Placement');
const Opportunity = require('../models/Opportunity');
const Student = require('../models/Student');
const Mentor = require('../models/Mentor');
const { badRequest } = require('../utils/errors');

const LIVE_APPLICATION = ['Pending', 'Waitlisted', 'Offered', 'Accepted'];

// Students a company may see: placed with it, or in a live application to one of its opportunities.
async function studentIdsForCompany(companyId) {
  const placed = await Placement.find({ company_id: companyId, status: { $in: ['Active', 'Completed'] } }).select('student').lean();
  const oppIds = (await Opportunity.find({ company_id: companyId }).select('_id').lean()).map((o) => o._id);
  const applied = await Application.find({ opportunity: { $in: oppIds }, status: { $in: LIVE_APPLICATION } }).select('student').lean();
  return [...new Set([...placed, ...applied].map((x) => String(x.student)))];
}

// Returns user ids for an audience. companyId null = College (all students).
async function resolveRecipients({ companyId, kind, opportunityId }) {
  if (kind === 'mentors') {
    if (!companyId) throw badRequest('Mentor announcements need a company', 'COMPANY_REQUIRED');
    return (await Mentor.find({ company_id: companyId, isActive: true }).select('user').lean()).map((m) => m.user);
  }
  let studentIds = null;
  if (opportunityId) {
    studentIds = (await Application.find({ opportunity: opportunityId, status: { $in: LIVE_APPLICATION } }).select('student').lean()).map((a) => String(a.student));
  } else if (companyId) {
    studentIds = await studentIdsForCompany(companyId);
  }
  const filter = { isArchived: false, user: { $ne: null } };
  if (studentIds) filter._id = { $in: studentIds };
  return (await Student.find(filter).select('user').lean()).map((s) => s.user);
}

module.exports = { studentIdsForCompany, resolveRecipients, LIVE_APPLICATION };
