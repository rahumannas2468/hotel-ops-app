'use strict';
// Audit log: a write-only trail of who did what, for Owner/Admin review.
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