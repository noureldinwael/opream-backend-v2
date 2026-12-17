'use strict';

const Company = require('../models/Company');
const User = require('../models/User');
const asyncHandler = require('../utils/asyncHandler');
const { assertTransition } = require('../services/stateMachines');
const { activateCompanyContract, changeContractStatus, renewContract, parseContractInput, REASON_REQUIRED } = require('../services/contractService');
const { createInvitedUser } = require('./authController');
const { notify } = require('../services/notificationService');
const { badRequest, conflict, forbidden, notFound } = require('../utils/errors');
const { requireFields, text, paging, objectId } = require('../utils/validate');
const { audit } = require('../utils/audit');
const { findScoped } = require('../utils/db');
const { companyScope } = require('../middlewares/auth');

const view = (c) => ({
  id: String(c._id),
  name: c.name,
  taxId: c.taxId,
  status: c.status,
  rejectionReason: c.rejectionReason,
  contract: c.contract ? {
    contractNumber: c.contract.contractNumber,
    agreedCapacity: c.contract.agreedCapacity,
    startDate: c.contract.startDate,
    endDate: c.contract.endDate,
    status: c.contract.status,
    statusReason: c.contract.statusReason,
  } : null,
  storage: { usedBytes: c.storageUsedBytes, quotaBytes: c.storageQuotaBytes },
});

// Company-scoped users only see their own company (404 otherwise)
async function loadCompany(actor, id) {
  return findScoped(Company.findOne({ _id: objectId(id), ...companyScope(actor) }), 'Company not found');
}

// GET /api/companies
const listCompanies = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const filter = { ...companyScope(req.actor) };
  if (req.query.status) filter.status = req.query.status;
  const [items, total] = await Promise.all([
    Company.find(filter).sort({ name: 1 }).skip(skip).limit(limit),
    Company.countDocuments(filter),
  ]);
  res.json({ page, limit, total, items: items.map(view) });
});

// POST /api/companies  (College admin registers a company; it starts as Draft)
const createCompany = asyncHandler(async (req, res) => {
  requireFields(req.body, ['name', 'taxId']);
  const company = await Company.create({ name: text(req.body.name, 'name', { max: 160 }), taxId: text(req.body.taxId, 'taxId', { max: 40 }) });
  await audit({ actor: req.actor, action: 'COMPANY_CREATED', entity: 'Company', entityId: company._id, after: view(company) });
  res.status(201).json(view(company));
});

// GET /api/companies/:id
const getCompany = asyncHandler(async (req, res) => {
  res.json(view(await loadCompany(req.actor, req.params.id)));
});

// PATCH /api/companies/:id  (College admin only: legal identity is read-only for companies, M05-BR1)
const updateCompany = asyncHandler(async (req, res) => {
  const company = await loadCompany(req.actor, req.params.id);
  if (company.status === 'Approved') throw conflict('Legal identity of an approved company cannot be changed here', 'COMPANY_APPROVED');
  const before = view(company);
  if (req.body.name !== undefined) company.name = text(req.body.name, 'name', { max: 160 });
  if (req.body.taxId !== undefined) company.taxId = text(req.body.taxId, 'taxId', { max: 40 });
  await company.save();
  await audit({ actor: req.actor, action: 'COMPANY_UPDATED', entity: 'Company', entityId: company._id, before, after: view(company) });
  res.json(view(company));
});

// POST /api/companies/:id/submit-review
const submitForReview = asyncHandler(async (req, res) => {
  const company = await loadCompany(req.actor, req.params.id);
  assertTransition('company', company.status, 'Under Review');
  company.status = 'Under Review';
  await company.save();
  await audit({ actor: req.actor, action: 'COMPANY_SUBMITTED', entity: 'Company', entityId: company._id });
  res.json(view(company));
});

// POST /api/companies/:id/approve
// Body: contract details + the first company admin account. Activates the contract and sends the activation email (M04-BR9).
const approveCompany = asyncHandler(async (req, res) => {
  const company = await loadCompany(req.actor, req.params.id);
  requireFields(req.body, ['adminEmail', 'adminFirstName', 'adminLastName']);
  const contract = parseContractInput(req.body);
  const adminEmail = text(req.body.adminEmail, 'adminEmail', { max: 254 }).toLowerCase();
  if (await User.exists({ account: adminEmail })) throw conflict('An account with this email already exists', 'DUPLICATE');

  await activateCompanyContract(company, contract);
  const admin = await createInvitedUser({
    firstName: text(req.body.adminFirstName, 'adminFirstName', { max: 60 }),
    lastName: text(req.body.adminLastName, 'adminLastName', { max: 60 }),
    account: adminEmail,
    role: 'company_admin',
    companyId: company._id,
  });
  await audit({ actor: req.actor, action: 'COMPANY_APPROVED', entity: 'Company', entityId: company._id, after: { contract: view(company).contract, adminId: String(admin._id) } });
  res.json({ company: view(company), adminAccount: adminEmail });
});

// POST /api/companies/:id/reject  { reason }
const rejectCompany = asyncHandler(async (req, res) => {
  const company = await loadCompany(req.actor, req.params.id);
  assertTransition('company', company.status, 'Rejected');
  company.status = 'Rejected';
  company.rejectionReason = text(req.body.reason, 'reason', { max: 1000 });
  await company.save();
  await audit({ actor: req.actor, action: 'COMPANY_REJECTED', entity: 'Company', entityId: company._id, after: { reason: company.rejectionReason } });
  res.json(view(company));
});

async function notifyCompanyAdmins(company, title, body) {
  const admins = await User.find({ role: 'company_admin', company_id: company._id }).select('_id');
  await notify({ userIds: admins.map((a) => a._id), category: 'contract_status', title, body });
}

// POST /api/companies/:id/contract/:action   action: suspend | terminate | reactivate | renew
const contractAction = asyncHandler(async (req, res) => {
  const company = await loadCompany(req.actor, req.params.id);
  const { action } = req.params;
  const reason = req.body.reason ? text(req.body.reason, 'reason', { max: 500 }) : null;
  let updated;
  if (action === 'suspend') updated = await changeContractStatus(company, 'Suspended', reason);
  else if (action === 'terminate') updated = await changeContractStatus(company, 'Terminated', reason);
  else if (action === 'reactivate') updated = await changeContractStatus(company, 'Active', reason);
  else if (action === 'renew') updated = await renewContract(company, req.body.endDate);
  else throw notFound('Unknown contract action');

  await audit({ actor: req.actor, action: `CONTRACT_${action.toUpperCase()}`, entity: 'Company', entityId: company._id, after: { status: updated.contract.status, reason } });
  await notifyCompanyAdmins(company, `Contract ${updated.contract.status.toLowerCase()}`, reason || '');
  res.json(view(updated));
});

module.exports = {
  listCompanies, createCompany, getCompany, updateCompany, submitForReview, approveCompany,
  rejectCompany, contractAction, loadCompany, view, REASON_REQUIRED, forbidden, badRequest,
};
