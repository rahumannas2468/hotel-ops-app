'use strict';
/* =========================================================
   Guest QR Services (2026-10, prototype)

   A guest scans the QR sticker in the room -> https://<host>/g/<token>
   -> the guest page (public/guest/) shows that room, no login, no app.
   Every request becomes a normal Hotel Ops task (tasks table, NEW,
   unassigned) in the department's existing queue — the same task system
   WhatsApp Guest Services uses — and the guest can follow its status.

   Trust model: a scan proves only that someone saw the sticker, never that
   they are the guest of that room. Therefore:
   - The page shows NO guest name, booking, folio or earlier requests.
   - "My requests" lists only requests made from this browser, each read
     with its own random tracking key (only its hash is stored).
   - Anything that costs money (Coffee Shop) is created as "awaiting staff
     confirmation": staff call the room before preparing or charging.
   - Per-token and per-IP rate limits, duplicate and replay protection,
     server-side validation of every field, small image-only uploads.
   - Tokens are random, per room, can be disabled and regenerated (the old
     sticker stops working immediately).

   Safety: purely additive tables. All public routes answer 404 unless the
   server runs with GUEST_QR_ENABLED=1, so deploying this file changes
   nothing until that is switched on deliberately.
========================================================= */
const crypto = require('crypto');
const { db } = require('./db');
const CONFIG = require('./config');
const NOTIFY = require('./notify');
const AUDIT = require('./audit');

db.exec(`
CREATE TABLE IF NOT EXISTS guest_qr (
  room INTEGER PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  version INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  scans INTEGER NOT NULL DEFAULT 0,
  last_scan_at INTEGER,
  created_at INTEGER NOT NULL,
  rotated_at INTEGER,
  rotated_by TEXT
);
CREATE TABLE IF NOT EXISTS guest_qr_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT UNIQUE,
  room INTEGER NOT NULL,
  qr_version INTEGER NOT NULL,
  dept TEXT NOT NULL,
  kind TEXT NOT NULL,
  title_en TEXT NOT NULL,
  title_ar TEXT NOT NULL,
  items TEXT,
  amount REAL,
  note TEXT,
  has_photo INTEGER NOT NULL DEFAULT 0,
  needs_confirm INTEGER NOT NULL DEFAULT 0,
  track_hash TEXT NOT NULL,
  client_key TEXT,
  ip_hash TEXT,
  task_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gqr_req_room ON guest_qr_requests(room, kind, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_gqr_req_client ON guest_qr_requests(room, client_key);
CREATE TABLE IF NOT EXISTS guest_qr_photos (
  request_id INTEGER PRIMARY KEY,
  mime TEXT NOT NULL,
  data_uri TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS guest_qr_scans (
  room INTEGER NOT NULL,
  day TEXT NOT NULL,
  scans INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (room, day)
);
`);

const ACTOR = 'guest-qr';
const clock = { offsetMs: 0, now(){ return Date.now() + this.offsetMs; } };
const enabled = () => process.env.GUEST_QR_ENABLED === '1';
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const genToken = () => crypto.randomBytes(18).toString('base64url');           // 24 chars, 144 bits
const dayRiyadh = (t) => new Date(t + 3 * 3600000).toISOString().slice(0, 10);
const fail = (code, error, extra) => Object.assign({ error, code }, extra || {});

/* ---------------------------------------------------------------- catalog
   Housekeeping, Maintenance and Coffee Shop items come from the SAME
   catalog WhatsApp Guest Services uses (wa_catalog), so both channels stay
   identical. Reception and Complaint items are QR-specific. */
const EXTRA = [
  // key, dept, en, ar, desc_en, desc_ar, task_type, priority, field
  ['rc_general', 'Reception', 'General assistance', 'مساعدة عامة', 'Ask Reception anything', 'اسأل الاستقبال عن أي شيء', 'Other', 'Normal', 'note'],
  ['rc_luggage', 'Reception', 'Luggage help', 'المساعدة بالأمتعة', 'Porter to your room', 'حمل الأمتعة من غرفتك', 'Other', 'Normal', null],
  ['rc_wakeup', 'Reception', 'Wake-up call', 'مكالمة إيقاظ', 'Choose a time', 'اختر الوقت', 'Other', 'Normal', 'time'],
  ['rc_late', 'Reception', 'Late check-out request', 'طلب مغادرة متأخرة', 'Subject to availability', 'حسب التوفر', 'Other', 'Normal', null],
  ['rc_call', 'Reception', 'Please call my room', 'يرجى الاتصال بغرفتي', 'Reception will phone you', 'سيتصل بك الاستقبال', 'Other', 'Normal', null],
  ['cp_complaint', 'Reception', 'Complaint', 'شكوى', 'Tell us what went wrong', 'أخبرنا بما حدث', 'Guest Complaint', 'Urgent', 'note-required'],
];
const DEPT_FALLBACK = { Housekeeping: 'Housekeeping', Maintenance: 'Maintenance', 'Coffee Shop': 'Room Service Delivery', Reception: 'Other' };

function waCatalog(){
  try{ return db.prepare('SELECT * FROM wa_catalog WHERE active=1 ORDER BY dept, sort_order').all(); }
  catch(e){ return []; }   // WhatsApp module not loaded (e.g. isolated test)
}
function catalog(){
  const items = waCatalog().map(r => ({
    key: r.key, dept: r.dept, en: r.title_en, ar: r.title_ar, descEn: r.desc_en, descAr: r.desc_ar,
    taskType: r.task_type, priority: r.priority, price: r.price, field: r.needs_note ? 'note-required' : 'note'
  }));
  for(const e of EXTRA) items.push({ key: e[0], dept: e[1], en: e[2], ar: e[3], descEn: e[4], descAr: e[5], taskType: e[6], priority: e[7], price: null, field: e[8] });
  return items;
}
function hotelInfo(){
  try{
    return db.prepare('SELECT key, title_en, title_ar, body_en, body_ar FROM wa_hotel_info WHERE active=1 ORDER BY sort_order').all()
      .map(r => ({ key: r.key, en: r.title_en, ar: r.title_ar, bodyEn: r.body_en, bodyAr: r.body_ar }));
  }catch(e){ return []; }
}

/* ---------------------------------------------------------------- tokens */
function ensureTokens(){
  const rooms = db.prepare('SELECT number FROM rooms ORDER BY number').all();
  const ins = db.prepare('INSERT OR IGNORE INTO guest_qr (room, token, created_at) VALUES (?,?,?)');
  for(const r of rooms) ins.run(r.number, genToken(), clock.now());
}
ensureTokens();

function resolve(token){
  if(typeof token !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(token)) return fail(404, 'This QR code is not recognised. Please contact Reception.');
  const q = db.prepare('SELECT * FROM guest_qr WHERE token=?').get(token);
  if(!q) return fail(404, 'This QR code is not recognised. Please contact Reception.');
  if(!q.enabled) return fail(410, 'This QR code is currently switched off. Please contact Reception.');
  const room = db.prepare('SELECT enabled FROM rooms WHERE number=?').get(q.room);
  if(!room || !room.enabled) return fail(410, 'This room is not currently active. Please contact Reception.');
  return { qr: q };
}

/* ---------------------------------------------------------------- limits */
const hits = new Map();   // key -> [timestamps]
function over(key, max, windowMs){
  const now = clock.now();
  const arr = (hits.get(key) || []).filter(t => now - t < windowMs);
  hits.set(key, arr);
  return arr.length >= max;
}
function record(key){ const arr = hits.get(key) || []; arr.push(clock.now()); hits.set(key, arr); }
function limited(key, max, windowMs){ if(over(key, max, windowMs)) return true; record(key); return false; }
const LIMITS = { perRoom: [6, 10 * 60000], perIp: [20, 10 * 60000], scansPerIp: [60, 10 * 60000], dupWindowMs: 15 * 60000 };

/* ---------------------------------------------------------------- status */
function statusOf(r, task){
  if(!task) return { code: 'SENT' };
  if(task.status === 'COMPLETED') return { code: 'COMPLETED', at: task.completed_at };
  if(task.status === 'CANCELLED') return { code: 'CANCELLED' };
  if(task.status === 'IN_PROGRESS' || task.status === 'ACCEPTED') return { code: 'IN_PROGRESS', at: task.accepted_at || task.started_at };
  return { code: r.needs_confirm ? 'AWAITING_CONFIRMATION' : 'SENT' };
}
function publicReq(r){
  const task = r.task_id ? db.prepare('SELECT status, accepted_at, started_at, completed_at FROM tasks WHERE id=?').get(r.task_id) : null;
  const s = statusOf(r, task);
  return {
    ref: r.ref, room: r.room, dept: r.dept, kind: r.kind, titleEn: r.title_en, titleAr: r.title_ar,
    items: r.items ? JSON.parse(r.items) : null, amount: r.amount, note: r.note, hasPhoto: !!r.has_photo,
    needsConfirm: !!r.needs_confirm, status: s.code, createdAt: r.created_at,
    acceptedAt: task ? (task.accepted_at || task.started_at || null) : null, completedAt: task ? task.completed_at : null
  };
}

/* ---------------------------------------------------------------- create */
function cleanText(s, max){ return String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max); }
const PHOTO_MIME = ['image/jpeg', 'image/png', 'image/webp'];
const PHOTO_MAX = Math.round(2.5 * 1024 * 1024 * 4 / 3);   // ~2.5 MB file as a data URI

function createRequest(token, body, ip){
  const r0 = resolve(token); if(r0.error) return r0;
  const qr = r0.qr, room = qr.room, now = clock.now();
  const ipHash = sha('ip:' + ip).slice(0, 24);
  // Only requests that are actually created count towards the limits.
  if(over('room:' + room, ...LIMITS.perRoom) || over('ip:' + ipHash, ...LIMITS.perIp))
    return fail(429, 'Too many requests from this room. Please wait a few minutes or call Reception.');
  // Cheap guard against scripted floods of invalid calls from one address.
  if(limited('bad:' + ipHash, 200, 10 * 60000)) return fail(429, 'Please wait a few minutes.');

  const clientKey = cleanText(body.clientKey, 64);
  if(!/^[A-Za-z0-9_-]{8,64}$/.test(clientKey)) return fail(400, 'Invalid request.');
  // Replay / double-tap: the same clientKey returns the original request.
  const again = db.prepare('SELECT * FROM guest_qr_requests WHERE room=? AND client_key=?').get(room, clientKey);
  if(again) return { request: publicReq(again), duplicate: true, replay: true };

  const cat = catalog();
  let kind, dept, titleEn, titleAr, items = null, amount = null, taskTypeName, priority, needsConfirm = 0;
  const note = cleanText(body.note, 500);

  if(body.kind === 'coffee_order'){
    if(!Array.isArray(body.items) || !body.items.length || body.items.length > 12) return fail(400, 'Choose at least one item.');
    const lines = [];
    for(const it of body.items){
      const c = cat.find(x => x.key === it.key && x.dept === 'Coffee Shop');
      const qty = Number(it.qty);
      if(!c || !Number.isInteger(qty) || qty < 1 || qty > 10) return fail(400, 'Invalid menu item or quantity.');
      lines.push({ key: c.key, en: c.en, ar: c.ar, qty, price: c.price });
    }
    const total = lines.reduce((s, l) => s + (l.price || 0) * l.qty, 0);
    if(lines.reduce((s, l) => s + l.qty, 0) > 20) return fail(400, 'That is a large order — please call the Coffee Shop.');
    kind = 'coffee_order'; dept = 'Coffee Shop'; items = lines; amount = Math.round(total * 100) / 100;
    titleEn = 'Coffee Shop order'; titleAr = 'طلب من المقهى'; taskTypeName = 'Room Service Delivery'; priority = 'Normal'; needsConfirm = 1;
  } else {
    const c = cat.find(x => x.key === body.kind && x.dept !== 'Coffee Shop');
    if(!c) return fail(400, 'Unknown service.');
    if(c.field === 'note-required' && note.length < 3) return fail(400, 'Please describe the request.');
    if(c.field === 'time' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.time || ''))) return fail(400, 'Please choose a wake-up time.');
    kind = c.key; dept = c.dept; titleEn = c.en; titleAr = c.ar; taskTypeName = c.taskType; priority = c.priority;
    if(c.field === 'time') items = { time: body.time };
  }

  // Photo (complaints and maintenance only)
  let photo = null;
  if(body.photo){
    if(!(kind === 'cp_complaint' || dept === 'Maintenance')) return fail(400, 'A photo can only be added to a complaint or maintenance request.');
    const m = /^data:(image\/(?:jpeg|png|webp));base64,[A-Za-z0-9+/=]+$/.exec(String(body.photo));
    if(!m || !PHOTO_MIME.includes(m[1])) return fail(400, 'The photo must be a JPG, PNG or WEBP image.');
    if(body.photo.length > PHOTO_MAX) return fail(413, 'The photo is too large (max 2.5 MB).');
    photo = { mime: m[1], data: body.photo };
  }

  // Duplicate: same room + same service still open in the last 15 minutes.
  if(kind !== 'coffee_order'){
    const d = db.prepare(`SELECT g.* FROM guest_qr_requests g LEFT JOIN tasks t ON t.id=g.task_id
      WHERE g.room=? AND g.kind=? AND g.created_at>? AND (t.status IS NULL OR t.status NOT IN ('COMPLETED','CANCELLED')) ORDER BY g.id DESC LIMIT 1`)
      .get(room, kind, now - LIMITS.dupWindowMs);
    if(d) return fail(409, 'This request was already sent and our team is on it.', { duplicateRef: d.ref });
  }

  const typeRow = CONFIG.findEnabledTaskType(taskTypeName) || CONFIG.findEnabledTaskType(DEPT_FALLBACK[dept]);
  if(!typeRow) return fail(503, 'This service is not available right now. Please call Reception.');

  const trackKey = crypto.randomBytes(18).toString('base64url');
  let id, taskId, ref;
  db.exec('BEGIN');
  try{
    id = Number(db.prepare(`INSERT INTO guest_qr_requests (room,qr_version,dept,kind,title_en,title_ar,items,amount,note,has_photo,needs_confirm,track_hash,client_key,ip_hash,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(room, qr.version, typeRow.category, kind, titleEn, titleAr, items ? JSON.stringify(items) : null, amount, note || null,
      photo ? 1 : 0, needsConfirm, sha(trackKey), clientKey, ipHash, now).lastInsertRowid);
    ref = `NAS-${room}-${String(id).padStart(4, '0')}`;
    const lines = [`[Guest QR ${ref}] ${titleEn}`];
    if(kind === 'coffee_order'){
      items.forEach(l => lines.push(`${l.qty} × ${l.en}${l.price != null ? ' (' + l.price + ' SAR)' : ''}`));
      lines.push(`Total ${amount} SAR — STAFF CONFIRMATION REQUIRED: call Room ${room} to confirm before preparing or charging.`);
    }
    if(items && items.time) lines.push(`Wake-up time: ${items.time}`);
    if(note) lines.push(`Guest note: ${note}`);
    if(photo) lines.push('Guest attached a photo (Guest QR request).');
    lines.push('Source: room QR code — the guest identity is NOT verified.');
    taskId = Number(db.prepare(`INSERT INTO tasks (room,type,dept,priority,description,status,created_by,created_at,guest_request_category)
      VALUES (?,?,?,?,?,'NEW',?,?,?)`).run(room, typeRow.name, typeRow.category, priority === 'Urgent' ? 'Urgent' : 'Normal', lines.join('\n').slice(0, 2000), ACTOR, now, 'Guest QR').lastInsertRowid);
    db.prepare('UPDATE guest_qr_requests SET ref=?, task_id=? WHERE id=?').run(ref, taskId, id);
    if(photo) db.prepare('INSERT INTO guest_qr_photos (request_id,mime,data_uri,created_at) VALUES (?,?,?,?)').run(id, photo.mime, photo.data, now);
    db.prepare(`INSERT INTO guest_qr_scans (room,day,scans,requests) VALUES (?,?,0,1) ON CONFLICT(room,day) DO UPDATE SET requests=requests+1`).run(room, dayRiyadh(now));
    db.exec('COMMIT');
  }catch(e){ db.exec('ROLLBACK'); throw e; }
  NOTIFY.notifyRole(typeRow.category, 'guest_qr_request', `Guest QR ${ref}: ${titleEn} · Room ${room}${needsConfirm ? ' · confirm by phone' : ''}`,
    { refType: 'task', refId: taskId, severity: priority === 'Urgent' ? 'high' : 'normal' });
  if(kind === 'cp_complaint') NOTIFY.notifyRole('Owner / Admin', 'guest_qr_request', `Guest complaint ${ref} · Room ${room}`, { refType: 'task', refId: taskId, severity: 'high' });
  try{ AUDIT.logAudit(ACTOR, 'guest_qr.request', 'task', String(taskId), `${ref} room ${room} ${kind}`); }catch(e){}
  record('room:' + room); record('ip:' + ipHash);
  const row = db.prepare('SELECT * FROM guest_qr_requests WHERE id=?').get(id);
  return { request: publicReq(row), trackKey };
}

function track(token, list){
  const r0 = resolve(token); if(r0.error) return r0;
  if(!Array.isArray(list) || list.length > 30) return fail(400, 'Invalid request.');
  const out = [];
  for(const x of list){
    if(!x || typeof x.ref !== 'string' || typeof x.key !== 'string') continue;
    const r = db.prepare('SELECT * FROM guest_qr_requests WHERE ref=? AND room=?').get(x.ref, r0.qr.room);
    // Wrong key, other room, or a request older than 3 days: simply not returned.
    if(!r || r.track_hash !== sha(x.key) || clock.now() - r.created_at > 3 * 86400000) continue;
    out.push(publicReq(r));
  }
  return { requests: out };
}

function session(token, ip){
  if(limited('scan:' + sha('ip:' + ip).slice(0, 24), ...LIMITS.scansPerIp)) return fail(429, 'Please wait a moment and try again.');
  const r0 = resolve(token); if(r0.error) return r0;
  const now = clock.now();
  db.prepare('UPDATE guest_qr SET scans=scans+1, last_scan_at=? WHERE room=?').run(now, r0.qr.room);
  db.prepare(`INSERT INTO guest_qr_scans (room,day,scans,requests) VALUES (?,?,1,0) ON CONFLICT(room,day) DO UPDATE SET scans=scans+1`).run(r0.qr.room, dayRiyadh(now));
  const cat = catalog().map(c => ({ key: c.key, dept: c.dept, en: c.en, ar: c.ar, descEn: c.descEn, descAr: c.descAr, price: c.price, field: c.field }));
  return { room: r0.qr.room, catalog: cat, info: hotelInfo(), hotel: { en: 'NAS Hotel', ar: 'فندق ناس', by: 'Defaf Hospitality' } };
}

/* ---------------------------------------------------------------- admin */
function adminList(baseUrl){
  ensureTokens();
  const since = dayRiyadh(clock.now() - 29 * 86400000);
  return db.prepare('SELECT * FROM guest_qr ORDER BY room').all().map(q => {
    const s = db.prepare('SELECT COALESCE(SUM(scans),0) scans, COALESCE(SUM(requests),0) requests FROM guest_qr_scans WHERE room=? AND day>=?').get(q.room, since);
    return { room: q.room, url: baseUrl + '/g/' + q.token, enabled: !!q.enabled, version: q.version, scansTotal: q.scans, lastScanAt: q.last_scan_at,
      scans30: s.scans, requests30: s.requests, rotatedAt: q.rotated_at };
  });
}
function adminSetEnabled(actor, room, on){
  const r = db.prepare('UPDATE guest_qr SET enabled=? WHERE room=?').run(on ? 1 : 0, room);
  if(!r.changes) return fail(404, 'Room not found.');
  AUDIT.logAudit(actor, on ? 'guest_qr.enable' : 'guest_qr.disable', 'room', String(room), null);
  return { ok: true };
}
function adminRegenerate(actor, room){
  const r = db.prepare('UPDATE guest_qr SET token=?, version=version+1, rotated_at=?, rotated_by=? WHERE room=?').run(genToken(), clock.now(), actor, room);
  if(!r.changes) return fail(404, 'Room not found.');
  AUDIT.logAudit(actor, 'guest_qr.regenerate', 'room', String(room), null);
  return { ok: true };
}
function photoFor(taskId){
  return db.prepare('SELECT p.mime, p.data_uri FROM guest_qr_photos p JOIN guest_qr_requests g ON g.id=p.request_id WHERE g.task_id=?').get(taskId) || null;
}

/* ---------------------------------------------------------------- routes */
function register({ route, authenticate, sendJSON, readBody, clientIp }){
  const off = (res) => sendJSON(res, 404, { error: 'Not found.' });
  const send = (res, r, ok = 200) => r.error ? sendJSON(res, r.code || 400, r) : sendJSON(res, ok, r);
  const noStore = (res) => { try{ res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer'); }catch(e){} };

  route('GET', /^\/api\/guest\/([A-Za-z0-9_-]{16,64})\/session$/, async (req, res, p) => {
    if(!enabled()) return off(res);
    noStore(res); send(res, session(p[0], clientIp(req)));
  });
  route('POST', /^\/api\/guest\/([A-Za-z0-9_-]{16,64})\/requests$/, async (req, res, p) => {
    if(!enabled()) return off(res);
    noStore(res);
    const r = createRequest(p[0], await readBody(req), clientIp(req));
    send(res, r, r.replay ? 200 : 201);
  });
  route('POST', /^\/api\/guest\/([A-Za-z0-9_-]{16,64})\/track$/, async (req, res, p) => {
    if(!enabled()) return off(res);
    noStore(res);
    if(limited('track:' + sha('ip:' + clientIp(req)).slice(0, 24), 120, 10 * 60000)) return sendJSON(res, 429, { error: 'Please wait a moment.' });
    const b = await readBody(req);
    send(res, track(p[0], b.requests));
  });

  // ---- Admin (Owner / Admin), works even while the public side is off
  const admin = (req, res) => {
    const a = authenticate(req);
    if(!a){ sendJSON(res, 401, { error: 'Not authenticated.' }); return null; }
    if(a.user.role !== 'Owner / Admin'){ sendJSON(res, 403, { error: 'Admin access required.' }); return null; }
    return a.user;
  };
  const base = (req) => process.env.GUEST_QR_BASE_URL || ((req.headers['x-forwarded-proto'] || 'http') + '://' + req.headers.host);
  route('GET', /^\/api\/admin\/guest-qr$/, async (req, res) => {
    const u = admin(req, res); if(!u) return;
    sendJSON(res, 200, { enabled: enabled(), rooms: adminList(base(req)) });
  });
  route('POST', /^\/api\/admin\/guest-qr\/(\d+)\/(enable|disable|regenerate)$/, async (req, res, p) => {
    const u = admin(req, res); if(!u) return;
    const room = Number(p[0]);
    send(res, p[1] === 'regenerate' ? adminRegenerate(u.id, room) : adminSetEnabled(u.id, room, p[1] === 'enable'));
  });
  route('GET', /^\/api\/tasks\/(\d+)\/guest-photo$/, async (req, res, p) => {
    const a = authenticate(req); if(!a) return sendJSON(res, 401, { error: 'Not authenticated.' });
    const ph = photoFor(Number(p[0]));
    if(!ph) return sendJSON(res, 404, { error: 'No photo.' });
    sendJSON(res, 200, { photo: ph.data_uri });
  });
}

module.exports = { register, enabled, resolve, createRequest, track, session, catalog, adminList, adminRegenerate, adminSetEnabled, clock, LIMITS, hits };
