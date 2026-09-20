'use strict';
// Attendance / Check-in & Check-out (Phase 1 Feature Expansion, 2026-09-20).
// One-tap self check-in/out, plus an Admin/Manager grid across all staff.
// Deliberately does not touch the `shifts` table (a shift is a planned
// schedule; an attendance row is what actually happened) — a shift_id is
// recorded only as an optional reference for later reporting, never
// required, so someone can check in even on a day with no configured shift.
//
// Additive only (CREATE TABLE IF NOT EXISTS).
const { db } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  check_in_at INTEGER NOT NULL,
  check_out_at INTEGER,
  method TEXT NOT NULL DEFAULT 'manual',
  notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_attendance_user ON attendance(user_id, check_in_at);
`);

function attendanceObj(r){
  return {
    id:r.id, userId:r.user_id, checkInAt:r.check_in_at, checkOutAt:r.check_out_at,
    method:r.method, notes:r.notes || '',
  };
}
function openRowFor(userId){
  return db.prepare('SELECT * FROM attendance WHERE user_id=? AND check_out_at IS NULL ORDER BY check_in_at DESC LIMIT 1').get(userId);
}
function checkIn(userId, method){
  const existing = openRowFor(userId);
  if(existing) return { error:'You are already checked in. Check out first.', code:409 };
  const now = Date.now();
  const info = db.prepare('INSERT INTO attendance (user_id, check_in_at, method) VALUES (?,?,?)')
    .run(userId, now, method === 'qr' ? 'qr' : 'manual');
  return { attendance: attendanceObj(db.prepare('SELECT * FROM attendance WHERE id=?').get(info.lastInsertRowid)) };
}
function checkOut(userId, notes){
  const row = openRowFor(userId);
  if(!row) return { error:'You are not currently checked in.', code:409 };
  db.prepare('UPDATE attendance SET check_out_at=?, notes=? WHERE id=?')
    .run(Date.now(), notes ? String(notes).slice(0,500) : null, row.id);
  return { attendance: attendanceObj(db.prepare('SELECT * FROM attendance WHERE id=?').get(row.id)) };
}
function currentStatus(userId){
  const row = openRowFor(userId);
  return { checkedIn: !!row, since: row ? row.check_in_at : null };
}
function listForUser(userId, limit){
  const cap = Math.min(Math.max(Number(limit) || 30, 1), 200);
  return db.prepare('SELECT * FROM attendance WHERE user_id=? ORDER BY check_in_at DESC LIMIT ?').all(userId, cap).map(attendanceObj);
}
// Admin/Manager grid — optionally scoped to a day range (ms timestamps).
function listAll({ from, to, userId } = {}){
  let sql = 'SELECT * FROM attendance WHERE 1=1';
  const args = [];
  if(userId){ sql += ' AND user_id=?'; args.push(userId); }
  if(from){ sql += ' AND check_in_at>=?'; args.push(Number(from)); }
  if(to){ sql += ' AND check_in_at<=?'; args.push(Number(to)); }
  sql += ' ORDER BY check_in_at DESC LIMIT 1000';
  return db.prepare(sql).all(...args).map(attendanceObj);
}
// Admin correction: fix a check-in/out time an employee forgot to record.
function correct(id, { checkInAt, checkOutAt }){
  const row = db.prepare('SELECT * FROM attendance WHERE id=?').get(id);
  if(!row) return { error:'Attendance record not found.', code:404 };
  const ci = checkInAt != null ? Number(checkInAt) : row.check_in_at;
  const co = checkOutAt != null ? Number(checkOutAt) : row.check_out_at;
  if(co != null && co < ci) return { error:'Check-out time cannot be before check-in time.', code:400 };
  db.prepare('UPDATE attendance SET check_in_at=?, check_out_at=? WHERE id=?').run(ci, co, id);
  return { attendance: attendanceObj(db.prepare('SELECT * FROM attendance WHERE id=?').get(id)) };
}

module.exports = { checkIn, checkOut, currentStatus, listForUser, listAll, correct, attendanceObj };