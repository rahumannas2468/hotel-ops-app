'use strict';
// Housekeeping Room Status (Feature Expansion Plan, Phase 2 #7, 2026-09-20).
// Replaces the old "derive room status from whether an open Housekeeping
// task exists for that room" guess with a real, explicitly-set status per
// room — while keeping that same derivation as the fallback for any room
// that has never been explicitly set (so a freshly-migrated database, with
// zero rows in this new table, produces the exact same Room Status grid it
// would have shown before this feature existed).
//
// Additive only (CREATE TABLE IF NOT EXISTS) — a brand new table, no ALTER
// on rooms/tasks.
const { db } = require('./db');
const CONFIG = require('./config');
const NOTIFY = require('./notify');

db.exec(`
CREATE TABLE IF NOT EXISTS room_status (
  room_no INTEGER PRIMARY KEY,
  status TEXT NOT NULL,
  updated_by TEXT,
  updated_at INTEGER NOT NULL
);
`);

const STATUSES = ['Dirty', 'Clean', 'Inspected', 'Out of Service'];

// Old derived-from-open-tasks logic, preserved verbatim as the fallback: a
// room with an open (not COMPLETED) Housekeeping-department task is Dirty,
// otherwise Clean.
function derivedStatus(roomNo){
  const openTask = db.prepare(`SELECT 1 FROM tasks WHERE room=? AND dept='Housekeeping' AND status<>'COMPLETED' LIMIT 1`).get(roomNo);
  return openTask ? 'Dirty' : 'Clean';
}

function statusObj(roomNo, row){
  if(row) return { roomNo, status:row.status, updatedBy:row.updated_by, updatedAt:row.updated_at, derived:false };
  return { roomNo, status: derivedStatus(roomNo), updatedBy:null, updatedAt:null, derived:true };
}

function getStatus(roomNo){
  const row = db.prepare('SELECT * FROM room_status WHERE room_no=?').get(roomNo);
  return statusObj(roomNo, row);
}
// Full grid — every enabled room, explicit status if set, derived otherwise.
function listGrid(){
  const rooms = CONFIG.listAllEnabledRoomNumbers();
  const rows = db.prepare('SELECT * FROM room_status').all();
  const byRoom = {};
  rows.forEach(r => { byRoom[r.room_no] = r; });
  return rooms.map(no => statusObj(no, byRoom[no])).sort((a,b) => a.roomNo - b.roomNo);
}
function setStatus(roomNo, status, updatedBy){
  roomNo = Number(roomNo);
  if(!CONFIG.isValidRoom(roomNo)) return { error:'Room not found.', code:404 };
  if(!STATUSES.includes(status)) return { error:'Invalid status. Must be one of: ' + STATUSES.join(', '), code:400 };
  const now = Date.now();
  db.prepare(`INSERT INTO room_status (room_no,status,updated_by,updated_at) VALUES (?,?,?,?)
    ON CONFLICT(room_no) DO UPDATE SET status=excluded.status, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
    .run(roomNo, status, updatedBy, now);
  if(status === 'Clean'){
    NOTIFY.notifyRole('Reception', 'room_status', `Room ${roomNo} is now Clean.`, { refType:'room', refId:roomNo, excludeUserId: updatedBy });
  }
  return { room: getStatus(roomNo) };
}

module.exports = { STATUSES, getStatus, listGrid, setStatus };