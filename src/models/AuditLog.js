'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

// Append-only. Updates and deletes are blocked at the model level (SW-BR8).
const auditLogSchema = new Schema(
  {
    actor: { type: String, required: true }, // user id or 'system'
    actorRole: { type: String, default: 'system' },
    ip: { type: String, default: null },
    action: { type: String, required: true, index: true },
    entity: { type: String, required: true, index: true },
    entityId: { type: String, default: null, index: true },
    company_id: { type: Schema.Types.ObjectId, ref: 'Company', default: null, index: true },
    beforeValue: { type: Schema.Types.Mixed, default: null },
    afterValue: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true }
);

const blocked = function blockMutation(next) {
  next(new Error('Audit log entries are immutable'));
};
['updateOne', 'updateMany', 'findOneAndUpdate', 'findOneAndDelete', 'findOneAndReplace', 'replaceOne', 'deleteOne', 'deleteMany', 'findOneAndRemove'].forEach((hook) => {
  auditLogSchema.pre(hook, blocked);
});
auditLogSchema.pre('save', function guardSave(next) {
  if (!this.isNew) return next(new Error('Audit log entries are immutable'));
  return next();
});

module.exports = mongoose.model('AuditLog', auditLogSchema);
