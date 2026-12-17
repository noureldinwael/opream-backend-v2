'use strict';

const { conflict } = require('../utils/errors');

// Allowed transitions per entity. Anything not listed is rejected (no skipping states).
const MACHINES = {
  opportunity: {
    'Draft': ['Pending Approval'],
    'Pending Approval': ['Published', 'Returned', 'Rejected'],
    'Returned': ['Pending Approval', 'Closed'],
    'Published': ['Paused', 'Closed'],
    'Paused': ['Published', 'Closed'],
    'Rejected': [],
    'Closed': [],
  },
  contract: {
    'Draft': ['Active'],
    'Active': ['Suspended', 'Terminated', 'Expired'],
    'Suspended': ['Active', 'Terminated'],
    'Expired': ['Active', 'Terminated'],
    'Terminated': [],
  },
  company: {
    'Draft': ['Under Review'],
    'Under Review': ['Approved', 'Rejected'],
    'Rejected': ['Under Review'],
    'Approved': [],
  },
  season: {
    'Draft': ['Published'],
    'Published': ['Closed'],
    'Closed': ['Archived'],
    'Archived': [],
  },
  application: {
    'Pending': ['Offered', 'Waitlisted', 'Rejected', 'Withdrawn'],
    'Waitlisted': ['Offered', 'Rejected', 'Withdrawn'],
    'Offered': ['Accepted', 'Withdrawn'],
    'Accepted': [],
    'Rejected': [],
    'Withdrawn': [],
  },
  offer: {
    'Pending': ['Accepted', 'Declined', 'Expired', 'Withdrawn'],
    'Accepted': [],
    'Declined': [],
    'Expired': [],
    'Withdrawn': [],
  },
  placement: {
    'Pending_College_Approval': ['Active', 'Rejected'],
    'Active': ['Completed', 'Terminated', 'Cancelled', 'Transferred'],
    'Rejected': [],
    'Cancelled': [],
    'Terminated': [],
    'Completed': [],
    'Transferred': [],
  },
  interview: {
    'Scheduled': ['Completed', 'Cancelled'],
    'Completed': [],
    'Cancelled': [],
  },
  report: {
    'Pending': ['Approved', 'Returned', 'PendingLateApproval'],
    'PendingLateApproval': ['Approved', 'Returned'],
    'Returned': ['Pending'],
    'Approved': [],
  },
  evaluation: {
    'Draft': ['Sent_To_College', 'Failed'],
    'Sent_To_College': ['Approved', 'Returned'],
    'Returned': ['Sent_To_College'],
    'Approved': [],
    'Failed': [],
  },
  examSubmission: {
    'InProgress': ['Submitted', 'AutoSubmitted'],
    'Submitted': ['PendingReview', 'Graded'],
    'AutoSubmitted': ['PendingReview', 'Graded'],
    'PendingReview': ['Graded'],
    'Graded': [],
  },
};

function canTransition(machine, from, to) {
  const table = MACHINES[machine];
  if (!table) throw new Error(`Unknown state machine: ${machine}`);
  return Array.isArray(table[from]) && table[from].includes(to);
}

function assertTransition(machine, from, to) {
  if (!canTransition(machine, from, to)) {
    throw conflict(`Cannot move ${machine} from "${from}" to "${to}"`, 'INVALID_TRANSITION');
  }
  return to;
}

module.exports = { MACHINES, canTransition, assertTransition };
