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

/* ---------- task watcher ---------- */
let lastId = 0, lastAt = 0, timer = null;
const taskMsg = (t, assigned) => ({ title: (assigned ? 'New task for you · Room ' : 'New task · Room ') + t.room,
  body: `${t.type} · ${t.dept}${t.priority === 'Urgent' ? ' · URGENT' : ''}`, tag: 'task-' + t.id, url: '/' });
async function scan(now = Date.now()){
  if(!isEnabled()) { lastAt = now; const m = db.prepare('SELECT MAX(id) m FROM tasks').get(); lastId = (m && m.m) || 0; return []; }
  const sent = [];
  const prevId = lastId, prevAt = lastAt;
  const fresh = db.prepare('SELECT * FROM tasks WHERE id > ? ORDER BY id').all(prevId);
  for(const t of fresh){
    lastId = Math.max(lastId, t.id);
    const multi = db.prepare('SELECT user_id FROM task_assignees WHERE task_id=?').all(t.id).map(r => r.user_id);
    let to = [], assigned = true;
    if(t.assigned_id) to = [t.assigned_id];
    else if(multi.length) to = multi;
    else if(t.status === 'NEW' && t.dept){
      assigned = false;
      to = db.prepare(`SELECT id FROM users WHERE status='ACTIVE' AND department=?`).all(t.dept).map(r => r.id)
        .filter(id => id !== t.created_by && onShiftNow(id, now));
    }
    for(const u of new Set(to)) if(u !== t.created_by || assigned){ await sendToUser(u, taskMsg(t, assigned)); sent.push([u, t.id]); }
  }
  // Existing tasks that were assigned since the last check.
  const reassigned = db.prepare('SELECT * FROM tasks WHERE id <= ? AND assigned_id IS NOT NULL AND assigned_at > ? AND assigned_at <= ?').all(prevId, prevAt, now);
  for(const t of reassigned){ await sendToUser(t.assigned_id, taskMsg(t, true)); sent.push([t.assigned_id, t.id]); }
  const multiNew = db.prepare('SELECT a.user_id, t.* FROM task_assignees a JOIN tasks t ON t.id=a.task_id WHERE a.task_id <= ? AND a.assigned_at > ? AND a.assigned_at <= ?').all(prevId, prevAt, now);
  for(const r of multiNew){ await sendToUser(r.user_id, taskMsg(r, true)); sent.push([r.user_id, r.id]); }
  lastAt = now;
  return sent;
}
function start(intervalMs = 4000){
  const m = db.prepare('SELECT MAX(id) m FROM tasks').get(); lastId = (m && m.m) || 0; lastAt = Date.now();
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
  route('POST', /^\/api\/push\/test$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    if(!isEnabled()) return sendJSON(res, 409, { error: 'Lock-screen alerts are not set up on the server yet.' });
    const r = await sendToUser(u.id, { title: '🔔 NAS Hotel Ops', body: 'Lock-screen alerts are working on this phone.', tag: 'test', url: '/' });
    sendJSON(res, 200, { sent: r.filter(x => x === 'ok').length, results: r });
  });
}

module.exports = { register, start, scan, isEnabled, sendToUser, encrypt, vapidAuth, keys, onShiftNow, _setFetch: f => { fetchImpl = f; }, b64u, unb64u };
