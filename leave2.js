'use strict';
/* =========================================================
   Employee Self-Service Leave — Phase 3 (2026-10, design v0.3)

   Workflow (separate from shift changes):
     Employee applies for OWN leave
       -> step 1: Accounts            (PENDING_ACCOUNTS)
       -> step 2: Owner, final        (PENDING_OWNER)
     If the applicant is the Accountant, it goes straight to the Owner
     (PENDING_OWNER), who alone approves or rejects. No special approver.
       -> APPROVED: roster days marked, Manager warned if understaffed.
   Manager never approves or rejects leave. Nobody approves their own leave.
   The Owner has no apply option (decision J).

   Gates (nothing is invented):
   - Leave policy: Accountant enters -> HR/legal check recorded -> Owner
     approves (decision N). Without an active policy no deduction rules apply.
   - Employment records: Accountant enters -> Owner approves (decision O).
   - Automatic balances only when BOTH exist; otherwise "Not yet active" and
     requests carry balance_check='manual'.
   - Staffing never blocks leave (decision K). For non-statutory categories
     the Owner records an operational staffing exception with a reason.

   Safety: new tables only (CREATE TABLE IF NOT EXISTS). The old
   leave_requests flow is untouched; while this is enabled, NEW requests go
   here and old in-progress requests finish on the old 3-step flow.
   Off by default; can only be enabled with ROSTER_V2_ALLOWED=1.
========================================================= */
const { db } = require('./db');
const AUDIT = require('./audit');
const NOTIFY = require('./notify');
const R = require('./roster');

db.exec(`
CREATE TABLE IF NOT EXISTS leave_policy_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rules TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','HR_VERIFIED','APPROVED','REJECTED','RETIRED')),
  entered_by TEXT NOT NULL,
  hr_verifier_name TEXT, hr_verified_on TEXT, hr_reference TEXT, hr_recorded_by TEXT, hr_recorded_at INTEGER,
  approved_by TEXT, approved_at INTEGER, effective_from TEXT,
  note TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS employee_employment (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  employee_no TEXT,
  joining_date TEXT NOT NULL,
  entitlement_days REAL NOT NULL,
  opening_balance REAL NOT NULL,
  opening_as_of TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING_OWNER' CHECK (status IN ('PENDING_OWNER','APPROVED','REJECTED','SUPERSEDED')),
  entered_by TEXT NOT NULL,
  decided_by TEXT, decided_at INTEGER, note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_employment_user ON employee_employment(user_id, status);
CREATE TABLE IF NOT EXISTS leave_applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT UNIQUE,
  user_id TEXT NOT NULL,
  department TEXT NOT NULL,
  category_code TEXT NOT NULL,
  category_name TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  calendar_days INTEGER NOT NULL,
  rostered_days INTEGER NOT NULL,
  deduct_days REAL,
  deduct_from TEXT,
  return_date TEXT,
  return_time TEXT,
  reason TEXT NOT NULL,
  status TEXT NOT NULL,
  balance_check TEXT NOT NULL,
  policy_version_id INTEGER,
  staffing TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, decided_at INTEGER,
  cancelled_by TEXT, cancelled_at INTEGER, cancel_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_leave_apps_user ON leave_applications(user_id, status);
CREATE INDEX IF NOT EXISTS idx_leave_apps_dates ON leave_applications(start_date, end_date);
CREATE TABLE IF NOT EXISTS leave_app_approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id INTEGER NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('accounts','special','owner')),
  decision TEXT NOT NULL CHECK (decision IN ('APPROVED','REJECTED')),
  actor_id TEXT NOT NULL,
  note TEXT,
  staffing_exception TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_leave_app_approvals ON leave_app_approvals(app_id);
CREATE TABLE IF NOT EXISTS leave_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id INTEGER NOT NULL,
  uploaded_by TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data_uri TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_leave_documents_app ON leave_documents(app_id);
CREATE TABLE IF NOT EXISTS leave_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  counter TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('RESERVE','RELEASE','DEDUCT','REVERSE')),
  days REAL NOT NULL,
  app_id INTEGER,
  actor_id TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_leave_ledger_user ON leave_ledger(user_id);
`);

// The 7 categories requested. Names only; every rule comes from the approved policy.
const CATEGORIES = [
  { code: 'ANNUAL', name: 'Annual Vacation', icon: '✈' },
  { code: 'SICK', name: 'Sick Leave', icon: '✚' },
  { code: 'MEDICAL', name: 'Medical Leave', icon: '⚕' },
  { code: 'EMERGENCY', name: 'Emergency Leave', icon: '⚠' },
  { code: 'EMERGENCY_VAC', name: 'Emergency Vacation', icon: '✈!' },
  { code: 'UNPAID', name: 'Unpaid Leave', icon: '○' },
  { code: 'OTHER', name: 'Other Leave', icon: '•' },
  // Added 2026-11 from the Accounts leave sheet. Names match the schedule's leave types (roster.js).
  { code: 'MATERNITY', name: 'Maternity Leave', icon: '🤰' },
  { code: 'PATERNITY', name: 'Paternity Leave (new baby)', icon: '👶' },
  { code: 'MARRIAGE', name: 'Marriage Leave', icon: '💍' },
  { code: 'BEREAVEMENT', name: 'Bereavement Leave', icon: '🕊' },
  { code: 'HAJJ', name: 'Hajj Leave', icon: '🕋' },
];
const CODES = CATEGORIES.map(c => c.code);
/* Hotel leave sheet from Accounts (2026-11). Only the leave form uses this:
   it decides which types staff can pick, shows the allowed days, and warns
   (never blocks) when a request is longer. It does not touch any balance.
   Types marked N/A on the sheet are hidden from the form; requests already
   made with them still show and finish normally. */
const SHEET = {
  ANNUAL: { maxDays: 21, note: '21 days a year (30 days after 5 years of service), full pay.' },
  SICK: { maxDays: 120, note: 'Up to 120 days a year: first 30 days full pay, next 60 days 75%, last 30 days unpaid. Medical leave is included here.' },
  MATERNITY: { maxDays: 84, note: '12 weeks (84 days), full pay.' },
  PATERNITY: { maxDays: 3, note: '3 days within the first week after the baby is born, full pay.' },
  MARRIAGE: { maxDays: 5, note: '5 days, full pay.' },
  BEREAVEMENT: { maxDays: 5, note: '5 days for a spouse, parent or child; 3 days for a brother or sister. Full pay.' },
  HAJJ: { maxDays: 15, note: 'Up to 15 days including Eid al-Adha, once during service, full pay.' },
};
const FORM_HIDDEN = ['MEDICAL', 'EMERGENCY', 'EMERGENCY_VAC', 'UNPAID', 'OTHER']; // N/A on the sheet (Medical counts as Sick)
const DOC_MIME = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
const DOC_MAX_CHARS = 6000000; // ~4.5 MB, same bound as the existing attachments module
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;

/* ---------- flag ---------- */
function isEnabled(){ return R.enableAllowed() && R.setting('leave_v2') === '1'; }

/* ---------- helpers ---------- */
const today = () => R.todayRiyadh();
const addDays = R.addDays;
function validDate(s){ return DATE_RE.test(String(s || '')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s; }
function daysBetween(a, b){ return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY_MS); }
function fail(code, error, extra){ return Object.assign({ code, error }, extra || {}); }
function user(id){ return R.getUser(id); }
const isAccounts = u => u.role === 'Accounts';
const isSpecial = () => false; // special first approver retired: the Owner decides the Accountant's leave
const isFinal = u => R.canFinalApprove(u);
const canApply = u => u.status === 'ACTIVE' && !R.isOwnerAdmin(u); // decision J
function roundDown(x, step){ return Math.floor(x / step + 1e-9) * step; }

/* ---------- policy (decision N) ---------- */
function validateRules(rules){
  if(!rules || !Array.isArray(rules.categories)) return 'Rules must list categories.';
  if(![0.25, 0.5, 1].includes(Number(rules.rounding))) return 'Rounding must be 0.25, 0.5 or 1.';
  const seen = new Set();
  for(const c of rules.categories){
    if(!CODES.includes(c.code) || seen.has(c.code)) return 'Unknown or repeated category: ' + c.code;
    seen.add(c.code);
    if(!['ANNUAL', 'SICK', 'NONE'].includes(c.deducts)) return `${c.code}: deducts must be ANNUAL, SICK or NONE.`;
    if(!['CALENDAR', 'ROSTERED'].includes(c.dayBasis)) return `${c.code}: dayBasis must be CALENDAR or ROSTERED.`;
    for(const k of ['noticeDays', 'backdateDays']) if(!Number.isInteger(c[k]) || c[k] < 0 || c[k] > 365) return `${c.code}: ${k} must be 0–365.`;
    if(!(c.docAfterDays === null || (Number.isInteger(c.docAfterDays) && c.docAfterDays >= 0 && c.docAfterDays <= 365))) return `${c.code}: docAfterDays must be empty or 0–365.`;
    if(typeof c.statutory !== 'boolean' || typeof c.active !== 'boolean') return `${c.code}: statutory and active must be true/false.`;
  }
  return null;
}
function policyObj(r){
  if(!r) return null;
  const n = id => { const u = id && user(id); return u ? { id: u.id, name: u.name } : null; };
  return { id: r.id, status: r.status, rules: JSON.parse(r.rules), enteredBy: n(r.entered_by),
    hr: r.hr_verifier_name ? { verifierName: r.hr_verifier_name, verifiedOn: r.hr_verified_on, reference: r.hr_reference, recordedBy: n(r.hr_recorded_by) } : null,
    approvedBy: n(r.approved_by), approvedAt: r.approved_at, effectiveFrom: r.effective_from, note: r.note, createdAt: r.created_at };
}
function activePolicy(){
  return db.prepare(`SELECT * FROM leave_policy_versions WHERE status='APPROVED' AND effective_from<=? ORDER BY effective_from DESC, id DESC LIMIT 1`).get(today()) || null;
}
function categoriesNow(){
  const p = activePolicy(); const rules = p ? JSON.parse(p.rules) : null;
  return CATEGORIES.map(c => {
    const rule = rules && rules.categories.find(x => x.code === c.code);
    const sh = SHEET[c.code] || {};
    return Object.assign({}, c, { rule: rule || null, active: rule ? rule.active : true, maxDays: sh.maxDays || null, note: sh.note || null });
  }).filter(c => c.active && !FORM_HIDDEN.includes(c.code));
}

/* ---------- employment records (decision O) ---------- */
function recordObj(r, { full = true } = {}){
  if(!r) return null;
  const n = id => { const u = id && user(id); return u ? { id: u.id, name: u.name } : null; };
  const o = { id: r.id, userId: r.user_id, employeeNo: r.employee_no, joiningDate: r.joining_date, entitlementDays: r.entitlement_days,
    openingBalance: r.opening_balance, openingAsOf: r.opening_as_of, status: r.status, decidedBy: n(r.decided_by), decidedAt: r.decided_at, createdAt: r.created_at };
  if(full){ o.sourceRef = r.source_ref; o.enteredBy = n(r.entered_by); o.note = r.note; }
  return o;
}
function activeRecord(userId){ return db.prepare(`SELECT * FROM employee_employment WHERE user_id=? AND status='APPROVED' ORDER BY id DESC LIMIT 1`).get(userId) || null; }

/* ---------- roster-derived numbers ---------- */
function patternCell(userId, date){
  const p = db.prepare('SELECT start, end FROM shifts WHERE user_id=? AND day_index=?').get(userId, R.weekday(date));
  return p && p.start ? { kind: 'SHIFT', start: p.start, end: p.end } : { kind: 'OFF' };
}
function dayCell(userId, date){ return R.cell(userId, date) || patternCell(userId, date); }
function rosteredDays(userId, from, to){ let n = 0; for(let d = from; d <= to; d = addDays(d, 1)) if(dayCell(userId, d).kind === 'SHIFT') n++; return n; }
function returnDate(userId, end){
  for(let i = 1; i <= 31; i++){ const d = addDays(end, i); const c = dayCell(userId, d); if(c.kind === 'SHIFT') return { date: d, start: c.start }; }
  return { date: addDays(end, 1), start: null };
}
function staffingImpact(applicant, from, to){
  const rules = db.prepare(`SELECT * FROM roster_staffing_rules WHERE dept=? AND status IN ('PROPOSED','APPROVED')`).all(applicant.department);
  if(!rules.length) return [];
  const staff = R.rosterStaff().filter(s => s.department === applicant.department);
  const out = [];
  for(let d = from; d <= to; d = addDays(d, 1)){
    const own = dayCell(applicant.id, d);
    if(own.kind !== 'SHIFT') continue; // not working that day anyway
    for(const r of rules){
      let n = 0;
      for(const s of staff){ if(s.id === applicant.id) continue; const c = dayCell(s.id, d); if(c.kind === 'SHIFT' && (r.band === 'ANY' || R.bandOf(c.start) === r.band)) n++; }
      if(n < r.min_staff) out.push({ date: d, band: r.band, n, min: r.min_staff, ruleStatus: r.status, message: `${applicant.department}${r.band !== 'ANY' ? ' ' + r.band : ''} on ${d}: ${n} of minimum ${r.min_staff}${r.status === 'PROPOSED' ? ' (minimum not yet approved)' : ''}.` });
    }
  }
  return out;
}

/* ---------- balance ---------- */
function balanceFor(userId, { excludeAppId = null } = {}){
  const pol = activePolicy(), rec = activeRecord(userId);
  if(!pol || !rec){
    return { active: false, reason: !pol && !rec ? 'Leave policy and your employment record are not approved yet.' : !pol ? 'The leave policy is not approved yet.' : 'Your employment record is not approved yet.' };
  }
  const rules = JSON.parse(pol.rules); const t = today();
  const elapsed = Math.max(0, daysBetween(rec.opening_as_of, t));
  const accrued = rec.opening_balance + rec.entitlement_days * elapsed / 365;
  const apps = db.prepare(`SELECT * FROM leave_applications WHERE user_id=? AND deduct_from='ANNUAL' AND start_date>=? AND id IS NOT ?`).all(userId, rec.opening_as_of, excludeAppId);
  const sum = f => apps.filter(f).reduce((a, x) => a + (x.deduct_days || 0), 0);
  const used = sum(a => a.status === 'APPROVED' && a.end_date < t);
  const upcoming = sum(a => a.status === 'APPROVED' && a.end_date >= t);
  const pending = sum(a => a.status.startsWith('PENDING'));
  const yearStart = t.slice(0, 4) + '-01-01';
  const sickUsed = db.prepare(`SELECT COALESCE(SUM(deduct_days),0) n FROM leave_applications WHERE user_id=? AND deduct_from='SICK' AND status='APPROVED' AND start_date>=?`).get(userId, yearStart).n;
  const step = Number(rules.rounding);
  return { active: true, asOf: t, policyVersionId: pol.id, rounding: step,
    openingBalance: rec.opening_balance, openingAsOf: rec.opening_as_of, entitlementDays: rec.entitlement_days, daysElapsed: elapsed,
    accrued: Math.round(accrued * 100) / 100, used, upcoming, pending, available: roundDown(accrued - used - upcoming - pending, step), sickUsedThisYear: sickUsed };
}

/* ---------- application computation & validation ---------- */
function compute(applicant, body){
  const errors = [];
  const cat = categoriesNow().find(c => c.code === body.categoryCode);
  if(!cat) errors.push('Choose a valid leave type.');
  const from = String(body.startDate || ''), to = String(body.endDate || '');
  if(!validDate(from) || !validDate(to)) errors.push('Choose valid start and end dates.');
  if(errors.length) return { errors };
  if(to < from) return { errors: ['The end date cannot be before the start date.'] };
  const calendar = daysBetween(from, to) + 1;
  if(calendar > 120) return { errors: ['A single application can cover at most 120 days.'] };
  const rule = cat.rule; const t = today();
  const back = rule ? rule.backdateDays : 0;
  if(from < addDays(t, -back)) errors.push(back ? `This leave type can start at most ${back} day(s) in the past.` : 'The start date cannot be in the past.');
  if(to > addDays(t, 366)) errors.push('The end date is too far ahead.');
  if(rule && !rule.statutory && rule.noticeDays && from < addDays(t, rule.noticeDays)) errors.push(`${cat.name} needs ${rule.noticeDays} day(s) notice.`);
  const clash = db.prepare(`SELECT ref FROM leave_applications WHERE user_id=? AND status IN ('PENDING_ACCOUNTS','PENDING_SPECIAL','PENDING_OWNER','APPROVED') AND start_date<=? AND end_date>=? AND id IS NOT ?`).get(applicant.id, to, from, body.excludeAppId || null);
  if(clash) errors.push(`These dates overlap your leave ${clash.ref}.`);
  const old = db.prepare(`SELECT id FROM leave_requests WHERE user_id=? AND status IN ('PENDING','IN_REVIEW','APPROVED') AND from_date<=? AND to_date>=?`).get(applicant.id, to, from);
  if(old) errors.push('These dates overlap an earlier leave request.');
  const rostered = rosteredDays(applicant.id, from, to);
  const ret = returnDate(applicant.id, to);
  const deductFrom = rule ? rule.deducts : null;
  const deduct = rule && rule.deducts !== 'NONE' ? (rule.dayBasis === 'ROSTERED' ? rostered : calendar) : null;
  const needsDoc = !!(rule && rule.docAfterDays !== null && calendar > rule.docAfterDays);
  const bal = balanceFor(applicant.id, { excludeAppId: body.excludeAppId || null });
  if(bal.active && deductFrom === 'ANNUAL' && deduct > bal.available) errors.push(`Not enough annual balance: ${deduct} day(s) requested, ${bal.available} available.`);
  const staffing = staffingImpact(applicant, from, to);
  const warnings = cat.maxDays && calendar > cat.maxDays ? [`${cat.name} is ${cat.maxDays} day(s) by the hotel leave sheet; this request is ${calendar} day(s). Accounts and the Owner will decide.`] : [];
  return { errors, warnings, category: cat, from, to, calendarDays: calendar, rosteredDays: rostered, deductDays: deduct, deductFrom, returnDate: ret.date, returnTime: ret.start,
    needsDocument: needsDoc, balance: bal, balanceCheck: bal.active && rule ? 'auto' : 'manual', staffing, statutory: rule ? rule.statutory : null };
}

function appRow(id){ return db.prepare('SELECT * FROM leave_applications WHERE id=?').get(id); }
function appObj(r, viewer, { full = true } = {}){
  const u = user(r.user_id);
  const o = { id: r.id, ref: r.ref, userId: r.user_id, name: u ? u.name : r.user_id, department: r.department, categoryCode: r.category_code, categoryName: r.category_name,
    icon: (CATEGORIES.find(c => c.code === r.category_code) || {}).icon, startDate: r.start_date, endDate: r.end_date, calendarDays: r.calendar_days, rosteredDays: r.rostered_days,
    deductDays: r.deduct_days, deductFrom: r.deduct_from, returnDate: r.return_date, returnTime: r.return_time, status: r.status, balanceCheck: r.balance_check,
    createdAt: r.created_at, decidedAt: r.decided_at, cancelReason: r.cancel_reason };
  if(!full) return o;
  o.reason = r.reason;
  o.staffing = JSON.parse(r.staffing || '[]');
  o.approvals = db.prepare('SELECT * FROM leave_app_approvals WHERE app_id=? ORDER BY id').all(r.id).map(a => { const x = user(a.actor_id);
    return { stage: a.stage, decision: a.decision, actor: { id: a.actor_id, name: x ? x.name : a.actor_id }, note: a.note, staffingException: a.staffing_exception, at: a.created_at }; });
  o.documents = db.prepare('SELECT id, filename, mime, size, created_at FROM leave_documents WHERE app_id=? ORDER BY id').all(r.id);
  return o;
}
// PENDING_SPECIAL only exists on rows from the retired special-approver rule; the Owner decides those.
function stageOf(r){ return r.status === 'PENDING_ACCOUNTS' ? 'accounts' : (r.status === 'PENDING_OWNER' || r.status === 'PENDING_SPECIAL') ? 'owner' : null; }
function canActOn(viewer, r){
  if(viewer.id === r.user_id) return false;
  const st = stageOf(r);
  return st === 'accounts' ? isAccounts(viewer) : st === 'special' ? isSpecial(viewer) : st === 'owner' ? isFinal(viewer) : false;
}
// Who may open the full application (reason, documents).
function canView(viewer, r){
  if(viewer.id === r.user_id) return true;
  const applicant = user(r.user_id);
  if(isFinal(viewer)) return true;
  if(isAccounts(viewer)) return true;
  if(isSpecial(viewer) && applicant && applicant.role === 'Accounts') return true;
  return false;
}
function notifyStage(r){
  const st = stageOf(r), applicant = user(r.user_id);
  const msg = `Leave application ${r.ref} (${applicant ? applicant.name : r.user_id}, ${r.category_name}, ${r.start_date} → ${r.end_date}) needs your ${st === 'owner' ? 'final approval' : 'approval (step 1 of 2)'}.`;
  if(st === 'accounts') NOTIFY.notifyRole('Accounts', 'leave2', msg, { refType: 'leave_application', refId: String(r.id), excludeUserId: r.user_id });
  else for(const p of db.prepare(`SELECT user_id FROM roster_permissions WHERE perm='roster.final_approve'`).all())
    if(p.user_id !== r.user_id) NOTIFY.notifyUser(p.user_id, 'leave2', msg, { refType: 'leave_application', refId: String(r.id) });
}
function ledger(userId, counter, kind, days, appId, actorId, note){
  if(!counter || counter === 'NONE' || days === null || days === undefined) return;
  db.prepare('INSERT INTO leave_ledger (user_id, counter, kind, days, app_id, actor_id, note, created_at) VALUES (?,?,?,?,?,?,?,?)').run(userId, counter, kind, days, appId, actorId, note || null, Date.now());
}

function submitApplication(actor, body){
  if(!canApply(actor)) return fail(403, 'The Owner account does not use the leave application workflow.');
  const reason = String(body.reason || '').trim();
  if(!reason) return fail(400, 'A reason / remarks are required.');
  if(reason.length > 500) return fail(400, 'Reason is too long (max 500).');
  const c = compute(actor, body);
  if(c.errors.length) return fail(400, c.errors[0], { preview: c });
  const docs = Array.isArray(body.documents) ? body.documents : [];
  if(docs.length > 3) return fail(400, 'At most 3 documents.');
  for(const d of docs){
    const m = /^data:([a-z]+\/[a-z0-9.+-]+);base64,/.exec(String(d.dataUri || ''));
    if(!m || !DOC_MIME.includes(m[1])) return fail(400, 'Documents must be PDF, JPG, PNG or WEBP.');
    if(String(d.dataUri).length > DOC_MAX_CHARS) return fail(400, 'A document is too large (max about 4.5 MB).');
    if(!String(d.filename || '').trim()) return fail(400, 'Each document needs a file name.');
  }
  if(c.needsDocument && !docs.length) return fail(400, `${c.category.name} for ${c.calendarDays} day(s) needs a supporting document.`, { preview: c });
  const now = Date.now();
  // The Accountant's own leave skips step 1 and goes straight to the Owner.
  const status = actor.role === 'Accounts' ? 'PENDING_OWNER' : 'PENDING_ACCOUNTS';
  let id;
  db.exec('BEGIN');
  try{
    id = Number(db.prepare(`INSERT INTO leave_applications (user_id, department, category_code, category_name, start_date, end_date, calendar_days, rostered_days, deduct_days, deduct_from, return_date, return_time, reason, status, balance_check, policy_version_id, staffing, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(actor.id, actor.department, c.category.code, c.category.name, c.from, c.to, c.calendarDays, c.rosteredDays, c.deductDays, c.deductFrom,
      c.returnDate, c.returnTime, reason, status, c.balanceCheck, c.balance.active ? c.balance.policyVersionId : null, JSON.stringify(c.staffing), now, now).lastInsertRowid);
    const year = R.todayRiyadh().slice(0, 4);
    const seq = db.prepare(`SELECT COUNT(*) n FROM leave_applications WHERE ref LIKE ?`).get(`LV-${year}-%`).n + 1;
    db.prepare('UPDATE leave_applications SET ref=? WHERE id=?').run(`LV-${year}-${String(seq).padStart(4, '0')}`, id);
    for(const d of docs){ const mime = /^data:([^;]+);/.exec(d.dataUri)[1];
      db.prepare('INSERT INTO leave_documents (app_id, uploaded_by, filename, mime, size, data_uri, created_at) VALUES (?,?,?,?,?,?,?)').run(id, actor.id, String(d.filename).slice(0, 120), mime, Math.floor(String(d.dataUri).length * 0.75), d.dataUri, now); }
    if(c.balanceCheck === 'auto') ledger(actor.id, c.deductFrom, 'RESERVE', c.deductDays, id, actor.id, 'pending application');
    db.exec('COMMIT');
  }catch(e){ db.exec('ROLLBACK'); throw e; }
  const r = appRow(id);
  AUDIT.logAudit(actor.id, 'leave2.submit', 'leave_application', String(id), `${r.ref} ${r.category_code} ${r.start_date}→${r.end_date} (${r.calendar_days}d)${docs.length ? ' · ' + docs.length + ' document(s)' : ''}`);
  notifyStage(r);
  return { application: appObj(r, actor) };
}

function decide(actor, id, approve, body){
  const r = appRow(id);
  if(!r) return fail(404, 'Application not found.');
  const st = stageOf(r);
  if(!st) return fail(409, `This application is ${r.status}.`);
  if(actor.id === r.user_id) return fail(403, 'Nobody can approve or reject their own leave.');
  if(!canActOn(actor, r)){
    const who = st === 'accounts' ? 'Accounts' : 'the Owner';
    return fail(403, `This step is for ${who}.`);
  }
  const note = String(body.note || '').trim().slice(0, 500);
  const now = Date.now();
  if(!approve){
    if(!note) return fail(400, 'A reason is required to reject.');
    db.exec('BEGIN');
    try{
      db.prepare('INSERT INTO leave_app_approvals (app_id, stage, decision, actor_id, note, created_at) VALUES (?,?,?,?,?,?)').run(id, st, 'REJECTED', actor.id, note, now);
      db.prepare(`UPDATE leave_applications SET status='REJECTED', decided_at=?, updated_at=? WHERE id=?`).run(now, now, id);
      if(r.balance_check === 'auto') ledger(r.user_id, r.deduct_from, 'RELEASE', r.deduct_days, id, actor.id, 'rejected');
      db.exec('COMMIT');
    }catch(e){ db.exec('ROLLBACK'); throw e; }
    AUDIT.logAudit(actor.id, 'leave2.reject', 'leave_application', String(id), `${st}: ${note}`);
    NOTIFY.notifyUser(r.user_id, 'leave2', `Your leave ${r.ref} was not approved: ${note}`, { refType: 'leave_application', refId: String(id) });
    return { application: appObj(appRow(id), actor) };
  }
  const applicant = user(r.user_id);
  const staffing = staffingImpact(applicant, r.start_date, r.end_date);
  const shortApproved = staffing.filter(x => x.ruleStatus === 'APPROVED');
  const pol = activePolicy(); const rule = pol && JSON.parse(pol.rules).categories.find(c => c.code === r.category_code);
  const statutory = rule ? rule.statutory : true; // unknown = never block a possible statutory right (decision K)
  const exception = String(body.staffingException || '').trim().slice(0, 500);
  if(st === 'owner' && shortApproved.length && !statutory && !exception)
    return fail(409, 'This leave leaves the department below an approved minimum. Record an operational staffing exception with a reason to approve.', { staffing, exceptionRequired: true });
  if(st === 'owner' && r.balance_check === 'auto' && r.deduct_from === 'ANNUAL'){
    const b = balanceFor(r.user_id, { excludeAppId: id });
    if(b.active && r.deduct_days > b.available) return fail(409, `Balance is no longer enough: ${r.deduct_days} needed, ${b.available} available.`);
  }
  if(st !== 'owner'){
    db.exec('BEGIN');
    try{
      db.prepare('INSERT INTO leave_app_approvals (app_id, stage, decision, actor_id, note, created_at) VALUES (?,?,?,?,?,?)').run(id, st, 'APPROVED', actor.id, note || null, now);
      db.prepare(`UPDATE leave_applications SET status='PENDING_OWNER', staffing=?, updated_at=? WHERE id=?`).run(JSON.stringify(staffing), now, id);
      db.exec('COMMIT');
    }catch(e){ db.exec('ROLLBACK'); throw e; }
    AUDIT.logAudit(actor.id, 'leave2.approve_' + st, 'leave_application', String(id), note || null);
    notifyStage(appRow(id));
    return { application: appObj(appRow(id), actor) };
  }
  // Final approval: approval row, ledger, roster marking — one transaction.
  db.exec('BEGIN');
  try{
    db.prepare('INSERT INTO leave_app_approvals (app_id, stage, decision, actor_id, note, staffing_exception, created_at) VALUES (?,?,?,?,?,?,?)').run(id, 'owner', 'APPROVED', actor.id, note || null, shortApproved.length ? (exception || (statutory ? 'statutory leave (not blocked by staffing)' : null)) : null, now);
    db.prepare(`UPDATE leave_applications SET status='APPROVED', staffing=?, decided_at=?, updated_at=? WHERE id=?`).run(JSON.stringify(staffing), now, now, id);
    if(r.balance_check === 'auto'){ ledger(r.user_id, r.deduct_from, 'RELEASE', r.deduct_days, id, actor.id, 'approved'); ledger(r.user_id, r.deduct_from, 'DEDUCT', r.deduct_days, id, actor.id, 'approved'); }
    const upd = db.prepare(`UPDATE roster_assignments SET kind='LEAVE', start=NULL, end=NULL, leave_app_id=?, leave_category=?, change_id=NULL, updated_at=? WHERE user_id=? AND work_date=?`);
    const hist = db.prepare('INSERT INTO roster_history (user_id, work_date, old_kind, old_start, old_end, new_kind, source, applied_by, applied_at) VALUES (?,?,?,?,?,?,?,?,?)');
    for(let d = r.start_date; d <= r.end_date; d = addDays(d, 1)){
      const c = R.cell(r.user_id, d); if(!c) continue; // outside the roster window: marked when the window reaches it
      hist.run(r.user_id, d, c.kind, c.start, c.end, 'LEAVE', 'leave:' + r.ref, actor.id, now);
      upd.run(id, r.category_name, now, r.user_id, d);
    }
    db.exec('COMMIT');
  }catch(e){ db.exec('ROLLBACK'); throw e; }
  AUDIT.logAudit(actor.id, 'leave2.approve_owner', 'leave_application', String(id), `${r.ref} approved${shortApproved.length ? ' · staffing: ' + (exception || 'statutory, not blocked') : ''}`);
  if(shortApproved.length && exception) AUDIT.logAudit(actor.id, 'leave2.staffing_exception', 'leave_application', String(id), `${exception} | ${shortApproved.map(x => x.message).join('; ')}`);
  NOTIFY.notifyUser(r.user_id, 'leave2', `Your leave ${r.ref} (${r.start_date} → ${r.end_date}) is approved. Return to work: ${r.return_date}${r.return_time ? ' ' + r.return_time : ''}.`, { refType: 'leave_application', refId: String(id) });
  if(staffing.length){
    const msg = `Staffing warning: approved leave ${r.ref} (${applicant.name}, ${applicant.department}) leaves ${staffing.map(x => x.date + (x.band !== 'ANY' ? ' ' + x.band : '')).join(', ')} below minimum. Arrange cover with a schedule proposal.`;
    for(const role of ['Manager', 'Accounts']) NOTIFY.notifyRole(role, 'leave2_staffing', msg, { refType: 'leave_application', refId: String(id), excludeUserId: r.user_id });
    NOTIFY.notifyUser(actor.id, 'leave2_staffing', msg, { refType: 'leave_application', refId: String(id) });
  }
  return { application: appObj(appRow(id), actor) };
}

function cancel(actor, id, body){
  const r = appRow(id);
  if(!r) return fail(404, 'Application not found.');
  const reason = String(body.reason || '').trim().slice(0, 500);
  const now = Date.now();
  if(r.status.startsWith('PENDING')){
    if(actor.id !== r.user_id) return fail(403, 'Only the applicant can cancel a pending application.');
    db.prepare(`UPDATE leave_applications SET status='CANCELLED', cancelled_by=?, cancelled_at=?, cancel_reason=?, updated_at=? WHERE id=?`).run(actor.id, now, reason || 'Cancelled by applicant', now, id);
    if(r.balance_check === 'auto') ledger(r.user_id, r.deduct_from, 'RELEASE', r.deduct_days, id, actor.id, 'cancelled');
    AUDIT.logAudit(actor.id, 'leave2.cancel', 'leave_application', String(id), reason || null);
    return { application: appObj(appRow(id), actor) };
  }
  if(r.status === 'APPROVED'){
    // Employees cannot edit or cancel approved leave; only the Owner, with a reason.
    if(!isFinal(actor)) return fail(403, 'Approved leave can only be cancelled by the Owner.');
    if(!reason) return fail(400, 'A reason is required.');
    db.exec('BEGIN');
    try{
      db.prepare(`UPDATE leave_applications SET status='CANCELLED', cancelled_by=?, cancelled_at=?, cancel_reason=?, updated_at=? WHERE id=?`).run(actor.id, now, reason, now, id);
      if(r.balance_check === 'auto') ledger(r.user_id, r.deduct_from, 'REVERSE', r.deduct_days, id, actor.id, 'approved leave cancelled');
      // Restore each roster day to what it was before the leave, from history.
      const rows = db.prepare(`SELECT * FROM roster_assignments WHERE user_id=? AND leave_app_id=? AND work_date>=?`).all(r.user_id, id, today());
      const hist = db.prepare('INSERT INTO roster_history (user_id, work_date, old_kind, new_kind, new_start, new_end, source, applied_by, applied_at) VALUES (?,?,?,?,?,?,?,?,?)');
      for(const a of rows){
        const h = db.prepare(`SELECT * FROM roster_history WHERE user_id=? AND work_date=? AND source=? ORDER BY id DESC LIMIT 1`).get(r.user_id, a.work_date, 'leave:' + r.ref);
        const back = h && h.old_kind ? { kind: h.old_kind, start: h.old_start, end: h.old_end } : patternCell(r.user_id, a.work_date);
        db.prepare(`UPDATE roster_assignments SET kind=?, start=?, end=?, leave_app_id=NULL, leave_category=NULL, updated_at=? WHERE user_id=? AND work_date=?`).run(back.kind, back.start || null, back.end || null, now, r.user_id, a.work_date);
        hist.run(r.user_id, a.work_date, 'LEAVE', back.kind, back.start || null, back.end || null, 'leave_cancel:' + r.ref, actor.id, now);
      }
      db.exec('COMMIT');
    }catch(e){ db.exec('ROLLBACK'); throw e; }
    AUDIT.logAudit(actor.id, 'leave2.cancel_approved', 'leave_application', String(id), reason);
    NOTIFY.notifyUser(r.user_id, 'leave2', `Your approved leave ${r.ref} was cancelled by the Owner: ${reason}`, { refType: 'leave_application', refId: String(id) });
    return { application: appObj(appRow(id), actor) };
  }
  return fail(409, `A ${r.status} application cannot be cancelled.`);
}

function queueFor(viewer){
  const rows = db.prepare(`SELECT * FROM leave_applications WHERE status IN ('PENDING_ACCOUNTS','PENDING_SPECIAL','PENDING_OWNER') ORDER BY start_date`).all();
  return rows.filter(r => canActOn(viewer, r) || (canView(viewer, r) && viewer.id !== r.user_id && (isAccounts(viewer) || isFinal(viewer))))
    .map(r => Object.assign(appObj(r, viewer, { full: false }), { myTurn: canActOn(viewer, r) }));
}

/* ---------- HTTP ---------- */
function register({ route, authenticate, sendJSON, readBody }){
  const send = (res, r, ok = 200) => (r && r.error) ? sendJSON(res, r.code || 400, Object.assign({}, r, { code: undefined })) : sendJSON(res, ok, r);
  function guard(req, res, { needsEnabled = true } = {}){
    const auth = authenticate(req);
    if(!auth){ sendJSON(res, 401, { error: 'Not authenticated.' }); return null; }
    if(needsEnabled && !isEnabled()){ sendJSON(res, 409, { error: 'Employee self-service leave is not enabled.' }); return null; }
    return auth.user;
  }
  const q = req => new URL(req.url, 'http://x').searchParams;
  const perms = u => ({ apply: canApply(u), accounts: isAccounts(u), special: isSpecial(u), finalApprove: isFinal(u), manager: u.role === 'Manager', admin: R.isOwnerAdmin(u) });

  route('GET', /^\/api\/leave2\/status$/, async (req, res) => {
    const u = guard(req, res, { needsEnabled: false }); if(!u) return;
    sendJSON(res, 200, { enabled: isEnabled(), perms: perms(u), today: today() });
  });
  route('GET', /^\/api\/leave2\/me$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    const rec = db.prepare(`SELECT * FROM employee_employment WHERE user_id=? AND status IN ('APPROVED','PENDING_OWNER') ORDER BY id DESC LIMIT 1`).get(u.id);
    sendJSON(res, 200, { perms: perms(u), categories: categoriesNow(), record: recordObj(rec, { full: false }), balance: canApply(u) ? balanceFor(u.id) : null,
      applications: db.prepare('SELECT * FROM leave_applications WHERE user_id=? ORDER BY id DESC').all(u.id).map(r => appObj(r, u)) });
  });
  route('POST', /^\/api\/leave2\/preview$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    if(!canApply(u)) return sendJSON(res, 403, { error: 'Not available for the Owner account.' });
    sendJSON(res, 200, compute(u, await readBody(req)));
  });
  route('POST', /^\/api\/leave2\/applications$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    send(res, submitApplication(u, await readBody(req)), 201);
  });
  route('GET', /^\/api\/leave2\/applications\/(\d+)$/, async (req, res, p) => {
    const u = guard(req, res); if(!u) return;
    const r = appRow(Number(p[0]));
    if(!r || !canView(u, r)) return sendJSON(res, 404, { error: 'Application not found.' });
    const o = appObj(r, u); o.myTurn = canActOn(u, r);
    if(u.id !== r.user_id){ const b = balanceFor(r.user_id, { excludeAppId: r.id }); o.balanceBefore = b; o.staffingNow = r.status.startsWith('PENDING') ? staffingImpact(user(r.user_id), r.start_date, r.end_date) : o.staffing; }
    sendJSON(res, 200, { application: o });
  });
  route('POST', /^\/api\/leave2\/applications\/(\d+)\/(approve|reject|cancel)$/, async (req, res, p) => {
    const u = guard(req, res); if(!u) return;
    const b = await readBody(req);
    if(p[1] === 'cancel') return send(res, cancel(u, Number(p[0]), b));
    send(res, decide(u, Number(p[0]), p[1] === 'approve', b));
  });
  route('GET', /^\/api\/leave2\/applications\/(\d+)\/documents\/(\d+)$/, async (req, res, p) => {
    const u = guard(req, res); if(!u) return;
    const r = appRow(Number(p[0]));
    if(!r || !canView(u, r)) return sendJSON(res, 404, { error: 'Not found.' }); // Manager, colleagues: no access to documents
    const d = db.prepare('SELECT * FROM leave_documents WHERE id=? AND app_id=?').get(Number(p[1]), r.id);
    if(!d) return sendJSON(res, 404, { error: 'Not found.' });
    AUDIT.logAudit(u.id, 'leave2.document_open', 'leave_application', String(r.id), `${r.ref} · ${d.filename}`);
    sendJSON(res, 200, { document: { id: d.id, filename: d.filename, mime: d.mime, size: d.size, dataUri: d.data_uri } });
  });
  route('GET', /^\/api\/leave2\/approvals$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    if(!(isAccounts(u) || isSpecial(u) || isFinal(u))) return sendJSON(res, 403, { error: 'Not an approver.' });
    sendJSON(res, 200, { applications: queueFor(u) });
  });
  // Manager / Accounts / Owner: who is away (dates + category only; no reasons, no documents).
  route('GET', /^\/api\/leave2\/team$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    if(!(u.role === 'Manager' || isAccounts(u) || isFinal(u))) return sendJSON(res, 403, { error: 'Not permitted.' });
    const from = validDate(q(req).get('from')) ? q(req).get('from') : today(); const to = validDate(q(req).get('to')) ? q(req).get('to') : addDays(from, 92);
    const rows = db.prepare(`SELECT * FROM leave_applications WHERE status IN ('PENDING_ACCOUNTS','PENDING_SPECIAL','PENDING_OWNER','APPROVED') AND end_date>=? AND start_date<=? ORDER BY start_date`).all(from, to);
    sendJSON(res, 200, { applications: rows.map(r => appObj(r, u, { full: false })) });
  });

  // ---- policy (Accountant enters, HR/legal check recorded, Owner approves) ----
  route('GET', /^\/api\/leave2\/policy$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    if(!(isAccounts(u) || isFinal(u))) return sendJSON(res, 403, { error: 'Not permitted.' });
    sendJSON(res, 200, { active: policyObj(activePolicy()), versions: db.prepare('SELECT * FROM leave_policy_versions ORDER BY id DESC LIMIT 50').all().map(policyObj), categories: CATEGORIES });
  });
  route('POST', /^\/api\/leave2\/policy$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    if(!isAccounts(u)) return sendJSON(res, 403, { error: 'Only the Accountant enters the leave policy.' });
    const b = await readBody(req); const err = validateRules(b.rules);
    if(err) return sendJSON(res, 400, { error: err });
    const now = Date.now();
    const id = Number(db.prepare('INSERT INTO leave_policy_versions (rules, status, entered_by, note, created_at, updated_at) VALUES (?,?,?,?,?,?)').run(JSON.stringify(b.rules), 'DRAFT', u.id, String(b.note || '').slice(0, 500) || null, now, now).lastInsertRowid);
    AUDIT.logAudit(u.id, 'leave2.policy_draft', 'leave_policy', String(id), null);
    sendJSON(res, 201, { policy: policyObj(db.prepare('SELECT * FROM leave_policy_versions WHERE id=?').get(id)) });
  });
  route('POST', /^\/api\/leave2\/policy\/(\d+)\/(hr-verify|approve|reject)$/, async (req, res, p) => {
    const u = guard(req, res); if(!u) return;
    const id = Number(p[0]), act = p[1], b = await readBody(req), now = Date.now();
    const row = db.prepare('SELECT * FROM leave_policy_versions WHERE id=?').get(id);
    if(!row) return sendJSON(res, 404, { error: 'Policy not found.' });
    if(act === 'hr-verify'){
      if(!isAccounts(u)) return sendJSON(res, 403, { error: 'The Accountant records the HR / legal verification.' });
      if(row.status !== 'DRAFT') return sendJSON(res, 409, { error: 'Only a draft can be marked as HR / legal verified.' });
      const name = String(b.verifierName || '').trim(), on = String(b.verifiedOn || ''), ref = String(b.reference || '').trim();
      if(!name || !validDate(on) || !ref) return sendJSON(res, 400, { error: 'Give the verifier\'s name, the date and a reference (e.g. memo number).' });
      db.prepare(`UPDATE leave_policy_versions SET status='HR_VERIFIED', hr_verifier_name=?, hr_verified_on=?, hr_reference=?, hr_recorded_by=?, hr_recorded_at=?, updated_at=? WHERE id=?`).run(name.slice(0, 120), on, ref.slice(0, 200), u.id, now, now, id);
      AUDIT.logAudit(u.id, 'leave2.policy_hr_verified', 'leave_policy', String(id), `${name} · ${on} · ${ref}`);
      for(const x of db.prepare(`SELECT user_id FROM roster_permissions WHERE perm='roster.final_approve'`).all()) NOTIFY.notifyUser(x.user_id, 'leave2', `Leave policy version ${id} is HR / legal verified and waiting for your approval.`, { refType: 'leave_policy', refId: String(id) });
    } else {
      if(!isFinal(u)) return sendJSON(res, 403, { error: 'Only the Owner approves the leave policy.' });
      if(row.entered_by === u.id) return sendJSON(res, 403, { error: 'You cannot approve a policy you entered.' });
      if(row.status !== 'HR_VERIFIED') return sendJSON(res, 409, { error: act === 'approve' ? 'The HR / legal verification must be recorded first.' : 'Only a verified policy can be rejected here.' });
      if(act === 'approve'){
        const eff = validDate(b.effectiveFrom) ? b.effectiveFrom : today();
        db.prepare(`UPDATE leave_policy_versions SET status='APPROVED', approved_by=?, approved_at=?, effective_from=?, updated_at=? WHERE id=?`).run(u.id, now, eff, now, id);
        AUDIT.logAudit(u.id, 'leave2.policy_approved', 'leave_policy', String(id), 'effective ' + eff);
      } else {
        const note = String(b.note || '').trim(); if(!note) return sendJSON(res, 400, { error: 'A reason is required.' });
        db.prepare(`UPDATE leave_policy_versions SET status='REJECTED', note=?, updated_at=? WHERE id=?`).run(note.slice(0, 500), now, id);
        AUDIT.logAudit(u.id, 'leave2.policy_rejected', 'leave_policy', String(id), note);
      }
    }
    sendJSON(res, 200, { policy: policyObj(db.prepare('SELECT * FROM leave_policy_versions WHERE id=?').get(id)) });
  });

  // ---- employment records (Accountant enters, Owner approves; employee read-only) ----
  route('GET', /^\/api\/leave2\/records$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    if(!(isAccounts(u) || isFinal(u))) return sendJSON(res, 403, { error: 'Not permitted.' });
    const people = db.prepare(`SELECT id, name, role, department FROM users WHERE status='ACTIVE' AND role != 'Owner / Admin' ORDER BY department, name`).all();
    sendJSON(res, 200, { people: people.map(pp => ({ id: pp.id, name: pp.name, department: pp.department,
      active: recordObj(activeRecord(pp.id)), pending: recordObj(db.prepare(`SELECT * FROM employee_employment WHERE user_id=? AND status='PENDING_OWNER' ORDER BY id DESC LIMIT 1`).get(pp.id)) })) });
  });
  route('POST', /^\/api\/leave2\/records$/, async (req, res) => {
    const u = guard(req, res); if(!u) return;
    if(!isAccounts(u)) return sendJSON(res, 403, { error: 'Only the Accountant enters employment records.' });
    const b = await readBody(req); const target = user(String(b.userId || ''));
    if(!target || target.status !== 'ACTIVE' || R.isOwnerAdmin(target)) return sendJSON(res, 400, { error: 'Choose an active employee.' });
    if(!validDate(b.joiningDate) || !validDate(b.openingAsOf)) return sendJSON(res, 400, { error: 'Joining date and opening-balance date must be valid dates.' });
    const ent = Number(b.entitlementDays), open = Number(b.openingBalance);
    if(!isFinite(ent) || ent < 0 || ent > 365 || !isFinite(open) || open < -365 || open > 365) return sendJSON(res, 400, { error: 'Entitlement and opening balance must be numbers taken from the contract / approved records.' });
    const src = String(b.sourceRef || '').trim();
    if(!src) return sendJSON(res, 400, { error: 'Give the source document (e.g. contract reference).' });
    const now = Date.now();
    db.prepare(`UPDATE employee_employment SET status='SUPERSEDED', note=COALESCE(note,'')||' replaced before approval' WHERE user_id=? AND status='PENDING_OWNER'`).run(target.id);
    const id = Number(db.prepare(`INSERT INTO employee_employment (user_id, employee_no, joining_date, entitlement_days, opening_balance, opening_as_of, source_ref, status, entered_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(target.id, String(b.employeeNo || '').trim().slice(0, 40) || null, b.joiningDate, ent, open, b.openingAsOf, src.slice(0, 200), 'PENDING_OWNER', u.id, now).lastInsertRowid);
    AUDIT.logAudit(u.id, 'leave2.record_entered', 'employment_record', String(id), `${target.id}: joined ${b.joiningDate}, entitlement ${ent}, opening ${open} @ ${b.openingAsOf}, source ${src}`);
    for(const x of db.prepare(`SELECT user_id FROM roster_permissions WHERE perm='roster.final_approve'`).all()) NOTIFY.notifyUser(x.user_id, 'leave2', `Employment record for ${target.name} is waiting for your approval.`, { refType: 'employment_record', refId: String(id) });
    sendJSON(res, 201, { record: recordObj(db.prepare('SELECT * FROM employee_employment WHERE id=?').get(id)) });
  });
  route('POST', /^\/api\/leave2\/records\/(\d+)\/(approve|reject)$/, async (req, res, p) => {
    const u = guard(req, res); if(!u) return;
    if(!isFinal(u)) return sendJSON(res, 403, { error: 'Only the Owner approves employment records.' });
    const row = db.prepare('SELECT * FROM employee_employment WHERE id=?').get(Number(p[0]));
    if(!row) return sendJSON(res, 404, { error: 'Record not found.' });
    if(row.status !== 'PENDING_OWNER') return sendJSON(res, 409, { error: 'Only a pending record can be decided.' });
    if(row.entered_by === u.id || row.user_id === u.id) return sendJSON(res, 403, { error: 'You cannot approve this record.' });
    const b = await readBody(req), now = Date.now();
    if(p[1] === 'approve'){
      db.exec('BEGIN');
      try{
        db.prepare(`UPDATE employee_employment SET status='SUPERSEDED' WHERE user_id=? AND status='APPROVED'`).run(row.user_id);
        db.prepare(`UPDATE employee_employment SET status='APPROVED', decided_by=?, decided_at=? WHERE id=?`).run(u.id, now, row.id);
        db.exec('COMMIT');
      }catch(e){ db.exec('ROLLBACK'); throw e; }
    } else {
      const note = String(b.note || '').trim(); if(!note) return sendJSON(res, 400, { error: 'A reason is required.' });
      db.prepare(`UPDATE employee_employment SET status='REJECTED', decided_by=?, decided_at=?, note=? WHERE id=?`).run(u.id, now, note.slice(0, 300), row.id);
    }
    AUDIT.logAudit(u.id, 'leave2.record_' + (p[1] === 'approve' ? 'approved' : 'rejected'), 'employment_record', String(row.id), row.user_id);
    sendJSON(res, 200, { record: recordObj(db.prepare('SELECT * FROM employee_employment WHERE id=?').get(row.id)) });
  });

  // ---- flag ----
  route('POST', /^\/api\/leave2\/admin\/enable$/, async (req, res) => {
    const u = guard(req, res, { needsEnabled: false }); if(!u) return;
    if(!R.isOwnerAdmin(u)) return sendJSON(res, 403, { error: 'Owner / Admin only.' });
    const b = await readBody(req); const on = !!b.enabled;
    if(on && !R.enableAllowed()) return sendJSON(res, 403, { error: 'Employee self-service leave cannot be enabled on this server (development only).' });
    if(on && !R.isEnabled()) return sendJSON(res, 409, { error: 'Enable the 3-month roster first.' });
    R.setSetting('leave_v2', on ? '1' : '0');
    AUDIT.logAudit(u.id, on ? 'leave2.enable' : 'leave2.disable', 'leave2', 'flag', null);
    sendJSON(res, 200, { enabled: isEnabled() });
  });
}

module.exports = { register, isEnabled, balanceFor, CATEGORIES, SHEET, FORM_HIDDEN };
