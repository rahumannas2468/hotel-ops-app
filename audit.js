'use strict';
// Audit Log (Phase 1 Feature Expansion, 2026-09-20). Write-only trail of who
// did what, used by later approval-gated features (Purchase Requests,
// High-Cost Maintenance) and for Owner/Admin compliance review.
//
// Additive only (CREATE TABLE IF NOT EXISTS), like every other feature
// module. Scope of this rollout: logAudit() is called from the brand-new
// Phase 1 routes added in this same deploy (attachments, announcements,
// shift handovers, attendance corrections, documents, room QR) — the
// existing, already-stable routes (users/tasks/leave) are deliberately left
// unmodified in this pass so this deploy never changes the behavior of code
// that is already live in production. Retrofitting logAudit() calls onto
// those older routes later needs no schema change — it's purely additive
// call-sites, same file, whenever that's wanted.
const { db } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  detail TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_actor ON audit_log(actor_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at);
`);

function logAudit(actorId, action, entityType, entityId, detail){
  db.prepare('INSERT INTO audit_log (actor_id,action,entity_type,entity_id,detail,created_at) VALUES (?,?,?,?,?,?)')
    .run(actorId, action, entityType, entityId != null ? String(entityId) : null, detail ? String(detail).slice(0, 2000) : null, Date.now());
}

function auditObj(r){
  return { id:r.id, actorId:r.actor_id, action:r.action, entityType:r.entity_type, entityId:r.entity_id, detail:r.detail, createdAt:r.created_at };
}
// Filterable, newest first, capped so a single request can never pull an
// unbounded history table.
function listAuditLog({ actorId, entityType, entityId, since, limit } = {}){
  let sql = 'SELECT * FROM audit_log WHERE 1=1';
  const args = [];
  if(actorId){ sql += ' AND actor_id=?'; args.push(actorId); }
  if(entityType){ sql += ' AND entity_type=?'; args.push(entityType); }
  if(entityId){ sql += ' AND entity_id=?'; args.push(String(entityId)); }
  if(since){ sql += ' AND created_at>=?'; args.push(Number(since)); }
  sql += ' ORDER BY created_at DESC LIMIT ?';
  const cap = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  args.push(cap);
  return db.prepare(sql).all(...args).map(auditObj);
}

module.exports = { logAudit, listAuditLog, auditObj };