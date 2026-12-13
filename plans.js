'use strict';
/* =========================================================
   Plans calendar (2026-12)

   A shared calendar of management plans for the Owner / Admin accounts,
   opened from the OPS app as its own page (/plans). Looks like a Teams
   calendar, but with numbered rows (1, 2, 3 …) under each date instead of
   hours: plans have dates, not times.

   - Shared: every account with the permission sees the same plans; each
     plan keeps who created it, every status change and every comment.
   - Status: Planning → Processing → In progress → Done, or On hold.
   - Status changes notify every other account that can use the calendar
     (OPS notification bell + phone push when push is set up); the person
     who made the change is not notified.
   - Nothing is deleted: there is no delete route; history is append-only.
   - Access: permission "plans.view" (Owner / Admin always; no other role by
     default). Checked on the server for every route.
   - New tables only (plan_items, plan_comments, plan_history).
   - PLANS_CALENDAR=0 switches the module off (routes answer 404).
========================================================= */
const { db } = require('./db');
const PERMS = require('./permissions');
const AUDIT = require('./audit');
const SHARED = require('./shared-data');
const NOTIFY = require('./notify');
const PUSH = require('./push');

db.exec(`
CREATE TABLE IF NOT EXISTS plan_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  department TEXT,
  responsible TEXT,
  notes TEXT,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'planning',
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_by TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plan_items_dates ON plan_items(start_date, end_date);
CREATE TABLE IF NOT EXISTS plan_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id INTEGER NOT NULL,
  body TEXT NOT NULL,
  user_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plan_comments_plan ON plan_comments(plan_id);
CREATE TABLE IF NOT EXISTS plan_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  detail TEXT,
  user_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plan_history_plan ON plan_history(plan_id);
`);

const STATUSES = [
  { key: 'planning', label: 'Planning' },
  { key: 'processing', label: 'Processing' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'done', label: 'Done' },
  { key: 'on_hold', label: 'On hold' },
];
const STATUS_LABEL = Object.fromEntries(STATUSES.map(s => [s.key, s.label]));
const DEPARTMENTS = SHARED.DEPARTMENTS.concat(['IT', 'Purchasing', 'Marketing', 'All staff']).filter((d, i, a) => a.indexOf(d) === i);

const enabled = () => process.env.PLANS_CALENDAR !== '0';
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);

function nameOf(userId){
  if(!userId) return '';
  try{ const u = db.prepare('SELECT name FROM users WHERE id=?').get(userId); return (u && u.name) || userId; }catch(e){ return userId; }
}
function itemObj(r){
  return { id: r.id, title: r.title, department: r.department || '', responsible: r.responsible || '', notes: r.notes || '',
    start: r.start_date, end: r.end_date, status: r.status, statusLabel: STATUS_LABEL[r.status] || r.status,
    createdBy: nameOf(r.created_by), createdAt: r.created_at, updatedBy: nameOf(r.updated_by), updatedAt: r.updated_at,
    comments: r.comments != null ? r.comments : undefined };
}
function history(planId, action, detail, userId){
  db.prepare('INSERT INTO plan_history (plan_id, action, detail, user_id, created_at) VALUES (?,?,?,?,?)').run(planId, action, detail || null, userId || null, Date.now());
}
// Validate the editable fields; returns { v, errors }.
function readFields(b, current){
  const v = {
    title: b.title !== undefined ? clean(b.title, 140) : current.title,
    department: b.department !== undefined ? clean(b.department, 60) : current.department,
    responsible: b.responsible !== undefined ? clean(b.responsible, 80) : current.responsible,
    notes: b.notes !== undefined ? clean(b.notes, 2000) : current.notes,
    start: b.start !== undefined ? String(b.start || '') : current.start,
    end: b.end !== undefined ? String(b.end || '') : current.end,
  };
  if(!v.end && isDate(v.start)) v.end = v.start;
  const errors = [];
  if(v.title.length < 2) errors.push('Enter a title for the plan.');
  if(!isDate(v.start)) errors.push('Choose the start date.');
  if(!isDate(v.end)) errors.push('Choose the end date.');
  if(isDate(v.start) && isDate(v.end) && v.end < v.start) errors.push('The end date cannot be before the start date.');
  if(isDate(v.start) && isDate(v.end) && daysBetween(v.start, v.end) > 366) errors.push('A plan can last at most one year.');
  if(v.department && !DEPARTMENTS.includes(v.department)) errors.push('Choose a department from the list.');
  return { v, errors };
}

// Tell everyone else who can use the calendar that a plan changed status.
function notifyStatus(plan, from, to, actor){
  const who = actor.name || actor.id;
  const msg = `Plan "${plan.title.slice(0, 80)}": ${STATUS_LABEL[from] || from} → ${STATUS_LABEL[to]} (by ${who})`;
  let users = [];
  try{ users = db.prepare("SELECT id, role, status FROM users WHERE status='ACTIVE'").all(); }catch(e){ return 0; }
  let n = 0;
  for(const x of users){
    if(x.id === actor.id || !PERMS.can(x, 'plans.view')) continue;
    try{ NOTIFY.notifyUser(x.id, 'plan_status', msg, { refType: 'plan', refId: plan.id }); n++; }catch(e){}
    Promise.resolve().then(() => PUSH.sendToUser(x.id, { title: 'Plans calendar', body: msg, tag: 'plan-' + plan.id, url: '/plans' })).catch(() => {});
  }
  return n;
}

function register({ route, authenticate, sendJSON, readBody }){
  const me = (req, res) => {
    if(!enabled()){ sendJSON(res, 404, { error: 'The Plans calendar is switched off.' }); return null; }
    const a = authenticate(req); if(!a){ sendJSON(res, 401, { error: 'Not authenticated.' }); return null; }
    if(!PERMS.can(a.user, 'plans.view')){ sendJSON(res, 403, { error: 'The Plans calendar is only for the Owner / Admin.' }); return null; }
    return a.user;
  };
  const getItem = id => db.prepare('SELECT * FROM plan_items WHERE id=?').get(Number(id));

  // Plans that overlap a date range (a week, a month …) + counts by status.
  route('GET', /^\/api\/plans$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    const q = new URL(req.url, 'http://x').searchParams;
    let from = q.get('from'), to = q.get('to');
    if(!isDate(from) || !isDate(to) || to < from || daysBetween(from, to) > 400) return sendJSON(res, 400, { error: 'Choose a valid date range.' });
    const rows = db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM plan_comments c WHERE c.plan_id = p.id) comments FROM plan_items p
      WHERE p.start_date <= ? AND p.end_date >= ? ORDER BY p.start_date, p.id LIMIT 2000`).all(to, from);
    const counts = Object.fromEntries(STATUSES.map(s => [s.key, 0])); rows.forEach(r => { if(counts[r.status] != null) counts[r.status]++; });
    sendJSON(res, 200, { from, to, statuses: STATUSES, departments: DEPARTMENTS, counts, total: rows.length, plans: rows.map(itemObj), me: { name: u.name || u.id } });
  });
  // One plan with its comments and history.
  route('GET', /^\/api\/plans\/(\d+)$/, async (req, res, p) => {
    const u = me(req, res); if(!u) return;
    const r = getItem(p[0]); if(!r) return sendJSON(res, 404, { error: 'Plan not found.' });
    const comments = db.prepare('SELECT * FROM plan_comments WHERE plan_id=? ORDER BY id').all(r.id).map(c => ({ id: c.id, body: c.body, by: nameOf(c.user_id), at: c.created_at }));
    const hist = db.prepare('SELECT * FROM plan_history WHERE plan_id=? ORDER BY id DESC LIMIT 100').all(r.id).map(h => ({ action: h.action, detail: h.detail, by: nameOf(h.user_id), at: h.created_at }));
    sendJSON(res, 200, { plan: itemObj(r), comments, history: hist, statuses: STATUSES, departments: DEPARTMENTS });
  });
  // New plan.
  route('POST', /^\/api\/plans$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    const b = await readBody(req);
    const { v, errors } = readFields(b, { title: '', department: '', responsible: '', notes: '', start: '', end: '' });
    const status = STATUS_LABEL[b.status] ? b.status : 'planning';
    if(errors.length) return sendJSON(res, 400, { error: errors.join(' ') });
    const now = Date.now();
    const id = Number(db.prepare(`INSERT INTO plan_items (title, department, responsible, notes, start_date, end_date, status, created_by, created_at, updated_by, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(v.title, v.department || null, v.responsible || null, v.notes || null, v.start, v.end, status, u.id, now, u.id, now).lastInsertRowid);
    history(id, 'created', STATUS_LABEL[status], u.id);
    AUDIT.logAudit(u.id, 'plans.create', 'plan', id, `${v.title} · ${v.start}${v.end !== v.start ? ' → ' + v.end : ''}`);
    sendJSON(res, 200, { ok: true, plan: itemObj(getItem(id)) });
  });
  // Edit title, dates, department, responsible, notes.
  route('POST', /^\/api\/plans\/(\d+)$/, async (req, res, p) => {
    const u = me(req, res); if(!u) return;
    const r = getItem(p[0]); if(!r) return sendJSON(res, 404, { error: 'Plan not found.' });
    const b = await readBody(req);
    const cur = itemObj(r);
    const { v, errors } = readFields(b, cur);
    if(errors.length) return sendJSON(res, 400, { error: errors.join(' ') });
    const changed = ['title', 'department', 'responsible', 'notes', 'start', 'end'].filter(k => (v[k] || '') !== (cur[k] || ''));
    if(!changed.length) return sendJSON(res, 200, { ok: true, plan: cur, changed: [] });
    db.prepare('UPDATE plan_items SET title=?, department=?, responsible=?, notes=?, start_date=?, end_date=?, updated_by=?, updated_at=? WHERE id=?')
      .run(v.title, v.department || null, v.responsible || null, v.notes || null, v.start, v.end, u.id, Date.now(), r.id);
    const words = { title: 'title', department: 'department', responsible: 'responsible', notes: 'notes', start: 'start date', end: 'end date' };
    history(r.id, 'edited', changed.map(k => words[k]).join(', '), u.id);
    AUDIT.logAudit(u.id, 'plans.edit', 'plan', r.id, changed.join(','));
    sendJSON(res, 200, { ok: true, plan: itemObj(getItem(r.id)), changed });
  });
  // Change status.
  route('POST', /^\/api\/plans\/(\d+)\/status$/, async (req, res, p) => {
    const u = me(req, res); if(!u) return;
    const r = getItem(p[0]); if(!r) return sendJSON(res, 404, { error: 'Plan not found.' });
    const b = await readBody(req);
    if(!STATUS_LABEL[b.status]) return sendJSON(res, 400, { error: 'Choose a status.' });
    if(b.status === r.status) return sendJSON(res, 200, { ok: true, plan: itemObj(r) });
    db.prepare('UPDATE plan_items SET status=?, updated_by=?, updated_at=? WHERE id=?').run(b.status, u.id, Date.now(), r.id);
    history(r.id, 'status', `${STATUS_LABEL[r.status] || r.status} → ${STATUS_LABEL[b.status]}`, u.id);
    AUDIT.logAudit(u.id, 'plans.status', 'plan', r.id, `${r.status} → ${b.status}`);
    notifyStatus(r, r.status, b.status, u);
    sendJSON(res, 200, { ok: true, plan: itemObj(getItem(r.id)) });
  });
  // Add a comment.
  route('POST', /^\/api\/plans\/(\d+)\/comments$/, async (req, res, p) => {
    const u = me(req, res); if(!u) return;
    const r = getItem(p[0]); if(!r) return sendJSON(res, 404, { error: 'Plan not found.' });
    const body = clean((await readBody(req)).body, 2000);
    if(body.length < 1) return sendJSON(res, 400, { error: 'Write a comment.' });
    const id = Number(db.prepare('INSERT INTO plan_comments (plan_id, body, user_id, created_at) VALUES (?,?,?,?)').run(r.id, body, u.id, Date.now()).lastInsertRowid);
    history(r.id, 'comment', null, u.id);
    AUDIT.logAudit(u.id, 'plans.comment', 'plan', r.id, `comment ${id}`);
    sendJSON(res, 200, { ok: true, id });
  });
}

module.exports = { register, enabled, STATUSES };
