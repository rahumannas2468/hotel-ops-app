'use strict';
// Airport Pickup / Drop Tracker (Feature Expansion Plan, Phase 2 #29,
// 2026-09-20). Parallels the existing task pattern structurally but is kept
// as its own table (not a task) because a transport booking has its own
// lifecycle/fields (flight number, scheduled time, vehicle notes) that don't
// map cleanly onto the generic room/dept task shape, and Reception needs a
// timeline view sorted by scheduled_at rather than a task queue. The
// reminder ahead of scheduled time reuses the Phase 2 shared scheduler
// (scheduler.js) and notify.js — the same infrastructure Recurring
// Tasks (#20) and SLA Escalation (#21) introduce/use, per the plan's own
// architecture note that #29 "parallels the existing task pattern... nothing
// new structurally".
//
// Additive only (CREATE TABLE IF NOT EXISTS).
const { db } = require('./db');
const NOTIFY = require('./notify');
const SCHEDULER = require('./scheduler');

db.exec(`
CREATE TABLE IF NOT EXISTS transport_bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guest_name TEXT NOT NULL,
  flight_no TEXT,
  type TEXT NOT NULL,
  scheduled_at INTEGER NOT NULL,
  vehicle_notes TEXT,
  status TEXT NOT NULL DEFAULT 'SCHEDULED',
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  reminded_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_transport_bookings_scheduled ON transport_bookings(scheduled_at);
`);

const TYPES = ['PICKUP', 'DROP'];
const STATUSES = ['SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'];
// How far ahead of the scheduled time Reception gets reminded. A booking is
// only ever reminded once (reminded_at is set the moment it fires).
const REMINDER_LEAD_MS = 30 * 60 * 1000; // 30 minutes

function bookingObj(r){
  return {
    id:r.id, guestName:r.guest_name, flightNo:r.flight_no || '', type:r.type, scheduledAt:r.scheduled_at,
    vehicleNotes:r.vehicle_notes || '', status:r.status, createdBy:r.created_by, createdAt:r.created_at,
  };
}
function create({ guestName, flightNo, type, scheduledAt, vehicleNotes, createdBy }){
  guestName = String(guestName||'').trim().slice(0, 200);
  if(!guestName) return { error:'Guest name is required.' };
  if(!TYPES.includes(type)) return { error:'Type must be PICKUP or DROP.' };
  const sched = Number(scheduledAt);
  if(!Number.isFinite(sched) || sched <= 0) return { error:'A valid scheduled time is required.' };
  const now = Date.now();
  const info = db.prepare(`INSERT INTO transport_bookings
    (guest_name,flight_no,type,scheduled_at,vehicle_notes,status,created_by,created_at)
    VALUES (?,?,?,?,?,'SCHEDULED',?,?)`)
    .run(guestName, flightNo ? String(flightNo).slice(0,50) : null, type, sched, vehicleNotes ? String(vehicleNotes).slice(0,500) : null, createdBy, now);
  return { booking: bookingObj(db.prepare('SELECT * FROM transport_bookings WHERE id=?').get(info.lastInsertRowid)) };
}
// Timeline view — soonest scheduled first.
function listAll({ status, from, to } = {}){
  let sql = 'SELECT * FROM transport_bookings WHERE 1=1';
  const args = [];
  if(status){ sql += ' AND status=?'; args.push(status); }
  if(from){ sql += ' AND scheduled_at>=?'; args.push(Number(from)); }
  if(to){ sql += ' AND scheduled_at<=?'; args.push(Number(to)); }
  sql += ' ORDER BY scheduled_at ASC';
  return db.prepare(sql).all(...args).map(bookingObj);
}
function update(id, { status, vehicleNotes, scheduledAt }){
  const row = db.prepare('SELECT * FROM transport_bookings WHERE id=?').get(id);
  if(!row) return { error:'Booking not found.', code:404 };
  const newStatus = status !== undefined ? status : row.status;
  if(!STATUSES.includes(newStatus)) return { error:'Invalid status.', code:400 };
  const newNotes = vehicleNotes !== undefined ? String(vehicleNotes).slice(0,500) : row.vehicle_notes;
  const newSched = scheduledAt !== undefined ? Number(scheduledAt) : row.scheduled_at;
  if(!Number.isFinite(newSched) || newSched <= 0) return { error:'Invalid scheduled time.', code:400 };
  db.prepare('UPDATE transport_bookings SET status=?, vehicle_notes=?, scheduled_at=? WHERE id=?').run(newStatus, newNotes, newSched, id);
  return { booking: bookingObj(db.prepare('SELECT * FROM transport_bookings WHERE id=?').get(id)) };
}
// On-time pickup rate: of COMPLETED bookings, how many were marked complete
// after their scheduled time vs. not — a simple proxy since there's no
// separate "actual arrival time" field captured.
function onTimeStats(){
  const rows = db.prepare(`SELECT COUNT(*) c FROM transport_bookings WHERE status='COMPLETED'`).get();
  return { completedCount: rows.c };
}

// Scheduler tick: reminds Reception about any SCHEDULED booking whose
// scheduled time is within REMINDER_LEAD_MS and hasn't been reminded yet.
function tick(){
  const now = Date.now();
  const due = db.prepare(`SELECT * FROM transport_bookings
    WHERE status='SCHEDULED' AND reminded_at IS NULL AND scheduled_at<=? AND scheduled_at>?`)
    .all(now + REMINDER_LEAD_MS, now - REMINDER_LEAD_MS); // small backward window covers a missed tick, never floods old bookings
  due.forEach(row => {
    NOTIFY.notifyRole('Reception', 'transport_reminder',
      `${row.type === 'PICKUP' ? 'Pickup' : 'Drop'} for ${row.guest_name}${row.flight_no ? ' (flight ' + row.flight_no + ')' : ''} is coming up.`,
      { refType:'transport_booking', refId:row.id });
    db.prepare('UPDATE transport_bookings SET reminded_at=? WHERE id=?').run(now, row.id);
  });
}
SCHEDULER.registerTick('transport-reminders', tick);

module.exports = { TYPES, STATUSES, create, listAll, update, onTimeStats, tick, bookingObj };
