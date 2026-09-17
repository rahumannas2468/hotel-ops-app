'use strict';
// Leave Request / Leave Management (added 2026-09).
//
// Schema is created with CREATE TABLE IF NOT EXISTS (additive only,
// exactly like db.js and config.js) — nothing here ever touches
// users/tasks/sessions or any other existing table. leave_types is
// seeded from SHARED.LEAVE_TYPES_DEFAULT only if the table is empty
// (same one-time-seed pattern config.js uses for task_types), so re-runs
// on an already-migrated production database are a no-op.
const { db } = require('./db');
const SHARED = require('./shared-data');

function withTransaction(fn){
  db.exec('BEGIN');
  try{ fn(); db.exec('COMMIT'); }
  catch(e){ db.exec('ROLLBACK'); throw e; }
}

db.exec(`
CREATE TABLE IF NOT EXISTS leave_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS leave_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  department TEXT NOT NULL,
  leave_type TEXT NOT NULL,
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  days INTEGER NOT NULL,
  reason TEXT NOT NULL,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',
  accounts_status TEXT NOT NULL DEFAULT 'PENDING',
  accounts_by TEXT, accounts_at INTEGER, accounts_note TEXT,
  manager_status TEXT NOT NULL DEFAULT 'PENDING',
  manager_by TEXT, manager_at INTEGER, manager_note TEXT,
  owner_status TEXT NOT NULL DEFAULT 'PENDING',
  owner_by TEXT, owner_at INTEGER, owner_note TEXT,
  rejected_stage TEXT, rejected_by TEXT, rejected_at INTEGER, rejected_reason TEXT,
  cancelled_at INTEGER, cancelled_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_leave_requests_user ON leave_requests(user_id);
CREATE INDEX IF NOT EXISTS idx_leave_requests_status ON leave_requests(status);

CREATE TABLE IF NOT EXISTS leave_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  leave_request_id INTEGER NOT NULL,
  message TEXT NOT NULL,
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_leave_notifications_user ON leave_notifications(user_id);
`);

(function seedLeaveTypes(){
  const count = db.prepare('SELECT COUNT(*) c FROM leave_types').get().c;
  if(count > 0) return;
  const ins = db.prepare('INSERT INTO leave_types (name,sort_order,enabled) VALUES (?,?,1)');
  withTransaction(() => {
    SHARED.LEAVE_TYPES_DEFAULT.forEach((name, i) => ins.run(name, i));
  });
})();

/* ---------------------------------------------------------
   Leave Types (Admin-editable, unlimited — never hardcoded elsewhere)
--------------------------------------------------------- */
function listLeaveTypesPublic(){
  return db.prepare('SELECT name FROM leave_types WHERE enabled=1 ORDER BY sort_order').all().map(r => r.name);
}
function listLeaveTypesAdmin(){
  return db.prepare('SELECT * FROM leave_types ORDER BY sort_order').all().map(r => ({
    id:r.id, name:r.name, sortOrder:r.sort_order, enabled: !!r.enabled,
  }));
}
function addLeaveType(name){
  name = String(name||'').trim();
  if(!name) return { error:'Leave type name is required.' };
  if(db.prepare('SELECT 1 FROM leave_types WHERE name=?').get(name)) return { error:'That leave type already exists.' };
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order),-1) m FROM leave_types').get().m;
  const info = db.prepare('INSERT INTO leave_types (name,sort_order,enabled) VALUES (?,?,1)').run(name, maxOrder+1);
  return { leaveType: db.prepare('SELECT * FROM leave_types WHERE id=?').get(info.lastInsertRowid) };
}
function setLeaveTypeEnabled(id, enabled){
  const row = db.prepare('SELECT * FROM leave_types WHERE id=?').get(id);
  if(!row) return null;
  db.prepare('UPDATE leave_types SET enabled=? WHERE id=?').run(enabled?1:0, id);
  return db.prepare('SELECT * FROM leave_types WHERE id=?').get(id);
}
function isEnabledLeaveType(name){
  return !!db.prepare('SELECT 1 FROM leave_types WHERE name=? AND enabled=1').get(name);
}

/* ---------------------------------------------------------
   Row <-> API object
--------------------------------------------------------- */
function leaveObj(r){
  return {
    id:r.id, userId:r.user_id, department:r.department, leaveType:r.leave_type,
    fromDate:r.from_date, toDate:r.to_date, days:r.days, reason:r.reason, notes:r.notes || '',
    status:r.status,
    accounts: { status:r.accounts_status, by:r.accounts_by, at:r.accounts_at, note:r.accounts_note },
    manager: { status:r.manager_status, by:r.manager_by, at:r.manager_at, note:r.manager_note },
    owner: { status:r.owner_status, by:r.owner_by, at:r.owner_at, note:r.owner_note },
    rejectedStage:r.rejected_stage, rejectedBy:r.rejected_by, rejectedAt:r.rejected_at, rejectedReason:r.rejected_reason,
    cancelledAt:r.cancelled_at, cancelledBy:r.cancelled_by,
    createdAt:r.created_at, updatedAt:r.updated_at,
  };
}

/* ---------------------------------------------------------
   Date / day-count helpers
--------------------------------------------------------- */
// Inclusive whole-day count between two YYYY-MM-DD strings, computed at
// UTC noon (avoids any local-timezone DST edge landing on the wrong day).
function daysBetweenInclusive(fromDate, toDate){
  const a = new Date(fromDate + 'T12:00:00Z');
  const b = new Date(toDate + 'T12:00:00Z');
  return Math.round((b - a) / 86400000) + 1;
}
function isValidDateStr(s){ return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(s + 'T00:00:00Z').getTime()); }

/* ---------------------------------------------------------
   Notifications (Leave-scoped; see server.js /api/leave/notifications)
--------------------------------------------------------- */
function notify(userId, leaveRequestId, message){
  db.prepare('INSERT INTO leave_notifications (user_id, leave_request_id, message, created_at) VALUES (?,?,?,?)')
    .run(userId, leaveRequestId, message, Date.now());
}
function notifyRole(role, leaveRequestId, message, excludeUserId){
  const users = db.prepare('SELECT id FROM users WHERE role=? AND status=?').all(role, 'ACTIVE');
  users.forEach(u => { if(u.id !== excludeUserId) notify(u.id, leaveRequestId, message); });
}
function listNotifications(userId){
  return db.prepare('SELECT * FROM leave_notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 100').all(userId)
    .map(r => ({ id:r.id, leaveRequestId:r.leave_request_id, message:r.message, readAt:r.read_at, createdAt:r.created_at }));
}
function unreadNotificationCount(userId){
  return db.prepare('SELECT COUNT(*) c FROM leave_notifications WHERE user_id=? AND read_at IS NULL').get(userId).c;
}
function markNotificationsRead(userId){
  db.prepare('UPDATE leave_notifications SET read_at=? WHERE user_id=? AND read_at IS NULL').run(Date.now(), userId);
}

/* ---------------------------------------------------------
   Approval stage machinery
--------------------------------------------------------- */
const STAGES = SHARED.LEAVE_APPROVAL_STAGES; // ['accounts','manager','owner']
// The stage whose turn it currently is — the first stage (in order) whose
// column is still 'PENDING'. Returns null once every stage is resolved
// (all APPROVED = finally approved; this function is only ever called
// while status is still PENDING/IN_REVIEW, i.e. no stage has REJECTED).
function currentStage(row){
  for(const s of STAGES){ if(row[s + '_status'] === 'PENDING') return s; }
  return null;
}
function nextStageAfter(stage){
  const i = STAGES.indexOf(stage);
  return (i === -1 || i === STAGES.length - 1) ? null : STAGES[i+1];
}

function getLeaveRequestById(id){
  return db.prepare('SELECT * FROM leave_requests WHERE id=?').get(id);
}

/* ---------------------------------------------------------
   Create
--------------------------------------------------------- */
function createLeaveRequest({ userId, department, leaveType, fromDate, toDate, reason, notes }){
  reason = String(reason||'').trim();
  notes = notes ? String(notes).trim() : null;
  if(!leaveType || !isEnabledLeaveType(leaveType)) return { error:'Please choose a valid Leave Type.' };
  if(!isValidDateStr(fromDate) || !isValidDateStr(toDate)) return { error:'Please choose valid From/To dates.' };
  if(toDate < fromDate) return { error:'To Date cannot be before From Date.' };
  if(!reason) return { error:'A reason is required.' };
  const days = daysBetweenInclusive(fromDate, toDate);
  const now = Date.now();
  const info = db.prepare(`INSERT INTO leave_requests
    (user_id,department,leave_type,from_date,to_date,days,reason,notes,status,
     accounts_status,manager_status,owner_status,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,'PENDING','PENDING','PENDING','PENDING',?,?)`)
    .run(userId, department, leaveType, fromDate, toDate, days, reason, notes, now, now);
  const row = getLeaveRequestById(info.lastInsertRowid);
  // Notify every active Accounts approver (Stage 1) — but never the
  // requester themself, covering the case where an Accounts employee is
  // requesting their own leave.
  notifyRole('Accounts', row.id, 'New leave request from an employee is awaiting Accounts approval.', userId);
  return { leaveRequest: leaveObj(row) };
}

/* ---------------------------------------------------------
   Approve / Reject / Cancel
   `actorRole` is passed in already resolved by server.js (from the
   session's authenticated user) — this module trusts it as the caller's
   verified role, exactly like config.js trusts requireAdmin() having
   already run. actorRole must match the role required for `stage`.
--------------------------------------------------------- */
function approveStage(id, stage, actorId, actorRole, note){
  const row = getLeaveRequestById(id);
  if(!row) return { error:'Leave request not found.', code:404 };
  if(row.status !== 'PENDING' && row.status !== 'IN_REVIEW') return { error:'This leave request has already been finalized.', code:409 };
  if(row.user_id === actorId) return { error:'You cannot approve your own leave request.', code:403 };
  const expected = currentStage(row);
  if(expected !== stage) return { error:'It is not this stage’s turn to approve yet.', code:409 };
  if(SHARED.LEAVE_STAGE_ROLE[stage] !== actorRole) return { error:'Your role cannot approve this stage.', code:403 };

  const now = Date.now();
  db.prepare(`UPDATE leave_requests SET ${stage}_status='APPROVED', ${stage}_by=?, ${stage}_at=?, ${stage}_note=?, updated_at=? WHERE id=?`)
    .run(actorId, now, note ? String(note).trim() : null, now, id);

  const next = nextStageAfter(stage);
  if(next){
    db.prepare('UPDATE leave_requests SET status=? WHERE id=?').run('IN_REVIEW', id);
    notifyRole(SHARED.LEAVE_STAGE_ROLE[next], id, 'A leave request is awaiting your approval.', row.user_id);
  } else {
    db.prepare('UPDATE leave_requests SET status=? WHERE id=?').run('APPROVED', id);
    notify(row.user_id, id, 'Your leave request has been approved.');
  }
  return { leaveRequest: leaveObj(getLeaveRequestById(id)) };
}

function rejectRequest(id, stage, actorId, actorRole, reason){
  const row = getLeaveRequestById(id);
  if(!row) return { error:'Leave request not found.', code:404 };
  if(row.status !== 'PENDING' && row.status !== 'IN_REVIEW') return { error:'This leave request has already been finalized.', code:409 };
  if(row.user_id === actorId) return { error:'You cannot reject your own leave request.', code:403 };
  const expected = currentStage(row);
  if(expected !== stage) return { error:'It is not this stage’s turn to act yet.', code:409 };
  if(SHARED.LEAVE_STAGE_ROLE[stage] !== actorRole) return { error:'Your role cannot act on this stage.', code:403 };
  reason = String(reason||'').trim();
  if(!reason) return { error:'A rejection reason is required.', code:400 };

  const now = Date.now();
  db.prepare(`UPDATE leave_requests SET ${stage}_status='REJECTED', ${stage}_by=?, ${stage}_at=?, ${stage}_note=?,
    status='REJECTED', rejected_stage=?, rejected_by=?, rejected_at=?, rejected_reason=?, updated_at=? WHERE id=?`)
    .run(actorId, now, reason, stage, actorId, now, reason, now, id);
  notify(row.user_id, id, 'Your leave request has been rejected.');
  return { leaveRequest: leaveObj(getLeaveRequestById(id)) };
}

function cancelLeaveRequest(id, userId){
  const row = getLeaveRequestById(id);
  if(!row) return { error:'Leave request not found.', code:404 };
  if(row.user_id !== userId) return { error:'You can only cancel your own leave request.', code:403 };
  if(row.status !== 'PENDING' && row.status !== 'IN_REVIEW') return { error:'Only a request that is still pending approval can be cancelled.', code:409 };
  const now = Date.now();
  db.prepare('UPDATE leave_requests SET status=?, cancelled_at=?, cancelled_by=?, updated_at=? WHERE id=?')
    .run('CANCELLED', now, userId, now, id);
  return { leaveRequest: leaveObj(getLeaveRequestById(id)) };
}

/* ---------------------------------------------------------
   Listing / queues
--------------------------------------------------------- */
function listMyLeaveRequests(userId){
  return db.prepare('SELECT * FROM leave_requests WHERE user_id=? ORDER BY created_at DESC').all(userId).map(leaveObj);
}
// Everything currently awaiting THIS role's action, excluding the
// approver's own request if they happen to also be its requester.
function listApprovalQueue(role){
  const stage = Object.keys(SHARED.LEAVE_STAGE_ROLE).find(s => SHARED.LEAVE_STAGE_ROLE[s] === role);
  if(!stage) return [];
  const rows = db.prepare(`SELECT * FROM leave_requests WHERE status IN ('PENDING','IN_REVIEW') AND ${stage}_status='PENDING' ORDER BY created_at ASC`).all();
  return rows.filter(r => {
    // must actually be this stage's turn (earlier stages all APPROVED)
    return currentStage(r) === stage;
  }).map(leaveObj);
}
function listAllLeaveRequests({ userId, department, status, leaveType, fromDate, toDate } = {}){
  let sql = 'SELECT * FROM leave_requests WHERE 1=1';
  const args = [];
  if(userId){ sql += ' AND user_id=?'; args.push(userId); }
  if(department){ sql += ' AND department=?'; args.push(department); }
  if(status){ sql += ' AND status=?'; args.push(status); }
  if(leaveType){ sql += ' AND leave_type=?'; args.push(leaveType); }
  if(fromDate){ sql += ' AND to_date>=?'; args.push(fromDate); }
  if(toDate){ sql += ' AND from_date<=?'; args.push(toDate); }
  sql += ' ORDER BY created_at DESC';
  return db.prepare(sql).all(...args).map(leaveObj);
}
// Employees currently on approved leave "today" (Riyadh-naive: compares
// against the server's own YYYY-MM-DD date strings, same as from/to are
// stored — consistent with how the rest of the app already treats dates).
function listCurrentlyOnLeave(todayStr){
  return db.prepare(`SELECT * FROM leave_requests WHERE status='APPROVED' AND from_date<=? AND to_date>=?`).all(todayStr, todayStr).map(leaveObj);
}
function listUpcomingLeave(todayStr){
  return db.prepare(`SELECT * FROM leave_requests WHERE status='APPROVED' AND from_date>? ORDER BY from_date ASC`).all(todayStr).map(leaveObj);
}

/* ---------------------------------------------------------
   Reports (kept entirely separate from task KPI calculations)
--------------------------------------------------------- */
function reportEmployeeHistory(userId){
  return listMyLeaveRequests(userId);
}
function reportDepartmentSummary(fromDate, toDate){
  let sql = `SELECT department, COUNT(*) requests, SUM(CASE WHEN status='APPROVED' THEN days ELSE 0 END) approvedDays
    FROM leave_requests WHERE status<>'CANCELLED'`;
  const args = [];
  if(fromDate){ sql += ' AND to_date>=?'; args.push(fromDate); }
  if(toDate){ sql += ' AND from_date<=?'; args.push(toDate); }
  sql += ' GROUP BY department ORDER BY department';
  return db.prepare(sql).all(...args);
}
function reportMonthlySummary(monthStr){ // 'YYYY-MM'
  return db.prepare(`SELECT department, leave_type, COUNT(*) requests, SUM(CASE WHEN status='APPROVED' THEN days ELSE 0 END) approvedDays
    FROM leave_requests WHERE status<>'CANCELLED' AND substr(from_date,1,7)<=? AND substr(to_date,1,7)>=?
    GROUP BY department, leave_type ORDER BY department, leave_type`).all(monthStr, monthStr);
}
function reportAnnualSummary(yearStr){ // 'YYYY'
  return db.prepare(`SELECT department, leave_type, COUNT(*) requests, SUM(CASE WHEN status='APPROVED' THEN days ELSE 0 END) approvedDays
    FROM leave_requests WHERE status<>'CANCELLED' AND substr(from_date,1,4)<=? AND substr(to_date,1,4)>=?
    GROUP BY department, leave_type ORDER BY department, leave_type`).all(yearStr, yearStr);
}

module.exports = {
  listLeaveTypesPublic, listLeaveTypesAdmin, addLeaveType, setLeaveTypeEnabled,
  daysBetweenInclusive, isValidDateStr,
  createLeaveRequest, getLeaveRequestById, leaveObj,
  approveStage, rejectRequest, cancelLeaveRequest,
  listMyLeaveRequests, listApprovalQueue, listAllLeaveRequests,
  listCurrentlyOnLeave, listUpcomingLeave,
  reportEmployeeHistory, reportDepartmentSummary, reportMonthlySummary, reportAnnualSummary,
  notify, listNotifications, unreadNotificationCount, markNotificationsRead,
  currentStage,
};
