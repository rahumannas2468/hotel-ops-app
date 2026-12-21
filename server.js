'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Minimal built-in .env loader (no dependency needed) — only fills in
// variables that aren't already set, so real environment variables /
// platform secrets (Render, Railway, Fly, systemd, etc.) always win over
// whatever is in a local .env file. Safe to skip silently if .env doesn't
// exist, which is the normal case in most hosted deployments.
(function loadDotEnv(){
  const envPath = path.join(__dirname, '.env');
  if(!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split('\n');
  for(const line of lines){
    const trimmed = line.trim();
    if(!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if(eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))){
      val = val.slice(1, -1);
    }
    if(!(key in process.env)) process.env[key] = val;
  }
})();

const { db, seedIfEmpty } = require('./db');
const { hashPassword, verifyPassword, genToken, genTempPassword, SESSION_TTL_MS } = require('./auth');
const SHARED = require('./shared-data');
const CONFIG = require('./config'); // floors/rooms/task types/dashboard cards — server/admin-controlled
const REPORTS = require('./reports');
const EMAIL = require('./email');
const LEAVE = require('./leave'); // Leave Request / Leave Management (2026-09)

// ---- Feature Expansion Plan, Phase 1 (2026-09-20) ----
// Each module below owns its own additive schema (CREATE TABLE IF NOT
// EXISTS / guarded ALTER), exactly like LEAVE and CONFIG above — requiring
// it here is what makes its migration run on boot. See each file's own
// header comment for what it adds and why.
const ATTACHMENTS = require('./attachments');
const AUDIT = require('./audit');
// Role x Permission matrix (2026-11): every former hard-coded role check is a
// can(user, '<perm>') against the Admin-controlled matrix — see permissions.js.
const PERMS = require('./permissions');
const can = PERMS.can;
const ANNOUNCEMENTS = require('./announcements');
const HANDOVER = require('./handover');
const ATTENDANCE = require('./attendance');
const DOCUMENTS = require('./documents');
const COMPLAINTS = require('./complaints');
const QR = require('./qr');

// ---- Feature Expansion Plan, Phase 2 (2026-09-20) ----
// Same additive-migration-per-module principle as Phase 1 above. NOTIFY and
// SCHEDULER are new shared infrastructure (a generalized notify/notifyRole
// primitive, and this codebase's first background-job scheduler) that
// several of the modules below depend on — see notify.js/scheduler.js for
// why they're shared instead of duplicated per feature.
const NOTIFY = require('./notify');
const SCHEDULER = require('./scheduler');
const ROOM_STATUS = require('./room-status');
const CHECKLIST_TEMPLATES = require('./checklist-templates');
const LOST_FOUND = require('./lost-found');
const INCIDENTS = require('./incidents');
const EMERGENCY = require('./emergency');
const GUEST_REQUESTS = require('./guest-requests');
const TRANSPORT = require('./transport');
const RECURRING_TASKS = require('./recurring-tasks');
const ESCALATION = require('./escalation');

// ---- WhatsApp Guest Services (2026-10) ----
// Guest-facing WhatsApp (Meta Cloud API) that turns verified guest requests
// into ordinary tasks here and messages the guest when staff start/complete
// them. Additive wa_* tables only; fully inert unless WHATSAPP_ENABLED=1.
// See whatsapp.js for the trust model (Reception verification, no QR/OTP).
const WHATSAPP = require('./whatsapp');
const PUSH = require('./push'); // Lock-screen alerts / Web Push (2026-11) — inert until VAPID keys are set
const PLANS = require('./plans'); // Plans calendar (2026-12): Owner / Admin page at /plans — new plan_* tables only
const MGMT = require('./management'); // Management Dashboard (2026-12) — new tables only
const PAYMENTS = require('./payments'); // Lite payment links (2026-11) — inert until LITE_API_KEY is set
const PROFILE = require('./profile'); // My Profile (2026-11): own name, photo, birthday — additive users columns
const ROSTER = require('./roster'); // 3-Month Staff Roster, Phase 1 (2026-10) — inert unless ROSTER_V2_ALLOWED=1 and the flag is on
const LEAVE2 = require('./leave2'); // Employee self-service leave, Phase 3 (2026-10) — inert unless enabled (dev only)
const GUESTQR = require('./guestqr'); // Guest QR Services (2026-10) — public routes inert unless GUEST_QR_ENABLED=1
const GUESTTV = require('./guesttv'); // In-room TV requests (2026-12) — public /api/tv/* routes inert unless GUEST_TV_ENABLED=1 and GUEST_QR_ENABLED=1
const GUESTASSIST = require('./guestassist'); // Guest assistant (2026-12) — off unless GUEST_ASSISTANT=1 and ANTHROPIC_API_KEY
const KITCHEN = require('./kitchen') // NAS Kitchen Hub (2026-12): kitchen, coffee shop, purchasing, invoices, inventory - additive kc_* tables only, KITCHEN_HUB=0 switches it off
const BOOKING = require('./booking'); // Online Booking (2026-12): NAS own booking engine for the website, paid with Lite (payments.js) - additive bk_* tables only, closed until the Owner opens it
const GUESTACC = require('./guest-accounts'); // Guest accounts for the website (2026-12): Google / email sign-in, My bookings - additive gx_* tables

const PORT = process.env.PORT || 8080;
const PUBLIC_DIR = path.join(__dirname, 'public');

// In production, set ALLOWED_ORIGIN to the exact public URL the app is
// served from (e.g. https://hotelops.example.com) so the API only answers
// browser requests coming from that origin. Left as '*' by default so local
// development (opening the app from any localhost port) keeps working.
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';

// Set TRUST_PROXY=1 when this server runs behind a reverse proxy / load
// balancer (Caddy, nginx, the platform's own edge, etc.) that terminates
// HTTPS and forwards traffic to this process. That's required for rate
// limiting below to see the real client IP instead of the proxy's IP.
const TRUST_PROXY = process.env.TRUST_PROXY === '1';

function clientIp(req){
  if(TRUST_PROXY){
    const fwd = req.headers['x-forwarded-for'];
    if(fwd) return String(fwd).split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

/* ---------------------------------------------------------
   Seed on boot
--------------------------------------------------------- */
const seedResult = seedIfEmpty();
if(seedResult.seeded){
  console.log('\n=== Hotel Ops: database created & seeded ===');
  console.log('Each account below has its OWN randomly generated temporary password.');
  console.log('Every account is forced to set a new password on first login.\n');
  seedResult.credentials.forEach(c => console.log(`  ${c.username.padEnd(12)} ${c.tempPassword.padEnd(14)} ${c.name} (${c.role})`));
  console.log('');
  console.log('These are also saved to INITIAL_CREDENTIALS.txt — share each line with');
  console.log('that one employee, then delete the file once everyone has logged in.\n');
  try{
    fs.writeFileSync(path.join(__dirname, 'INITIAL_CREDENTIALS.txt'),
      'Hotel Ops — initial login credentials\n' +
      '======================================\n' +
      'Each account has its own unique temporary password (below).\n' +
      '(Every account must set a new password on first login.)\n' +
      'Delete this file once everyone has logged in and set their own password.\n\n' +
      seedResult.credentials.map(c => `${c.username.padEnd(12)} ${c.tempPassword.padEnd(14)} ${c.name} — ${c.role}`).join('\n') + '\n');
  }catch(e){ /* non-fatal */ }
}

/* ---------------------------------------------------------
   DB row <-> API object mapping
--------------------------------------------------------- */
function getSchedule(userId){
  const rows = db.prepare('SELECT day_index, start, end FROM shifts WHERE user_id = ? ORDER BY day_index').all(userId);
  const sched = [null,null,null,null,null,null,null];
  rows.forEach(r => { sched[r.day_index] = r.start ? { start:r.start, end:r.end } : null; });
  return sched;
}
function staffObj(r){
  return {
    id:r.id, name:r.name, dept:r.department, role:r.role, title:r.title || null,
    onCallEligible: !!r.on_call_eligible, onCall: !!r.on_call, status:r.status,
    photoAt: r.photo ? (r.photo_updated_at || 1) : null, // My Profile: the app loads photos from /api/photos when this changes
    schedule: ROSTER.overlayToday(r.id, getSchedule(r.id)), // 3-Month Roster: today/yesterday from the dated roster when enabled
  };
}
function adminUserObj(r){
  return Object.assign(staffObj(r), {
    username:r.username,
    mustChangePassword: !!r.must_change_password,
    resetRequested: !!r.reset_requested,
    lastLogin: r.last_login,
    birthMonth: r.birth_month || null, birthDay: r.birth_day || null,
  });
}
function meObj(r){
  return {
    id:r.id, name:r.name, username:r.username, dept:r.department, role:r.role, title:r.title || null,
    onCallEligible: !!r.on_call_eligible, onCall: !!r.on_call,
    mustChangePassword: !!r.must_change_password,
    email: r.email || null,
    photoAt: r.photo ? (r.photo_updated_at || 1) : null,
    birthMonth: r.birth_month || null, birthDay: r.birth_day || null,
    // Permission keys this user's role has (permissions.js) — the client
    // mirrors the server's can() checks with these to show / hide things.
    permissions: PERMS.permissionsFor(r),
  };
}
function taskObj(r){
  return {
    id:r.id, room:r.room, type:r.type, dept:r.dept, priority:r.priority,
    description:r.description || '', assignedId:r.assigned_id, status:r.status,
    createdBy:r.created_by, createdAt:r.created_at,
    acceptedAt:r.accepted_at, acceptedBy:r.accepted_by,
    startedAt:r.started_at, completedAt:r.completed_at, completedBy:r.completed_by,
    // Task Timer Logic (2026-09): the working timer's real basis. assignedAt
    // is set the exact moment an employee is (first) assigned; dueAt is
    // assignedAt + the Task Type's Expected Completion Time in minutes,
    // snapshotted onto slaMinSnapshot at that same moment so a later Admin
    // edit to the Task Type's default SLA never moves an already-assigned
    // task's due time. Historical rows created before this feature have all
    // three as null and fall back to the old creation+priority SLA logic
    // client-side (see isTaskOverdue() in app.js).
    assignedAt:r.assigned_at, dueAt:r.due_at, slaMinSnapshot:r.sla_min_snapshot,
    completionNote:r.completion_note || '', photo:r.photo || null,
    checklist:r.checklist ? JSON.parse(r.checklist) : null,
    checklistResult:r.checklist_result || null,
    // Guest Complaint Log (Phase 1): null for every task except a Guest
    // Complaint that had a category/guest room number entered.
    complaintCategory:r.complaint_category || null, guestRoomNo:r.guest_room_no || null,
    // Guest Request Categories (Phase 2 #28): null unless a Reception-
    // originated guest request task was tagged with one at creation time.
    guestRequestCategory:r.guest_request_category || null,
    // Housekeeping Multi-Staff Task Assignment (2026-09): empty array for
    // every existing/legacy single-assignee task (nothing about those rows
    // changes at all — they keep using assignedId/status above exactly as
    // before). Only tasks explicitly created/staffed with 2+ employees have
    // entries here, one per assigned employee, each with its OWN
    // Assigned -> Accepted -> Completed lifecycle. See task_assignees in
    // db.js and the /api/tasks/:id/assignees/* routes below.
    assignees: getAssigneesForTask(r.id),
  };
}
function assigneeObj(r){
  const u = getUserById(r.user_id);
  return {
    userId:r.user_id, name: u ? u.name : r.user_id,
    status:r.status, assignedAt:r.assigned_at, acceptedAt:r.accepted_at,
    completedAt:r.completed_at, completionNote:r.completion_note || '',
  };
}
function getAssigneesForTask(taskId){
  return db.prepare('SELECT * FROM task_assignees WHERE task_id = ? ORDER BY id ASC').all(taskId).map(assigneeObj);
}
function assigneeCount(taskId){
  return db.prepare('SELECT COUNT(*) AS c FROM task_assignees WHERE task_id = ?').get(taskId).c;
}
function getAssigneeRow(taskId, userId){
  return db.prepare('SELECT * FROM task_assignees WHERE task_id = ? AND user_id = ?').get(taskId, userId);
}

/* ---------------------------------------------------------
   Auth helpers
--------------------------------------------------------- */
function getUserById(id){ return db.prepare('SELECT * FROM users WHERE id = ?').get(id); }
function getUserByUsername(u){ return db.prepare('SELECT * FROM users WHERE username = ?').get(String(u||'').toLowerCase()); }

function authenticate(req){
  const hdr = req.headers['authorization'] || '';
  const m = /^Bearer\s+(.+)$/.exec(hdr);
  if(!m) return null;
  const token = m[1];
  const sess = db.prepare('SELECT * FROM sessions WHERE token = ?').get(token);
  if(!sess) return null;
  if(sess.expires_at < Date.now()){
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  const user = getUserById(sess.user_id);
  if(!user || user.status !== 'ACTIVE'){
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  // sliding expiry
  db.prepare('UPDATE sessions SET expires_at = ? WHERE token = ?').run(Date.now() + SESSION_TTL_MS, token);
  return { user, token };
}

function canActOnTask(user, taskRow){
  if(can(user, 'tasks.supervise')) return true;
  return user.department === taskRow.dept;
}

/* ---------------------------------------------------------
   Tiny HTTP helpers
--------------------------------------------------------- */
// Applied to every response (API and static). Meaningful defense-in-depth
// even though the UI still relies on inline onclick="" / style="" attributes
// (unchanged from the existing design, so script-src/style-src allow
// 'unsafe-inline' rather than breaking the app) — this still blocks the app
// from being framed by another site, blocks loading any script/style/object
// from a third-party host, and stops the browser from MIME-sniffing
// responses into something executable.
function securityHeaders(){
  return {
    'X-Content-Type-Options':'nosniff',
    'X-Frame-Options':'DENY',
    'Referrer-Policy':'no-referrer',
    'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; media-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  };
}
function corsHeaders(){
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Access-Control-Allow-Headers':'Content-Type, Authorization',
    'Access-Control-Allow-Methods':'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'Vary':'Origin',
  };
}
function sendJSON(res, status, obj){
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({
    'Content-Type':'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    // API data is live: never let a phone or proxy serve an old copy (2026-11).
    'Cache-Control': 'no-store',
  }, corsHeaders(), securityHeaders()));
  res.end(body);
}
function readBody(req){
  return new Promise((resolve, reject) => {
    let chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if(size > 8 * 1024 * 1024){ reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if(!chunks.length) return resolve({});
      try{ resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch(e){ resolve({}); }
    });
    req.on('error', reject);
  });
}

/* ---------------------------------------------------------
   Login rate limiting
   In-memory sliding window keyed by IP + attempted username, so one
   locked-out account doesn't block other employees on the same hotel
   Wi-Fi, and one IP can't hammer many usernames. Small hotel, single
   process — an in-memory Map is sufficient (no Redis needed).
--------------------------------------------------------- */
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_MAX = 8; // attempts per window per key
const rateLimitHits = new Map(); // key -> [timestamps]

function checkRateLimit(key){
  const now = Date.now();
  let hits = rateLimitHits.get(key) || [];
  hits = hits.filter(t => now - t < RATE_LIMIT_WINDOW_MS);
  if(hits.length >= RATE_LIMIT_MAX){
    rateLimitHits.set(key, hits);
    return false;
  }
  hits.push(now);
  rateLimitHits.set(key, hits);
  return true;
}
// Periodic cleanup so this Map doesn't grow unbounded over a long-running process.
setInterval(() => {
  const now = Date.now();
  for(const [key, hits] of rateLimitHits){
    const fresh = hits.filter(t => now - t < RATE_LIMIT_WINDOW_MS);
    if(fresh.length) rateLimitHits.set(key, fresh); else rateLimitHits.delete(key);
  }
}, 5 * 60 * 1000).unref();

const MIME = {
  '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8',
  '.js':'application/javascript; charset=utf-8', '.json':'application/json; charset=utf-8',
  '.svg':'image/svg+xml', '.png':'image/png', '.ico':'image/x-icon', '.jpg':'image/jpeg', '.webp':'image/webp',
};
function serveStatic(req, res, urlPath){
  // Public privacy policy (needed for Meta App Review / WhatsApp): /privacy
  let rel = urlPath === '/' ? '/index.html' : (urlPath === '/privacy' || urlPath === '/privacy/') ? '/privacy.html' : urlPath;
  // Guest QR page: /g/<room token> always serves the guest app; the token is read client-side.
  if(/^\/g\/[A-Za-z0-9_-]{16,64}\/?$/.test(urlPath)) rel = '/guest/index.html';
  // Management Dashboard (2026-12): opened in its own window from the OPS app.
  if(urlPath === '/management' || urlPath === '/management/') rel = '/management/index.html';
  // Online Booking (2026-12): Booking Manager page, opened from OPS and from booking alerts.
  if(urlPath === '/booking-admin' || urlPath === '/booking-admin/') rel = '/booking-admin/index.html';
  // Plans calendar (2026-12): opened in its own window from the OPS app.
  if(urlPath === '/plans' || urlPath === '/plans/') rel = '/plans/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if(!filePath.startsWith(PUBLIC_DIR)){ res.writeHead(403, securityHeaders()); return res.end('Forbidden'); }
  fs.readFile(filePath, (err, data) => {
    if(err){ res.writeHead(404, securityHeaders()); return res.end('Not found'); }
    const ext = path.extname(filePath);
    const headers = Object.assign({ 'Content-Type': MIME[ext] || 'application/octet-stream' }, securityHeaders());
    // Icons/manifest are versioned via a "?v=" query string in index.html
    // (bump it whenever the logo changes) precisely because phones and
    // browsers cache favicons/home-screen icons very aggressively — a
    // moderate max-age here still lets a version bump take effect
    // reasonably quickly without forcing a re-fetch on every request.
    if(rel.startsWith('/icons/') || rel === '/manifest.json'){
      headers['Cache-Control'] = 'public, max-age=3600, must-revalidate';
    }
    // The app shell (HTML/JS/CSS) must NEVER be served from a stale cache —
    // this is what previously let a phone (especially one "Added to Home
    // Screen" as a standalone PWA, which caches far more aggressively than
    // a normal browser tab) keep showing an old bundle after a deploy (e.g.
    // a New Task screen missing a floor/department that server/admin-side
    // data already had). Root-caused during the 2026-09 admin-config
    // rollout — see the Tamil deployment report for the full trail
    // (shared-data.js -> /api/constants -> loadConstants() -> here).
    // 2026-11: every page, script and stylesheet (roster-ui.js, leave2-ui.js …
    // were missing from the old list), plus the default hotel photo.
    else if(/\.(html|js|css)$/.test(rel) || rel.startsWith('/guest/') || rel === '/hotel-bg.jpg'){
      headers['Cache-Control'] = 'no-cache, must-revalidate';
    }
    res.writeHead(200, headers);
    res.end(data);
  });
}

/* ---------------------------------------------------------
   Route table
--------------------------------------------------------- */
const routes = [];
function route(method, pattern, handler){ routes.push({ method, pattern, handler }); }
function matchRoute(method, pathname){
  for(const r of routes){
    if(r.method !== method) continue;
    const m = r.pattern.exec(pathname);
    if(m) return { handler:r.handler, params:m.slice(1) };
  }
  return null;
}

// ---- Public ----
// Floors, task types and dashboard card labels/order come from the
// database (config.js) so an Admin can change them from inside the app —
// no new deploy, no new store release. Everything else here is still the
// small set of genuinely fixed constants (roles, the 4 task categories,
// day names, SLA minutes).
route('GET', /^\/api\/constants$/, async (req,res) => {
  sendJSON(res, 200, {
    floors: CONFIG.listFloorsPublic(), departments: SHARED.DEPARTMENTS, taskTypes: CONFIG.listTaskTypesPublic(),
    deliveryTypes: SHARED.DELIVERY_TYPES, taskCategories: SHARED.TASK_CATEGORIES,
    dayNames: SHARED.DAY_NAMES, dayNamesFull: SHARED.DAY_NAMES_FULL,
    roles: PERMS.allRoles(), roleDepartments: PERMS.roleDepartments(), slaMin: SHARED.SLA_MIN,
    dashboardCards: CONFIG.listDashboardCardsPublic(),
    leaveTypes: LEAVE.listLeaveTypesPublic(), leaveRequesterRoles: PERMS.rolesWith('leave.request'),
    multiStaffDepts: SHARED.MULTI_STAFF_DEPTS,
    complaintCategories: COMPLAINTS.COMPLAINT_CATEGORIES,
  });
});

route('POST', /^\/api\/login$/, async (req,res) => {
  const body = await readBody(req);
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');
  if(!username || !password) return sendJSON(res, 400, { error:'Username and password are required.' });
  const rlKey = 'login:' + clientIp(req) + ':' + username;
  if(!checkRateLimit(rlKey)){
    return sendJSON(res, 429, { error:'Too many login attempts. Please wait a few minutes and try again.' });
  }
  const user = getUserByUsername(username);
  if(!user) return sendJSON(res, 401, { error:'Invalid username or password.' });
  if(user.status !== 'ACTIVE') return sendJSON(res, 403, { error:'This account has been disabled. Contact your Admin.' });
  if(!verifyPassword(password, user.password_hash)) return sendJSON(res, 401, { error:'Invalid username or password.' });

  const token = genToken();
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(token, user.id, Date.now() + SESSION_TTL_MS);
  db.prepare('UPDATE users SET last_login = ? WHERE id = ?').run(Date.now(), user.id);
  const fresh = getUserById(user.id);
  sendJSON(res, 200, { token, user: meObj(fresh) });
});

const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000; // 30 minutes, single-use

function renderResetPasswordEmailHtml(name, resetUrl){
  const logo = REPORTS.logoDataUri();
  const esc = REPORTS.esc;
  return '<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>'
  +'<body style="margin:0;padding:0;background:#eef1f7;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;">'
  +'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef1f7;padding:24px 0;">'
  +'<tr><td align="center">'
  +'<table role="presentation" width="480" cellpadding="0" cellspacing="0" style="width:480px;max-width:92%;background:#ffffff;border-radius:14px;overflow:hidden;box-shadow:0 2px 10px rgba(20,30,60,.08);">'
  +'<tr><td style="background:#0f1420;padding:20px 26px;">'
    +(logo ? '<img src="'+logo+'" width="30" height="34" alt="NAS Hotel Ops" style="display:inline-block;vertical-align:middle;margin-right:9px;">' : '')
    +'<span style="color:#fff;font-size:16px;font-weight:800;vertical-align:middle;">NAS Hotel Ops</span>'
  +'</td></tr>'
  +'<tr><td style="padding:26px;">'
    +'<div style="font-size:18px;font-weight:800;color:#0f1420;margin-bottom:10px;">Reset your password</div>'
    +'<div style="font-size:13.5px;color:#3a4256;line-height:1.6;">Hi '+esc(name)+', a password reset was requested for your NAS Hotel Ops account. Click the button below to set a new password.</div>'
    +'<div style="text-align:center;margin:26px 0;">'
      +'<a href="'+resetUrl+'" style="display:inline-block;background:#3f6fd6;color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:13px 28px;border-radius:10px;">Reset Password</a>'
    +'</div>'
    +'<div style="font-size:12px;color:#8a93ab;line-height:1.6;">This link expires in 30 minutes and can only be used once. If you didn’t request this, you can safely ignore this email — your password will not change.</div>'
  +'</td></tr>'
  +'<tr><td style="background:#f4f6fb;padding:12px 26px;text-align:center;">'
    +'<div style="font-size:10.5px;color:#8a93ab;">NAS Hotel Ops — automated account security email.</div>'
  +'</td></tr>'
  +'</table></td></tr></table></body></html>';
}

route('POST', /^\/api\/forgot-password$/, async (req,res) => {
  const body = await readBody(req);
  const username = String(body.username || '').trim().toLowerCase();
  const rlKey = 'forgot:' + clientIp(req);
  if(!checkRateLimit(rlKey)){
    return sendJSON(res, 429, { error:'Too many requests. Please wait a few minutes and try again.' });
  }
  const user = getUserByUsername(username);
  if(user && user.status === 'ACTIVE'){
    if(user.email && EMAIL.isConfigured()){
      // Store only the SHA-256 hash of the token — a database read alone
      // can never be used to reset this account's password.
      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const now = Date.now();
      db.prepare('INSERT INTO password_resets (user_id, token_hash, expires_at, created_at) VALUES (?,?,?,?)')
        .run(user.id, tokenHash, now + PASSWORD_RESET_TTL_MS, now);
      const proto = 'https';
      const resetUrl = proto + '://' + req.headers.host + '/?token=' + rawToken;
      try{
        await EMAIL.sendEmail({
          to: user.email,
          subject: 'NAS Hotel Ops — Reset your password',
          html: renderResetPasswordEmailHtml(user.name, resetUrl),
        });
      }catch(e){
        console.error('Password reset email failed to send:', e.message);
      }
    } else {
      // No email on file (or email sending isn't configured) — fall back
      // to the original flow: flag the account so an Admin sees it.
      db.prepare('UPDATE users SET reset_requested = 1 WHERE id = ?').run(user.id);
    }
  }
  // Always return the same generic message either way — never reveal
  // whether the account exists or which recovery path was used.
  sendJSON(res, 200, { message: 'If that account exists, password reset instructions have been sent.' });
});

route('POST', /^\/api\/reset-password$/, async (req,res) => {
  const body = await readBody(req);
  const token = String(body.token || '');
  const newPassword = String(body.newPassword || '');
  const rlKey = 'reset-password:' + clientIp(req);
  if(!checkRateLimit(rlKey)){
    return sendJSON(res, 429, { error:'Too many attempts. Please wait a few minutes and try again.' });
  }
  if(!token) return sendJSON(res, 400, { error:'Missing reset token.' });
  if(newPassword.length < 6) return sendJSON(res, 400, { error:'Password must be at least 6 characters.' });

  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const row = db.prepare('SELECT * FROM password_resets WHERE token_hash = ?').get(tokenHash);
  if(!row || row.used_at || row.expires_at < Date.now()){
    return sendJSON(res, 400, { error:'This reset link is invalid or has expired. Request a new one.' });
  }
  const hash = hashPassword(newPassword);
  db.prepare('UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?').run(hash, row.user_id);
  db.prepare('UPDATE password_resets SET used_at=? WHERE id=?').run(Date.now(), row.id);
  // Force logout everywhere — same pattern used when an Admin disables a
  // user (see the /disable route below) — so a stale session elsewhere
  // can't keep using the account after its password just changed.
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(row.user_id);
  sendJSON(res, 200, { message: 'Password updated. Please log in with your new password.' });
});

// ---- Authenticated ----
// App version (2026-11): open apps compare this and reload themselves after a
// deploy, so nobody keeps running an old copy (no logout / cookie clearing).
const BUILD_ID = process.env.RAILWAY_DEPLOYMENT_ID || process.env.RAILWAY_GIT_COMMIT_SHA || ('start-' + Date.now());
route('GET', /^\/api\/version$/, async (req,res) => { sendJSON(res, 200, { version: BUILD_ID }); });

route('GET', /^\/api\/me$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  sendJSON(res, 200, { user: meObj(auth.user) });
});

route('POST', /^\/api\/logout$/, async (req,res) => {
  const hdr = req.headers['authorization'] || '';
  const m = /^Bearer\s+(.+)$/.exec(hdr);
  if(m) db.prepare('DELETE FROM sessions WHERE token = ?').run(m[1]);
  sendJSON(res, 200, { ok:true });
});

route('POST', /^\/api\/change-password$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const body = await readBody(req);
  const currentPassword = String(body.currentPassword || '');
  const newPassword = String(body.newPassword || '');
  if(newPassword.length < 6) return sendJSON(res, 400, { error:'Password must be at least 6 characters.' });
  // Skip the current-password check only for the mandatory first-login
  // change — the user just proved they know the (temp) password by
  // logging in moments ago, and the whole point of that screen is to
  // replace it. Every voluntary change (Account > Change Password) must
  // prove knowledge of the current password first.
  if(!auth.user.must_change_password){
    if(!currentPassword || !verifyPassword(currentPassword, auth.user.password_hash)){
      return sendJSON(res, 400, { error:'Current password is incorrect.' });
    }
  }
  const hash = hashPassword(newPassword);
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hash, auth.user.id);
  sendJSON(res, 200, { ok:true });
});

route('PUT', /^\/api\/me\/email$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(auth.user.role !== 'Owner / Admin') return sendJSON(res, 403, { error:'Only Owner/Admin can set a recovery email right now.' });
  const body = await readBody(req);
  const email = String(body.email || '').trim();
  if(email && !EMAIL_RE.test(email)) return sendJSON(res, 400, { error:'Enter a valid email address.' });
  db.prepare('UPDATE users SET email=? WHERE id=?').run(email || null, auth.user.id);
  sendJSON(res, 200, { user: meObj(getUserById(auth.user.id)) });
});

route('GET', /^\/api\/staff$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const rows = db.prepare('SELECT * FROM users ORDER BY department, name').all();
  sendJSON(res, 200, { staff: rows.map(staffObj) });
});

// ---- Tasks ----
route('GET', /^\/api\/tasks$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const u = auth.user;
  let rows;
  if(can(u, 'tasks.supervise') || u.department === 'Reception'){
    rows = db.prepare('SELECT * FROM tasks ORDER BY created_at DESC').all();
  } else if(u.department === 'Housekeeping' || u.department === 'Maintenance' || u.department === 'Coffee Shop' || u.department === 'Laundry'){
    // Multi-Staff (2026-09): a task with rows in task_assignees is NOT
    // "unassigned" even though assigned_id is NULL for it — it has real,
    // specific assignees — so it must be excluded from the generic
    // "unassigned task in my department" bucket (or every department
    // colleague would wrongly see it as up-for-grabs) and instead only
    // shown to the specific employees tracked in task_assignees for it.
    rows = db.prepare(`SELECT * FROM tasks WHERE
        assigned_id = ?
        OR (assigned_id IS NULL AND dept = ? AND id NOT IN (SELECT task_id FROM task_assignees))
        OR id IN (SELECT task_id FROM task_assignees WHERE user_id = ?)
      ORDER BY created_at DESC`).all(u.id, u.department, u.id);
  } else {
    rows = []; // Accounts / other: no operational task access
  }
  sendJSON(res, 200, { tasks: rows.map(taskObj) });
});

route('POST', /^\/api\/tasks$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  // Every active staff account can create a task by default (Reception,
  // Housekeeping, Maintenance, Coffee Shop, Accounts, Owner/Admin) — the
  // tasks.create permission is ON for every role unless an Admin turns it off.
  const u = auth.user;
  if(!can(u, 'tasks.create')) return sendJSON(res, 403, { error:'Your role cannot create tasks.' });
  const body = await readBody(req);
  const room = Number(body.room);
  const type = String(body.type || '');
  const priority = body.priority === 'Urgent' ? 'Urgent' : 'Normal';
  const description = String(body.description || '').slice(0, 2000);
  let assignedId = body.assignedId ? String(body.assignedId) : null;

  if(!CONFIG.isValidRoom(room)) return sendJSON(res, 400, { error:'Invalid room number.' });
  const taskTypeRow = CONFIG.findEnabledTaskType(type);
  if(!taskTypeRow) return sendJSON(res, 400, { error:'Invalid task type.' });
  const dept = SHARED.DEPARTMENTS.includes(body.dept) ? body.dept : taskTypeRow.category;
  // Guest Complaint Log (Phase 1): optional category + guest room number,
  // only ever set when the caller sends them — every other task type is
  // completely unaffected (both columns stay NULL, exactly like today).
  const complaintFields = COMPLAINTS.normalizeComplaintFields(body);
  // Guest Request Categories (Phase 2 #28): optional tag, only ever set
  // when the caller sends one — every other task is unaffected.
  const guestRequestCategory = GUEST_REQUESTS.normalizeGuestRequestCategory(body);

  // Housekeeping Multi-Staff Task Assignment (2026-09). Deliberately scoped
  // as narrowly as possible so the pre-existing single-assignee path is
  // untouched byte-for-byte: this branch only ever runs when the caller
  // explicitly sends 2+ ids AND the task's department is Housekeeping (the
  // department this feature ships for first — see SHARED.MULTI_STAFF_DEPTS
  // for how a future department gets opted in). Exactly 0 or 1 ids —
  // whether sent via assignedIds or the classic assignedId — always falls
  // straight through to the original single-assignee code below, unchanged.
  let assignedIds = Array.isArray(body.assignedIds) ? body.assignedIds.map(String) : [];
  assignedIds = Array.from(new Set(assignedIds)); // de-dupe
  const isMultiStaff = assignedIds.length >= 2 && SHARED.MULTI_STAFF_DEPTS.includes(dept);
  if(assignedIds.length && !isMultiStaff){
    // 1 id (or a multi-select attempt on a non-enabled department) — fold
    // back into the plain single-assignee field so nothing new happens.
    assignedId = assignedId || assignedIds[0];
    assignedIds = [];
  }

  if(isMultiStaff){
    for(const id of assignedIds){
      const a = getUserById(id);
      if(!a || a.status !== 'ACTIVE') return sendJSON(res, 400, { error:'One of the assigned employees was not found or is inactive.' });
      if(a.department !== dept) return sendJSON(res, 400, { error:a.name+' is not in the '+dept+' department.' });
    }
  } else if(assignedId){
    const a = getUserById(assignedId);
    if(!a || a.status !== 'ACTIVE') return sendJSON(res, 400, { error:'Assigned employee not found or inactive.' });
  }

  const now = Date.now();
  // Task Timer Logic: if an employee (or, for Housekeeping, a staff team) is
  // assigned right at creation, the working timer starts immediately — no
  // separate accept/start step. The Task Type's CURRENT Expected Completion
  // Time is snapshotted onto this task row right now so a later Admin edit
  // to the Task Type's default SLA never retroactively changes this task's
  // due time. Left unassigned, the task stays NEW with no timer fields set
  // until someone is assigned. This is exactly one task-level timer shared
  // by the whole team on a multi-staff task — an individual employee's
  // later Accept never touches assignedAt/dueAt/slaMinSnapshot.
  let status = 'NEW';
  let assignedAt = null, dueAt = null, slaSnapshot = null, acceptedAt = null, acceptedBy = null;
  if(assignedId || isMultiStaff){
    const slaMin = (taskTypeRow && Number(taskTypeRow.sla_min) > 0) ? Number(taskTypeRow.sla_min) : 30;
    assignedAt = now;
    slaSnapshot = slaMin;
    dueAt = now + slaMin*60000;
    status = 'IN_PROGRESS';
    if(!isMultiStaff){
      // Legacy single-assignee semantics only: assignment IS acceptance.
      acceptedAt = now;
      acceptedBy = assignedId;
    }
  }
  const info = db.prepare(`INSERT INTO tasks
    (room,type,dept,priority,description,assigned_id,status,created_by,created_at,assigned_at,due_at,sla_min_snapshot,accepted_at,accepted_by,complaint_category,guest_room_no,guest_request_category)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(room, type, dept, priority, description, isMultiStaff ? null : assignedId, status, u.id, now, assignedAt, dueAt, slaSnapshot, acceptedAt, acceptedBy, complaintFields.complaintCategory, complaintFields.guestRoomNo, guestRequestCategory);
  const taskId = info.lastInsertRowid;
  if(isMultiStaff){
    const insertAssignee = db.prepare(`INSERT INTO task_assignees (task_id, user_id, status, assigned_at) VALUES (?,?,'ASSIGNED',?)`);
    assignedIds.forEach(id => insertAssignee.run(taskId, id, now));
  }
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  sendJSON(res, 201, { task: taskObj(row) });
});

function getTaskOr404(res, id){
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  if(!row){ sendJSON(res, 404, { error:'Task not found.' }); return null; }
  return row;
}

// Task Timer Logic: accepting an unassigned task now assigns it AND starts
// its working timer in one step, going straight to IN_PROGRESS — there is
// no more separate "start work" step/button. accepted_at/accepted_by are
// still recorded (kept purely as audit-trail metadata for continuity with
// older rows); assigned_at/due_at/sla_min_snapshot are the fields the new
// timer logic actually runs on.
route('POST', /^\/api\/tasks\/(\d+)\/accept$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const row = getTaskOr404(res, Number(params[0])); if(!row) return;
  const u = auth.user;
  if(!canActOnTask(u, row)) return sendJSON(res, 403, { error:'You are not permitted to act on this task.' });
  if(row.status !== 'NEW') return sendJSON(res, 409, { error:'Task is not in NEW status.' });
  if(row.assigned_id && row.assigned_id !== u.id && !can(u, 'tasks.supervise')){
    return sendJSON(res, 403, { error:'Task is already assigned to someone else.' });
  }
  const now = Date.now();
  const assignedId = row.assigned_id || u.id;
  const taskTypeRow = CONFIG.findEnabledTaskType(row.type);
  const slaMin = (taskTypeRow && Number(taskTypeRow.sla_min) > 0) ? Number(taskTypeRow.sla_min) : 30;
  const dueAt = now + slaMin*60000;
  db.prepare('UPDATE tasks SET status=?, accepted_at=?, accepted_by=?, assigned_id=?, assigned_at=?, due_at=?, sla_min_snapshot=? WHERE id=?')
    .run('IN_PROGRESS', now, u.id, assignedId, now, dueAt, slaMin, row.id);
  WHATSAPP.onTaskUpdated(row.id).catch(e => console.error('[whatsapp] status update failed:', e));
  sendJSON(res, 200, { task: taskObj(db.prepare('SELECT * FROM tasks WHERE id=?').get(row.id)) });
});

// Reassign a task to a different employee. Accountability rule: if the
// task's timer has already started (assigned_at is set), reassigning it
// PRESERVES the original assigned_at/due_at/sla_min_snapshot — the timer
// does NOT reset, only who is responsible changes. If the task had never
// been assigned before, this reassignment IS the first assignment, so the
// timer starts now (same as /accept).
route('POST', /^\/api\/tasks\/(\d+)\/reassign$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const row = getTaskOr404(res, Number(params[0])); if(!row) return;
  const u = auth.user;
  if(!canActOnTask(u, row)) return sendJSON(res, 403, { error:'You are not permitted to act on this task.' });
  if(row.status === 'COMPLETED') return sendJSON(res, 409, { error:'Cannot reassign a completed task.' });
  // Multi-Staff tasks have no single owner to hand off — use
  // /api/tasks/:id/assignees (add) and /api/tasks/:id/assignees/:userId/remove
  // (remove) to change who's on the team instead.
  if(assigneeCount(row.id) > 0){
    return sendJSON(res, 409, { error:'This is a multi-staff task — add or remove individual staff instead of reassigning.' });
  }
  const body = await readBody(req);
  const newAssignedId = body.assignedId ? String(body.assignedId) : '';
  if(!newAssignedId) return sendJSON(res, 400, { error:'assignedId is required.' });
  const a = getUserById(newAssignedId);
  if(!a || a.status !== 'ACTIVE') return sendJSON(res, 400, { error:'Assigned employee not found or inactive.' });

  if(row.assigned_at){
    db.prepare('UPDATE tasks SET assigned_id=? WHERE id=?').run(newAssignedId, row.id);
  } else {
    const now = Date.now();
    const taskTypeRow = CONFIG.findEnabledTaskType(row.type);
    const slaMin = (taskTypeRow && Number(taskTypeRow.sla_min) > 0) ? Number(taskTypeRow.sla_min) : 30;
    const dueAt = now + slaMin*60000;
    db.prepare('UPDATE tasks SET status=?, assigned_id=?, assigned_at=?, due_at=?, sla_min_snapshot=?, accepted_at=?, accepted_by=? WHERE id=?')
      .run('IN_PROGRESS', newAssignedId, now, dueAt, slaMin, now, u.id, row.id);
  }
  WHATSAPP.onTaskUpdated(row.id).catch(e => console.error('[whatsapp] status update failed:', e));
  sendJSON(res, 200, { task: taskObj(db.prepare('SELECT * FROM tasks WHERE id=?').get(row.id)) });
});

// Supervisor override (tasks.supervise; Owner/Admin always): resets a task's working timer to start
// fresh from right now (re-snapshotting the Task Type's CURRENT SLA). This
// is the one deliberate way to make a reassignment's timer restart —
// ordinary reassignment above always preserves the original timing.
route('POST', /^\/api\/tasks\/(\d+)\/reset-timer$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requirePerm(auth, res, 'tasks.supervise')) return;
  const row = getTaskOr404(res, Number(params[0])); if(!row) return;
  if(!row.assigned_id && assigneeCount(row.id) === 0) return sendJSON(res, 409, { error:'Task has no assigned employee to reset a timer for.' });
  if(row.status === 'COMPLETED') return sendJSON(res, 409, { error:'Cannot reset the timer on a completed task.' });
  const now = Date.now();
  const taskTypeRow = CONFIG.findEnabledTaskType(row.type);
  const slaMin = (taskTypeRow && Number(taskTypeRow.sla_min) > 0) ? Number(taskTypeRow.sla_min) : (row.sla_min_snapshot || 30);
  const dueAt = now + slaMin*60000;
  db.prepare('UPDATE tasks SET assigned_at=?, due_at=?, sla_min_snapshot=?, status=? WHERE id=?')
    .run(now, dueAt, slaMin, 'IN_PROGRESS', row.id);
  WHATSAPP.onTaskUpdated(row.id).catch(e => console.error('[whatsapp] status update failed:', e));
  sendJSON(res, 200, { task: taskObj(db.prepare('SELECT * FROM tasks WHERE id=?').get(row.id)) });
});

route('POST', /^\/api\/tasks\/(\d+)\/complete$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const row = getTaskOr404(res, Number(params[0])); if(!row) return;
  const u = auth.user;
  if(!canActOnTask(u, row)) return sendJSON(res, 403, { error:'You are not permitted to act on this task.' });
  // Multi-Staff tasks are completed per-employee — see
  // /api/tasks/:id/assignees/:userId/complete below. The task itself only
  // reaches COMPLETED once every assigned employee has.
  if(assigneeCount(row.id) > 0){
    return sendJSON(res, 409, { error:'This is a multi-staff task — each employee completes their own participation.' });
  }
  // ACCEPTED is accepted here too, purely so pre-existing historical rows
  // seeded/created before the Task Timer Logic change (which removed the
  // separate START WORK step) can still be completed — every task created
  // going forward reaches IN_PROGRESS directly and never stops at ACCEPTED.
  if(row.status !== 'IN_PROGRESS' && row.status !== 'ACCEPTED') return sendJSON(res, 409, { error:'Task is not IN PROGRESS.' });
  if(row.assigned_id !== u.id && !can(u, 'tasks.supervise')){
    return sendJSON(res, 403, { error:'Only the assigned employee can complete this task.' });
  }
  const body = await readBody(req);
  const note = String(body.note || '').slice(0, 2000);
  const photo = body.photo ? String(body.photo).slice(0, 3_000_000) : null;
  if(!note.trim()) return sendJSON(res, 400, { error:'A completion note is required.' });
  db.prepare('UPDATE tasks SET status=?, completed_at=?, completed_by=?, completion_note=?, photo=? WHERE id=?')
    .run('COMPLETED', Date.now(), u.id, note, photo, row.id);
  WHATSAPP.onTaskUpdated(row.id).catch(e => console.error('[whatsapp] status update failed:', e));
  sendJSON(res, 200, { task: taskObj(db.prepare('SELECT * FROM tasks WHERE id=?').get(row.id)) });
});

/* ---------------------------------------------------------
   Housekeeping Multi-Staff Task Assignment (2026-09)
   Each assigned employee tracks their OWN Assigned -> Accepted -> Completed
   lifecycle here, entirely separate from the task-level status/timer
   (tasks.status/assigned_at/due_at/sla_min_snapshot), which was already set
   once at creation and is never touched by any of these routes. The task
   only flips to COMPLETED once every one of its assignees has completed.
--------------------------------------------------------- */
function recomputeMultiTaskCompletion(taskId, actorId){
  const all = db.prepare('SELECT * FROM task_assignees WHERE task_id = ?').all(taskId);
  if(all.length && all.every(a => a.status === 'COMPLETED')){
    const notes = all.map(a => {
      const u = getUserById(a.user_id);
      return (u ? u.name : a.user_id) + ': ' + (a.completion_note || '(no note)');
    }).join(' | ');
    db.prepare('UPDATE tasks SET status=?, completed_at=?, completed_by=?, completion_note=? WHERE id=?')
      .run('COMPLETED', Date.now(), actorId, notes, taskId);
  }
}
// Only the specific employee this row belongs to (or Owner/Admin, mirroring
// the admin-override pattern used everywhere else in this file) may accept
// or complete it — this is the explicit enforcement for "an employee cannot
// update a colleague's participation status."
function requireSelfOrAdmin(auth, res, targetUserId){
  if(auth.user.id !== targetUserId && !can(auth.user, 'tasks.supervise')){
    sendJSON(res, 403, { error:'You can only update your own assignment on this task.' });
    return false;
  }
  return true;
}
route('POST', /^\/api\/tasks\/(\d+)\/assignees\/([^/]+)\/accept$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const row = getTaskOr404(res, Number(params[0])); if(!row) return;
  const userId = params[1];
  if(!requireSelfOrAdmin(auth, res, userId)) return;
  const arow = getAssigneeRow(row.id, userId);
  if(!arow) return sendJSON(res, 404, { error:'This employee is not assigned to this task.' });
  if(arow.status !== 'ASSIGNED') return sendJSON(res, 409, { error:'Already '+arow.status.toLowerCase()+'.' });
  db.prepare('UPDATE task_assignees SET status=?, accepted_at=? WHERE task_id=? AND user_id=?')
    .run('ACCEPTED', Date.now(), row.id, userId);
  sendJSON(res, 200, { task: taskObj(db.prepare('SELECT * FROM tasks WHERE id=?').get(row.id)) });
});
route('POST', /^\/api\/tasks\/(\d+)\/assignees\/([^/]+)\/complete$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const row = getTaskOr404(res, Number(params[0])); if(!row) return;
  const userId = params[1];
  if(!requireSelfOrAdmin(auth, res, userId)) return;
  const arow = getAssigneeRow(row.id, userId);
  if(!arow) return sendJSON(res, 404, { error:'This employee is not assigned to this task.' });
  if(arow.status === 'COMPLETED') return sendJSON(res, 409, { error:'Already completed.' });
  const body = await readBody(req);
  const note = String(body.note || '').slice(0, 2000);
  if(!note.trim()) return sendJSON(res, 400, { error:'A completion note is required.' });
  db.prepare('UPDATE task_assignees SET status=?, completed_at=?, completion_note=?, accepted_at=COALESCE(accepted_at,?) WHERE task_id=? AND user_id=?')
    .run('COMPLETED', Date.now(), note, Date.now(), row.id, userId);
  // ONE employee completing does not complete the whole task — only once
  // every assigned employee has (see requirements): recompute here.
  recomputeMultiTaskCompletion(row.id, auth.user.id);
  WHATSAPP.onTaskUpdated(row.id).catch(e => console.error('[whatsapp] status update failed:', e));
  sendJSON(res, 200, { task: taskObj(db.prepare('SELECT * FROM tasks WHERE id=?').get(row.id)) });
});
// Admin-only roster changes (adding/removing a staff member from a
// multi-staff task) — distinct from the self-service accept/complete above.
// Mirrors /reassign's "never touch the already-running task-level timer"
// rule: neither of these ever writes assigned_at/due_at/sla_min_snapshot.
route('POST', /^\/api\/tasks\/(\d+)\/assignees$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requirePerm(auth, res, 'tasks.supervise')) return;
  const row = getTaskOr404(res, Number(params[0])); if(!row) return;
  if(row.status === 'COMPLETED') return sendJSON(res, 409, { error:'Cannot change staff on a completed task.' });
  if(assigneeCount(row.id) === 0) return sendJSON(res, 409, { error:'This is not a multi-staff task. Use reassign instead.' });
  const body = await readBody(req);
  const userId = body.userId ? String(body.userId) : '';
  if(!userId) return sendJSON(res, 400, { error:'userId is required.' });
  const a = getUserById(userId);
  if(!a || a.status !== 'ACTIVE') return sendJSON(res, 400, { error:'Employee not found or inactive.' });
  if(a.department !== row.dept) return sendJSON(res, 400, { error:a.name+' is not in the '+row.dept+' department.' });
  if(getAssigneeRow(row.id, userId)) return sendJSON(res, 409, { error:'Already assigned to this task.' });
  db.prepare(`INSERT INTO task_assignees (task_id, user_id, status, assigned_at) VALUES (?,?,'ASSIGNED',?)`)
    .run(row.id, userId, Date.now());
  sendJSON(res, 200, { task: taskObj(db.prepare('SELECT * FROM tasks WHERE id=?').get(row.id)) });
});
route('POST', /^\/api\/tasks\/(\d+)\/assignees\/([^/]+)\/remove$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requirePerm(auth, res, 'tasks.supervise')) return;
  const row = getTaskOr404(res, Number(params[0])); if(!row) return;
  const userId = params[1];
  const arow = getAssigneeRow(row.id, userId);
  if(!arow) return sendJSON(res, 404, { error:'This employee is not assigned to this task.' });
  // A completed employee's row is kept forever as history/audit — never
  // removable, matching the app-wide rule that nothing here ever deletes
  // historical work.
  if(arow.status === 'COMPLETED') return sendJSON(res, 409, { error:'Cannot remove an employee who already completed their part — this is kept as history.' });
  if(assigneeCount(row.id) <= 1) return sendJSON(res, 409, { error:'Cannot remove the last remaining staff member — reassign or complete the task instead.' });
  db.prepare('DELETE FROM task_assignees WHERE task_id=? AND user_id=?').run(row.id, userId);
  // Removing the only still-pending assignee can itself complete the task
  // (everyone who's left already finished).
  recomputeMultiTaskCompletion(row.id, auth.user.id);
  WHATSAPP.onTaskUpdated(row.id).catch(e => console.error('[whatsapp] status update failed:', e));
  sendJSON(res, 200, { task: taskObj(db.prepare('SELECT * FROM tasks WHERE id=?').get(row.id)) });
});

route('POST', /^\/api\/tasks\/(\d+)\/checklist$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const row = getTaskOr404(res, Number(params[0])); if(!row) return;
  const u = auth.user;
  if(!canActOnTask(u, row)) return sendJSON(res, 403, { error:'You are not permitted to act on this task.' });
  if(assigneeCount(row.id) > 0){
    return sendJSON(res, 409, { error:'This is a multi-staff task — the checkout checklist is not yet supported for multi-staff tasks.' });
  }
  if(row.status !== 'IN_PROGRESS' && row.status !== 'ACCEPTED') return sendJSON(res, 409, { error:'Task is not IN PROGRESS.' });
  if(row.assigned_id !== u.id && !can(u, 'tasks.supervise')){
    return sendJSON(res, 403, { error:'Only the assigned employee can complete this task.' });
  }
  const body = await readBody(req);
  const result = body.result === 'ISSUE' ? 'ISSUE' : 'CLEAR';
  const items = (body.items && typeof body.items === 'object') ? body.items : {};
  const note = result === 'CLEAR' ? 'Room clear for checkout.' : 'Issue reported during checkout inspection — follow-up required.';
  db.prepare('UPDATE tasks SET status=?, completed_at=?, completed_by=?, completion_note=?, checklist=?, checklist_result=? WHERE id=?')
    .run('COMPLETED', Date.now(), u.id, note, JSON.stringify(items), result, row.id);
  // Room Inspection Checklist (Phase 2 #8): a failed item routes an alert to
  // Manager, same as any other Phase 2 role-targeted push (notify.js).
  WHATSAPP.onTaskUpdated(row.id).catch(e => console.error('[whatsapp] status update failed:', e));
  if(result === 'ISSUE'){
    NOTIFY.notifyRole('Manager', 'checklist_issue', `Checkout inspection for room ${row.room} found an issue.`, { refType:'task', refId:row.id, severity:'high', excludeUserId: u.id });
  }
  sendJSON(res, 200, { task: taskObj(db.prepare('SELECT * FROM tasks WHERE id=?').get(row.id)) });
});

// ---- Admin: user management ----
function requireAdmin(auth, res){
  if(!auth) { sendJSON(res, 401, { error:'Not authenticated.' }); return false; }
  if(auth.user.role !== 'Owner / Admin'){ sendJSON(res, 403, { error:'Admin access required.' }); return false; }
  return true;
}

// Permission-matrix guard (permissions.js): 401 without a session, 403 when
// the user's role does not have `perm` (Owner / Admin always passes).
function requirePerm(auth, res, perm, message){
  if(!auth) { sendJSON(res, 401, { error:'Not authenticated.' }); return false; }
  if(!can(auth.user, perm)){ sendJSON(res, 403, { error: message || 'Not permitted.' }); return false; }
  return true;
}

// Task Type Management is the one Admin-tab capability also granted to the
// Housekeeping role by default (2026-09) — now the task_types.manage
// permission. Every other /api/admin/* route stays gated by requireAdmin().
function requireTaskTypeAccess(auth, res){
  return requirePerm(auth, res, 'task_types.manage', 'Task Type Management access required.');
}

route('GET', /^\/api\/users$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const rows = db.prepare('SELECT * FROM users ORDER BY department, name').all();
  sendJSON(res, 200, { users: rows.map(adminUserObj) });
});

route('POST', /^\/api\/users$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const body = await readBody(req);
  const name = String(body.name || '').trim();
  const username = String(body.username || '').trim().toLowerCase();
  const role = String(body.role || '');
  // The employee's department is derived from their role, not taken
  // from the client — a Housekeeping role must always land in the
  // Housekeeping department, never a mismatched pair a client could send.
  const department = SHARED.departmentForRole(role);
  if(!name || !username) return sendJSON(res, 400, { error:'Name and username are required.' });
  if(!/^[a-z0-9._-]{2,30}$/.test(username)) return sendJSON(res, 400, { error:'Username must be 2-30 chars: letters, numbers, dot, dash, underscore.' });
  if(!SHARED.isValidRole(role)) return sendJSON(res, 400, { error:'Invalid role.' });
  if(getUserByUsername(username)) return sendJSON(res, 409, { error:'That username is already taken.' });

  const id = username;
  const tempPassword = genTempPassword();
  const hash = hashPassword(tempPassword);
  const onCallEligible = department === 'Maintenance' ? 1 : 0;
  db.prepare(`INSERT INTO users (id,name,username,password_hash,role,department,title,status,must_change_password,reset_requested,on_call_eligible,on_call,last_login,created_at)
    VALUES (?,?,?,?,?,?,?,?,1,0,?,0,NULL,?)`).run(id, name, username, hash, role, department, body.title || null, 'ACTIVE', onCallEligible, Date.now());
  for(let i=0;i<7;i++) db.prepare('INSERT INTO shifts (user_id, day_index, start, end) VALUES (?,?,NULL,NULL)').run(id, i);

  const row = getUserById(id);
  sendJSON(res, 201, { user: adminUserObj(row), tempPassword });
});

route('POST', /^\/api\/users\/([a-z0-9._-]+)\/reset-password$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const row = getUserById(params[0]);
  if(!row) return sendJSON(res, 404, { error:'User not found.' });
  const tempPassword = genTempPassword();
  const hash = hashPassword(tempPassword);
  db.prepare('UPDATE users SET password_hash=?, must_change_password=1, reset_requested=0 WHERE id=?').run(hash, row.id);
  sendJSON(res, 200, { user: adminUserObj(getUserById(row.id)), tempPassword });
});

route('POST', /^\/api\/users\/([a-z0-9._-]+)\/disable$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const row = getUserById(params[0]);
  if(!row) return sendJSON(res, 404, { error:'User not found.' });
  if(row.id === auth.user.id) return sendJSON(res, 400, { error:'You cannot disable your own account.' });
  db.prepare('UPDATE users SET status=? WHERE id=?').run('DISABLED', row.id);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(row.id); // force logout everywhere
  sendJSON(res, 200, { user: adminUserObj(getUserById(row.id)) });
});

route('POST', /^\/api\/users\/([a-z0-9._-]+)\/enable$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const row = getUserById(params[0]);
  if(!row) return sendJSON(res, 404, { error:'User not found.' });
  db.prepare('UPDATE users SET status=? WHERE id=?').run('ACTIVE', row.id);
  sendJSON(res, 200, { user: adminUserObj(getUserById(row.id)) });
});

route('PATCH', /^\/api\/users\/([a-z0-9._-]+)\/role$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const row = getUserById(params[0]);
  if(!row) return sendJSON(res, 404, { error:'User not found.' });
  const body = await readBody(req);
  const role = String(body.role || '');
  if(!SHARED.isValidRole(role)) return sendJSON(res, 400, { error:'Invalid role.' });
  // Department always follows the role on the server, ignoring whatever
  // department string a client might send — this is what stops a
  // mismatched role/department pair (e.g. Housekeeping role filed under
  // the Accounts department) from ever being written.
  const department = SHARED.departmentForRole(role);
  db.prepare('UPDATE users SET role=?, department=? WHERE id=?').run(role, department, row.id);
  sendJSON(res, 200, { user: adminUserObj(getUserById(row.id)) });
});

// Owner / Admin corrects an employee's display name (e.g. a spelling fix).
// The username, password, role and every task / roster / leave record stay
// the same — they are keyed by the user id, never by the display name.
route('PATCH', /^\/api\/users\/([a-z0-9._-]+)\/name$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const row = getUserById(params[0]);
  if(!row) return sendJSON(res, 404, { error:'User not found.' });
  const body = await readBody(req);
  const name = String(body.name || '').trim().replace(/\s+/g, ' ');
  if(name.length < 2 || name.length > 60) return sendJSON(res, 400, { error:'Name must be 2-60 characters.' });
  if(/[<>]/.test(name)) return sendJSON(res, 400, { error:'Name cannot contain < or >.' });
  if(name !== row.name){
    db.prepare('UPDATE users SET name=? WHERE id=?').run(name, row.id);
    AUDIT.logAudit(auth.user.id, 'user.rename', 'user', row.id, `${row.name} → ${name}`);
  }
  sendJSON(res, 200, { user: adminUserObj(getUserById(row.id)) });
});

// Owner / Admin places a Manager in a department (2026-11) so the Manager shows
// on that department's schedule. Only Manager accounts may sit outside their
// role's home department; every other role keeps the department its role sets.
// Changing the role later resets the department as before.
const MANAGER_DEPTS = ['Management', 'Reception', 'Housekeeping', 'Maintenance', 'Coffee Shop', 'Laundry'];
route('PATCH', /^\/api\/users\/([a-z0-9._-]+)\/department$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const row = getUserById(params[0]);
  if(!row) return sendJSON(res, 404, { error:'User not found.' });
  if(row.role !== 'Manager') return sendJSON(res, 400, { error:'Only a Manager can be placed in a department. Other roles follow their role.' });
  const body = await readBody(req);
  const department = String(body.department || '');
  if(!MANAGER_DEPTS.includes(department)) return sendJSON(res, 400, { error:'Invalid department.' });
  if(department !== row.department){
    db.prepare('UPDATE users SET department=? WHERE id=?').run(department, row.id);
    AUDIT.logAudit(auth.user.id, 'user.department', 'user', row.id, `${row.department} → ${department}`);
  }
  sendJSON(res, 200, { user: adminUserObj(getUserById(row.id)) });
});

route('POST', /^\/api\/users\/([a-z0-9._-]+)\/oncall$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const row = getUserById(params[0]);
  if(!row) return sendJSON(res, 404, { error:'User not found.' });
  const isSelf = auth.user.id === row.id;
  if(!can(auth.user, 'staff.oncall_manage') && !isSelf) return sendJSON(res, 403, { error:'Not permitted.' });
  if(!row.on_call_eligible) return sendJSON(res, 400, { error:'This employee is not on-call eligible.' });
  const body = await readBody(req);
  db.prepare('UPDATE users SET on_call=? WHERE id=?').run(body.onCall ? 1 : 0, row.id);
  sendJSON(res, 200, { user: adminUserObj(getUserById(row.id)) });
});

route('PUT', /^\/api\/shifts\/([a-z0-9._-]+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  // 3-Month Roster: once enabled, every change goes through a proposal (Manager → Accounts → Owner).
  if(ROSTER.isEnabled()) return sendJSON(res, 403, { error:'Schedules are now changed through schedule proposals (3-month roster).' });
  const row = getUserById(params[0]);
  if(!row) return sendJSON(res, 404, { error:'User not found.' });
  const body = await readBody(req);
  const schedule = Array.isArray(body.schedule) ? body.schedule : null;
  if(!schedule || schedule.length !== 7) return sendJSON(res, 400, { error:'Schedule must have 7 days.' });

  const restricted = row.department === 'Housekeeping' || row.department === 'Maintenance' || row.department === 'Coffee Shop' || row.department === 'Laundry';
  function durationHours(s,e){
    const toMin = t => { const [h,m] = t.split(':').map(Number); return h*60+m; };
    let a = toMin(s), b = toMin(e);
    if(b<=a) b += 24*60;
    return (b-a)/60;
  }
  for(const day of schedule){
    if(day && restricted){
      const hrs = durationHours(day.start, day.end);
      if(hrs > 9) return sendJSON(res, 400, { error:'Maximum scheduled working time is 9 hours per day.' });
    }
  }
  db.prepare('DELETE FROM shifts WHERE user_id=?').run(row.id);
  const ins = db.prepare('INSERT INTO shifts (user_id, day_index, start, end) VALUES (?,?,?,?)');
  schedule.forEach((day,i) => ins.run(row.id, i, day ? day.start : null, day ? day.end : null));
  sendJSON(res, 200, { schedule: getSchedule(row.id) });
});

// ---- Admin: Permissions (role x permission matrix) + custom roles ----
// Owner / Admin only, and deliberately NOT a toggle in the matrix itself —
// whoever could edit permissions could grant themselves anything. Every
// change is written to the audit log by permissions.js (who, role, perm,
// old -> new).
route('GET', /^\/api\/admin\/permissions$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  sendJSON(res, 200, PERMS.adminView());
});
route('PUT', /^\/api\/admin\/permissions$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const body = await readBody(req);
  const result = PERMS.setPermission(auth.user, body.role, body.perm, body.allowed);
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  sendJSON(res, 200, result);
});
route('POST', /^\/api\/admin\/roles$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const result = PERMS.createRole(auth.user, await readBody(req));
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  sendJSON(res, 201, result);
});
route('DELETE', /^\/api\/admin\/roles\/(.+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const result = PERMS.deleteRole(auth.user, params[0]);
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  sendJSON(res, 200, result);
});

// ---- Reports (reports.view; Owner/Admin always) ----
// Daily / Weekly / Monthly / Yearly / Custom-range Operations Report.
// Scoped by task creation date, never "today" implicitly — so a past
// period always reproduces the same report, and nothing here reads/writes
// anything but the existing tasks and users tables (no data is ever
// deleted, reset, or reseeded by this). The old single-day-only Daily
// Operations Report and its "Daily Email Report" settings/scheduler have
// been removed per the 2026-09 request — no email report of any kind is
// sent by this app anymore; this endpoint only ever returns data for the
// in-app Reports screen (view + client-side print/PDF download).
route('GET', /^\/api\/reports\/summary$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requirePerm(auth, res, 'reports.view', 'Reports access required.')) return;
  const u = new URL(req.url, `http://${req.headers.host}`);
  const period = u.searchParams.get('period') || 'daily';
  const params = {
    date: u.searchParams.get('date') || undefined,
    month: u.searchParams.get('month') || undefined,
    year: u.searchParams.get('year') || undefined,
    start: u.searchParams.get('start') || undefined,
    end: u.searchParams.get('end') || undefined,
  };
  let bounds, report;
  try{
    bounds = REPORTS.resolvePeriodBounds(period, params);
    report = REPORTS.buildReport(db, bounds);
  }catch(e){ return sendJSON(res, 400, { error: e.message || 'Invalid report request.' }); }
  sendJSON(res, 200, { report: Object.assign({ dateForInput: bounds.dateForInput || null }, report) });
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---- Admin: Dashboard Card Management ----
// Only display name, visibility, and order are ever editable here — the 6
// card keys (and what each one actually counts) are fixed in
// computeDashStats()-equivalent logic on the client and can never be
// changed through this API. See config.js saveDashboardCards().
route('GET', /^\/api\/admin\/dashboard-cards$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  sendJSON(res, 200, { cards: CONFIG.listDashboardCardsAdmin() });
});
route('PUT', /^\/api\/admin\/dashboard-cards$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const body = await readBody(req);
  const result = CONFIG.saveDashboardCards(body.cards);
  if(result.error) return sendJSON(res, 400, { error: result.error });
  sendJSON(res, 200, { cards: result.cards });
});

// ---- Admin: Task Type Management ----
// Also reachable by the Housekeeping role (2026-09 permission change) — see
// requireTaskTypeAccess() above. No other /api/admin/* route is affected.
route('GET', /^\/api\/admin\/task-types$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireTaskTypeAccess(auth, res)) return;
  sendJSON(res, 200, { taskTypes: CONFIG.listTaskTypesAdmin(), categories: SHARED.TASK_CATEGORIES });
});
route('POST', /^\/api\/admin\/task-types$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireTaskTypeAccess(auth, res)) return;
  const body = await readBody(req);
  const result = CONFIG.addTaskType(body.name, body.category, body.slaMin);
  if(result.error) return sendJSON(res, 400, { error: result.error });
  sendJSON(res, 201, { taskTypes: CONFIG.listTaskTypesAdmin() });
});
route('PATCH', /^\/api\/admin\/task-types\/(\d+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireTaskTypeAccess(auth, res)) return;
  const body = await readBody(req);
  const result = CONFIG.updateTaskType(Number(params[0]), { name: body.name, category: body.category, slaMin: body.slaMin });
  if(result.error) return sendJSON(res, 400, { error: result.error });
  sendJSON(res, 200, { taskTypes: CONFIG.listTaskTypesAdmin() });
});
route('POST', /^\/api\/admin\/task-types\/(\d+)\/(enable|disable)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireTaskTypeAccess(auth, res)) return;
  const row = CONFIG.setTaskTypeEnabled(Number(params[0]), params[1]==='enable');
  if(!row) return sendJSON(res, 404, { error:'Task type not found.' });
  sendJSON(res, 200, { taskTypes: CONFIG.listTaskTypesAdmin() });
});
route('PUT', /^\/api\/admin\/task-types\/reorder$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireTaskTypeAccess(auth, res)) return;
  const body = await readBody(req);
  const ok = CONFIG.reorderTaskTypes(body.order);
  if(!ok) return sendJSON(res, 400, { error:'Invalid reorder list.' });
  sendJSON(res, 200, { taskTypes: CONFIG.listTaskTypesAdmin() });
});

// ---- Admin: Floor & Room Management ----
route('GET', /^\/api\/admin\/floors$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  sendJSON(res, 200, { floors: CONFIG.listFloorsAdmin() });
});
route('POST', /^\/api\/admin\/floors$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const body = await readBody(req);
  const name = String(body.name||'').trim();
  if(!name) return sendJSON(res, 400, { error:'Floor name is required.' });
  CONFIG.addFloor(name);
  sendJSON(res, 201, { floors: CONFIG.listFloorsAdmin() });
});
route('PATCH', /^\/api\/admin\/floors\/([A-Za-z0-9]+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const body = await readBody(req);
  const name = String(body.name||'').trim();
  if(!name) return sendJSON(res, 400, { error:'Floor name is required.' });
  const row = CONFIG.renameFloor(params[0], name);
  if(!row) return sendJSON(res, 404, { error:'Floor not found.' });
  sendJSON(res, 200, { floors: CONFIG.listFloorsAdmin() });
});
route('POST', /^\/api\/admin\/floors\/([A-Za-z0-9]+)\/(enable|disable)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const row = CONFIG.setFloorEnabled(params[0], params[1]==='enable');
  if(!row) return sendJSON(res, 404, { error:'Floor not found.' });
  sendJSON(res, 200, { floors: CONFIG.listFloorsAdmin() });
});
route('PUT', /^\/api\/admin\/floors\/reorder$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const body = await readBody(req);
  const ok = CONFIG.reorderFloors(body.order);
  if(!ok) return sendJSON(res, 400, { error:'Invalid reorder list.' });
  sendJSON(res, 200, { floors: CONFIG.listFloorsAdmin() });
});
route('POST', /^\/api\/admin\/rooms$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const body = await readBody(req);
  const result = CONFIG.addRoom(body.number, body.floorId);
  if(result.error) return sendJSON(res, 400, { error: result.error });
  sendJSON(res, 201, { floors: CONFIG.listFloorsAdmin() });
});
route('PATCH', /^\/api\/admin\/rooms\/(\d+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const body = await readBody(req);
  let result;
  if(body.floorId){ result = CONFIG.setRoomFloor(params[0], body.floorId); }
  else { result = CONFIG.renameRoomNumber(params[0], body.number); }
  if(result.error) return sendJSON(res, 400, { error: result.error });
  sendJSON(res, 200, { floors: CONFIG.listFloorsAdmin() });
});
route('POST', /^\/api\/admin\/rooms\/(\d+)\/(enable|disable)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const row = CONFIG.setRoomEnabled(params[0], params[1]==='enable');
  if(!row) return sendJSON(res, 404, { error:'Room not found.' });
  sendJSON(res, 200, { floors: CONFIG.listFloorsAdmin() });
});

// ---- Dashboard Image (NAS UI Redesign, 2026-09) ----
// GET is available to every authenticated user (read-only) — the Home
// screen's hero banner for ALL staff, not just Admin. PUT is Owner/Admin
// only via requireAdmin(), which returns 403 to anyone else — this is
// enforced here on the server, not just hidden in the UI, so a non-admin
// calling this endpoint directly still gets 403 (see config.js
// setDashboardImage() for the actual validation of file type/size).
route('GET', /^\/api\/dashboard-image$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  // ?known=<updatedAt>: the app checks every minute / when it comes back to the
  // front; send the (large) image only when it actually changed (2026-11).
  const known = new URL(req.url, 'http://x').searchParams.get('known');
  const row = db.prepare('SELECT updated_at FROM dashboard_image WHERE id=1').get();
  const current = row && row.updated_at != null ? String(row.updated_at) : '';
  if(known !== null && known === current) return sendJSON(res, 200, { unchanged: true, updatedAt: row ? row.updated_at : null });
  sendJSON(res, 200, { image: CONFIG.getDashboardImage() });
});
route('PUT', /^\/api\/admin\/dashboard-image$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const body = await readBody(req);
  const result = CONFIG.setDashboardImage(body.dataUri, auth.user.id);
  if(result.error) return sendJSON(res, 400, { error: result.error });
  sendJSON(res, 200, { image: result.image });
});

/* ---------------------------------------------------------
   Leave Request / Leave Management (2026-09)
   Every rule below is enforced HERE, independent of whatever the
   frontend shows or hides — a direct API call from any role that
   doesn't satisfy these checks gets 401/403, never a silent allow.
--------------------------------------------------------- */
function requireLeaveRequester(auth, res){
  if(!auth){ sendJSON(res, 401, { error:'Not authenticated.' }); return false; }
  if(!can(auth.user, 'leave.request')){
    sendJSON(res, 403, { error:'Your role cannot submit a Leave Request.' });
    return false;
  }
  return true;
}
// Accounts / Manager / Owner-Admin — anyone who can act on at least one
// approval stage, used for routes common to all three (e.g. viewing a
// request's detail). Individual stage actions (approve/reject) are then
// further checked inside leave.js against the SPECIFIC stage requested.
function isApproverRole(role){ return role === 'Accounts' || role === 'Manager' || role === 'Owner / Admin'; }
function requireApprover(auth, res){
  if(!auth){ sendJSON(res, 401, { error:'Not authenticated.' }); return false; }
  if(!isApproverRole(auth.user.role)){ sendJSON(res, 403, { error:'Not an approver role.' }); return false; }
  return true;
}
function canViewLeaveRequest(auth, row){
  if(auth.user.role === 'Owner / Admin') return true;
  if(row.user_id === auth.user.id) return true;
  if(isApproverRole(auth.user.role)) return true; // Accounts/Manager need to see requests to approve them
  return false;
}

route('POST', /^\/api\/leave\/requests$/, async (req,res) => {
  // Employee self-service leave (Phase 3): once enabled, new requests use the Accounts → Owner workflow; in-progress old requests still finish here.
  if(LEAVE2.isEnabled()) return sendJSON(res, 409, { error:'Please use the new leave application (My Leave).' });
  const auth = authenticate(req);
  if(!requireLeaveRequester(auth, res)) return;
  const body = await readBody(req);
  const result = LEAVE.createLeaveRequest({
    userId: auth.user.id, department: auth.user.department, leaveType: body.leaveType,
    fromDate: body.fromDate, toDate: body.toDate, reason: body.reason, notes: body.notes,
  });
  if(result.error) return sendJSON(res, 400, { error: result.error });
  sendJSON(res, 201, { leaveRequest: result.leaveRequest });
});

route('GET', /^\/api\/leave\/requests\/mine$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  sendJSON(res, 200, { leaveRequests: LEAVE.listMyLeaveRequests(auth.user.id) });
});

route('GET', /^\/api\/leave\/requests\/(\d+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const row = LEAVE.getLeaveRequestById(params[0]);
  if(!row) return sendJSON(res, 404, { error:'Leave request not found.' });
  if(!canViewLeaveRequest(auth, row)) return sendJSON(res, 403, { error:'You cannot view this leave request.' });
  sendJSON(res, 200, { leaveRequest: LEAVE.leaveObj(row) });
});

route('POST', /^\/api\/leave\/requests\/(\d+)\/cancel$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const result = LEAVE.cancelLeaveRequest(params[0], auth.user.id);
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  sendJSON(res, 200, { leaveRequest: result.leaveRequest });
});

// Queue of requests currently awaiting THIS approver's stage.
route('GET', /^\/api\/leave\/approvals$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireApprover(auth, res)) return;
  sendJSON(res, 200, { leaveRequests: LEAVE.listApprovalQueue(auth.user.role) });
});

route('POST', /^\/api\/leave\/requests\/(\d+)\/approve$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireApprover(auth, res)) return;
  const body = await readBody(req);
  const stage = SHARED.LEAVE_APPROVAL_STAGES.find(s => SHARED.LEAVE_STAGE_ROLE[s] === auth.user.role);
  const result = LEAVE.approveStage(params[0], stage, auth.user.id, auth.user.role, body.note);
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  sendJSON(res, 200, { leaveRequest: result.leaveRequest });
});

route('POST', /^\/api\/leave\/requests\/(\d+)\/reject$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireApprover(auth, res)) return;
  const body = await readBody(req);
  const stage = SHARED.LEAVE_APPROVAL_STAGES.find(s => SHARED.LEAVE_STAGE_ROLE[s] === auth.user.role);
  const result = LEAVE.rejectRequest(params[0], stage, auth.user.id, auth.user.role, body.reason);
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  sendJSON(res, 200, { leaveRequest: result.leaveRequest });
});

// ---- Owner/Admin: full Leave Management view + filters ----
route('GET', /^\/api\/leave\/admin$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const u = new URL(req.url, `http://${req.headers.host}`);
  const filters = {
    userId: u.searchParams.get('userId') || undefined,
    department: u.searchParams.get('department') || undefined,
    status: u.searchParams.get('status') || undefined,
    leaveType: u.searchParams.get('leaveType') || undefined,
    fromDate: u.searchParams.get('fromDate') || undefined,
    toDate: u.searchParams.get('toDate') || undefined,
  };
  const todayStr = new Date().toISOString().slice(0,10);
  sendJSON(res, 200, {
    leaveRequests: LEAVE.listAllLeaveRequests(filters),
    onLeaveToday: LEAVE.listCurrentlyOnLeave(todayStr),
    upcoming: LEAVE.listUpcomingLeave(todayStr),
  });
});

// ---- Owner/Admin: Leave reports (kept separate from task KPI reports) ----
route('GET', /^\/api\/leave\/reports$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const u = new URL(req.url, `http://${req.headers.host}`);
  const kind = u.searchParams.get('kind') || 'department';
  if(kind === 'employee'){
    const userId = u.searchParams.get('userId');
    if(!userId) return sendJSON(res, 400, { error:'userId is required for an employee report.' });
    return sendJSON(res, 200, { employee: LEAVE.reportEmployeeHistory(userId) });
  }
  if(kind === 'monthly'){
    const month = u.searchParams.get('month');
    if(!month) return sendJSON(res, 400, { error:'month (YYYY-MM) is required.' });
    return sendJSON(res, 200, { monthly: LEAVE.reportMonthlySummary(month) });
  }
  if(kind === 'annual'){
    const year = u.searchParams.get('year');
    if(!year) return sendJSON(res, 400, { error:'year (YYYY) is required.' });
    return sendJSON(res, 200, { annual: LEAVE.reportAnnualSummary(year) });
  }
  sendJSON(res, 200, { department: LEAVE.reportDepartmentSummary(u.searchParams.get('fromDate'), u.searchParams.get('toDate')) });
});

// ---- Leave Types (Admin-editable, unlimited) ----
route('GET', /^\/api\/admin\/leave-types$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  sendJSON(res, 200, { leaveTypes: LEAVE.listLeaveTypesAdmin() });
});
route('POST', /^\/api\/admin\/leave-types$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const body = await readBody(req);
  const result = LEAVE.addLeaveType(body.name);
  if(result.error) return sendJSON(res, 400, { error: result.error });
  sendJSON(res, 201, { leaveTypes: LEAVE.listLeaveTypesAdmin() });
});
route('POST', /^\/api\/admin\/leave-types\/(\d+)\/(enable|disable)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const row = LEAVE.setLeaveTypeEnabled(params[0], params[1]==='enable');
  if(!row) return sendJSON(res, 404, { error:'Leave type not found.' });
  sendJSON(res, 200, { leaveTypes: LEAVE.listLeaveTypesAdmin() });
});

// ---- Leave notifications (bell-style, scoped to this feature only —
//      does not touch/replace the existing header bell, which stays an
//      overdue-tasks indicator; see openLeaveNotifications() in app.js) ----
route('GET', /^\/api\/leave\/notifications$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  sendJSON(res, 200, { notifications: LEAVE.listNotifications(auth.user.id), unread: LEAVE.unreadNotificationCount(auth.user.id) });
});
route('POST', /^\/api\/leave\/notifications\/read$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  LEAVE.markNotificationsRead(auth.user.id);
  sendJSON(res, 200, { ok:true });
});

/* ===========================================================
   Feature Expansion Plan — Phase 1 routes (2026-09-20)
   Every route below enforces its own role check server-side, the same
   principle used throughout this file: a direct API call from a role that
   doesn't satisfy the check gets 401/403, never a silent allow just
   because the UI happens to hide a button.
=========================================================== */

/* ---- File Attachments (#26) ---- */
route('POST', /^\/api\/attachments$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const body = await readBody(req);
  const result = ATTACHMENTS.addAttachment({
    entityType: body.entityType, entityId: body.entityId, uploadedBy: auth.user.id,
    filename: body.filename, dataUri: body.dataUri,
  });
  if(result.error) return sendJSON(res, 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'attachment.create', result.attachment.entityType, result.attachment.entityId, result.attachment.filename);
  sendJSON(res, 201, { attachment: result.attachment });
});
route('GET', /^\/api\/attachments$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const u = new URL(req.url, `http://${req.headers.host}`);
  const entityType = u.searchParams.get('entityType');
  const entityId = u.searchParams.get('entityId');
  if(!entityType || !entityId) return sendJSON(res, 400, { error:'entityType and entityId query params are required.' });
  sendJSON(res, 200, { attachments: ATTACHMENTS.listForEntity(entityType, entityId) });
});
route('GET', /^\/api\/attachments\/(\d+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const row = ATTACHMENTS.getById(Number(params[0]));
  if(!row) return sendJSON(res, 404, { error:'Attachment not found.' });
  sendJSON(res, 200, { attachment: ATTACHMENTS.attachmentObjWithData(row) });
});
route('DELETE', /^\/api\/attachments\/(\d+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const row = ATTACHMENTS.getById(Number(params[0]));
  if(!row) return sendJSON(res, 404, { error:'Attachment not found.' });
  if(row.uploaded_by !== auth.user.id && !can(auth.user, 'attachments.delete_any')){
    return sendJSON(res, 403, { error:'Only the uploader or an Admin can delete this attachment.' });
  }
  const result = ATTACHMENTS.removeAttachment(Number(params[0]));
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'attachment.delete', row.entity_type, row.entity_id, row.filename);
  sendJSON(res, 200, { ok:true });
});

/* ---- Audit Log (#24) ---- */
route('GET', /^\/api\/audit-log$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  // Owner/Admin sees everything; Manager sees only their own department's
  // actors (approximated here via entityType filters callers can pass —
  // full department-scoped filtering can be added once more modules log
  // department on each entry).
  if(!can(auth.user, 'audit_log.view')){
    return sendJSON(res, 403, { error:'Audit Log access required.' });
  }
  const u = new URL(req.url, `http://${req.headers.host}`);
  sendJSON(res, 200, { entries: AUDIT.listAuditLog({
    actorId: u.searchParams.get('actorId') || undefined,
    entityType: u.searchParams.get('entityType') || undefined,
    entityId: u.searchParams.get('entityId') || undefined,
    since: u.searchParams.get('since') || undefined,
    limit: u.searchParams.get('limit') || undefined,
  }) });
});

/* ---- Announcements / Notice Board (#15) ---- */
function canPublishAnnouncements(user){ return can(user, 'announcements.publish') || can(user, 'announcements.org_wide'); }
route('GET', /^\/api\/announcements$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  sendJSON(res, 200, { announcements: ANNOUNCEMENTS.listVisible(auth.user), unread: ANNOUNCEMENTS.unreadCount(auth.user) });
});
route('GET', /^\/api\/admin\/announcements$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  sendJSON(res, 200, { announcements: ANNOUNCEMENTS.listAllAdmin() });
});
route('POST', /^\/api\/announcements$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!canPublishAnnouncements(auth.user)) return sendJSON(res, 403, { error:'Only Owner/Admin or Manager can publish announcements.' });
  const body = await readBody(req);
  // A publisher without announcements.org_wide (e.g. the Manager) can only
  // ever publish scoped to their own department — never org-wide and never
  // another department, enforced here regardless of the deptScope sent.
  const deptScope = !can(auth.user, 'announcements.org_wide') ? auth.user.department : (body.deptScope || null);
  const result = ANNOUNCEMENTS.createAnnouncement({
    title: body.title, body: body.body, deptScope, createdBy: auth.user.id,
    pinned: body.pinned, expiresAt: body.expiresAt ? Number(body.expiresAt) : null,
  });
  if(result.error) return sendJSON(res, 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'announcement.create', 'announcement', result.announcement.id, result.announcement.title);
  sendJSON(res, 201, { announcement: result.announcement });
});
route('DELETE', /^\/api\/announcements\/(\d+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const all = ANNOUNCEMENTS.listAllAdmin();
  const row = all.find(a => a.id === Number(params[0]));
  if(!row) return sendJSON(res, 404, { error:'Announcement not found.' });
  const isOwnerOfIt = can(auth.user, 'announcements.publish') && row.createdBy === auth.user.id;
  if(!can(auth.user, 'announcements.org_wide') && !isOwnerOfIt) return sendJSON(res, 403, { error:'Not permitted to delete this announcement.' });
  ANNOUNCEMENTS.deleteAnnouncement(Number(params[0]));
  AUDIT.logAudit(auth.user.id, 'announcement.delete', 'announcement', params[0], row.title);
  sendJSON(res, 200, { ok:true });
});
route('POST', /^\/api\/announcements\/read$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  ANNOUNCEMENTS.markRead(auth.user.id);
  sendJSON(res, 200, { ok:true });
});

/* ---- Shift Handover (#3) ---- */
route('POST', /^\/api\/shift-handovers$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const body = await readBody(req);
  const result = HANDOVER.createHandover({ dept: auth.user.department, fromUser: auth.user.id, notes: body.notes, openItems: body.openItems });
  if(result.error) return sendJSON(res, 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'handover.create', 'shift_handover', result.handover.id, auth.user.department);
  sendJSON(res, 201, { handover: result.handover });
});
route('GET', /^\/api\/shift-handovers$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const u = new URL(req.url, `http://${req.headers.host}`);
  const limit = u.searchParams.get('limit');
  const handovers = can(auth.user, 'handover.view_all') ? HANDOVER.listAllAdmin(limit) : HANDOVER.listForDept(auth.user.department, limit);
  sendJSON(res, 200, { handovers, unacknowledgedCount: HANDOVER.unacknowledgedCountForDept(auth.user.department) });
});
route('POST', /^\/api\/shift-handovers\/(\d+)\/acknowledge$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const result = HANDOVER.acknowledge(Number(params[0]), auth.user.id);
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  sendJSON(res, 200, { handover: result.handover });
});

/* ---- Attendance / Check-in & Check-out (#2) ---- */
route('POST', /^\/api\/attendance\/check-in$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const body = await readBody(req);
  const result = ATTENDANCE.checkIn(auth.user.id, body.method);
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  sendJSON(res, 201, { attendance: result.attendance });
});
route('POST', /^\/api\/attendance\/check-out$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const body = await readBody(req);
  const result = ATTENDANCE.checkOut(auth.user.id, body.notes);
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  sendJSON(res, 200, { attendance: result.attendance });
});
route('GET', /^\/api\/attendance\/me$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  sendJSON(res, 200, { status: ATTENDANCE.currentStatus(auth.user.id), history: ATTENDANCE.listForUser(auth.user.id) });
});
function canViewAllAttendance(user){ return can(user, 'attendance.view_all'); }
route('GET', /^\/api\/attendance$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!canViewAllAttendance(auth.user)) return sendJSON(res, 403, { error:'Not permitted to view all attendance.' });
  const u = new URL(req.url, `http://${req.headers.host}`);
  sendJSON(res, 200, { attendance: ATTENDANCE.listAll({
    from: u.searchParams.get('from') || undefined, to: u.searchParams.get('to') || undefined, userId: u.searchParams.get('userId') || undefined,
  }) });
});
route('PATCH', /^\/api\/attendance\/(\d+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requirePerm(auth, res, 'attendance.correct', 'Not permitted to correct attendance.')) return;
  const body = await readBody(req);
  const result = ATTENDANCE.correct(Number(params[0]), { checkInAt: body.checkInAt, checkOutAt: body.checkOutAt });
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'attendance.correct', 'attendance', params[0], null);
  sendJSON(res, 200, { attendance: result.attendance });
});

/* ---- Document Expiry Reminder (#12) ---- */
function canViewDocuments(user){ return can(user, 'documents.view') || can(user, 'documents.manage'); }
route('GET', /^\/api\/documents$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!canViewDocuments(auth.user)) return sendJSON(res, 403, { error:'Not permitted to view tracked documents.' });
  sendJSON(res, 200, { documents: DOCUMENTS.listAll() });
});
route('GET', /^\/api\/documents\/due-soon$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!canViewDocuments(auth.user)) return sendJSON(res, 403, { error:'Not permitted to view tracked documents.' });
  const todayStr = new Date().toISOString().slice(0,10);
  sendJSON(res, 200, { documents: DOCUMENTS.listDueSoon(todayStr) });
});
route('POST', /^\/api\/documents$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requirePerm(auth, res, 'documents.manage', 'Not permitted to manage tracked documents.')) return;
  const body = await readBody(req);
  const result = DOCUMENTS.create({
    subjectType: body.subjectType, subjectId: body.subjectId, docName: body.docName,
    expiryDate: body.expiryDate, reminderDaysBefore: body.reminderDaysBefore, notes: body.notes, createdBy: auth.user.id,
  });
  if(result.error) return sendJSON(res, 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'document.create', 'tracked_document', result.document.id, result.document.docName);
  sendJSON(res, 201, { document: result.document });
});
route('PATCH', /^\/api\/documents\/(\d+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requirePerm(auth, res, 'documents.manage', 'Not permitted to manage tracked documents.')) return;
  const body = await readBody(req);
  const result = DOCUMENTS.update(Number(params[0]), { docName: body.docName, expiryDate: body.expiryDate, reminderDaysBefore: body.reminderDaysBefore, notes: body.notes });
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'document.update', 'tracked_document', params[0], null);
  sendJSON(res, 200, { document: result.document });
});
route('DELETE', /^\/api\/documents\/(\d+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requirePerm(auth, res, 'documents.manage', 'Not permitted to manage tracked documents.')) return;
  const result = DOCUMENTS.remove(Number(params[0]));
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'document.delete', 'tracked_document', params[0], null);
  sendJSON(res, 200, { ok:true });
});

/* ---- Staff Availability / On Leave (#22) ----
   Pure read layer over LEAVE.listCurrentlyOnLeave/listUpcomingLeave — no
   new schema. Every operational role sees their own department; Manager
   and Owner/Admin see the whole property, matching the RBAC matrix. */
route('GET', /^\/api\/leave\/availability$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const todayStr = new Date().toISOString().slice(0,10);
  const orgWide = can(auth.user, 'availability.view_all');
  let onLeave = LEAVE.listCurrentlyOnLeave(todayStr);
  let upcoming = LEAVE.listUpcomingLeave(todayStr);
  if(!orgWide){
    onLeave = onLeave.filter(r => r.department === auth.user.department);
    upcoming = upcoming.filter(r => r.department === auth.user.department);
  }
  sendJSON(res, 200, { onLeaveToday: onLeave, upcoming });
});

/* ---- Guest Complaint Log (#4) — reporting view ----
   Complaint creation/assignment/completion already goes through the normal
   /api/tasks routes above (unchanged) — this is only the category-grouped
   reporting view called out in the plan. */
function canViewComplaintsReport(user){ return can(user, 'complaints.view'); }
route('GET', /^\/api\/complaints$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!canViewComplaintsReport(auth.user)) return sendJSON(res, 403, { error:'Not permitted to view the complaint log.' });
  const u = new URL(req.url, `http://${req.headers.host}`);
  const filters = { from: u.searchParams.get('from') || undefined, to: u.searchParams.get('to') || undefined };
  sendJSON(res, 200, { complaints: COMPLAINTS.listComplaints(filters), byCategory: COMPLAINTS.categoryBreakdown(filters), categories: COMPLAINTS.COMPLAINT_CATEGORIES });
});

/* ---- QR Code per Room (#19) ---- */
route('GET', /^\/api\/admin\/rooms\/qr$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  sendJSON(res, 200, { rooms: QR.listAllWithTokens() });
});
route('POST', /^\/api\/admin\/rooms\/(\d+)\/qr\/regenerate$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const result = QR.regenerateToken(Number(params[0]));
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'room.qr_regenerate', 'room', params[0], null);
  sendJSON(res, 200, { room: result });
});
route('GET', /^\/api\/rooms\/scan\/([a-f0-9]+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const result = QR.resolveToken(params[0]);
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  sendJSON(res, 200, { room: result.number });
});

/* ===========================================================
   Feature Expansion Plan — Phase 2 routes (2026-09-20)
   Same principle as every route above and every Phase 1 route: each one
   enforces its own role check server-side, so a direct API call from a
   role the RBAC matrix doesn't grant gets 401/403 regardless of what the
   UI happens to show that role.
=========================================================== */

/* ---- Shared Notifications (backs every Phase 2 push below) ---- */
route('GET', /^\/api\/notifications$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const u = new URL(req.url, `http://${req.headers.host}`);
  sendJSON(res, 200, { notifications: NOTIFY.listForUser(auth.user.id, u.searchParams.get('limit')), unread: NOTIFY.unreadCount(auth.user.id) });
});
route('POST', /^\/api\/notifications\/read$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  NOTIFY.markAllRead(auth.user.id);
  sendJSON(res, 200, { ok:true });
});

/* ---- Housekeeping Room Status (#7) ---- */
function canViewRoomStatus(user){ return can(user, 'room_status.view') || can(user, 'room_status.edit'); }
function canEditRoomStatus(user){ return can(user, 'room_status.edit'); }
route('GET', /^\/api\/rooms\/status$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!canViewRoomStatus(auth.user)) return sendJSON(res, 403, { error:'Not permitted to view room status.' });
  sendJSON(res, 200, { rooms: ROOM_STATUS.listGrid() });
});
route('PATCH', /^\/api\/rooms\/(\d+)\/status$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!canEditRoomStatus(auth.user)) return sendJSON(res, 403, { error:'Not permitted to change room status.' });
  const body = await readBody(req);
  const result = ROOM_STATUS.setStatus(Number(params[0]), body.status, auth.user.id);
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'room_status.set', 'room', params[0], body.status);
  sendJSON(res, 200, { room: result.room });
});

/* ---- Room Inspection Checklist (#8) ----
   Filling in a checklist on task completion still goes through the
   existing POST /api/tasks/:id/checklist route above (unchanged) — these
   are the Admin template-builder routes plus the read used to render
   whichever template is active. */
route('GET', /^\/api\/checklist-templates\/active$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  sendJSON(res, 200, { items: CHECKLIST_TEMPLATES.getActiveItems() });
});
route('GET', /^\/api\/admin\/checklist-templates$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!can(auth.user, 'checklist.templates_view')) return sendJSON(res, 403, { error:'Not permitted to view checklist templates.' });
  sendJSON(res, 200, { templates: CHECKLIST_TEMPLATES.listAdmin() });
});
route('POST', /^\/api\/admin\/checklist-templates$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const body = await readBody(req);
  const result = CHECKLIST_TEMPLATES.createTemplate(body.name);
  if(result.error) return sendJSON(res, 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'checklist_template.create', 'checklist_template', result.template.id, result.template.name);
  sendJSON(res, 201, { template: result.template });
});
route('DELETE', /^\/api\/admin\/checklist-templates\/(\d+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const result = CHECKLIST_TEMPLATES.deleteTemplate(Number(params[0]));
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'checklist_template.delete', 'checklist_template', params[0], null);
  sendJSON(res, 200, { ok:true });
});
route('POST', /^\/api\/admin\/checklist-templates\/(\d+)\/activate$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const result = CHECKLIST_TEMPLATES.setActive(Number(params[0]));
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'checklist_template.activate', 'checklist_template', params[0], null);
  sendJSON(res, 200, { template: result.template });
});
route('POST', /^\/api\/admin\/checklist-templates\/(\d+)\/items$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const body = await readBody(req);
  const result = CHECKLIST_TEMPLATES.addItem(Number(params[0]), body.key, body.label);
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  sendJSON(res, 201, { template: result.template });
});
route('DELETE', /^\/api\/admin\/checklist-templates\/items\/(\d+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const result = CHECKLIST_TEMPLATES.removeItem(Number(params[0]));
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  sendJSON(res, 200, { template: result.template });
});

/* ---- Lost & Found (#5) ---- */
function canLogLostFound(user){ return can(user, 'lost_found.log'); }
function canClaimLostFound(user){ return can(user, 'lost_found.claim'); }
route('GET', /^\/api\/lost-found$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!canLogLostFound(auth.user)) return sendJSON(res, 403, { error:'Not permitted to view the Lost & Found register.' });
  const u = new URL(req.url, `http://${req.headers.host}`);
  sendJSON(res, 200, { items: LOST_FOUND.listAll({ status: u.searchParams.get('status') || undefined }), unclaimedAging: LOST_FOUND.unclaimedAging() });
});
route('POST', /^\/api\/lost-found$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!canLogLostFound(auth.user)) return sendJSON(res, 403, { error:'Not permitted to log a Lost & Found item.' });
  const body = await readBody(req);
  const result = LOST_FOUND.create({ description: body.description, foundLocation: body.foundLocation, foundBy: auth.user.id });
  if(result.error) return sendJSON(res, 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'lost_found.create', 'lost_found_item', result.item.id, result.item.description);
  sendJSON(res, 201, { item: result.item });
});
route('POST', /^\/api\/lost-found\/(\d+)\/claim$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!canClaimLostFound(auth.user)) return sendJSON(res, 403, { error:'Not permitted to process a claim.' });
  const body = await readBody(req);
  const result = LOST_FOUND.claim(Number(params[0]), body.claimedByGuest);
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'lost_found.claim', 'lost_found_item', params[0], body.claimedByGuest);
  sendJSON(res, 200, { item: result.item });
});

/* ---- Incident Report (#11) ---- */
route('POST', /^\/api\/incidents$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const body = await readBody(req);
  const result = INCIDENTS.create({
    type: body.type, severity: body.severity, description: body.description,
    reportedBy: auth.user.id, dept: auth.user.department, location: body.location,
  });
  if(result.error) return sendJSON(res, 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'incident.create', 'incident', result.incident.id, result.incident.type);
  sendJSON(res, 201, { incident: result.incident });
});
route('GET', /^\/api\/incidents$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const orgWide = can(auth.user, 'incidents.view_all');
  const u = new URL(req.url, `http://${req.headers.host}`);
  const filters = {
    status: u.searchParams.get('status') || undefined, from: u.searchParams.get('from') || undefined, to: u.searchParams.get('to') || undefined,
    dept: orgWide ? (u.searchParams.get('dept') || undefined) : auth.user.department,
  };
  sendJSON(res, 200, { incidents: INCIDENTS.listAll(filters), breakdown: orgWide ? INCIDENTS.breakdown(filters) : undefined });
});
route('POST', /^\/api\/incidents\/(\d+)\/resolve$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const all = INCIDENTS.listAll({});
  const row = all.find(i => i.id === Number(params[0]));
  if(!row) return sendJSON(res, 404, { error:'Incident not found.' });
  const orgWide = can(auth.user, 'incidents.view_all');
  if(!orgWide && auth.user.department !== row.dept) return sendJSON(res, 403, { error:'Not permitted to resolve an incident outside your department.' });
  const body = await readBody(req);
  const result = INCIDENTS.resolve(Number(params[0]), auth.user.id, body.note);
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'incident.resolve', 'incident', params[0], null);
  sendJSON(res, 200, { incident: result.incident });
});

/* ---- Emergency Alert (#17) ---- */
function canResolveEmergency(user){ return can(user, 'emergency.resolve'); }
route('POST', /^\/api\/emergency-alerts$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  const body = await readBody(req);
  const result = EMERGENCY.raise({ type: body.type, raisedBy: auth.user.id, location: body.location });
  if(result.error) return sendJSON(res, 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'emergency_alert.raise', 'emergency_alert', result.alert.id, result.alert.type);
  sendJSON(res, 201, { alert: result.alert });
});
// Open to every authenticated user (not just Manager/Owner/Admin) — every
// role's screen shows the full-screen alert banner while one is active.
route('GET', /^\/api\/emergency-alerts\/active$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  sendJSON(res, 200, { alerts: EMERGENCY.listActive() });
});
route('GET', /^\/api\/emergency-alerts\/log$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!can(auth.user, 'emergency.log')) return sendJSON(res, 403, { error:'Not permitted to view the alert log.' });
  const u = new URL(req.url, `http://${req.headers.host}`);
  sendJSON(res, 200, { alerts: EMERGENCY.listLog(u.searchParams.get('limit')) });
});
route('POST', /^\/api\/emergency-alerts\/(\d+)\/resolve$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!canResolveEmergency(auth.user)) return sendJSON(res, 403, { error:'Not permitted to resolve an emergency alert.' });
  const result = EMERGENCY.resolve(Number(params[0]), auth.user.id);
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'emergency_alert.resolve', 'emergency_alert', params[0], null);
  sendJSON(res, 200, { alert: result.alert });
});

/* ---- Guest Request Categories (#28) ---- */
route('GET', /^\/api\/guest-request-categories$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  sendJSON(res, 200, { categories: GUEST_REQUESTS.listPublic() });
});
route('GET', /^\/api\/admin\/guest-request-categories$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  sendJSON(res, 200, { categories: GUEST_REQUESTS.listAdmin() });
});
route('POST', /^\/api\/admin\/guest-request-categories$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const body = await readBody(req);
  const result = GUEST_REQUESTS.addCategory(body.name);
  if(result.error) return sendJSON(res, 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'guest_request_category.create', 'guest_request_category', result.category.id, result.category.name);
  sendJSON(res, 201, { category: result.category });
});
route('POST', /^\/api\/admin\/guest-request-categories\/(\d+)\/(enable|disable)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const result = GUEST_REQUESTS.setCategoryEnabled(Number(params[0]), params[1] === 'enable');
  if(!result) return sendJSON(res, 404, { error:'Category not found.' });
  sendJSON(res, 200, { category: result });
});
route('GET', /^\/api\/guest-request-categories\/report$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!can(auth.user, 'guest_requests.report')){
    return sendJSON(res, 403, { error:'Not permitted to view this report.' });
  }
  const u = new URL(req.url, `http://${req.headers.host}`);
  sendJSON(res, 200, { byCategory: GUEST_REQUESTS.requestVolumeByCategory({ from: u.searchParams.get('from') || undefined, to: u.searchParams.get('to') || undefined }) });
});

/* ---- Airport Pickup / Drop Tracker (#29) ---- */
function canEditTransport(user){ return can(user, 'transport.edit'); }
function canViewTransport(user){ return can(user, 'transport.view') || can(user, 'transport.edit'); }
route('GET', /^\/api\/transport-bookings$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!canViewTransport(auth.user)) return sendJSON(res, 403, { error:'Not permitted to view transport bookings.' });
  const u = new URL(req.url, `http://${req.headers.host}`);
  sendJSON(res, 200, {
    bookings: TRANSPORT.listAll({ status: u.searchParams.get('status') || undefined, from: u.searchParams.get('from') || undefined, to: u.searchParams.get('to') || undefined }),
    onTime: TRANSPORT.onTimeStats(),
  });
});
route('POST', /^\/api\/transport-bookings$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!canEditTransport(auth.user)) return sendJSON(res, 403, { error:'Not permitted to create a transport booking.' });
  const body = await readBody(req);
  const result = TRANSPORT.create({ guestName: body.guestName, flightNo: body.flightNo, type: body.type, scheduledAt: body.scheduledAt, vehicleNotes: body.vehicleNotes, createdBy: auth.user.id });
  if(result.error) return sendJSON(res, 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'transport_booking.create', 'transport_booking', result.booking.id, result.booking.guestName);
  sendJSON(res, 201, { booking: result.booking });
});
route('PATCH', /^\/api\/transport-bookings\/(\d+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!canEditTransport(auth.user)) return sendJSON(res, 403, { error:'Not permitted to edit transport bookings.' });
  const body = await readBody(req);
  const result = TRANSPORT.update(Number(params[0]), { status: body.status, vehicleNotes: body.vehicleNotes, scheduledAt: body.scheduledAt });
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'transport_booking.update', 'transport_booking', params[0], body.status);
  sendJSON(res, 200, { booking: result.booking });
});

/* ---- Recurring Tasks (#20) ---- */
route('GET', /^\/api\/admin\/recurring-tasks$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  sendJSON(res, 200, { rules: RECURRING_TASKS.listAll() });
});
route('POST', /^\/api\/admin\/recurring-tasks$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const body = await readBody(req);
  const result = RECURRING_TASKS.create({
    taskType: body.taskType, room: body.room, priority: body.priority, frequency: body.frequency,
    dayOfWeek: body.dayOfWeek, timeOfDay: body.timeOfDay, descriptionTemplate: body.descriptionTemplate, createdBy: auth.user.id,
  });
  if(result.error) return sendJSON(res, 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'recurring_task.create', 'recurring_task_rule', result.rule.id, result.rule.taskType);
  sendJSON(res, 201, { rule: result.rule });
});
route('POST', /^\/api\/admin\/recurring-tasks\/(\d+)\/(enable|disable)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const result = RECURRING_TASKS.setActive(Number(params[0]), params[1] === 'enable');
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  sendJSON(res, 200, { rule: result.rule });
});
route('DELETE', /^\/api\/admin\/recurring-tasks\/(\d+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const result = RECURRING_TASKS.remove(Number(params[0]));
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'recurring_task.delete', 'recurring_task_rule', params[0], null);
  sendJSON(res, 200, { ok:true });
});

/* ---- SLA Escalation Rules (#21) ---- */
route('GET', /^\/api\/admin\/escalation-rules$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  sendJSON(res, 200, { rules: ESCALATION.listAll() });
});
route('POST', /^\/api\/admin\/escalation-rules$/, async (req,res) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const body = await readBody(req);
  const result = ESCALATION.create({ taskType: body.taskType, minutesOverdue: body.minutesOverdue, escalateToRole: body.escalateToRole });
  if(result.error) return sendJSON(res, 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'escalation_rule.create', 'escalation_rule', result.rule.id, result.rule.escalateToRole);
  sendJSON(res, 201, { rule: result.rule });
});
route('POST', /^\/api\/admin\/escalation-rules\/(\d+)\/(enable|disable)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const result = ESCALATION.setActive(Number(params[0]), params[1] === 'enable');
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  sendJSON(res, 200, { rule: result.rule });
});
route('DELETE', /^\/api\/admin\/escalation-rules\/(\d+)$/, async (req,res,params) => {
  const auth = authenticate(req);
  if(!requireAdmin(auth, res)) return;
  const result = ESCALATION.remove(Number(params[0]));
  if(result.error) return sendJSON(res, result.code || 400, { error: result.error });
  AUDIT.logAudit(auth.user.id, 'escalation_rule.delete', 'escalation_rule', params[0], null);
  sendJSON(res, 200, { ok:true });
});
route('GET', /^\/api\/admin\/escalation-log$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!can(auth.user, 'escalation.log')) return sendJSON(res, 403, { error:'Not permitted to view the escalation log.' });
  const u = new URL(req.url, `http://${req.headers.host}`);
  sendJSON(res, 200, { entries: ESCALATION.escalationLog(u.searchParams.get('limit')) });
});


/* ---------------------------------------------------------
   WhatsApp Guest Services (2026-10)
   Public: Meta webhook (signature-checked on the RAW body — this handler
   reads the request stream itself instead of readBody()).
   Staff: Reception verification, linked numbers, inbox (Reception +
   Owner/Admin act; Manager can view). Admin: menu items, hotel info,
   settings, message log. Simulator: only with WA_SIM_ENABLED=1 in mock mode.
--------------------------------------------------------- */
function waCanView(user){ return can(user, 'whatsapp.view') || can(user, 'whatsapp.act'); }
function waCanAct(user){ return can(user, 'whatsapp.act'); }
function waGuard(auth, res, { act = false } = {}){
  if(!auth){ sendJSON(res, 401, { error:'Not authenticated.' }); return false; }
  if(!(act ? waCanAct(auth.user) : waCanView(auth.user))){ sendJSON(res, 403, { error:'Not permitted for WhatsApp Guest Services.' }); return false; }
  return true;
}
function waSend(res, result, okStatus = 200){
  if(result && result.error) return sendJSON(res, result.code || 400, { error: result.error });
  sendJSON(res, okStatus, result);
}
route('GET', /^\/api\/whatsapp\/webhook$/, async (req,res) => {
  const u = new URL(req.url, `http://${req.headers.host}`);
  const r = WHATSAPP.handshake(u.searchParams);
  res.writeHead(r.status, Object.assign({ 'Content-Type':'text/plain; charset=utf-8' }, securityHeaders()));
  res.end(r.body);
});
route('POST', /^\/api\/whatsapp\/webhook$/, async (req,res) => {
  let raw;
  try{ raw = await WHATSAPP.readRaw(req); }catch(e){ return sendJSON(res, 413, { error:'Too large.' }); }
  const r = WHATSAPP.receive(raw, req.headers['x-hub-signature-256']);
  res.writeHead(r.status, securityHeaders());
  res.end();
});
route('GET', /^\/api\/whatsapp\/overview$/, async (req,res) => {
  const auth = authenticate(req); if(!waGuard(auth, res)) return;
  sendJSON(res, 200, await WHATSAPP.overview());
});
route('GET', /^\/api\/whatsapp\/verifications$/, async (req,res) => {
  const auth = authenticate(req); if(!waGuard(auth, res)) return;
  const u = new URL(req.url, `http://${req.headers.host}`);
  sendJSON(res, 200, { verifications: await WHATSAPP.listVerifications(u.searchParams.get('status') || 'pending') });
});
route('POST', /^\/api\/whatsapp\/verifications\/(\d+)\/approve$/, async (req,res,params) => {
  const auth = authenticate(req); if(!waGuard(auth, res, { act:true })) return;
  const body = await readBody(req);
  waSend(res, await WHATSAPP.approveVerification(params[0], auth.user.id, { room: body.room, checkoutDate: body.checkoutDate, guestName: body.guestName }));
});
route('POST', /^\/api\/whatsapp\/verifications\/(\d+)\/reject$/, async (req,res,params) => {
  const auth = authenticate(req); if(!waGuard(auth, res, { act:true })) return;
  const body = await readBody(req);
  waSend(res, await WHATSAPP.rejectVerification(params[0], auth.user.id, body.note));
});
route('GET', /^\/api\/whatsapp\/links$/, async (req,res) => {
  const auth = authenticate(req); if(!waGuard(auth, res)) return;
  sendJSON(res, 200, { links: WHATSAPP.listLinks() });
});
route('POST', /^\/api\/whatsapp\/links$/, async (req,res) => {
  const auth = authenticate(req); if(!waGuard(auth, res, { act:true })) return;
  const body = await readBody(req);
  waSend(res, await WHATSAPP.linkNumber(body.phone, auth.user.id, { room: body.room, checkoutDate: body.checkoutDate, guestName: body.guestName }), 201);
});
route('POST', /^\/api\/whatsapp\/links\/(\d+)\/revoke$/, async (req,res,params) => {
  const auth = authenticate(req); if(!waGuard(auth, res, { act:true })) return;
  waSend(res, await WHATSAPP.revokeLink(params[0], auth.user.id, 'revoked'));
});
route('POST', /^\/api\/whatsapp\/rooms\/(\d+)\/checkout$/, async (req,res,params) => {
  const auth = authenticate(req); if(!waGuard(auth, res, { act:true })) return;
  waSend(res, await WHATSAPP.checkoutRoom(params[0], auth.user.id));
});
route('GET', /^\/api\/whatsapp\/inbox$/, async (req,res) => {
  const auth = authenticate(req); if(!waGuard(auth, res)) return;
  sendJSON(res, 200, { messages: WHATSAPP.listInbox() });
});
route('POST', /^\/api\/whatsapp\/inbox\/reply$/, async (req,res) => {
  const auth = authenticate(req); if(!waGuard(auth, res, { act:true })) return;
  const body = await readBody(req);
  waSend(res, await WHATSAPP.replyToGuest(body.phone, auth.user.id, body.text));
});
// Conversations: every message with a guest number (guest, bot, Reception,
// WhatsApp Business phone app). View: Reception / Admin / Manager.
route('GET', /^\/api\/whatsapp\/chats$/, async (req,res) => {
  const auth = authenticate(req); if(!waGuard(auth, res)) return;
  const u = new URL(req.url, `http://${req.headers.host}`);
  sendJSON(res, 200, { conversations: WHATSAPP.listConversations(u.searchParams.get('q')) });
});
route('GET', /^\/api\/whatsapp\/chats\/(\d{6,20})$/, async (req,res,params) => {
  const auth = authenticate(req); if(!waGuard(auth, res)) return;
  const u = new URL(req.url, `http://${req.headers.host}`);
  waSend(res, await WHATSAPP.getConversation(params[0], auth.user.id, { before: u.searchParams.get('before') }));
});
route('POST', /^\/api\/whatsapp\/chats\/(\d{6,20})\/reply$/, async (req,res,params) => {
  const auth = authenticate(req); if(!waGuard(auth, res, { act:true })) return;
  const body = await readBody(req);
  waSend(res, await WHATSAPP.replyToGuest(params[0], auth.user.id, body.text));
});
route('POST', /^\/api\/whatsapp\/chats\/(\d{6,20})\/resume-bot$/, async (req,res,params) => {
  const auth = authenticate(req); if(!waGuard(auth, res, { act:true })) return;
  waSend(res, WHATSAPP.resumeBot(params[0], auth.user.id));
});
route('GET', /^\/api\/whatsapp\/admin\/catalog$/, async (req,res) => {
  const auth = authenticate(req); if(!requireAdmin(auth, res)) return;
  sendJSON(res, 200, { items: WHATSAPP.listCatalog() });
});
route('PATCH', /^\/api\/whatsapp\/admin\/catalog\/([a-z0-9_]+)$/, async (req,res,params) => {
  const auth = authenticate(req); if(!requireAdmin(auth, res)) return;
  const result = WHATSAPP.updateCatalogItem(params[0], await readBody(req));
  if(!result.error) AUDIT.logAudit(auth.user.id, 'whatsapp.catalog.update', 'whatsapp', params[0], null);
  waSend(res, result);
});
route('GET', /^\/api\/whatsapp\/admin\/info$/, async (req,res) => {
  const auth = authenticate(req); if(!requireAdmin(auth, res)) return;
  sendJSON(res, 200, { topics: WHATSAPP.listInfo() });
});
route('PATCH', /^\/api\/whatsapp\/admin\/info\/([a-z0-9_]+)$/, async (req,res,params) => {
  const auth = authenticate(req); if(!requireAdmin(auth, res)) return;
  const result = WHATSAPP.updateInfo(params[0], await readBody(req));
  if(!result.error) AUDIT.logAudit(auth.user.id, 'whatsapp.info.update', 'whatsapp', params[0], null);
  waSend(res, result);
});
route('GET', /^\/api\/whatsapp\/admin\/settings$/, async (req,res) => {
  const auth = authenticate(req); if(!requireAdmin(auth, res)) return;
  sendJSON(res, 200, { settings: WHATSAPP.getSettings() });
});
route('PUT', /^\/api\/whatsapp\/admin\/settings$/, async (req,res) => {
  const auth = authenticate(req); if(!requireAdmin(auth, res)) return;
  const result = WHATSAPP.updateSettings(await readBody(req));
  if(!result.error) AUDIT.logAudit(auth.user.id, 'whatsapp.settings.update', 'whatsapp', null, null);
  waSend(res, result);
});
route('GET', /^\/api\/whatsapp\/admin\/log$/, async (req,res) => {
  const auth = authenticate(req);
  if(!auth) return sendJSON(res, 401, { error:'Not authenticated.' });
  if(!can(auth.user, 'whatsapp.log')) return sendJSON(res, 403, { error:'Not permitted.' });
  sendJSON(res, 200, { entries: WHATSAPP.messageLog() });
});
route('POST', /^\/api\/whatsapp\/sim\/send$/, async (req,res) => {
  const auth = authenticate(req); if(!waGuard(auth, res, { act:true })) return;
  if(!WHATSAPP.simEnabled()) return sendJSON(res, 404, { error:'Simulator is disabled.' });
  waSend(res, await WHATSAPP.simSend(await readBody(req)));
});
route('GET', /^\/api\/whatsapp\/sim\/outbox$/, async (req,res) => {
  const auth = authenticate(req); if(!waGuard(auth, res, { act:true })) return;
  if(!WHATSAPP.simEnabled()) return sendJSON(res, 404, { error:'Simulator is disabled.' });
  const u = new URL(req.url, `http://${req.headers.host}`);
  sendJSON(res, 200, { messages: WHATSAPP.simOutbox(u.searchParams.get('phone'), u.searchParams.get('after')) });
});
SCHEDULER.registerTick('whatsapp', WHATSAPP.tick);

// Starts the shared background scheduler (Recurring Tasks + SLA Escalation +
// Transport reminders all tick from here) — one interval for every
// registered feature, see scheduler.js.
SCHEDULER.startScheduler();

/* ---------------------------------------------------------
   Server
--------------------------------------------------------- */
// 3-Month Staff Roster routes (/api/roster/*)
PROFILE.register({ route, authenticate, sendJSON, readBody, requireAdmin });
PUSH.register({ route, authenticate, sendJSON, readBody });
PUSH.start();
PAYMENTS.register({ route, authenticate, sendJSON, readBody });
// Management Dashboard (2026-12): a separate page at /management; MGMT_DASHBOARD=0 switches it off.
MGMT.register({ route, authenticate, sendJSON, readBody, liteConnected: PAYMENTS.isConnected });
// Plans calendar (2026-12): shared Owner / Admin calendar at /plans; PLANS_CALENDAR=0 switches it off.
PLANS.register({ route, authenticate, sendJSON, readBody });
PAYMENTS.start();
ROSTER.register({ route, authenticate, sendJSON, readBody });
LEAVE2.register({ route, authenticate, sendJSON, readBody });
GUESTQR.register({ route, authenticate, sendJSON, readBody, clientIp });
GUESTTV.register({ route, authenticate, sendJSON, readBody, clientIp });
GUESTASSIST.register({ route, authenticate, sendJSON, readBody, clientIp });
KITCHEN.register({ route, authenticate, sendJSON, readBody })
BOOKING.register({ route, authenticate, sendJSON, readBody });
require('./lobby').register({route,authenticate,requireAdmin,sendJSON,readBody,db});
BOOKING.start();
GUESTACC.register({ route, authenticate, sendJSON, readBody, notifyStaff: BOOKING.notifyStaff });

const server = http.createServer(async (req, res) => {
  try{
    const u = new URL(req.url, `http://${req.headers.host}`);
    const pathname = decodeURIComponent(u.pathname);

    if(req.method==='OPTIONS' && pathname==='/api/lobby/device' && req.headers.origin==='null'){
      res.writeHead(204,{'Access-Control-Allow-Origin':'null','Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'POST','Access-Control-Max-Age':'600'});return res.end()
    }
    if(GUESTTV.preflight(req, res, pathname)) return;
    if(req.method === 'OPTIONS'){
      res.writeHead(204, Object.assign({}, corsHeaders(), securityHeaders()));
      return res.end();
    }

    // Guest domain (e.g. guest.hotelnas.com.sa, set with GUEST_HOST): ONLY the
    // guest pages and guest APIs exist there — the staff app, staff login and
    // every staff API answer 404 on that host, so guests never see staff screens.
    const GUEST_HOST = String(process.env.GUEST_HOST || '').toLowerCase();
    if(GUEST_HOST && String(req.headers.host || '').toLowerCase().split(':')[0] === GUEST_HOST){
      const guestApi = /^\/api\/(guest|stay|tv)\//.test(pathname);
      const guestPage = pathname === '/' || /^\/(g|f)\/[A-Za-z0-9_-]{16,64}\/?$/.test(pathname) || /^\/guest\//.test(pathname) || /^\/(favicon\.ico|hotel-bg\.jpg|icons\/[a-z0-9-]+\.png)$/.test(pathname);
      if(pathname.startsWith('/api/') && !guestApi) return sendJSON(res, 404, { error:'Not found.' });
      if(!pathname.startsWith('/api/') && !guestPage){ res.writeHead(404, Object.assign({ 'Content-Type':'text/plain' }, securityHeaders())); return res.end('Not found'); }
      if(pathname === '/') return serveStatic(req, res, '/guest/landing.html');
    }

    if(pathname.startsWith('/api/')){
      const match = matchRoute(req.method, pathname);
      if(!match) return sendJSON(res, 404, { error:'Not found.' });
      return await match.handler(req, res, match.params);
    }

    return serveStatic(req, res, pathname);
  }catch(err){
    console.error(err);
    try{ sendJSON(res, 500, { error:'Internal server error.' }); }catch(e){}
  }
});

server.listen(PORT, () => {
  console.log(`Hotel Ops server running at http://localhost:${PORT}`);
});

// Clean shutdown when Railway stops the old container during a deploy:
// finish open requests, then exit 0 so the platform does not report a crash.
let shuttingDown = false;
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    if (shuttingDown) return; shuttingDown = true;
    console.log(`${sig} received, shutting down cleanly.`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
