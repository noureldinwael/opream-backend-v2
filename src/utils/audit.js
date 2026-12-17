'use strict';

const AuditLog = require('../models/AuditLog');

// Single entry point for audit writes. The field names match models/AuditLog.js.
// Errors are NOT swallowed: a failed audit write fails the request rather than losing the trail.
async function audit({ actor, action, entity, entityId, before = null, after = null, companyId = null, ip = null }) {
  return AuditLog.create({
    actor: actor && actor.id ? String(actor.id) : 'system',
    actorRole: actor && actor.role ? actor.role : 'system',
    ip: ip || (actor && actor.ip) || null,
    action,
    entity,
    entityId: entityId ? String(entityId) : null,
    company_id: companyId || (actor && actor.companyId) || null,
    beforeValue: before,
    afterValue: after,
  });
}

module.exports = { audit };
