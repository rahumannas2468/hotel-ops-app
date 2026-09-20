'use strict';
// Guest Complaint Log (Phase 1 Feature Expansion, 2026-09-20). The "Guest
// Complaint" task type already existed and already flows through the normal
// task pipeline (creation, assignment, SLA timer, completion) — this module
// only adds the two optional fields the plan calls for (a category, and the
// guest's room number when it differs from the task's own room, e.g. a
// complaint logged at the front desk about a stay in another room) plus a
// reporting view grouped by category. No new task lifecycle, no new
// permission model — everything about "who can act on a task" is already
// enforced by canActOnTask()/requireAdmin() in server.js exactly as before.
//
// tasks.complaint_category / tasks.guest_room_no: added via guarded ALTER
// TABLE, the exact same pattern db.js already uses for tasks.assigned_at
// etc. — both columns are nullable, so every existing task row is completely
// unaffected and every non-complaint task simply never sets them.
const { db } = require('./db');

const taskCols = db.prepare("PRAGMA table_info(tasks)").all().map(c => c.name);
if(!taskCols.includes('complaint_category')){
  db.exec('ALTER TABLE tasks ADD COLUMN complaint_category TEXT');
}
if(!taskCols.includes('guest_room_no')){
  db.exec('ALTER TABLE tasks ADD COLUMN guest_room_no INTEGER');
}

// Free-text-friendly starter categories — an Owner/Admin can still describe
// anything via the task's normal description field; this is only a light
// tag for reporting, not a hard enum enforced server-side (keeps this
// additive change from ever rejecting a complaint the UI doesn't yet know
// about, e.g. one entered before an Admin adds a new category label).
const COMPLAINT_CATEGORIES = ['Noise', 'Cleanliness', 'Staff Behavior', 'Amenities', 'Billing', 'Maintenance', 'Other'];

function normalizeComplaintFields(body){
  const category = body && body.complaintCategory ? String(body.complaintCategory).slice(0, 60) : null;
  const guestRoomNo = body && body.guestRoomNo ? Number(body.guestRoomNo) : null;
  return {
    complaintCategory: category,
    guestRoomNo: Number.isInteger(guestRoomNo) && guestRoomNo > 0 ? guestRoomNo : null,
  };
}

// Reporting view: every Guest Complaint task, newest first, with the
// category breakdown a Reception/Manager/Admin screen needs. Reuses the
// tasks table directly rather than duplicating task data into a second
// table — a complaint IS a task, just one with these two extra fields set.
function listComplaints({ from, to } = {}){
  let sql = `SELECT id, room, guest_room_no, complaint_category, priority, status, description,
    created_by, created_at, completed_at FROM tasks WHERE type='Guest Complaint'`;
  const args = [];
  if(from){ sql += ' AND created_at>=?'; args.push(Number(from)); }
  if(to){ sql += ' AND created_at<=?'; args.push(Number(to)); }
  sql += ' ORDER BY created_at DESC';
  return db.prepare(sql).all(...args).map(r => ({
    id:r.id, room:r.room, guestRoomNo:r.guest_room_no || null, category:r.complaint_category || 'Uncategorized',
    priority:r.priority, status:r.status, description:r.description || '',
    createdBy:r.created_by, createdAt:r.created_at, completedAt:r.completed_at,
  }));
}
function categoryBreakdown({ from, to } = {}){
  const rows = listComplaints({ from, to });
  const byCat = {};
  rows.forEach(r => { byCat[r.category] = (byCat[r.category] || 0) + 1; });
  return Object.entries(byCat).map(([category, count]) => ({ category, count })).sort((a,b) => b.count - a.count);
}

module.exports = { COMPLAINT_CATEGORIES, normalizeComplaintFields, listComplaints, categoryBreakdown };