'use strict';
// Shift Handover (Phase 1 Feature Expansion, 2026-09-20). Outgoing staff
// leave notes + open items for the next shift in their department; incoming
// staff acknowledge once they've read it. Deliberately simple: any
// department colleague can acknowledge (no per-shift roster to match
// against), and an unacknowledged count is computed on read rather than
// pushed through a separate notifications table.
//
// Additive only (CREATE TABLE IF NOT EXISTS).
const { db } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS shift_handovers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dept TEXT NOT NULL,
  from_user TEXT NOT NULL,
  notes TEXT NOT NULL,
  open_items TEXT,
  created_at INTEGER NOT NULL,
  acknowledged_by TEXT,
  acknowledged_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_shift_handovers_dept ON shift_handovers(dept, created_at);
`);

function handoverObj(r){
  return {
    id:r.id, dept:r.dept, fromUser:r.from_user, notes:r.notes,
    openItems: r.open_items ? JSON.parse(r.open_items) : [],
    createdAt:r.created_at, acknowledgedBy:r.acknowledged_by, acknowledgedAt:r.acknowledged_at,
  };
}

function createHandover({ dept, fromUser, notes, openItems }){
  notes = String(notes||'').trim().slice(0, 4000);
  if(!notes) return { error:'Handover notes are required.' };
  const items = Array.isArray(openItems) ? openItems.map(s => String(s).slice(0,300)).filter(Boolean).slice(0,20) : [];
  const now = Date.now();
  const info = db.prepare(`INSERT INTO shift_handovers (dept,from_user,notes,open_items,created_at) VALUES (?,?,?,?,?)`)
    .run(dept, fromUser, notes, JSON.stringify(items), now);
  return { handover: handoverObj(db.prepare('SELECT * FROM shift_handovers WHERE id=?').get(info.lastInsertRowid)) };
}
function listForDept(dept, limit){
  const cap = Math.min(Math.max(Number(limit) || 20, 1), 100);
  return db.prepare('SELECT * FROM shift_handovers WHERE dept=? ORDER BY created_at DESC LIMIT ?').all(dept, cap).map(handoverObj);
}
function listAllAdmin(limit){
  const cap = Math.min(Math.max(Number(limit) || 100, 1), 500);
  return db.prepare('SELECT * FROM shift_handovers ORDER BY created_at DESC LIMIT ?').all(cap).map(handoverObj);
}
function acknowledge(id, userId){
  const row = db.prepare('SELECT * FROM shift_handovers WHERE id=?').get(id);
  if(!row) return { error:'Handover not found.', code:404 };
  if(row.acknowledged_at) return { handover: handoverObj(row) }; // idempotent — first ack wins, later ones are a no-op
  db.prepare('UPDATE shift_handovers SET acknowledged_by=?, acknowledged_at=? WHERE id=?').run(userId, Date.now(), id);
  return { handover: handoverObj(db.prepare('SELECT * FROM shift_handovers WHERE id=?').get(id)) };
}
function unacknowledgedCountForDept(dept){
  return db.prepare('SELECT COUNT(*) c FROM shift_handovers WHERE dept=? AND acknowledged_at IS NULL').get(dept).c;
}

module.exports = { createHandover, listForDept, listAllAdmin, acknowledge, unacknowledgedCountForDept, handoverObj };