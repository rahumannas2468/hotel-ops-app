'use strict';
/* =========================================================
   3-Month Staff Roster — Phase 1 (2026-10, design v0.3)

   Dated roster (today .. +92 days) that replaces editing the weekly
   pattern directly. Every change, even a single day, is a proposal:
     Manager (or a user with roster.propose) drafts  ->  submit
     -> Owner approves (single, final step; Accounts is not involved)
     -> the live roster changes in ONE transaction.
   Until the Owner approves, the previously approved roster stays active.
   Owner direct change (2026-11): an Owner / Admin who holds
   roster.final_approve edits with the same screens; on submit the change is
   applied at once through the SAME activation path as an Owner approval
   (same checks, one transaction, an 'owner' approval row noted "Owner direct
   change", audit roster_change.owner_direct, same employee notifications).
   A proposer who is not the Manager (roster.propose grant) may only change
   staff of their own department.

   Safety
   - Purely additive: CREATE TABLE IF NOT EXISTS only. The legacy `shifts`
     table and every existing route keep working unchanged.
   - Feature flag `roster_settings.enabled` defaults to '0'. It can only be
     switched on when the server runs with ROSTER_V2_ALLOWED=1 (development
     and tests). Without that env var the feature cannot be enabled at all.
   - Rollback = flag off. The legacy Shifts screen and PUT /api/shifts work
     again immediately; new tables are kept (no data loss).
   - Riyadh dates (fixed UTC+3, same convention as reports.js).
   - Approvals are append-only rows; history rows are never updated.
   - Leave balances and employee leave approvals are NOT part of Phase 1.
========================================================= */
const { db } = require('./db');
const AUDIT = require('./audit');
const NOTIFY = require('./notify');

db.exec(`
CREATE TABLE IF NOT EXISTS roster_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS roster_permissions (
  user_id TEXT NOT NULL,
  perm TEXT NOT NULL,
  granted_by TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, perm)
);
CREATE TABLE IF NOT EXISTS roster_assignments (
  user_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('SHIFT','OFF','LEAVE')),
  start TEXT,
  end TEXT,
  leave_request_id INTEGER,
  change_id INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, work_date)
);
CREATE INDEX IF NOT EXISTS idx_roster_assign_date ON roster_assignments(work_date);
CREATE TABLE IF NOT EXISTS roster_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT UNIQUE,
  revision INTEGER NOT NULL DEFAULT 1,
  proposer_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  urgent INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  stale_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  submitted_at INTEGER,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_roster_changes_status ON roster_changes(status);
CREATE TABLE IF NOT EXISTS roster_change_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  change_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  old_kind TEXT, old_start TEXT, old_end TEXT,
  new_kind TEXT NOT NULL, new_start TEXT, new_end TEXT,
  UNIQUE (change_id, user_id, work_date)
);
CREATE INDEX IF NOT EXISTS idx_roster_items_user_date ON roster_change_items(user_id, work_date);
CREATE TABLE IF NOT EXISTS roster_approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  change_id INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('accounts','owner')),
  decision TEXT NOT NULL CHECK (decision IN ('APPROVED','REJECTED')),
  actor_id TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_roster_approvals_change ON roster_approvals(change_id);
CREATE TABLE IF NOT EXISTS roster_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  old_kind TEXT, old_start TEXT, old_end TEXT,
  new_kind TEXT, new_start TEXT, new_end TEXT,
  change_id INTEGER,
  source TEXT NOT NULL,
  applied_by TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_roster_history_user_date ON roster_history(user_id, work_date);
CREATE TABLE IF NOT EXISTS roster_staffing_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dept TEXT NOT NULL,
  band TEXT NOT NULL DEFAULT 'ANY',
  min_staff INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','RETIRED')),
  proposed_by TEXT,
  approved_by TEXT,
  approved_at INTEGER,
  created_at INTEGER NOT NULL
);
`);

// ---- Phase 2 (additive) ----
db.exec(`
CREATE TABLE IF NOT EXISTS roster_overrides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  change_id INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  actor_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  details TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS roster_reminders (
  change_id INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  stage TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (change_id, revision, stage)
);
CREATE TABLE IF NOT EXISTS roster_shift_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dept TEXT NOT NULL,
  code TEXT NOT NULL,
  label TEXT NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_roster_shift_types_dept ON roster_shift_types(dept);
`);
(function addCol(table, col, def){
  if(!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
})('roster_staffing_rules', 'note', 'TEXT');
// Phase 3: approved employee leave (leave2.js) is marked on the roster with its category.
for(const [col, def] of [['leave_app_id', 'INTEGER'], ['leave_category', 'TEXT']]){
  if(!db.prepare('PRAGMA table_info(roster_assignments)').all().some(c => c.name === col)) db.exec(`ALTER TABLE roster_assignments ADD COLUMN ${col} ${def}`);
}
// 2026-11: leave / absence set directly on the schedule carries its type (additive columns).
for(const t of ['roster_change_items', 'roster_history'])
  for(const col of ['old_category', 'new_category'])
    if(!db.prepare(`PRAGMA table_info(${t})`).all().some(c => c.name === col)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${col} TEXT`);

/* Leave / absence types that can be set on the schedule (2026-11). The first six
   match the employee leave categories (leave2.js) by name. Marking a day here
   only records it on the schedule: it never touches leave balances. */
const LEAVE_TYPES = [
  { code: 'ANNUAL', name: 'Annual Vacation', short: 'Vacation', icon: '✈️' },
  { code: 'SICK', name: 'Sick Leave', short: 'Sick', icon: '🤒' },
  { code: 'MEDICAL', name: 'Medical Leave', short: 'Medical', icon: '⚕️' },
  { code: 'EMERGENCY', name: 'Emergency Leave', short: 'Emergency', icon: '⚠️' },
  { code: 'EMERGENCY_VAC', name: 'Emergency Vacation', short: 'Emerg. Vac', icon: '🚨' },
  { code: 'UNPAID', name: 'Unpaid Leave', short: 'Unpaid', icon: '⭕' },
  { code: 'HAJJ', name: 'Hajj Leave', short: 'Hajj', icon: '🕋' },
  { code: 'MATERNITY', name: 'Maternity Leave', short: 'Maternity', icon: '🤰' },
  { code: 'PATERNITY', name: 'Paternity Leave (new baby)', short: 'Paternity', icon: '👶' },
  { code: 'MARRIAGE', name: 'Marriage Leave', short: 'Marriage', icon: '💍' },
  { code: 'BEREAVEMENT', name: 'Bereavement Leave', short: 'Bereavement', icon: '🕊️' },
  { code: 'EXAM', name: 'Exam Leave', short: 'Exam', icon: '📚' },
  { code: 'HOLIDAY', name: 'Public Holiday (Eid / National Day)', short: 'Holiday', icon: '🎉' },
  { code: 'TRIP', name: 'Business Trip / Training', short: 'Trip', icon: '💼' },
  { code: 'ABSENT', name: 'Absent', short: 'Absent', icon: '❌' },
  { code: 'OTHER', name: 'Other Leave', short: 'Other', icon: '•' },
];
function leaveTypeOf(v){ const x = String(v || ''); return LEAVE_TYPES.find(t => t.code === x || t.name === x) || null; }

const ROSTER_DEPTS = ['Reception', 'Housekeeping', 'Maintenance', 'Coffee Shop', 'Laundry'];
const RESTRICTED_9H = ['Housekeeping', 'Maintenance', 'Coffee Shop', 'Laundry'];
const PERMS = ['roster.propose', 'roster.final_approve', 'leave.first_approve_accountant'];
const OPEN = ['DRAFT', 'PENDING_ACCOUNTS', 'PENDING_OWNER'];
const DEFAULTS = { enabled: '0', horizon_days: '92', rest_hours: '8' };
const DAY_MS = 86400000;
const RIYADH_OFFSET_MS = 3 * 3600000;

/* ---------- settings / flag ---------- */
function setting(key){
  const r = db.prepare('SELECT value FROM roster_settings WHERE key=?').get(key);
  return r ? r.value : DEFAULTS[key];
}
function setSetting(key, value){
  db.prepare('INSERT INTO roster_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
}
function enableAllowed(){ return process.env.ROSTER_V2_ALLOWED === '1'; }
function isEnabled(){ return enableAllowed() && setting('enabled') === '1'; }

/* ---------- dates (Riyadh, YYYY-MM-DD) ---------- */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
function todayRiyadh(now = Date.now()){ return new Date(now + RIYADH_OFFSET_MS).toISOString().slice(0, 10); }
function addDays(dateStr, n){ return new Date(Date.parse(dateStr + 'T00:00:00Z') + n * DAY_MS).toISOString().slice(0, 10); }
function weekday(dateStr){ return new Date(dateStr + 'T00:00:00Z').getUTCDay(); }
function validDate(s){ return DATE_RE.test(String(s || '')) && !isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s; }
function toMin(t){ const [h, m] = t.split(':').map(Number); return h * 60 + m; }
function durationMin(start, end){ let a = toMin(start), b = toMin(end); if(b <= a) b += 1440; return b - a; }
// Absolute interval in minutes since epoch-day of `date` (Riyadh wall clock; DST-free).
function interval(date, start, end){
  const base = Date.parse(date + 'T00:00:00Z') / 60000;
  const a = base + toMin(start);
  return [a, a + durationMin(start, end)];
}
function bandOf(start){ const h = Number(start.slice(0, 2)); return h >= 4 && h < 12 ? 'M' : (h >= 12 && h < 20 ? 'E' : 'N'); }
function horizonEnd(){ return addDays(todayRiyadh(), Number(setting('horizon_days')) - 1); }

/* ---------- people & permissions ---------- */
function getUser(id){ return db.prepare('SELECT id, name, role, department, status FROM users WHERE id=?').get(id); }
function rosterStaff(){
  return db.prepare(`SELECT id, name, role, department FROM users WHERE status='ACTIVE' AND department IN (${ROSTER_DEPTS.map(() => '?').join(',')}) ORDER BY department, name`).all(...ROSTER_DEPTS);
}
function hasPerm(userId, perm){ return !!db.prepare('SELECT 1 FROM roster_permissions WHERE user_id=? AND perm=?').get(userId, perm); }
function isOwnerAdmin(u){ return u.role === 'Owner / Admin'; }
// Separation of duties: the proposer can never also be the Accounts approver
// (step 1) or the Owner final approver (step 2). An extra roster.propose grant
// is therefore ignored for Accounts and Owner / Admin users, even if one was
// written to the table by other means.
function proposeBarred(u){ return u.role === 'Accounts' || isOwnerAdmin(u); }
function canPropose(u){ return !proposeBarred(u) && (u.role === 'Manager' || hasPerm(u.id, 'roster.propose')); }
function isAccounts(u){ return u.role === 'Accounts'; }
function canFinalApprove(u){ return isOwnerAdmin(u) && hasPerm(u.id, 'roster.final_approve'); }
// Owner direct change: the final approver edits the schedule directly (no approval step).
function isOwnerDirect(u){ return canFinalApprove(u); }
function canEditSchedule(u){ return canPropose(u) || isOwnerDirect(u); }
// Departments a user may change: null = all (Owner direct, Manager); a roster.propose
// grantee only their own department; nobody else any.
function editDeptsFor(u){
  if(isOwnerDirect(u) || (canPropose(u) && u.role === 'Manager')) return null;
  return canPropose(u) ? [u.department] : [];
}
function deptScopeError(actor, items){
  const depts = editDeptsFor(actor);
  if(!depts) return null;
  for(const it of items){
    const t = getUser(it.userId);
    if(t && !depts.includes(t.department))
      return fail(400, `You can only change the schedule of ${depts.join(', ') || 'your department'} staff. ${t.name} is in ${t.department}.`, { userId: t.id });
  }
  return null;
}
// Who sees all departments and pending changes.
function isPrivileged(u){ return isOwnerAdmin(u) || u.role === 'Manager' || isAccounts(u) || canPropose(u); }
function permsFor(u){
  return { propose: canPropose(u), accounts: isAccounts(u), finalApprove: canFinalApprove(u), admin: isOwnerAdmin(u), privileged: isPrivileged(u),
    edit: canEditSchedule(u), ownerDirect: isOwnerDirect(u), editDepts: editDeptsFor(u) };
}

/* ---------- live roster ---------- */
function cell(userId, date){ return db.prepare('SELECT * FROM roster_assignments WHERE user_id=? AND work_date=?').get(userId, date); }
function cellObj(r){
  if(!r) return null;
  const o = { kind: r.kind, start: r.start, end: r.end, overnight: r.kind === 'SHIFT' ? toMin(r.end) <= toMin(r.start) : false };
  // Leave that came from a leave request / application is managed there and stays locked on the schedule.
  if(r.kind === 'LEAVE') o.locked = !!(r.leave_request_id || r.leave_app_id);
  return o;
}

// Fill missing days (today..horizon) from the weekly pattern + approved leave.
// INSERT OR IGNORE: never overwrites an existing (approved) day. Idempotent.
function fillFromPattern(actorId, source){
  const today = todayRiyadh(), end = horizonEnd();
  const pattern = db.prepare('SELECT user_id, day_index, start, end FROM shifts');
  const pat = {};
  for(const r of pattern.all()){ (pat[r.user_id] = pat[r.user_id] || [])[r.day_index] = r; }
  const leaves = db.prepare(`SELECT id, user_id, from_date, to_date, NULL app_id, NULL cat FROM leave_requests WHERE status='APPROVED' AND to_date>=? AND from_date<=?`).all(today, end);
  if(db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='leave_applications'`).get())
    leaves.push(...db.prepare(`SELECT NULL id, user_id, start_date from_date, end_date to_date, id app_id, category_name cat FROM leave_applications WHERE status='APPROVED' AND end_date>=? AND start_date<=?`).all(today, end));
  const ins = db.prepare('INSERT OR IGNORE INTO roster_assignments (user_id, work_date, kind, start, end, leave_request_id, change_id, updated_at, leave_app_id, leave_category) VALUES (?,?,?,?,?,?,NULL,?,?,?)');
  const hist = db.prepare('INSERT INTO roster_history (user_id, work_date, new_kind, new_start, new_end, source, applied_by, applied_at) VALUES (?,?,?,?,?,?,?,?)');
  const now = Date.now();
  let inserted = 0;
  db.exec('BEGIN');
  try{
    for(const u of rosterStaff()){
      const myLeaves = leaves.filter(l => l.user_id === u.id);
      for(let d = today; d <= end; d = addDays(d, 1)){
        const lv = myLeaves.find(l => l.from_date <= d && l.to_date >= d);
        let kind, s = null, e = null, lid = null, aid = null, cat = null;
        if(lv){ kind = 'LEAVE'; lid = lv.id; aid = lv.app_id; cat = lv.cat; }
        else {
          const p = (pat[u.id] || [])[weekday(d)];
          if(p && p.start && p.end){ kind = 'SHIFT'; s = p.start; e = p.end; } else kind = 'OFF';
        }
        const r = ins.run(u.id, d, kind, s, e, lid, now, aid, cat);
        if(r.changes){ inserted++; hist.run(u.id, d, kind, s, e, source, actorId, now); }
      }
    }
    db.exec('COMMIT');
  }catch(err){ db.exec('ROLLBACK'); throw err; }
  return inserted;
}

function readRoster(viewer, { from, to, dept }){
  const privileged = isPrivileged(viewer);
  let staff = rosterStaff();
  if(!privileged) staff = staff.filter(s => s.department === viewer.department);
  if(dept && dept !== 'ALL') staff = staff.filter(s => s.department === dept);
  const ids = staff.map(s => s.id);
  const rows = ids.length ? db.prepare(`SELECT * FROM roster_assignments WHERE work_date>=? AND work_date<=? AND user_id IN (${ids.map(() => '?').join(',')})`).all(from, to, ...ids) : [];
  const cells = {};
  for(const r of rows){
    const c = cellObj(r);
    // Privacy: staff never see why a colleague is away.
    if(c.kind === 'LEAVE'){ c.label = (privileged || r.user_id === viewer.id) ? (r.leave_category || 'Leave') : 'Away'; }
    (cells[r.user_id] = cells[r.user_id] || {})[r.work_date] = c;
  }
  let pending = {};
  if(privileged){
    const p = db.prepare(`SELECT i.user_id, i.work_date, i.new_kind, i.new_start, i.new_end, i.new_category, c.ref, c.status FROM roster_change_items i JOIN roster_changes c ON c.id=i.change_id
      WHERE c.status IN ('PENDING_ACCOUNTS','PENDING_OWNER') AND i.work_date>=? AND i.work_date<=?`).all(from, to);
    for(const r of p){ (pending[r.user_id] = pending[r.user_id] || {})[r.work_date] = { kind: r.new_kind, start: r.new_start, end: r.new_end, category: r.new_category || null, ref: r.ref, status: r.status }; }
  }
  return { from, to, today: todayRiyadh(), staff: staff.map(s => ({ id: s.id, name: s.name, department: s.department })), cells, pending: privileged ? pending : undefined };
}

/* ---------- validation ---------- */
function normItem(raw){
  const it = { userId: String(raw && raw.userId || ''), date: String(raw && raw.date || ''), kind: String(raw && raw.kind || '').toUpperCase(), start: raw && raw.start || null, end: raw && raw.end || null };
  if(it.kind !== 'SHIFT'){ it.start = null; it.end = null; }
  it.category = null;
  if(it.kind === 'LEAVE'){ const t = leaveTypeOf(raw && raw.category); it.category = t ? t.name : String(raw && raw.category || '') || null; }
  return it;
}

function validateItems(items, { excludeChangeId = null } = {}){
  const errors = [], warnings = [];
  const err = (it, msg) => errors.push({ userId: it.userId, date: it.date, message: msg });
  const warn = (it, msg) => warnings.push({ userId: it.userId, date: it.date, message: msg });
  const today = todayRiyadh(), last = horizonEnd();
  const restMin = Number(setting('rest_hours')) * 60;
  if(!Array.isArray(items) || !items.length) return { errors: [{ message: 'Add at least one day to change.' }], warnings };
  if(items.length > 200) return { errors: [{ message: 'Too many days in one proposal (max 200).' }], warnings };
  const seen = new Set();
  // Virtual roster = live roster with the proposal applied.
  const proposed = {};
  for(const it of items){ proposed[it.userId + '|' + it.date] = it; }
  const virt = (userId, date) => {
    const p = proposed[userId + '|' + date];
    if(p) return { kind: p.kind, start: p.start, end: p.end, category: p.category || null };
    const c = cell(userId, date);
    return c ? { kind: c.kind, start: c.start, end: c.end } : null;
  };
  for(const it of items){
    const key = it.userId + '|' + it.date;
    if(seen.has(key)){ err(it, 'The same day is listed twice.'); continue; }
    seen.add(key);
    const u = getUser(it.userId);
    if(!u || u.status !== 'ACTIVE' || !ROSTER_DEPTS.includes(u.department)){ err(it, 'Employee is not on the roster.'); continue; }
    if(!validDate(it.date)){ err(it, 'Date must be YYYY-MM-DD.'); continue; }
    if(it.date < today){ err(it, 'Past dates are locked.'); continue; }
    if(it.date > last){ err(it, 'Date is outside the 3-month roster window.'); continue; }
    if(!['SHIFT', 'OFF', 'LEAVE'].includes(it.kind)){ err(it, 'A schedule change can set a shift, OFF or a leave type.'); continue; }
    if(it.kind === 'LEAVE' && !leaveTypeOf(it.category)){ err(it, 'Choose a valid leave type.'); continue; }
    const cur = cell(it.userId, it.date);
    if(!cur){ err(it, 'This day has no approved roster yet. Run the baseline import first.'); continue; }
    if(cur.kind === 'LEAVE' && (cur.leave_request_id || cur.leave_app_id)){ err(it, 'Employee is on approved leave this day (from a leave request). Change it in Leave.'); continue; }
    if(it.kind === 'SHIFT'){
      if(!TIME_RE.test(String(it.start || '')) || !TIME_RE.test(String(it.end || ''))){ err(it, 'Start and end must be HH:MM.'); continue; }
      if(it.start === it.end){ err(it, 'Start and end cannot be the same.'); continue; }
      const mins = durationMin(it.start, it.end);
      if(mins < 60 || mins > 16 * 60){ err(it, 'A shift must be between 1 and 16 hours.'); continue; }
      if(RESTRICTED_9H.includes(u.department) && mins > 9 * 60){ err(it, 'Maximum scheduled working time is 9 hours per day.'); continue; }
      const [a, b] = interval(it.date, it.start, it.end);
      for(const off of [-1, 1]){
        const d = addDays(it.date, off), o = virt(it.userId, d);
        if(!o || o.kind !== 'SHIFT') continue;
        const [c, e] = interval(d, o.start, o.end);
        if(a < e && c < b){ err(it, `Overlaps the ${off < 0 ? 'previous' : 'next'} day's shift (${o.start}–${o.end}).`); continue; }
        const gap = off < 0 ? a - e : c - b;
        if(gap < restMin) err(it, `Only ${(gap / 60).toFixed(1)}h rest ${off < 0 ? 'after the previous' : 'before the next'} shift (minimum ${setting('rest_hours')}h).`);
      }
    }
    if(cur.kind === it.kind && (cur.start || null) === (it.start || null) && (cur.end || null) === (it.end || null) && (it.kind !== 'LEAVE' || (cur.leave_category || null) === it.category)) err(it, 'No change: this is already the approved value.');
    const clash = db.prepare(`SELECT c.ref FROM roster_change_items i JOIN roster_changes c ON c.id=i.change_id
      WHERE i.user_id=? AND i.work_date=? AND c.status IN ('PENDING_ACCOUNTS','PENDING_OWNER') AND c.id IS NOT ?`).get(it.userId, it.date, excludeChangeId);
    if(clash) warn(it, `Another proposal (${clash.ref}) also changes this day.`);
  }
  // Staffing: APPROVED rules block (decision F, override comes in Phase 2); PROPOSED rules only warn (decision E).
  const rules = db.prepare(`SELECT * FROM roster_staffing_rules WHERE status IN ('PROPOSED','APPROVED')`).all();
  if(rules.length && !errors.length){
    const dates = [...new Set(items.map(i => i.date))];
    for(const d of dates){
      for(const rule of rules){
        const staff = rosterStaff().filter(s => s.department === rule.dept);
        let n = 0;
        for(const s of staff){ const v = virt(s.id, d); if(v && v.kind === 'SHIFT' && (rule.band === 'ANY' || bandOf(v.start) === rule.band)) n++; }
        if(n < rule.min_staff){
          const msg = `${rule.dept}${rule.band !== 'ANY' ? ' ' + rule.band : ''} on ${d}: ${n} of minimum ${rule.min_staff}.`;
          if(rule.status === 'APPROVED') errors.push({ date: d, type: 'staffing', message: msg + ' (approved minimum)' });
          else warnings.push({ date: d, message: msg + ' (minimum not yet approved by Owner, warning only)' });
        }
      }
    }
  }
  // Only staffing errors left = the Owner may approve with a recorded reason (decision F).
  return { errors, warnings, needsOverride: errors.length > 0 && errors.every(e => e.type === 'staffing') };
}

/* ---------- proposals ---------- */
function changeRow(id){ return db.prepare('SELECT * FROM roster_changes WHERE id=?').get(id); }
function itemsOf(id){ return db.prepare('SELECT * FROM roster_change_items WHERE change_id=? ORDER BY work_date, user_id').all(id); }
function changeObj(row, { withItems = true } = {}){
  if(!row) return null;
  const p = getUser(row.proposer_id);
  const o = { id: row.id, ref: row.ref, revision: row.revision, status: row.status, reason: row.reason, urgent: !!row.urgent,
    proposer: { id: row.proposer_id, name: p ? p.name : row.proposer_id }, staleReason: row.stale_reason,
    createdAt: row.created_at, updatedAt: row.updated_at, submittedAt: row.submitted_at, decidedAt: row.decided_at };
  if(withItems){
    o.items = itemsOf(row.id).map(i => { const u = getUser(i.user_id); return { userId: i.user_id, name: u ? u.name : i.user_id, department: u ? u.department : null, date: i.work_date,
      old: { kind: i.old_kind, start: i.old_start, end: i.old_end, category: i.old_category || null }, new: { kind: i.new_kind, start: i.new_start, end: i.new_end, category: i.new_category || null } }; });
    o.approvals = db.prepare('SELECT * FROM roster_approvals WHERE change_id=? ORDER BY id').all(row.id).map(a => { const u = getUser(a.actor_id);
      return { revision: a.revision, stage: a.stage, decision: a.decision, actor: { id: a.actor_id, name: u ? u.name : a.actor_id }, note: a.note, at: a.created_at }; });
    o.overrides = db.prepare('SELECT * FROM roster_overrides WHERE change_id=? ORDER BY id').all(row.id).map(x => { const u = getUser(x.actor_id);
      return { revision: x.revision, actor: { id: x.actor_id, name: u ? u.name : x.actor_id }, reason: x.reason, details: JSON.parse(x.details || '[]'), at: x.created_at }; });
    o.checks = OPEN.includes(row.status) ? validateItems(o.items.map(i => ({ userId: i.userId, date: i.date, kind: i.new.kind, start: i.new.start, end: i.new.end, category: i.new.category })), { excludeChangeId: row.id }) : null;
  } else {
    o.itemCount = db.prepare('SELECT COUNT(*) n FROM roster_change_items WHERE change_id=?').get(row.id).n;
  }
  return o;
}

function writeItems(changeId, items){
  db.prepare('DELETE FROM roster_change_items WHERE change_id=?').run(changeId);
  const ins = db.prepare('INSERT INTO roster_change_items (change_id, user_id, work_date, old_kind, old_start, old_end, new_kind, new_start, new_end, old_category, new_category) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  for(const it of items){
    const c = cell(it.userId, it.date) || {};
    ins.run(changeId, it.userId, it.date, c.kind || null, c.start || null, c.end || null, it.kind, it.start, it.end, c.kind === 'LEAVE' ? (c.leave_category || null) : null, it.kind === 'LEAVE' ? (it.category || null) : null);
  }
}

function fail(code, error, extra){ return Object.assign({ code, error }, extra || {}); }

function createChange(actor, body){
  if(!canEditSchedule(actor)) return fail(403, 'Only the Manager (or an authorised proposer) can propose schedule changes.');
  const reason = String(body.reason || '').trim();
  if(!reason) return fail(400, 'A reason is required.');
  if(reason.length > 500) return fail(400, 'Reason is too long (max 500).');
  const items = (Array.isArray(body.items) ? body.items : []).map(normItem);
  const scope = deptScopeError(actor, items); if(scope) return scope;
  const v = validateItems(items);
  // Drafts may be saved with warnings, never with structural errors on unknown people/dates.
  const hard = v.errors.filter(e => /not on the roster|YYYY-MM-DD|Past dates|outside|same day is listed|Add at least|Too many|no approved roster/.test(e.message));
  if(hard.length) return fail(400, hard[0].message, { checks: v });
  const now = Date.now();
  let id;
  db.exec('BEGIN');
  try{
    id = Number(db.prepare('INSERT INTO roster_changes (proposer_id, reason, urgent, status, created_at, updated_at) VALUES (?,?,?,?,?,?)')
      .run(actor.id, reason, body.urgent ? 1 : 0, 'DRAFT', now, now).lastInsertRowid);
    db.prepare('UPDATE roster_changes SET ref=? WHERE id=?').run('CHG-' + String(id).padStart(4, '0'), id);
    writeItems(id, items);
    db.exec('COMMIT');
  }catch(e){ db.exec('ROLLBACK'); throw e; }
  AUDIT.logAudit(actor.id, 'roster_change.create', 'roster_change', String(id), `${items.length} day(s): ${reason}`);
  return { change: changeObj(changeRow(id)) };
}

function editChange(actor, id, body){
  const row = changeRow(id);
  if(!row) return fail(404, 'Proposal not found.');
  if(row.proposer_id !== actor.id) return fail(403, 'Only the proposer can edit this proposal.');
  if(!['DRAFT', 'PENDING_ACCOUNTS', 'PENDING_OWNER', 'REJECTED', 'STALE'].includes(row.status)) return fail(409, `A ${row.status} proposal cannot be edited.`);
  const reason = body.reason !== undefined ? String(body.reason || '').trim() : row.reason;
  if(!reason) return fail(400, 'A reason is required.');
  const items = Array.isArray(body.items) ? body.items.map(normItem) : null;
  if(items){
    const scope = deptScopeError(actor, items); if(scope) return scope;
    const v = validateItems(items, { excludeChangeId: id });
    const hard = v.errors.filter(e => /not on the roster|YYYY-MM-DD|Past dates|outside|same day is listed|Add at least|Too many|no approved roster/.test(e.message));
    if(hard.length) return fail(400, hard[0].message, { checks: v });
  }
  db.exec('BEGIN');
  try{
    // Any edit = new revision, back to DRAFT; earlier approvals no longer count (they keep their old revision number).
    db.prepare('UPDATE roster_changes SET reason=?, urgent=?, revision=revision+1, status=?, stale_reason=NULL, submitted_at=NULL, decided_at=NULL, updated_at=? WHERE id=?').run(reason, body.urgent !== undefined ? (body.urgent ? 1 : 0) : row.urgent, 'DRAFT', Date.now(), id);
    if(items) writeItems(id, items);
    db.exec('COMMIT');
  }catch(e){ db.exec('ROLLBACK'); throw e; }
  AUDIT.logAudit(actor.id, 'roster_change.edit', 'roster_change', String(id), `revision ${row.revision + 1} (was ${row.status})`);
  return { change: changeObj(changeRow(id)) };
}

function submitChange(actor, id, body = {}){
  const row = changeRow(id);
  if(!row) return fail(404, 'Proposal not found.');
  if(row.proposer_id !== actor.id) return fail(403, 'Only the proposer can submit this proposal.');
  if(row.status !== 'DRAFT') return fail(409, 'Only a draft can be submitted.');
  const scope = deptScopeError(actor, itemsOf(id).map(i => ({ userId: i.user_id }))); if(scope) return scope;
  if(isOwnerDirect(actor)) return applyOwnerDirect(actor, row, body || {});
  const obj = changeObj(row);
  if(obj.checks.errors.length && !obj.checks.needsOverride) return fail(400, 'Fix the blocking issues before submitting.', { checks: obj.checks });
  // Shift changes: Manager proposes -> Owner approves (single step; Accounts is not involved).
  db.prepare('UPDATE roster_changes SET status=?, submitted_at=?, updated_at=? WHERE id=?').run('PENDING_OWNER', Date.now(), Date.now(), id);
  AUDIT.logAudit(actor.id, 'roster_change.submit', 'roster_change', String(id), `revision ${row.revision}${obj.checks.needsOverride ? ' · below approved minimum, needs Owner override' : ''}`);
  for(const p of db.prepare(`SELECT user_id FROM roster_permissions WHERE perm='roster.final_approve'`).all())
    if(p.user_id !== actor.id) NOTIFY.notifyUser(p.user_id, 'roster_change', `${row.urgent ? 'URGENT · ' : ''}Schedule change ${row.ref} needs your approval.${obj.checks.needsOverride ? ' Staffing would fall below an approved minimum.' : ''}`, { refType: 'roster_change', refId: String(id) });
  return { change: changeObj(changeRow(id)) };
}

function withdrawChange(actor, id){
  const row = changeRow(id);
  if(!row) return fail(404, 'Proposal not found.');
  if(row.proposer_id !== actor.id) return fail(403, 'Only the proposer can withdraw this proposal.');
  if(!OPEN.includes(row.status)) return fail(409, `A ${row.status} proposal cannot be withdrawn.`);
  db.prepare('UPDATE roster_changes SET status=?, decided_at=?, updated_at=? WHERE id=?').run('WITHDRAWN', Date.now(), Date.now(), id);
  AUDIT.logAudit(actor.id, 'roster_change.withdraw', 'roster_change', String(id), null);
  return { change: changeObj(changeRow(id)) };
}

function markStale(row, why){
  db.prepare('UPDATE roster_changes SET status=?, stale_reason=?, updated_at=? WHERE id=?').run('STALE', why, Date.now(), row.id);
  AUDIT.logAudit('system', 'roster_change.stale', 'roster_change', String(row.id), why);
  NOTIFY.notifyUser(row.proposer_id, 'roster_change', `${row.ref} can no longer be activated: ${why} Please revise and resubmit.`, { refType: 'roster_change', refId: String(row.id) });
}

// Lazy expiry: a pending proposal whose first date has passed can never activate.
function expirePassed(){
  const today = todayRiyadh();
  const rows = db.prepare(`SELECT c.* FROM roster_changes c WHERE c.status IN ('PENDING_ACCOUNTS','PENDING_OWNER')
    AND EXISTS (SELECT 1 FROM roster_change_items i WHERE i.change_id=c.id AND i.work_date < ?)`).all(today);
  for(const r of rows) markStale(r, 'A date in this proposal has already passed.');
}

function decide(actor, id, body, decision){
  expirePassed();
  const row = changeRow(id);
  if(!row) return fail(404, 'Proposal not found.');
  let stage;
  // PENDING_ACCOUNTS only exists on rows submitted under the old two-step rule; the Owner decides those too.
  if(row.status === 'PENDING_ACCOUNTS' || row.status === 'PENDING_OWNER') stage = 'owner';
  else return fail(409, `This proposal is ${row.status} and cannot be ${decision === 'APPROVED' ? 'approved' : 'rejected'}.`);
  if(stage === 'accounts' && !isAccounts(actor)) return fail(403, 'Step 1 is for Accounts.');
  if(stage === 'owner' && !canFinalApprove(actor)) return fail(403, 'Only the Owner can approve shift changes.');
  if(actor.id === row.proposer_id) return fail(403, 'You cannot approve or reject your own proposal.');
  const affected = itemsOf(id).map(i => i.user_id);
  if(affected.includes(actor.id)) return fail(403, 'You cannot approve or reject a change to your own schedule.');
  if(Number(body.revision) !== row.revision) return fail(409, 'This proposal was changed. Reload and review the latest revision.', { revision: row.revision });
  const note = String(body.note || body.reason || '').trim().slice(0, 500);
  if(decision === 'REJECTED' && !note) return fail(400, 'A reason is required to reject.');
  const now = Date.now();

  if(decision === 'REJECTED'){
    db.exec('BEGIN');
    try{
      db.prepare('INSERT INTO roster_approvals (change_id, revision, stage, decision, actor_id, note, created_at) VALUES (?,?,?,?,?,?,?)').run(id, row.revision, stage, 'REJECTED', actor.id, note, now);
      db.prepare('UPDATE roster_changes SET status=?, decided_at=?, updated_at=? WHERE id=?').run('REJECTED', now, now, id);
      db.exec('COMMIT');
    }catch(e){ db.exec('ROLLBACK'); throw e; }
    AUDIT.logAudit(actor.id, 'roster_change.reject', 'roster_change', String(id), `${stage}: ${note}`);
    NOTIFY.notifyUser(row.proposer_id, 'roster_change', `${row.ref} was rejected by ${stage === 'accounts' ? 'Accounts' : 'the Owner'}: ${note}`, { refType: 'roster_change', refId: String(id) });
    return { change: changeObj(changeRow(id)) };
  }

  // Approve: re-run the checks against the live roster first.
  const items = itemsOf(id);
  const v = validateItems(items.map(i => ({ userId: i.user_id, date: i.work_date, kind: i.new_kind, start: i.new_start, end: i.new_end, category: i.new_category || null })), { excludeChangeId: id });
  if(v.errors.length && !v.needsOverride) return fail(409, 'Checks no longer pass: ' + v.errors[0].message, { checks: v });
  // Staffing below an APPROVED minimum: Accounts may pass it on; only the Owner may approve, with a reason (decision F).
  const overrideReason = String(body.overrideReason || '').trim().slice(0, 500);
  if(v.needsOverride && stage === 'owner' && !(body.override === true && overrideReason))
    return fail(409, 'Staffing falls below an approved minimum. Approve with a staffing override and a reason, or reject.', { checks: v, overrideRequired: true });

  if(stage === 'accounts'){
    db.exec('BEGIN');
    try{
      db.prepare('INSERT INTO roster_approvals (change_id, revision, stage, decision, actor_id, note, created_at) VALUES (?,?,?,?,?,?,?)').run(id, row.revision, 'accounts', 'APPROVED', actor.id, note || null, now);
      db.prepare('UPDATE roster_changes SET status=?, updated_at=? WHERE id=?').run('PENDING_OWNER', now, id);
      db.exec('COMMIT');
    }catch(e){ db.exec('ROLLBACK'); throw e; }
    AUDIT.logAudit(actor.id, 'roster_change.approve_accounts', 'roster_change', String(id), note || null);
    for(const p of db.prepare(`SELECT user_id FROM roster_permissions WHERE perm='roster.final_approve'`).all()){
      if(p.user_id !== row.proposer_id) NOTIFY.notifyUser(p.user_id, 'roster_change', `Schedule change ${row.ref} is ready for your final approval.`, { refType: 'roster_change', refId: String(id) });
    }
    NOTIFY.notifyUser(row.proposer_id, 'roster_change', `${row.ref} was approved by Accounts and is waiting for the Owner.`, { refType: 'roster_change', refId: String(id) });
    return { change: changeObj(changeRow(id)) };
  }

  return activate(actor, row, items, v, { note, overrideReason, direct: false });
}

// Owner direct change: the Owner's own draft is checked exactly like an approval
// and activated at once through activate() (no PENDING_OWNER step).
function applyOwnerDirect(actor, row, body){
  const id = row.id;
  const items = itemsOf(id);
  if(items.some(i => i.user_id === actor.id)) return fail(403, 'You cannot approve or reject a change to your own schedule.');
  const v = validateItems(items.map(i => ({ userId: i.user_id, date: i.work_date, kind: i.new_kind, start: i.new_start, end: i.new_end, category: i.new_category || null })), { excludeChangeId: id });
  if(v.errors.length && !v.needsOverride) return fail(400, 'Fix the blocking issues first: ' + v.errors[0].message, { checks: v });
  const overrideReason = String(body.overrideReason || '').trim().slice(0, 500);
  if(v.needsOverride && !(body.override === true && overrideReason))
    return fail(409, 'Staffing falls below an approved minimum. Give a reason for the staffing override to apply this change.', { checks: v, overrideRequired: true });
  db.prepare('UPDATE roster_changes SET submitted_at=?, updated_at=? WHERE id=?').run(Date.now(), Date.now(), id);
  return activate(actor, changeRow(id), items, v, { note: 'Owner direct change', overrideReason, direct: true });
}

/* ---------- Owner: weekly schedule (2026-11) ----------
   The Owner sets one employee's Sunday..Saturday pattern. It is saved as the
   weekly pattern (used for days added after the 3-month window and for the
   Home screens) and applied at once, as an Owner direct change, to every
   day from tomorrow to the end of the window that differs. Leave days and
   today are never touched. */
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function weeklyOf(userId){
  const out = DAY_NAMES.map(() => ({ kind: 'OFF', start: null, end: null }));
  for(const r of db.prepare('SELECT day_index, start, end FROM shifts WHERE user_id=?').all(userId))
    if(r.day_index >= 0 && r.day_index < 7 && r.start && r.end) out[r.day_index] = { kind: 'SHIFT', start: r.start, end: r.end };
  return out;
}
function setWeekly(actor, body){
  if(!isOwnerDirect(actor)) return fail(403, 'Only the Owner can set a weekly schedule.');
  const u = getUser(String(body.userId || ''));
  if(!u || u.status !== 'ACTIVE' || !ROSTER_DEPTS.includes(u.department)) return fail(400, 'Employee is not on the roster.');
  if(u.id === actor.id) return fail(403, 'You cannot change your own schedule.');
  const days = Array.isArray(body.days) ? body.days : null;
  if(!days || days.length !== 7) return fail(400, 'Give all 7 days (Sunday to Saturday).');
  const pat = [];
  for(let i = 0; i < 7; i++){
    const d = days[i] || {}; const kind = String(d.kind || '').toUpperCase();
    if(kind === 'OFF'){ pat.push({ kind: 'OFF', start: null, end: null }); continue; }
    if(kind !== 'SHIFT' || !TIME_RE.test(String(d.start || '')) || !TIME_RE.test(String(d.end || '')) || d.start === d.end)
      return fail(400, `${DAY_NAMES[i]}: give a start and end time (HH:MM), or OFF.`);
    if(RESTRICTED_9H.includes(u.department) && durationMin(d.start, d.end) > 540) return fail(400, `${DAY_NAMES[i]}: maximum scheduled working time is 9 hours per day.`);
    pat.push({ kind: 'SHIFT', start: d.start, end: d.end });
  }
  const reason = String(body.reason || '').trim().slice(0, 500) || `Weekly schedule for ${u.name}`;
  fillFromPattern('system', 'rolling');
  const items = [];
  for(let d = addDays(todayRiyadh(), 1), last = horizonEnd(); d <= last; d = addDays(d, 1)){
    const c = cell(u.id, d); if(!c || c.kind === 'LEAVE') continue;
    const p = pat[weekday(d)];
    if(c.kind === p.kind && (c.start || null) === p.start && (c.end || null) === p.end) continue;
    items.push({ userId: u.id, date: d, kind: p.kind, start: p.start, end: p.end });
  }
  let change = null;
  if(items.length){
    const c = createChange(actor, { reason, items }); if(c.error) return c;
    const r = applyOwnerDirect(actor, changeRow(c.change.id), body);
    if(r.error){
      db.prepare(`UPDATE roster_changes SET status='WITHDRAWN', updated_at=? WHERE id=? AND status='DRAFT'`).run(Date.now(), c.change.id);
      return r;
    }
    change = r.change;
  }
  const up = db.prepare('INSERT INTO shifts (user_id, day_index, start, end) VALUES (?,?,?,?) ON CONFLICT(user_id, day_index) DO UPDATE SET start=excluded.start, end=excluded.end');
  db.exec('BEGIN');
  try{ pat.forEach((p, i) => up.run(u.id, i, p.start, p.end)); db.exec('COMMIT'); }catch(e){ db.exec('ROLLBACK'); throw e; }
  AUDIT.logAudit(actor.id, 'roster.weekly_pattern', 'user', u.id,
    pat.map((p, i) => DAY_NAMES[i].slice(0, 3) + ' ' + (p.kind === 'SHIFT' ? p.start + '-' + p.end : 'OFF')).join(', ') + ` · ${items.length} day(s) updated${change ? ' (' + change.ref + ')' : ''}`);
  return { userId: u.id, name: u.name, pattern: pat, changedDays: items.length, change };
}

// Owner activation (approval or Owner direct change): atomic, with a stale check on every item.
function activate(actor, row, items, v, { note, overrideReason, direct }){
  const id = row.id, now = Date.now();
  const staleItem = items.find(i => { const c = cell(i.user_id, i.work_date) || {};
    return (c.kind || null) !== i.old_kind || (c.start || null) !== i.old_start || (c.end || null) !== i.old_end
      || (c.kind === 'LEAVE' && (c.leave_category || null) !== (i.old_category || null)); });
  if(staleItem){
    markStale(row, `The approved roster for ${staleItem.work_date} changed after this proposal was made.`);
    return fail(409, 'STALE: the live roster changed since this proposal was made. The proposer must revise it.', { status: 'STALE' });
  }
  const upd = db.prepare('UPDATE roster_assignments SET kind=?, start=?, end=?, leave_category=?, leave_request_id=NULL, leave_app_id=NULL, change_id=?, updated_at=? WHERE user_id=? AND work_date=?');
  const hist = db.prepare('INSERT INTO roster_history (user_id, work_date, old_kind, old_start, old_end, new_kind, new_start, new_end, change_id, source, applied_by, applied_at, old_category, new_category) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  db.exec('BEGIN');
  try{
    db.prepare('INSERT INTO roster_approvals (change_id, revision, stage, decision, actor_id, note, created_at) VALUES (?,?,?,?,?,?,?)').run(id, row.revision, 'owner', 'APPROVED', actor.id, note || null, now);
    if(v.needsOverride) db.prepare('INSERT INTO roster_overrides (change_id, revision, actor_id, reason, details, created_at) VALUES (?,?,?,?,?,?)')
      .run(id, row.revision, actor.id, overrideReason, JSON.stringify(v.errors.map(e => e.message)), now);
    for(const i of items){
      upd.run(i.new_kind, i.new_start, i.new_end, i.new_kind === 'LEAVE' ? (i.new_category || null) : null, id, now, i.user_id, i.work_date);
      hist.run(i.user_id, i.work_date, i.old_kind, i.old_start, i.old_end, i.new_kind, i.new_start, i.new_end, id, 'change', actor.id, now, i.old_category || null, i.new_category || null);
    }
    db.prepare('UPDATE roster_changes SET status=?, decided_at=?, updated_at=? WHERE id=?').run('APPROVED', now, now, id);
    db.exec('COMMIT');
  }catch(e){ db.exec('ROLLBACK'); throw e; }
  AUDIT.logAudit(actor.id, direct ? 'roster_change.owner_direct' : 'roster_change.approve_owner', 'roster_change', String(id), `${direct ? 'Owner direct change · ' : ''}activated ${items.length} day(s)${direct ? ': ' + row.reason : ''}`);
  if(v.needsOverride) AUDIT.logAudit(actor.id, 'roster_change.staffing_override', 'roster_change', String(id), `${overrideReason} | ${v.errors.map(e => e.message).join('; ')}`);
  if(!direct) NOTIFY.notifyUser(row.proposer_id, 'roster_change', `${row.ref} is approved and now active.`, { refType: 'roster_change', refId: String(id) });
  const fmt = (k, s, e, c) => k === 'SHIFT' ? `${s}–${e}` : k === 'LEAVE' ? (c || 'Leave') : k;
  const byUser = {};
  for(const i of items) (byUser[i.user_id] = byUser[i.user_id] || []).push(`${i.work_date}: ${fmt(i.old_kind, i.old_start, i.old_end, i.old_category)} → ${fmt(i.new_kind, i.new_start, i.new_end, i.new_category)}`);
  for(const uid of Object.keys(byUser)) NOTIFY.notifyUser(uid, 'roster_updated', `Your schedule changed (approved): ${byUser[uid].join('; ')}`, { refType: 'roster_change', refId: String(id) });
  return { change: changeObj(changeRow(id)) };
}

function listChanges(viewer, status){
  expirePassed();
  let rows;
  if(status && status !== 'ALL') rows = db.prepare('SELECT * FROM roster_changes WHERE status=? ORDER BY id DESC LIMIT 200').all(status);
  else rows = db.prepare('SELECT * FROM roster_changes ORDER BY id DESC LIMIT 200').all();
  // Drafts are private to their proposer.
  rows = rows.filter(r => r.status !== 'DRAFT' || r.proposer_id === viewer.id);
  rows.sort((a, b) => (OPEN.includes(b.status) && b.urgent) - (OPEN.includes(a.status) && a.urgent) || b.id - a.id);
  return rows.map(r => {
    const o = changeObj(r, { withItems: false });
    o.myTurn = (r.status === 'PENDING_ACCOUNTS' || r.status === 'PENDING_OWNER') && canFinalApprove(viewer) && r.proposer_id !== viewer.id;
    return o;
  });
}

/* ---------- Phase 2: staffing minimums (decision E: Manager proposes, Owner approves) ---------- */
const BANDS = ['ANY', 'M', 'E', 'N'];
function ruleObj(r){
  const p = r.proposed_by && getUser(r.proposed_by), a = r.approved_by && getUser(r.approved_by);
  return { id: r.id, dept: r.dept, band: r.band, min: r.min_staff, status: r.status, note: r.note,
    proposedBy: p ? { id: p.id, name: p.name } : null, approvedBy: a ? { id: a.id, name: a.name } : null, approvedAt: r.approved_at, createdAt: r.created_at };
}
function listRules(){ return db.prepare(`SELECT * FROM roster_staffing_rules ORDER BY CASE status WHEN 'PROPOSED' THEN 0 WHEN 'APPROVED' THEN 1 ELSE 2 END, dept, band, id DESC LIMIT 300`).all().map(ruleObj); }
function proposeRules(actor, body){
  if(!canPropose(actor)) return fail(403, 'Only the Manager can propose staffing minimums.');
  const rules = Array.isArray(body.rules) ? body.rules : [];
  if(!rules.length || rules.length > 40) return fail(400, 'Give between 1 and 40 rules.');
  for(const r of rules){
    if(!ROSTER_DEPTS.includes(r.dept)) return fail(400, 'Unknown department: ' + r.dept);
    if(!BANDS.includes(r.band || 'ANY')) return fail(400, 'Band must be ANY, M, E or N.');
    if(!Number.isInteger(r.min) || r.min < 0 || r.min > 50) return fail(400, 'Minimum must be a whole number 0–50.');
  }
  const now = Date.now(); const ids = [];
  db.exec('BEGIN');
  try{
    for(const r of rules){
      const band = r.band || 'ANY';
      // A newer proposal replaces an older, still-pending one for the same slot.
      db.prepare(`UPDATE roster_staffing_rules SET status='RETIRED', note=COALESCE(note,'')||' replaced by a newer proposal' WHERE dept=? AND band=? AND status='PROPOSED'`).run(r.dept, band);
      ids.push(Number(db.prepare(`INSERT INTO roster_staffing_rules (dept, band, min_staff, status, proposed_by, created_at, note) VALUES (?,?,?,?,?,?,?)`)
        .run(r.dept, band, r.min, 'PROPOSED', actor.id, now, String(body.note || '').slice(0, 300) || null).lastInsertRowid));
    }
    db.exec('COMMIT');
  }catch(e){ db.exec('ROLLBACK'); throw e; }
  AUDIT.logAudit(actor.id, 'roster_staffing.propose', 'roster_staffing', ids.join(','), rules.map(r => `${r.dept} ${r.band || 'ANY'} ≥ ${r.min}`).join('; '));
  for(const p of db.prepare(`SELECT user_id FROM roster_permissions WHERE perm='roster.final_approve'`).all())
    if(p.user_id !== actor.id) NOTIFY.notifyUser(p.user_id, 'roster_staffing', `${rules.length} minimum staffing rule(s) proposed by ${actor.name} need your approval. Until approved they are warnings only.`, { refType: 'roster_staffing' });
  return { rules: listRules() };
}
function decideRule(actor, id, approve, note){
  if(!canFinalApprove(actor)) return fail(403, 'Only the Owner can approve staffing minimums.');
  const r = db.prepare('SELECT * FROM roster_staffing_rules WHERE id=?').get(id);
  if(!r) return fail(404, 'Rule not found.');
  if(r.status !== 'PROPOSED') return fail(409, 'Only a proposed rule can be decided.');
  if(r.proposed_by === actor.id) return fail(403, 'You cannot approve your own proposal.');
  const now = Date.now();
  if(approve){
    db.exec('BEGIN');
    try{
      db.prepare(`UPDATE roster_staffing_rules SET status='RETIRED', note=COALESCE(note,'')||' superseded' WHERE dept=? AND band=? AND status='APPROVED'`).run(r.dept, r.band);
      db.prepare(`UPDATE roster_staffing_rules SET status='APPROVED', approved_by=?, approved_at=? WHERE id=?`).run(actor.id, now, id);
      db.exec('COMMIT');
    }catch(e){ db.exec('ROLLBACK'); throw e; }
  } else {
    if(!String(note || '').trim()) return fail(400, 'A reason is required to reject.');
    db.prepare(`UPDATE roster_staffing_rules SET status='RETIRED', note=? WHERE id=?`).run('Rejected by Owner: ' + String(note).trim().slice(0, 300), id);
  }
  AUDIT.logAudit(actor.id, approve ? 'roster_staffing.approve' : 'roster_staffing.reject', 'roster_staffing', String(id), `${r.dept} ${r.band} ≥ ${r.min_staff}${note ? ' · ' + note : ''}`);
  if(r.proposed_by) NOTIFY.notifyUser(r.proposed_by, 'roster_staffing', `Minimum staffing ${r.dept} ${r.band} ≥ ${r.min_staff} was ${approve ? 'approved and is now enforced' : 'rejected'}.`, { refType: 'roster_staffing', refId: String(id) });
  return { rules: listRules() };
}

/* ---------- Phase 2: coverage ---------- */
function coverage(viewer, { from, to }){
  const rules = db.prepare(`SELECT * FROM roster_staffing_rules WHERE status IN ('PROPOSED','APPROVED')`).all();
  const staff = rosterStaff();
  const rows = db.prepare('SELECT user_id, work_date, kind, start FROM roster_assignments WHERE work_date>=? AND work_date<=?').all(from, to);
  const byKey = {}; for(const r of rows) byKey[r.user_id + '|' + r.work_date] = r;
  const pendingDates = new Set(db.prepare(`SELECT DISTINCT i.work_date d FROM roster_change_items i JOIN roster_changes c ON c.id=i.change_id WHERE c.status IN ('PENDING_ACCOUNTS','PENDING_OWNER') AND i.work_date>=? AND i.work_date<=?`).all(from, to).map(r => r.d));
  const out = {}; let short = 0, tight = 0, warn = 0;
  for(const dept of ROSTER_DEPTS){
    const people = staff.filter(s => s.department === dept); if(!people.length) continue;
    const dr = rules.filter(r => r.dept === dept);
    out[dept] = {};
    for(let d = from; d <= to; d = addDays(d, 1)){
      const counts = { ANY: 0, M: 0, E: 0, N: 0 }, leave = []; let known = false;
      for(const p of people){
        const c = byKey[p.id + '|' + d]; if(!c) continue; known = true;
        if(c.kind === 'SHIFT'){ counts.ANY++; counts[bandOf(c.start)]++; }
        if(c.kind === 'LEAVE') leave.push(p.id);
      }
      let st = known ? (dr.length ? 'ok' : 'none') : 'unknown';
      const checks = [];
      for(const r of dr){
        const n = counts[r.band]; const res = n < r.min_staff ? (r.status === 'APPROVED' ? 'short' : 'warn') : (n === r.min_staff ? 'tight' : 'ok');
        checks.push({ band: r.band, min: r.min_staff, n, ruleStatus: r.status, result: res });
      }
      if(known && checks.some(c => c.result === 'short')) st = 'short';
      else if(known && checks.some(c => c.result === 'warn')) st = 'warn';
      else if(known && checks.some(c => c.result === 'tight')) st = 'tight';
      if(st === 'short') short++; if(st === 'tight') tight++; if(st === 'warn') warn++;
      out[dept][d] = { status: st, counts, onLeave: leave.length, checks, pending: pendingDates.has(d) };
    }
  }
  const pend = db.prepare(`SELECT status, COUNT(*) n FROM roster_changes WHERE status IN ('PENDING_ACCOUNTS','PENDING_OWNER') GROUP BY status`).all();
  const n = s => (pend.find(p => p.status === s) || { n: 0 }).n;
  const myTurn = listChanges(viewer).filter(c => c.myTurn).length;
  return { from, to, today: todayRiyadh(), depts: out,
    kpis: { pendingAccounts: n('PENDING_ACCOUNTS'), pendingOwner: n('PENDING_OWNER'), myTurn, shortDays: short, tightDays: tight, warnDays: warn,
      onLeaveToday: db.prepare(`SELECT COUNT(*) n FROM roster_assignments WHERE work_date=? AND kind='LEAVE'`).get(todayRiyadh()).n,
      rulesProposed: rules.filter(r => r.status === 'PROPOSED').length, rulesApproved: rules.filter(r => r.status === 'APPROVED').length } };
}

/* ---------- Phase 2: reminders (pending > 24h, urgent > 2h) ---------- */
function runReminders(now = Date.now()){
  let sent = 0;
  const rows = db.prepare(`SELECT * FROM roster_changes WHERE status IN ('PENDING_ACCOUNTS','PENDING_OWNER')`).all();
  for(const r of rows){
    const stage = 'owner';
    let since = r.submitted_at;
    if(stage === 'owner'){ const a = db.prepare(`SELECT created_at FROM roster_approvals WHERE change_id=? AND revision=? AND stage='accounts' AND decision='APPROVED' ORDER BY id DESC`).get(r.id, r.revision); if(a) since = a.created_at; }
    const limit = (r.urgent ? 2 : 24) * 3600000;
    if(!since || now - since < limit) continue;
    const ins = db.prepare('INSERT OR IGNORE INTO roster_reminders (change_id, revision, stage, sent_at) VALUES (?,?,?,?)').run(r.id, r.revision, stage, now);
    if(!ins.changes) continue;
    const msg = `Reminder: ${r.urgent ? 'URGENT ' : ''}schedule change ${r.ref} has waited ${Math.floor((now - since) / 3600000)}h for your approval.`;
    for(const p of db.prepare(`SELECT user_id FROM roster_permissions WHERE perm='roster.final_approve'`).all()) if(p.user_id !== r.proposer_id) NOTIFY.notifyUser(p.user_id, 'roster_reminder', msg, { refType: 'roster_change', refId: String(r.id) });
    sent++;
  }
  return sent;
}

/* ---------- Phase 2: shift types (presets per department) ---------- */
function shiftTypes(){
  // First use: derive presets from the weekly patterns that already exist (no invented times).
  if(!db.prepare('SELECT 1 FROM roster_shift_types LIMIT 1').get()){
    const rows = db.prepare(`SELECT u.department dept, s.start, s.end, COUNT(*) n FROM shifts s JOIN users u ON u.id=s.user_id
      WHERE s.start IS NOT NULL AND u.status='ACTIVE' GROUP BY u.department, s.start, s.end ORDER BY u.department, n DESC`).all().filter(r => ROSTER_DEPTS.includes(r.dept));
    const ins = db.prepare('INSERT INTO roster_shift_types (dept, code, label, start, end, sort_order, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?)');
    const used = {};
    rows.forEach((r, i) => { const b = bandOf(r.start); const k = r.dept + b; used[k] = (used[k] || 0) + 1;
      const code = b + (used[k] > 1 ? used[k] : ''); ins.run(r.dept, code, `${code} ${r.start}–${r.end}`, r.start, r.end, i, 'system', Date.now()); });
  }
  return db.prepare('SELECT id, dept, code, label, start, end, active FROM roster_shift_types WHERE active=1 ORDER BY dept, sort_order, id').all();
}
function saveShiftTypes(actor, body){
  const dept = body.dept; const list = Array.isArray(body.types) ? body.types : null;
  if(!ROSTER_DEPTS.includes(dept) || !list || list.length > 12) return fail(400, 'Give a department and up to 12 shift types.');
  for(const t of list){
    if(!/^[A-Z][A-Z0-9]{0,3}$/.test(String(t.code || ''))) return fail(400, 'Code must be 1–4 capital letters/digits.');
    if(!TIME_RE.test(String(t.start || '')) || !TIME_RE.test(String(t.end || '')) || t.start === t.end) return fail(400, 'Times must be HH:MM and different.');
    if(RESTRICTED_9H.includes(dept) && durationMin(t.start, t.end) > 540) return fail(400, 'Maximum 9 hours for ' + dept + '.');
  }
  shiftTypes();
  db.exec('BEGIN');
  try{
    db.prepare('UPDATE roster_shift_types SET active=0, updated_by=?, updated_at=? WHERE dept=?').run(actor.id, Date.now(), dept);
    const ins = db.prepare('INSERT INTO roster_shift_types (dept, code, label, start, end, sort_order, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?)');
    list.forEach((t, i) => ins.run(dept, t.code, String(t.label || `${t.code} ${t.start}–${t.end}`).slice(0, 40), t.start, t.end, i, actor.id, Date.now()));
    db.exec('COMMIT');
  }catch(e){ db.exec('ROLLBACK'); throw e; }
  AUDIT.logAudit(actor.id, 'roster.shift_types', 'roster', dept, list.map(t => `${t.code} ${t.start}-${t.end}`).join(', '));
  return { shiftTypes: shiftTypes() };
}

/* ---------- Phase 2: today bridge for Home / availability screens ---------- */
// When enabled, the weekly-pattern entries for today and yesterday (Riyadh) are
// replaced by the approved dated roster, so ON DUTY / OFF DUTY uses real days.
function overlayToday(userId, schedule){
  if(!isEnabled()) return schedule;
  const t = todayRiyadh(), y = addDays(t, -1);
  const out = schedule.slice();
  for(const d of [t, y]){
    const c = cell(userId, d);
    if(c) out[weekday(d)] = c.kind === 'SHIFT' ? { start: c.start, end: c.end } : null;
  }
  return out;
}

/* ---------- HTTP routes ---------- */
function register({ route, authenticate, sendJSON, readBody }){
  const send = (res, r, ok = 200) => (r && r.error) ? sendJSON(res, r.code || 400, Object.assign({}, r, { code: undefined })) : sendJSON(res, ok, r);
  function guard(req, res, { admin = false, privileged = false, needsEnabled = true } = {}){
    const auth = authenticate(req);
    if(!auth){ sendJSON(res, 401, { error: 'Not authenticated.' }); return null; }
    if(needsEnabled && !isEnabled()){ sendJSON(res, 409, { error: 'The 3-month roster is not enabled.' }); return null; }
    if(admin && !isOwnerAdmin(auth.user)){ sendJSON(res, 403, { error: 'Owner / Admin only.' }); return null; }
    if(privileged && !isPrivileged(auth.user)){ sendJSON(res, 403, { error: 'Not permitted.' }); return null; }
    return auth.user;
  }
  const q = (req) => new URL(req.url, 'http://x').searchParams;
  function range(req){
    const s = q(req); const today = todayRiyadh();
    const from = validDate(s.get('from')) ? s.get('from') : today;
    let to = validDate(s.get('to')) ? s.get('to') : addDays(from, 6);
    if(to < from) to = from;
    if(Date.parse(to) - Date.parse(from) > 100 * DAY_MS) to = addDays(from, 100);
    return { from, to, dept: s.get('dept') || 'ALL' };
  }

  route('GET', /^\/api\/roster\/status$/, async (req, res) => {
    const u = guard(req, res, { needsEnabled: false }); if(!u) return;
    sendJSON(res, 200, { enabled: isEnabled(), leaveEnabled: isEnabled() && setting('leave_v2') === '1', enableAllowed: enableAllowed(), today: todayRiyadh(), horizonEnd: horizonEnd(), perms: permsFor(u), depts: ROSTER_DEPTS, leaveTypes: LEAVE_TYPES });
  });
  route('GET', /^\/api\/roster$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    fillFromPattern('system', 'rolling');
    sendJSON(res, 200, readRoster(u, range(req)));
  });
  route('GET', /^\/api\/roster\/me$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    const r = range(req);
    const rows = db.prepare('SELECT * FROM roster_assignments WHERE user_id=? AND work_date>=? AND work_date<=? ORDER BY work_date').all(u.id, r.from, r.to);
    sendJSON(res, 200, { from: r.from, to: r.to, today: todayRiyadh(), days: rows.map(x => Object.assign({ date: x.work_date }, cellObj(x), x.kind === 'LEAVE' ? { label: x.leave_category || 'Leave' } : {})) });
  });
  route('POST', /^\/api\/roster\/validate$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    if(!canEditSchedule(u)) return sendJSON(res, 403, { error: 'Not permitted.' });
    const b = await readBody(req);
    const vItems = (Array.isArray(b.items) ? b.items : []).map(normItem);
    const scope = deptScopeError(u, vItems); if(scope) return send(res, scope);
    sendJSON(res, 200, validateItems((Array.isArray(b.items) ? b.items : []).map(normItem), { excludeChangeId: b.changeId ? Number(b.changeId) : null }));
  });
  route('GET', /^\/api\/roster\/changes$/, async (req, res) => {
    const u = guard(req, res, { privileged: true }); if(!u) return;
    sendJSON(res, 200, { changes: listChanges(u, q(req).get('status')) });
  });
  route('POST', /^\/api\/roster\/changes$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    send(res, createChange(u, await readBody(req)), 201);
  });
  route('GET', /^\/api\/roster\/changes\/(\d+)$/, async (req, res, p) => {
    const u = guard(req, res, { privileged: true }); if(!u) return;
    const row = changeRow(Number(p[0]));
    if(!row || (row.status === 'DRAFT' && row.proposer_id !== u.id)) return sendJSON(res, 404, { error: 'Proposal not found.' });
    sendJSON(res, 200, { change: changeObj(row) });
  });
  route('PUT', /^\/api\/roster\/changes\/(\d+)$/, async (req, res, p) => {
    const u = guard(req, res); if(!u) return;
    send(res, editChange(u, Number(p[0]), await readBody(req)));
  });
  route('POST', /^\/api\/roster\/changes\/(\d+)\/(submit|withdraw|approve|reject)$/, async (req, res, p) => {
    const u = guard(req, res); if(!u) return;
    const id = Number(p[0]), act = p[1], body = await readBody(req);
    if(act === 'submit') return send(res, submitChange(u, id, body));
    if(act === 'withdraw') return send(res, withdrawChange(u, id));
    send(res, decide(u, id, body, act === 'approve' ? 'APPROVED' : 'REJECTED'));
  });
  route('GET', /^\/api\/roster\/weekly\/([a-z0-9._-]+)$/, async (req, res, p) => {
    const u = guard(req, res, { privileged: true }); if(!u) return;
    const t = getUser(p[0]);
    if(!t || !ROSTER_DEPTS.includes(t.department)) return sendJSON(res, 404, { error: 'Employee is not on the roster.' });
    sendJSON(res, 200, { userId: t.id, name: t.name, department: t.department, pattern: weeklyOf(t.id) });
  });
  route('POST', /^\/api\/roster\/weekly$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    send(res, setWeekly(u, await readBody(req)));
  });
  route('GET', /^\/api\/roster\/history$/, async (req, res) => {
    const u = guard(req, res, { privileged: true }); if(!u) return;
    const s = q(req); const uid = s.get('userId'); const r = range(req);
    const rows = uid ? db.prepare(`SELECT h.*, c.ref FROM roster_history h LEFT JOIN roster_changes c ON c.id=h.change_id WHERE h.user_id=? AND h.source='change' ORDER BY h.id DESC LIMIT 300`).all(uid)
      : db.prepare('SELECT * FROM roster_history WHERE work_date>=? AND work_date<=? AND source=? ORDER BY id DESC LIMIT 500').all(r.from, r.to, 'change');
    sendJSON(res, 200, { history: rows });
  });

  // ---- Phase 2 ----
  route('GET', /^\/api\/roster\/coverage$/, async (req, res) => {
    const u = guard(req, res, { privileged: true }); if(!u) return;
    const r = range(req); fillFromPattern('system', 'rolling');
    sendJSON(res, 200, coverage(u, r));
  });
  route('GET', /^\/api\/roster\/staffing$/, async (req, res) => {
    const u = guard(req, res, { privileged: true }); if(!u) return;
    sendJSON(res, 200, { rules: listRules() });
  });
  route('POST', /^\/api\/roster\/staffing$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    send(res, proposeRules(u, await readBody(req)), 201);
  });
  route('POST', /^\/api\/roster\/staffing\/(\d+)\/(approve|reject)$/, async (req, res, p) => {
    const u = guard(req, res); if(!u) return;
    const b = await readBody(req);
    send(res, decideRule(u, Number(p[0]), p[1] === 'approve', b.note));
  });
  route('GET', /^\/api\/roster\/shift-types$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    sendJSON(res, 200, { shiftTypes: shiftTypes() });
  });
  route('PUT', /^\/api\/roster\/admin\/shift-types$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    if(!canFinalApprove(u)) return sendJSON(res, 403, { error: 'Only the Owner can change shift types.' });
    send(res, saveShiftTypes(u, await readBody(req)));
  });
  route('POST', /^\/api\/roster\/admin\/run-reminders$/, async (req, res) => {
    const u = guard(req, res, { admin: true }); if(!u) return;
    sendJSON(res, 200, { sent: runReminders() });
  });

  // Hourly reminder sweep; does nothing while the feature is off.
  const t = setInterval(() => { try{ if(isEnabled()) runReminders(); }catch(e){ console.error('[roster] reminders failed:', e.message); } }, 3600000);
  if(t.unref) t.unref();

  // ---- Owner / Admin: flag, baseline, permissions (work while disabled) ----
  route('POST', /^\/api\/roster\/admin\/enable$/, async (req, res) => {
    const u = guard(req, res, { admin: true, needsEnabled: false }); if(!u) return;
    const b = await readBody(req); const on = !!b.enabled;
    if(on && !enableAllowed()) return sendJSON(res, 403, { error: 'The 3-month roster cannot be enabled on this server (development only).' });
    setSetting('enabled', on ? '1' : '0');
    AUDIT.logAudit(u.id, on ? 'roster.enable' : 'roster.disable', 'roster', 'flag', null);
    sendJSON(res, 200, { enabled: isEnabled() });
  });
  // One switch for the Owner in Admin Settings: Schedule + Leave together.
  // ON: gives the acting Owner the final-approval right, imports the weekly
  // pattern into the dated roster (idempotent) and switches both features on.
  // OFF: switches both off (data kept; legacy screens come back).
  route('POST', /^\/api\/roster\/admin\/switch$/, async (req, res) => {
    const u = guard(req, res, { admin: true, needsEnabled: false }); if(!u) return;
    const b = await readBody(req); const on = b.on === true;
    if(on){
      if(!enableAllowed()) return sendJSON(res, 403, { error: 'Schedule & Leave cannot be switched on: the server is missing ROSTER_V2_ALLOWED=1.' });
      db.prepare('INSERT OR IGNORE INTO roster_permissions (user_id, perm, granted_by, granted_at) VALUES (?,?,?,?)').run(u.id, 'roster.final_approve', u.id, Date.now());
      const n = fillFromPattern(u.id, 'baseline');
      setSetting('enabled', '1'); setSetting('leave_v2', '1');
      AUDIT.logAudit(u.id, 'roster.switch_on', 'roster', 'flag', `Schedule & Leave on · final approval for ${u.id} · ${n} day(s) imported`);
      return sendJSON(res, 200, { enabled: isEnabled(), leave: setting('leave_v2') === '1', inserted: n });
    }
    setSetting('leave_v2', '0'); setSetting('enabled', '0');
    AUDIT.logAudit(u.id, 'roster.switch_off', 'roster', 'flag', 'Schedule & Leave off');
    sendJSON(res, 200, { enabled: isEnabled(), leave: false, inserted: 0 });
  });
  route('POST', /^\/api\/roster\/admin\/baseline$/, async (req, res) => {
    const u = guard(req, res, { admin: true, needsEnabled: false }); if(!u) return;
    if(!enableAllowed()) return sendJSON(res, 403, { error: 'Development only.' });
    const n = fillFromPattern(u.id, 'baseline');
    AUDIT.logAudit(u.id, 'roster.baseline', 'roster', 'baseline', `${n} day(s) imported from weekly pattern and approved leave`);
    sendJSON(res, 200, { inserted: n, from: todayRiyadh(), to: horizonEnd() });
  });
  route('GET', /^\/api\/roster\/admin\/permissions$/, async (req, res) => {
    const u = guard(req, res, { admin: true, needsEnabled: false }); if(!u) return;
    sendJSON(res, 200, { permissions: db.prepare('SELECT user_id userId, perm, granted_by grantedBy, granted_at grantedAt FROM roster_permissions ORDER BY user_id').all() });
  });
  route('PUT', /^\/api\/roster\/admin\/permissions$/, async (req, res) => {
    const u = guard(req, res, { admin: true, needsEnabled: false }); if(!u) return;
    if(!enableAllowed()) return sendJSON(res, 403, { error: 'Development only.' });
    const b = await readBody(req);
    if(!PERMS.includes(b.perm)) return sendJSON(res, 400, { error: 'Unknown permission.' });
    const target = getUser(String(b.userId || ''));
    if(!target) return sendJSON(res, 404, { error: 'User not found.' });
    if(b.perm === 'roster.final_approve' && !isOwnerAdmin(target)) return sendJSON(res, 400, { error: 'Final approval can only be given to an Owner / Admin user.' });
    if(b.perm === 'roster.propose' && b.grant && proposeBarred(target))
      return sendJSON(res, 400, { error: 'Separation of duties: an Accounts or Owner / Admin user approves shift changes and cannot also propose them.' });
    // The special first approver for the Accountant's leave is retired: the Owner decides it directly.
    if(b.perm === 'leave.first_approve_accountant' && b.grant)
      return sendJSON(res, 400, { error: 'Not needed any more: the Owner approves the Accountant\'s leave directly.' });
    if(b.grant) db.prepare('INSERT OR IGNORE INTO roster_permissions (user_id, perm, granted_by, granted_at) VALUES (?,?,?,?)').run(target.id, b.perm, u.id, Date.now());
    else db.prepare('DELETE FROM roster_permissions WHERE user_id=? AND perm=?').run(target.id, b.perm);
    AUDIT.logAudit(u.id, b.grant ? 'roster.perm_grant' : 'roster.perm_revoke', 'user', target.id, b.perm);
    sendJSON(res, 200, { ok: true });
  });
}

module.exports = { register, isEnabled, overlayToday, runReminders, todayRiyadh, addDays, validateItems, interval, durationMin, ROSTER_DEPTS,
  // shared with leave2.js (Phase 3)
  enableAllowed, setting, setSetting, cell, weekday, bandOf, rosterStaff, hasPerm, canFinalApprove, isOwnerAdmin, getUser, fillFromPattern };
