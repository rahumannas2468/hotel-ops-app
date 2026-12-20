'use strict';
/* =========================================================
   In-room TV requests (2026-12, prototype)

   The NAS Hotel Samsung TV app (Tizen web app, NASHotelTV) lets a guest send
   the same service requests as the room's Guest QR page — housekeeping,
   maintenance, laundry pickup, reception — with the TV remote.

   How a TV is linked to a room:
   - The TV app calls POST /api/tv/hello with its Samsung DUID.
   - An unknown DUID is listed as "waiting" for Owner / Admin (Guest QR Codes
     screen -> Room TVs). Admin picks the room once. No typing on the TV.
   - The TV never receives the room's QR token: every TV call is turned into
     the room's Guest QR call here, on the server, with all the Guest QR
     rules (rate limits, duplicate protection, task queues, statuses).

   Trust model (same level as the room's QR sticker): the DUID proves only
   that the call names a registered TV. Extra, optional guard: GUEST_TV_IPS
   (comma-separated public addresses of the hotel) — when set, TV calls from
   any other address are refused.

   Scope:
   - free service requests (housekeeping, maintenance, reception);
   - Coffee Shop orders (v2.3, 2026-12) — only when the Coffee Shop menu is
     PUBLISHED in OPS, with the published names and prices; payment only
     "pay on delivery" or "charge to room" (no online payment on the TV);
     staff call the room to confirm, exactly like a Guest QR order;
   - no Laundry (orders or pickup), no complaints, no free-text-required items.

   Safety: additive table guest_tv only. Every public route answers 404 unless
   the server runs with GUEST_TV_ENABLED=1 AND GUEST_QR_ENABLED=1.
========================================================= */
const crypto = require('crypto');
const { db } = require('./db');
const GUESTQR = require('./guestqr');
const AUDIT = require('./audit');

db.exec(`
CREATE TABLE IF NOT EXISTS guest_tv (
  duid TEXT PRIMARY KEY,
  room INTEGER,
  label TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  app_version TEXT,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER,
  assigned_at INTEGER,
  assigned_by TEXT
);
`);

const enabled = () => process.env.GUEST_TV_ENABLED === '1' && GUESTQR.enabled();
const now = () => GUESTQR.clock.now();
const DUID_RE = /^[A-Za-z0-9_-]{8,40}$/;
const MAX_WAITING = 50;                       // unassigned TVs kept for the admin list
const fail = (code, error) => ({ error, code });

// Requests a TV may send: free items with an optional note (Laundry is not offered on the TV).
const TV_EXCLUDE = new Set(['hk_laundry']);
function tvCatalog(){
  return GUESTQR.catalog().filter(c => !c.shop && !c.complaint && (c.field === 'note' || c.field == null) && !TV_EXCLUDE.has(c.key))
    .map(c => ({ key: c.key, dept: c.dept, en: c.en, ar: c.ar, descEn: c.descEn, descAr: c.descAr }));
}
// Coffee Shop menu for the TV: only the PUBLISHED OPS menu (never demo or fallback items).
const TV_PAY = ['ON_DELIVERY', 'ROOM'];
function tvCoffee(token){
  if(!GUESTQR.menuPublished('coffee')) return { available: false };
  const items = GUESTQR.catalog(token).filter(c => c.shop === 'coffee' && c.available)
    .map(c => ({ key: c.key, cat: c.cat, en: c.en, ar: c.ar, price: c.price }));
  if(!items.length) return { available: false };
  const used = new Set(items.map(i => i.cat));
  const cats = GUESTQR.MENU_CATS.filter(c => used.has(c[0])).map(c => ({ key: c[0], en: c[1], ar: c[2] }));
  return { available: true, cats, items, pay: TV_PAY.slice() };
}

function ipAllowed(ip){
  const list = String(process.env.GUEST_TV_IPS || '').split(',').map(s => s.trim()).filter(Boolean);
  return !list.length || list.includes(String(ip || ''));
}

function tvRow(duid){ return db.prepare('SELECT * FROM guest_tv WHERE duid=?').get(duid); }
function tokenFor(room){ const q = db.prepare('SELECT token FROM guest_qr WHERE room=?').get(room); return q ? q.token : null; }

// Finds the TV and its room. Unknown TVs are remembered (limited) so Admin can assign them.
function lookup(body, ip, touch){
  const duid = String(body && body.duid || '');
  if(!DUID_RE.test(duid)) return fail(400, 'Invalid TV.');
  if(!ipAllowed(ip)) return fail(403, 'This TV is not on the hotel network.');
  let tv = tvRow(duid);
  const version = String(body.version || '').slice(0, 20) || null;
  if(!tv){
    if(!touch) return fail(404, 'This TV is not set up yet. Please contact Reception.');
    const waiting = db.prepare('SELECT COUNT(*) n FROM guest_tv WHERE room IS NULL').get().n;
    if(waiting >= MAX_WAITING) return fail(429, 'Please contact Reception.');
    db.prepare('INSERT INTO guest_tv (duid, enabled, app_version, first_seen, last_seen) VALUES (?,1,?,?,?)').run(duid, version, now(), now());
    tv = tvRow(duid);
  } else if(touch){
    db.prepare('UPDATE guest_tv SET last_seen=?, app_version=COALESCE(?, app_version) WHERE duid=?').run(now(), version, duid);
  }
  if(!tv.room) return Object.assign(fail(409, 'This TV is not set up yet. Please contact Reception.'), { registered: false, duid });
  if(!tv.enabled) return fail(410, 'Requests from this TV are switched off. Please contact Reception.');
  const token = tokenFor(tv.room);
  if(!token) return fail(410, 'This room is not active. Please contact Reception.');
  return { tv, token };
}

function hello(body, ip){
  const r = lookup(body, ip, true); if(r.error) return r;
  const chk = GUESTQR.resolve(r.token); if(chk.error) return chk;
  return { registered: true, room: r.tv.room, catalog: tvCatalog(), coffee: tvCoffee(r.token) };
}

async function request(body, ip){
  const r = lookup(body, ip, false); if(r.error) return r;
  const kind = String(body.kind || '');
  let order;
  if(kind === 'coffee_order'){
    if(!tvCoffee(r.token).available) return fail(409, 'Coffee Shop orders are not available on the TV right now. Please call Reception.');
    if(!TV_PAY.includes(body.payMethod)) return fail(400, 'Choose "Pay on delivery" or "Charge to my room".');
    order = { kind, clientKey: body.clientKey, items: body.items, payMethod: body.payMethod };
  } else {
    if(!tvCatalog().some(c => c.key === kind)) return fail(400, 'This request cannot be sent from the TV. Please call Reception.');
    order = { kind, clientKey: body.clientKey, note: body.note };
  }
  const out = await GUESTQR.createOrder(r.token, order, ip, null);
  if(!out.error && !out.replay) AUDIT.logAudit('guest-tv', 'guest_tv.request', 'room', String(r.tv.room), kind);
  return out;
}

function trackReqs(body, ip){
  const r = lookup(body, ip, false); if(r.error) return r;
  return GUESTQR.track(r.token, body.requests);
}

/* ---------------------------------------------------------------- admin */
function adminList(){
  return db.prepare('SELECT * FROM guest_tv ORDER BY room IS NULL DESC, room, first_seen').all()
    .map(t => ({ duid: t.duid, room: t.room, label: t.label, enabled: !!t.enabled, appVersion: t.app_version, firstSeen: t.first_seen, lastSeen: t.last_seen }));
}
function adminAssign(actor, b){
  const duid = String(b && b.duid || ''), room = Number(b && b.room);
  if(!DUID_RE.test(duid)) return fail(400, 'Invalid TV ID.');
  if(!Number.isInteger(room) || !db.prepare('SELECT 1 FROM rooms WHERE number=?').get(room)) return fail(400, 'Choose a valid room.');
  const label = String(b.label || '').trim().slice(0, 40) || null;
  if(tvRow(duid)) db.prepare('UPDATE guest_tv SET room=?, label=?, enabled=1, assigned_at=?, assigned_by=? WHERE duid=?').run(room, label, now(), actor, duid);
  else db.prepare('INSERT INTO guest_tv (duid, room, label, enabled, first_seen, assigned_at, assigned_by) VALUES (?,?,?,1,?,?,?)').run(duid, room, label, now(), now(), actor);
  AUDIT.logAudit(actor, 'guest_tv.assign', 'room', String(room), duid);
  return { ok: true };
}
function adminAction(actor, duid, action){
  if(!tvRow(duid)) return fail(404, 'TV not found.');
  if(action === 'remove') db.prepare('DELETE FROM guest_tv WHERE duid=?').run(duid);
  else db.prepare('UPDATE guest_tv SET enabled=? WHERE duid=?').run(action === 'enable' ? 1 : 0, duid);
  AUDIT.logAudit(actor, 'guest_tv.' + action, 'tv', duid, null);
  return { ok: true };
}

/* ---------------------------------------------------------------- routes
   The TV app is a packaged Tizen app: its pages have no web origin ("null"),
   so TV answers carry Access-Control-Allow-Origin: * (no cookies, no staff
   data — only this room's own requests). */
const TV_PATH = /^\/api\/tv\/(hello|requests|track)$/;
function tvHeaders(){
  return { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Max-Age': '600' };
}
function sendTv(res, status, obj){
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }, tvHeaders()));
  res.end(body);
}
// Called by server.js before its generic OPTIONS answer.
function preflight(req, res, pathname){
  if(req.method !== 'OPTIONS' || !TV_PATH.test(pathname)) return false;
  res.writeHead(204, tvHeaders()); res.end(); return true;
}

function register({ route, authenticate, sendJSON, readBody, clientIp }){
  const ipOf = (req) => GUESTQR.guestIpFrom(req, clientIp);
  const reply = (res, r, ok = 200) => sendTv(res, r.error ? (r.code || 400) : ok, r);
  route('POST', /^\/api\/tv\/hello$/, async (req, res) => {
    if(!enabled()) return sendTv(res, 404, { error: 'Not found.' });
    reply(res, hello(await readBody(req), ipOf(req)));
  });
  route('POST', /^\/api\/tv\/requests$/, async (req, res) => {
    if(!enabled()) return sendTv(res, 404, { error: 'Not found.' });
    const r = await request(await readBody(req), ipOf(req));
    reply(res, r, r.replay ? 200 : 201);
  });
  route('POST', /^\/api\/tv\/track$/, async (req, res) => {
    if(!enabled()) return sendTv(res, 404, { error: 'Not found.' });
    reply(res, trackReqs(await readBody(req), ipOf(req)));
  });

  const admin = (req, res) => {
    const a = authenticate(req);
    if(!a){ sendJSON(res, 401, { error: 'Not authenticated.' }); return null; }
    if(a.user.role !== 'Owner / Admin'){ sendJSON(res, 403, { error: 'Admin access required.' }); return null; }
    return a.user;
  };
  const send = (res, r) => sendJSON(res, r.error ? (r.code || 400) : 200, r);
  route('GET', /^\/api\/admin\/guest-tv$/, async (req, res) => {
    const u = admin(req, res); if(!u) return;
    sendJSON(res, 200, { enabled: enabled(), tvs: adminList(), rooms: db.prepare('SELECT number FROM rooms WHERE enabled=1 ORDER BY number').all().map(r => r.number) });
  });
  route('POST', /^\/api\/admin\/guest-tv$/, async (req, res) => {
    const u = admin(req, res); if(!u) return;
    send(res, adminAssign(u.id, await readBody(req)));
  });
  route('POST', /^\/api\/admin\/guest-tv\/([A-Za-z0-9_-]{8,40})\/(enable|disable|remove)$/, async (req, res, p) => {
    const u = admin(req, res); if(!u) return;
    send(res, adminAction(u.id, p[0], p[1]));
  });
}

module.exports = { register, preflight, enabled, tvCatalog, tvCoffee, hello, request, trackReqs, adminList, adminAssign, adminAction };
