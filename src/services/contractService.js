'use strict';

const Company = require('../models/Company');
const { assertTransition } = require('./stateMachines');
const { badRequest, conflict } = require('../utils/errors');
const { requireFields, toDate, toNumber, text } = require('../utils/validate');
const { DAY_MS } = require('../utils/dates');

const REASON_REQUIRED = new Set(['Suspended', 'Terminated', 'Expired']);

// Contract details are required to activate a contract (M04-BR1)
function parseContractInput(body) {
  requireFields(body, ['contractNumber', 'agreedCapacity', 'startDate', 'endDate']);
  const startDate = toDate(body.startDate, 'startDate');
  const endDate = toDate(body.endDate, 'endDate');
  if (endDate <= startDate) throw badRequest('endDate must be after startDate', 'INVALID_DATE_RANGE');
  return {
    contractNumber: text(body.contractNumber, 'contractNumber', { max: 64 }),
    agreedCapacity: toNumber(body.agreedCapacity, 'agreedCapacity', { min: 0, max: 100000, int: true }),
    startDate,
    endDate,
  };
}

// Activating a company (Under Review -> Approved) also activates its contract (Draft -> Active).
async function activateCompanyContract(company, input) {
  assertTransition('company', company.status, 'Approved');
  assertTransition('contract', company.contract.status, 'Active');
  Object.assign(company.contract, input, { status: 'Active', statusReason: null, statusChangedAt: new Date(), warningsSent: [] });
  company.status = 'Approved';
  company.rejectionReason = null;
  await company.save();
  return company;
}

async function changeContractStatus(company, to, reason) {
  assertTransition('contract', company.contract.status, to);
  if (REASON_REQUIRED.has(to) && !reason) throw badRequest(`A reason is required to set status ${to}`, 'REASON_REQUIRED');
  company.contract.status = to;
  company.contract.statusReason = reason || null;
  company.contract.statusChangedAt = new Date();
  await company.save();
  return company;
}

// Renewal: an Expired contract is re-activated with a new end date (same rules as activation)
async function renewContract(company, endDate) {
  assertTransition('contract', company.contract.status, 'Active');
  const end = toDate(endDate, 'endDate');
  if (end <= new Date()) throw badRequest('Renewal end date must be in the future', 'INVALID_DATE_RANGE');
  company.contract.endDate = end;
  company.contract.status = 'Active';
  company.contract.statusReason = null;
  company.contract.statusChangedAt = new Date();
  company.contract.warningsSent = [];
  await company.save();
  return company;
}

// Used by the nightly job: returns the expiry actions taken
async function runContractExpiry(now = new Date()) {
  const actions = { expired: [], warned: [] };
  const companies = await Company.find({ 'contract.status': 'Active' });

  for (const company of companies) {
    const end = company.contract.endDate;
    if (!end) continue;
    if (end <= now) {
      company.contract.status = 'Expired';
      company.contract.statusReason = 'Contract end date reached';
      company.contract.statusChangedAt = now;
      await company.save();
      actions.expired.push(String(company._id));
      continue;
    }
    const daysLeft = Math.ceil((end.getTime() - now.getTime()) / DAY_MS);
    const due = [30, 14, 7].filter((d) => daysLeft <= d && !company.contract.warningsSent.includes(d));
    if (due.length) {
      company.contract.warningsSent.push(...due);
      await company.save();
      actions.warned.push({ companyId: String(company._id), days: Math.min(...due) });
    }
  }
  return actions;
}

module.exports = {
  parseContractInput,
  activateCompanyContract,
  changeContractStatus,
  renewContract,
  runContractExpiry,
  REASON_REQUIRED,
};
