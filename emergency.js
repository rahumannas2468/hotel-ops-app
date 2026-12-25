'use strict';
// Emergency alert: a property-wide panic button. Any role can raise one, and it
// goes to every active staff member regardless of department.
// Only roles with emergency.resolve can close it, so whoever raised a false alarm
// cannot silently dismiss it.
const { db } = require('./db');
const NOTIFY = require('./notify');

db.exec(`
CREATE TABLE IF NOT EXISTS emergency_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  raised_by TEXT NOT NULL,
  location TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_emergency_alerts_status ON emergency_alerts(status);
`);

function alertObj(r){
  return {
    id:r.id, type:r.type, raisedBy:r.raised_by, location:r.location || '',
    status:r.status, createdAt:r.created_at, resolvedAt:r.resolved_at, resolvedBy:r.resolved_by,
  };
}
function raise({ type, raisedBy, location }){
  type = String(type||'').trim().slice(0, 100) || 'Emergency';
  const now = Date.now();
  const info = db.prepare(`INSERT INTO emergency_alerts (type,raised_by,location,status,created_at)
    VALUES (?,?,?,'ACTIVE',?)`).run(type, raisedBy, location ? String(location).slice(0,200) : null, now);
  const row = db.prepare('SELECT * FROM emergency_alerts WHERE id=?').get(info.lastInsertRowid);
  NOTIFY.notifyBroadcast('emergency', `EMERGENCY: ${type}${row.location ? ' — ' + row.location : ''}. Raised by ${raisedBy}.`,
    { refType:'emergency_alert', refId:row.id, severity:'critical', excludeUserId: raisedBy });
  return { alert: alertObj(row) };
}
function resolve(id, resolvedBy){
  const row = db.prepare('SELECT * FROM emergency_alerts WHERE id=?').get(id);
  if(!row) return { error:'Alert not found.', code:404 };
  if(row.status === 'RESOLVED') return { error:'Alert is already resolved.', code:409 };
  db.prepare(`UPDATE emergency_alerts SET status='RESOLVED', resolved_at=?, resolved_by=? WHERE id=?`)
    .run(Date.now(), resolvedBy, id);
  const updated = db.prepare('SELECT * FROM emergency_alerts WHERE id=?').get(id);
  NOTIFY.notifyBroadcast('emergency_resolved', `All clear: the ${updated.type} alert has been resolved.`,
    { refType:'emergency_alert', refId:id, severity:'normal', excludeUserId: resolvedBy });
  return { alert: alertObj(updated) };
}
function listActive(){
  return db.prepare(`SELECT * FROM emergency_alerts WHERE status='ACTIVE' ORDER BY created_at DESC`).all().map(alertObj);
}
// Alert log with response time (ms from raise to resolve, null while active).
function listLog(limit){
  const cap = Math.min(Math.max(Number(limit) || 100, 1), 500);
  return db.prepare('SELECT * FROM emergency_alerts ORDER BY created_at DESC LIMIT ?').all(cap).map(r => {
    const o = alertObj(r);
    o.responseMs = (r.resolved_at ? r.resolved_at - r.created_at : null);
    return o;
  });
}

module.exports = { raise, resolve, listActive, listLog, alertObj };