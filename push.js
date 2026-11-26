'use strict';
/* =========================================================
   Lock-screen alerts — Web Push (2026-11)

   Staff phones get a notification (with the phone's notification sound)
   for new tasks even when the screen is locked or the app is closed.
   - No extra npm package: VAPID signing (RFC 8292) and payload encryption
     (RFC 8291, aes128gcm) use Node's built-in crypto.
   - Switched on only when VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are set
     (Railway variables). Without them everything here stays inert.
   - A small watcher checks the tasks table every few seconds, so every way a
     task is created (staff, Guest QR, WhatsApp, recurring) is covered without
     touching those code paths:
       * a task assigned to someone          -> that person
       * a new task for a department, not yet
         assigned                            -> that department's ACTIVE staff
                                                who are on shift now (roster),
                                                never the person who created it
   Additive only: one new table (push_subscriptions).
========================================================= */
const crypto = require('crypto');
const { db } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at INTEGER NOT NULL,
  last_ok_at INTEGER,
  fail_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id);
`);

const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

function keys(){
  const pub = process.env.VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
  if(!pub || !priv) return null;
  try{
    const P = unb64u(pub), D = unb64u(priv);
    if(P.length !== 65 || P[0] !== 4 || D.length !== 32) return null;
    const key = crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(P.subarray(1, 33)), y: b64u(P.subarray(33, 65)), d: b64u(D) }, format: 'jwk' });
    return { pub, key };
  }catch(e){ return null; }
}
function isEnabled(){ return !!keys(); }
const SUBJECT = () => process.env.VAPID_SUBJECT || 'https://ops.hotelnas.com.sa';

// RFC 8292: ES256 JWT for the push service's origin.
function vapidAuth(endpoint, k){
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT() }));
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key: k.key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${k.pub}`;
}

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
// RFC 8291 (aes128gcm, single record). Returns the request body.
function encrypt(payload, p256dhB64, authB64, { salt, ecdh } = {}){
  const uaPublic = unb64u(p256dhB64), authSecret = unb64u(authB64);
  const as = ecdh || crypto.createECDH('prime256v1');
  if(!ecdh) as.generateKeys();
  const asPublic = as.getPublicKey();
  const shared = as.computeSecret(uaPublic);
  const prkKey = hmac(authSecret, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  salt = salt || crypto.randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, ct]);
}

let fetchImpl = (...a) => fetch(...a);
async function sendOne(sub, data, k){
  const body = encrypt(JSON.stringify(data), sub.p256dh, sub.auth);
  try{
    const r = await fetchImpl(sub.endpoint, { method: 'POST', headers: {
      'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '3600', Urgency: 'high', Authorization: vapidAuth(sub.endpoint, k) }, body });
    if(r.status === 404 || r.status === 410){ db.prepare('DELETE FROM push_subscriptions WHERE id=?').run(sub.id); return 'gone'; }
    if(r.status >= 200 && r.status < 300){ db.prepare('UPDATE push_subscriptions SET last_ok_at=?, fail_count=0 WHERE id=?').run(Date.now(), sub.id); return 'ok'; }
    db.prepare('UPDATE push_subscriptions SET fail_count=fail_count+1 WHERE id=?').run(sub.id); return 'fail ' + r.status;
  }catch(e){ db.prepare('UPDATE push_subscriptions SET fail_count=fail_count+1 WHERE id=?').run(sub.id); return 'error'; }
}
async function sendToUser(userId, data){
  const k = keys(); if(!k) return [];
  const subs = db.prepare('SELECT * FROM push_subscriptions WHERE user_id=?').all(userId);
  return Promise.all(subs.map(s => sendOne(s, data, k)));
}

/* ---------- who is on shift right now (roster), fallback: everyone ---------- */
const RIYADH = 3 * 3600000;
function onShiftNow(userId, now = Date.now()){
  try{
    if(!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='roster_assignments'`).get()) return true;
    const enabled = db.prepare(`SELECT value FROM roster_settings WHERE key='enabled'`).get();
    if(!enabled || enabled.value !== '1') return true;
  }catch(e){ return true; }
  const local = new Date(now + RIYADH), today = local.toISOString().slice(0, 10);
  const yest = new Date(now + RIYADH - 86400000).toISOString().slice(0, 10);
  const mins = local.getUTCHours() * 60 + local.getUTCMinutes();
  const toMin = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const cell = d => db.prepare('SELECT kind, start, end FROM roster_assignments WHERE user_id=? AND work_date=?').get(userId, d);
  const c = cell(today), y = cell(yest);
  if(!c && !y) return true; // no roster rows for this person: don't silence them
  if(c && c.kind === 'SHIFT'){ const s = toMin(c.start), e = toMin(c.end);
    if(e > s ? (mins >= s - 15 && mins < e) : (mins >= s - 15)) return true; }
  if(y && y.kind === 'SHIFT'){ const s = toMin(y.start), e = toMin(y.end); if(e <= s && mins < e) return true; }
  return false;
}

/* ---------- task watcher + Uber-style repeating alerts (2026-11) ----------
   Every new task for someone becomes an "alert" (task_alerts). An open alert
   rings on the lock screen (push) right away and again every ALERT_REPEAT_MS
   (default 1 minute), at most ALERT_MAX_SENDS times (default 5), until:
     - department task: someone accepts it (the others get a quiet "taken"),
     - assigned task: the person taps "Got it" / Accept, or it is done,
     - they tap "Not now", or ALERT_EXPIRE_MS (default 30 min) passes.
   Inside the open app the same alert shows full screen and keeps ringing. */
db.exec(`
CREATE TABLE IF NOT EXISTS task_alerts (
  task_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  sends INTEGER NOT NULL DEFAULT 0,
  last_sent_at INTEGER,
  closed_at INTEGER,
  closed_reason TEXT,
  PRIMARY KEY (task_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_task_alerts_open ON task_alerts(closed_at);
`);
const envMs = (k, d) => { const n = Number(process.env[k]); return Number.isFinite(n) && n >= 500 ? n : d; };
const REPEAT_MS = () => envMs('ALERT_REPEAT_MS', 60000);
const EXPIRE_MS = () => envMs('ALERT_EXPIRE_MS', 30 * 60000);
const MAX_SENDS = () => { const n = Number(process.env.ALERT_MAX_SENDS); return Number.isInteger(n) && n >= 1 && n <= 20 ? n : 5; };

let lastId = 0, lastAt = 0, timer = null;
const known = new Map(); // task id -> assigned_id, for open tasks (detects reassignment)
const taskById = id => db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
const assigneeRow = (taskId, userId) => db.prepare('SELECT * FROM task_assignees WHERE task_id=? AND user_id=?').get(taskId, userId);
const userName = id => { const u = id && db.prepare('SELECT name FROM users WHERE id=?').get(id); return u ? u.name : 'a colleague'; };
const taskMsg = (t, a, n) => ({
  title: (a.kind === 'POOL' ? 'New task · Room ' : 'New task for you · Room ') + t.room,
  body: `${t.type} · ${t.dept}${t.priority === 'Urgent' ? ' · URGENT' : ''}${n > 1 ? ` · reminder ${n}/${MAX_SENDS()}` : ''}`,
  tag: 'task-' + t.id, url: '/?alert=' + t.id, taskId: t.id, kind: a.kind, multi: !!assigneeRow(t.id, a.user_id) });

// Is this alert still something the person should act on?
function relevance(a, t, now = Date.now()){
  if(!t) return { ok: false, reason: 'gone' };
  if(now - a.created_at > EXPIRE_MS()) return { ok: false, reason: 'expired' };
  if(a.kind === 'POOL'){
    const multi = db.prepare('SELECT COUNT(*) n FROM task_assignees WHERE task_id=?').get(t.id).n;
    if(t.status === 'NEW' && !t.assigned_id && !multi) return { ok: true };
    return { ok: false, reason: t.assigned_id === a.user_id ? 'mine' : 'taken' };
  }
  const m = assigneeRow(t.id, a.user_id);
  if(m) return m.status === 'ASSIGNED' ? { ok: true } : { ok: false, reason: 'accepted' };
  if(t.assigned_id === a.user_id && t.status !== 'COMPLETED') return { ok: true };
  return { ok: false, reason: 'changed' };
}
function openAlert(taskId, userId, kind, now){
  const ex = db.prepare('SELECT * FROM task_alerts WHERE task_id=? AND user_id=?').get(taskId, userId);
  if(!ex) db.prepare('INSERT INTO task_alerts (task_id, user_id, kind, created_at) VALUES (?,?,?,?)').run(taskId, userId, kind, now);
  else if(kind === 'ASSIGNED' && (ex.kind === 'POOL' || ex.closed_at))
    db.prepare('UPDATE task_alerts SET kind=?, created_at=?, sends=0, last_sent_at=NULL, closed_at=NULL, closed_reason=NULL WHERE task_id=? AND user_id=?').run(kind, now, taskId, userId);
}
function closeAlert(a, reason, now){ db.prepare('UPDATE task_alerts SET closed_at=?, closed_reason=? WHERE task_id=? AND user_id=? AND closed_at IS NULL').run(now, reason, a.task_id, a.user_id); }

async function scan(now = Date.now()){
  if(!isEnabled()){ lastAt = now; const m = db.prepare('SELECT MAX(id) m FROM tasks').get(); lastId = (m && m.m) || 0; return []; }
  const sent = [];
  const prevId = lastId, prevAt = lastAt;
  // 1. New tasks.
  for(const t of db.prepare('SELECT * FROM tasks WHERE id > ? ORDER BY id').all(prevId)){
    lastId = Math.max(lastId, t.id); known.set(t.id, t.assigned_id || null);
    const multi = db.prepare('SELECT user_id FROM task_assignees WHERE task_id=?').all(t.id).map(r => r.user_id);
    if(t.assigned_id){ if(t.assigned_id !== t.created_by) openAlert(t.id, t.assigned_id, 'ASSIGNED', now); }
    else if(multi.length) multi.filter(u => u !== t.created_by).forEach(u => openAlert(t.id, u, 'ASSIGNED', now));
    else if(t.status === 'NEW' && t.dept){
      db.prepare(`SELECT id FROM users WHERE status='ACTIVE' AND department=?`).all(t.dept).map(r => r.id)
        .filter(id => id !== t.created_by && onShiftNow(id, now)).forEach(u => openAlert(t.id, u, 'POOL', now));
    }
  }
  // 2. Existing tasks given to someone since the last check (not when they took it themselves).
  for(const t of db.prepare(`SELECT * FROM tasks WHERE id <= ? AND status != 'COMPLETED'`).all(prevId)){
    const was = known.has(t.id) ? known.get(t.id) : (t.assigned_id || null);
    if(t.assigned_id && t.assigned_id !== was && t.accepted_by !== t.assigned_id) openAlert(t.id, t.assigned_id, 'ASSIGNED', now);
    known.set(t.id, t.assigned_id || null);
  }
  for(const r of db.prepare('SELECT task_id, user_id FROM task_assignees WHERE task_id <= ? AND assigned_at > ? AND assigned_at <= ?').all(prevId, prevAt, now))
    openAlert(r.task_id, r.user_id, 'ASSIGNED', now);
  // 3. Ring, repeat, or close every open alert.
  for(const a of db.prepare('SELECT * FROM task_alerts WHERE closed_at IS NULL ORDER BY created_at').all()){
    const t = taskById(a.task_id), rel = relevance(a, t, now);
    if(!rel.ok){
      closeAlert(a, rel.reason, now);
      if(rel.reason === 'taken' && a.sends > 0)
        await sendToUser(a.user_id, { title: 'Taken · Room ' + t.room, body: `${t.type} · accepted by ${userName(t.assigned_id)}`, tag: 'task-' + t.id, url: '/', silent: true });
      continue;
    }
    if(a.sends < MAX_SENDS() && now - (a.last_sent_at || 0) >= REPEAT_MS()){
      const n = a.sends + 1;
      db.prepare('UPDATE task_alerts SET sends=?, last_sent_at=? WHERE task_id=? AND user_id=?').run(n, now, a.task_id, a.user_id);
      await sendToUser(a.user_id, taskMsg(t, a, n)); sent.push([a.user_id, a.task_id, n]);
    }
  }
  lastAt = now;
  return sent;
}
function myAlerts(userId, now = Date.now()){
  return db.prepare('SELECT * FROM task_alerts WHERE user_id=? AND closed_at IS NULL ORDER BY created_at').all(userId).map(a => {
    const t = taskById(a.task_id); if(!relevance(a, t, now).ok) return null;
    return { taskId: t.id, kind: a.kind, multi: !!assigneeRow(t.id, userId), room: t.room, type: t.type, dept: t.dept, priority: t.priority,
      description: t.description || '', createdAt: t.created_at, createdBy: userName(t.created_by), sends: a.sends };
  }).filter(Boolean);
}
function start(intervalMs = 4000){
  const m = db.prepare('SELECT MAX(id) m FROM tasks').get(); lastId = (m && m.m) || 0; lastAt = Date.now();
  known.clear(); db.prepare(`SELECT id, assigned_id FROM tasks WHERE status != 'COMPLETED'`).all().forEach(t => known.set(t.id, t.assigned_id || null));
  if(timer) clearInterval(timer);
  let busy = false;
  timer = setInterval(async () => { if(busy) return; busy = true; try{ await scan(); }catch(e){} busy = false; }, intervalMs);
  if(timer.unref) timer.unref();
}

function register({ route, authenticate, sendJSON, readBody }){
  const me = (req, res) => { const a = authenticate(req); if(!a){ sendJSON(res, 401, { error: 'Not authenticated.' }); return null; } return a.user; };
  route('GET', /^\/api\/push\/key$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    const k = keys();
    sendJSON(res, 200, { enabled: !!k, publicKey: k ? k.pub : null, devices: db.prepare('SELECT COUNT(*) n FROM push_subscriptions WHERE user_id=?').get(u.id).n });
  });
  route('POST', /^\/api\/push\/subscribe$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    if(!isEnabled()) return sendJSON(res, 409, { error: 'Lock-screen alerts are not set up on the server yet.' });
    const b = await readBody(req); const s = b && b.subscription;
    const ep = s && String(s.endpoint || ''), p = s && s.keys && String(s.keys.p256dh || ''), a = s && s.keys && String(s.keys.auth || '');
    let okUrl = false; try{ const U = new URL(ep); okUrl = U.protocol === 'https:' || (process.env.PUSH_ALLOW_LOCAL_TEST === '1' && U.protocol === 'http:' && U.hostname === '127.0.0.1'); }catch(e){} // the local exception exists for the test suite only
    if(!okUrl || ep.length > 1000 || !/^[A-Za-z0-9_-]{80,100}$/.test(p) || !/^[A-Za-z0-9_-]{16,32}$/.test(a)) return sendJSON(res, 400, { error: 'Invalid subscription.' });
    db.prepare(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, created_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, p256dh=excluded.p256dh, auth=excluded.auth, user_agent=excluded.user_agent, fail_count=0`)
      .run(u.id, ep, p, a, String(req.headers['user-agent'] || '').slice(0, 200), Date.now());
    sendJSON(res, 200, { ok: true, devices: db.prepare('SELECT COUNT(*) n FROM push_subscriptions WHERE user_id=?').get(u.id).n });
  });
  route('POST', /^\/api\/push\/unsubscribe$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    const b = await readBody(req);
    db.prepare('DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?').run(u.id, String(b && b.endpoint || ''));
    sendJSON(res, 200, { ok: true });
  });
  // Uber-style alerts: what is ringing for me right now, and closing one.
  route('GET', /^\/api\/alerts\/mine$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    const on = isEnabled();
    sendJSON(res, 200, { enabled: on, repeatMs: REPEAT_MS(), maxSends: MAX_SENDS(), alerts: on ? myAlerts(u.id) : [] });
  });
  route('POST', /^\/api\/alerts\/(\d+)\/ack$/, async (req, res, p) => {
    const u = me(req, res); if(!u) return;
    const b = await readBody(req);
    const action = ['accept', 'ok', 'dismiss'].includes(b && b.action) ? b.action : 'ok';
    const r = db.prepare('UPDATE task_alerts SET closed_at=?, closed_reason=? WHERE task_id=? AND user_id=? AND closed_at IS NULL').run(Date.now(), action, Number(p[0]), u.id);
    sendJSON(res, 200, { ok: true, closed: r.changes });
  });
  route('POST', /^\/api\/push\/test$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    if(!isEnabled()) return sendJSON(res, 409, { error: 'Lock-screen alerts are not set up on the server yet.' });
    const r = await sendToUser(u.id, { title: '🔔 NAS Hotel Ops', body: 'Lock-screen alerts are working on this phone.', tag: 'test', url: '/' });
    sendJSON(res, 200, { sent: r.filter(x => x === 'ok').length, results: r });
  });
}

module.exports = { register, start, scan, myAlerts, isEnabled, sendToUser, encrypt, vapidAuth, keys, onShiftNow, _setFetch: f => { fetchImpl = f; }, b64u, unb64u };
