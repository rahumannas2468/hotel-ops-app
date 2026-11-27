'use strict';
/* =========================================================
   Payments — Lite payment links inside Ops (2026-11)

   Reception / Accounts create a Lite payment link (guest, mobile, amount,
   purpose), share it on WhatsApp from their own phone (or copy it), and Ops
   follows it until it is paid, expired or disabled. When it is paid the
   creator, Accounts and Reception on shift are alerted (full-screen card in
   the app + lock-screen push). The Owner can refund.

   - Switched on only when LITE_API_KEY is set (Railway variable, never in
     code). Without it the Payments tab says "not connected" and nothing is
     sent to Lite. LITE_WEBHOOK_SECRET verifies Lite's webhook signature.
   - Ops never trusts the browser or an unsigned message for "paid": it asks
     Lite for the link's own status (GET /payment-links/{id}). A webhook only
     makes that check happen at once instead of on the next minute.
   - Card details never touch Ops: guests pay on Lite's hosted page.
   - Additive only: new tables pay_links, pay_events, pay_alerts, pay_webhooks.
========================================================= */
const crypto = require('crypto');
const { db } = require('./db');
const PERMS = require('./permissions');
const PUSH = require('./push');
const AUDIT = require('./audit');

db.exec(`
CREATE TABLE IF NOT EXISTS pay_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL UNIQUE,
  lite_id TEXT UNIQUE,
  purpose TEXT NOT NULL,
  guest_name TEXT NOT NULL,
  phone_cc TEXT,
  phone TEXT,
  room TEXT,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'SAR',
  description TEXT,
  hosted_url TEXT,
  status TEXT NOT NULL,
  mode TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  paid_at INTEGER,
  payment_id TEXT,
  method TEXT,
  refunded_amount INTEGER NOT NULL DEFAULT 0,
  last_checked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_pay_links_status ON pay_links(status);
CREATE TABLE IF NOT EXISTS pay_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  actor_id TEXT,
  info TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pay_events_link ON pay_events(link_id);
CREATE TABLE IF NOT EXISTS pay_alerts (
  link_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  closed_at INTEGER,
  PRIMARY KEY (link_id, user_id)
);
CREATE TABLE IF NOT EXISTS pay_webhooks (
  key TEXT PRIMARY KEY,
  event TEXT,
  valid INTEGER NOT NULL DEFAULT 0,
  received_at INTEGER NOT NULL
);
`);
// pay_links.source / source_id: who asked for the link ('guest-qr' = a guest's Coffee Shop
// order paid online). Guarded ALTERs — existing rows stay staff-created links.
for(const [col, type] of [['source', 'TEXT'], ['source_id', 'TEXT']]){
  if(!db.prepare('PRAGMA table_info(pay_links)').all().some(c => c.name === col)) db.exec(`ALTER TABLE pay_links ADD COLUMN ${col} ${type}`);
}

const PURPOSES = {
  BOOKING: 'Booking', DEPOSIT: 'Booking deposit', LATE_CHECKOUT: 'Late checkout', EXTRA_BED: 'Extra bed',
  TRANSPORT: 'Transport', COFFEE_SHOP: 'Coffee Shop', OTHER: 'Other',
};
const EXPIRY_HOURS = [1, 6, 24, 48, 72, 168];
const OPEN = ['ACTIVE'];

/* ---------- config (env only) ---------- */
function cfg(){
  const base = String(process.env.LITE_API_BASE || 'https://api.lite.sa').replace(/\/+$/, '');
  let okBase = false;
  try{ const u = new URL(base); okBase = u.protocol === 'https:' || (process.env.LITE_ALLOW_LOCAL_TEST === '1' && u.protocol === 'http:' && u.hostname === '127.0.0.1'); }catch(e){}
  const key = process.env.LITE_API_KEY || '';
  return { key, base, okBase, secret: process.env.LITE_WEBHOOK_SECRET || '', channel: process.env.LITE_CHANNEL_ID || '',
    mode: key.startsWith('sk_live_') ? 'live' : key.startsWith('sk_sandbox_') ? 'test' : (key ? 'unknown' : null) };
}
function isConnected(){ const c = cfg(); return !!c.key && c.okBase; }

let fetchImpl = (...a) => fetch(...a);
class LiteError extends Error { constructor(status, message){ super(message); this.status = status; } }
async function lite(method, path, body, { idem } = {}){
  const c = cfg();
  if(!c.key || !c.okBase) throw new LiteError(503, 'Lite is not connected yet.');
  const headers = { 'x-api-key': c.key, 'Accept': 'application/json' };
  if(body) headers['Content-Type'] = 'application/json';
  if(idem) headers['x-idempotency-key'] = idem;
  let r;
  try{ r = await fetchImpl(c.base + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) }); }
  catch(e){ throw new LiteError(502, 'Could not reach Lite. Please try again.'); }
  let data = null; try{ data = await r.json(); }catch(e){}
  if(!r.ok){
    const msg = data && (data.message || data.error || (data.errors && JSON.stringify(data.errors))) || ('Lite answered ' + r.status);
    throw new LiteError(r.status, String(msg).slice(0, 300));
  }
  return data || {};
}
const pick = (o, ...ks) => { for(const k of ks){ if(o && o[k] !== undefined && o[k] !== null) return o[k]; } return undefined; };
const unwrap = d => (d && (d.data && !Array.isArray(d.data) ? d.data : d)) || {};

/* ---------- helpers ---------- */
function getLink(id){ return db.prepare('SELECT * FROM pay_links WHERE id=?').get(id); }
function event(linkId, kind, actorId, info){ db.prepare('INSERT INTO pay_events (link_id, kind, actor_id, info, at) VALUES (?,?,?,?,?)').run(linkId, kind, actorId || null, info ? String(info).slice(0, 500) : null, Date.now()); }
const userName = id => { const u = id && db.prepare('SELECT name FROM users WHERE id=?').get(id); return u ? u.name : (id || '—'); };
const sar = n => (n / 100).toFixed(2);
function newRef(){ return 'NAS-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(2).toString('hex').toUpperCase(); }
function normPhone(raw, ccRaw){
  let d = String(raw || '').replace(/\D/g, ''); let cc = String(ccRaw || '').replace(/\D/g, '');
  if(!d) return null;
  if(d.startsWith('00')) d = d.slice(2);
  if(!cc){
    if(d.startsWith('966')){ cc = '966'; d = d.slice(3); }
    else if(d.startsWith('05') && d.length === 10){ cc = '966'; d = d.slice(1); }
    else if(d.startsWith('5') && d.length === 9) cc = '966';
    else return null;
  } else if(d.startsWith(cc)) d = d.slice(cc.length);
  if(d.startsWith('0')) d = d.slice(1);
  if(d.length < 6 || d.length > 13 || cc.length < 1 || cc.length > 4) return null;
  return { cc, number: d };
}
function linkObj(l, viewer){
  return { id: l.id, ref: l.ref, purpose: l.purpose, purposeLabel: PURPOSES[l.purpose] || l.purpose, guestName: l.guest_name,
    phone: l.phone ? '+' + l.phone_cc + l.phone : null, room: l.room, amount: l.amount, amountText: sar(l.amount), currency: l.currency,
    description: l.description, hostedUrl: l.hosted_url, status: l.status, mode: l.mode, createdBy: l.created_by, createdByName: l.source === 'guest-qr' ? 'Guest · room QR' : userName(l.created_by), source: l.source || null,
    createdAt: l.created_at, expiresAt: l.expires_at, paidAt: l.paid_at, method: l.method, refundedAmount: l.refunded_amount,
    canRefund: !!(viewer && PERMS.can(viewer, 'payments.refund') && l.status === 'PAID' && l.refunded_amount < l.amount) };
}
function liteStatus(d){ return String(pick(d, 'status') || '').toUpperCase(); }

/* ---------- listeners: other modules (Guest QR orders) follow their own links ---------- */
const listeners = [];
function onLinkChange(fn){ listeners.push(fn); }
async function emit(id){ const l = getLink(id); if(!l) return; for(const fn of listeners){ try{ await fn(l); }catch(e){ console.error('payments listener', e && e.message); } } }

/* ---------- paid -> alert ---------- */
function alertRecipients(l){
  const ids = new Set([l.created_by]);
  for(const u of db.prepare(`SELECT * FROM users WHERE status='ACTIVE'`).all()){
    if(!PERMS.can(u, 'payments.view')) continue;
    if(u.role === 'Owner / Admin' || u.role === 'Accounts' || u.role === 'Manager' || PUSH.onShiftNow(u.id)) ids.add(u.id);
  }
  return [...ids].filter(id => { const u = db.prepare('SELECT status FROM users WHERE id=?').get(id); return u && u.status === 'ACTIVE'; });
}
async function markPaid(l, { paidAt, paymentId, method } = {}){
  const now = Date.now();
  const r = db.prepare(`UPDATE pay_links SET status='PAID', paid_at=?, payment_id=COALESCE(?, payment_id), method=COALESCE(?, method) WHERE id=? AND status != 'PAID'`)
    .run(paidAt || now, paymentId || null, method || null, l.id);
  if(!r.changes) return false;
  event(l.id, 'paid', null, method ? 'via ' + method : null);
  AUDIT.logAudit('system', 'payments.paid', 'pay_link', l.id, `${l.ref} ${sar(l.amount)} ${l.currency}`);
  const fresh = getLink(l.id);
  for(const uid of alertRecipients(fresh)){
    db.prepare('INSERT OR IGNORE INTO pay_alerts (link_id, user_id, created_at) VALUES (?,?,?)').run(l.id, uid, now);
    try{ await PUSH.sendToUser(uid, { title: `Payment received · ${sar(l.amount)} ${l.currency}`, body: `${l.guest_name} · ${PURPOSES[l.purpose] || l.purpose}${fresh.method ? ' · ' + fresh.method : ''}`, tag: 'pay-' + l.id, url: '/?pay=' + l.id }); }catch(e){}
  }
  await emit(l.id);
  return true;
}
async function findPayment(l){
  // Best effort: the payment id is only needed for a refund.
  try{
    const d = await lite('GET', '/payments?order_id=' + encodeURIComponent(l.ref));
    const list = Array.isArray(d) ? d : (Array.isArray(d.data) ? d.data : (Array.isArray(d.items) ? d.items : []));
    const p = list.find(x => ['CAPTURED', 'AUTHORIZED', 'PARTIALLY_CAPTURED'].includes(String(x.status || '').toUpperCase())) || null;
    if(p) return { id: p.id, method: pick(p, 'cardBrand', 'card_brand', 'paymentMethod', 'payment_method') };
  }catch(e){}
  return null;
}
async function refresh(l){
  if(!l || !l.lite_id || !isConnected()) return l;
  const now = Date.now();
  let d;
  try{ d = unwrap(await lite('GET', '/payment-links/' + encodeURIComponent(l.lite_id))); }
  catch(e){ db.prepare('UPDATE pay_links SET last_checked_at=? WHERE id=?').run(now, l.id); return getLink(l.id); }
  db.prepare('UPDATE pay_links SET last_checked_at=? WHERE id=?').run(now, l.id);
  const st = liteStatus(d), paidCount = Number(pick(d, 'paidCount', 'paid_count') || 0);
  if(l.status !== 'PAID' && (st === 'PAID' || paidCount > 0)){
    const lp = pick(d, 'lastPaidAt', 'last_paid_at'); const pay = await findPayment(l);
    await markPaid(l, { paidAt: lp ? Date.parse(lp) || now : now, paymentId: pay && pay.id, method: pay && pay.method });
  } else if(l.status === 'ACTIVE' && ['EXPIRED', 'DISABLED', 'CANCELLED'].includes(st)){
    db.prepare('UPDATE pay_links SET status=? WHERE id=?').run(st, l.id); event(l.id, st.toLowerCase(), null, 'from Lite');
    await emit(l.id);
  }
  return getLink(l.id);
}

/* ---------- links created by Ops itself (a guest's Coffee Shop order) ----------
   No staff member and no guest mobile: the guest pays on Lite's page and comes
   back to the room page (redirect URLs). Returns the stored link row. */
async function createInternal({ purpose, amount, guestName, room, description, expiresHours, source, sourceId, redirectUrl }){
  if(!isConnected()) throw new LiteError(503, 'Lite is not connected yet.');
  if(!PURPOSES[purpose] || !Number.isInteger(amount) || amount < 100 || amount > 10000000) throw new LiteError(400, 'Invalid payment.');
  const c = cfg(), ref = newRef(), now = Date.now();
  const hours = EXPIRY_HOURS.includes(Number(expiresHours)) ? Number(expiresHours) : 1, expiresAt = now + hours * 3600000;
  const desc = String(description || PURPOSES[purpose]).slice(0, 200);
  const body = { mode: 'SINGLE_USE', amount, currency: 'SAR', merchant_reference_id: ref, description: desc,
    metadata: { nas_ref: ref, purpose, room: room || null, source: source || null, source_id: sourceId || null }, expires_at: new Date(expiresAt).toISOString() };
  if(redirectUrl && /^https:\/\//.test(redirectUrl)) body.redirect_urls = { success: redirectUrl, failure: redirectUrl };
  if(c.channel) body.channel_id = c.channel;
  const d = unwrap(await lite('POST', '/payment-links', body, { idem: ref }));
  const liteId = pick(d, 'id'), url = pick(d, 'hostedUrl', 'hosted_url', 'url');
  if(!liteId || !url) throw new LiteError(502, 'Lite did not return a payment link.');
  const exp = pick(d, 'expiresAt', 'expires_at');
  const info = db.prepare(`INSERT INTO pay_links (ref, lite_id, purpose, guest_name, phone_cc, phone, room, amount, currency, description, hosted_url, status, mode, created_by, created_at, expires_at, source, source_id)
    VALUES (?,?,?,?,NULL,NULL,?,?,?,?,?,?,?,?,?,?,?,?)`).run(ref, String(liteId), purpose, String(guestName || 'Guest').slice(0, 80), room ? String(room) : null, amount, 'SAR', desc, String(url), 'ACTIVE', c.mode,
    source || 'system', now, exp ? (Date.parse(exp) || expiresAt) : expiresAt, source || null, sourceId != null ? String(sourceId) : null);
  const id = Number(info.lastInsertRowid);
  event(id, 'created', null, `${sar(amount)} SAR · ${source || 'system'}`);
  AUDIT.logAudit(source || 'system', 'payments.create', 'pay_link', id, `${ref} ${sar(amount)} SAR ${purpose}`);
  return getLink(id);
}

/* ---------- poller ---------- */
let timer = null, busy = false;
async function pollOnce(){
  if(busy || !isConnected()) return; busy = true;
  try{
    const cutoff = Date.now() - 8 * 86400000;
    for(const l of db.prepare(`SELECT * FROM pay_links WHERE status='ACTIVE' AND created_at > ? ORDER BY id`).all(cutoff)) await refresh(l);
  }catch(e){} finally{ busy = false; }
}
function start(){
  const ms = Math.max(1000, Number(process.env.PAY_POLL_MS) || 60000);
  if(timer) clearInterval(timer);
  timer = setInterval(pollOnce, ms); if(timer.unref) timer.unref();
}

/* ---------- webhook ---------- */
function verify(data, sig, secret){
  if(!secret || !sig || !data) return false;
  const mac = crypto.createHmac('sha256', secret).update(JSON.stringify(data)).digest('hex');
  const a = Buffer.from(mac), b = Buffer.from(String(sig).toLowerCase());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
let lastWake = 0;

function register({ route, authenticate, sendJSON, readBody }){
  const me = (req, res, perm) => {
    const a = authenticate(req); if(!a){ sendJSON(res, 401, { error: 'Not authenticated.' }); return null; }
    if(perm && !PERMS.can(a.user, perm)){ sendJSON(res, 403, { error: 'You do not have access to Payments.' }); return null; }
    return a.user;
  };
  const fail = (res, e) => sendJSON(res, e instanceof LiteError ? (e.status >= 500 || e.status === 401 || e.status === 403 ? 502 : 400) : 500, { error: e instanceof LiteError ? 'Lite: ' + e.message : 'Something went wrong.' });

  route('GET', /^\/api\/payments\/status$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    const c = cfg();
    sendJSON(res, 200, { connected: isConnected(), mode: c.mode, webhookSigned: !!c.secret, canView: PERMS.can(u, 'payments.view'), canCreate: PERMS.can(u, 'payments.create'), canRefund: PERMS.can(u, 'payments.refund'),
      purposes: Object.entries(PURPOSES).map(([code, label]) => ({ code, label })), expiryHours: EXPIRY_HOURS });
  });
  route('GET', /^\/api\/payments$/, async (req, res) => {
    const u = me(req, res, 'payments.view'); if(!u) return;
    const f = new URL(req.url, 'http://x').searchParams.get('filter') || 'ALL';
    const now = Date.now();
    db.prepare(`UPDATE pay_links SET status='EXPIRED' WHERE status='ACTIVE' AND expires_at IS NOT NULL AND expires_at < ?`).run(now - 10 * 60000); // Lite is the source of truth; this only tidies very old ones
    const day = new Date(now + 3 * 3600000); day.setUTCHours(0, 0, 0, 0); const dayStart = day.getTime() - 3 * 3600000;
    const k = {
      paidToday: db.prepare(`SELECT COALESCE(SUM(amount - refunded_amount),0) n FROM pay_links WHERE status='PAID' AND paid_at >= ?`).get(dayStart).n,
      paidCountToday: db.prepare(`SELECT COUNT(*) n FROM pay_links WHERE status='PAID' AND paid_at >= ?`).get(dayStart).n,
      waiting: db.prepare(`SELECT COUNT(*) n FROM pay_links WHERE status='ACTIVE'`).get().n,
      expired: db.prepare(`SELECT COUNT(*) n FROM pay_links WHERE status='EXPIRED' AND created_at >= ?`).get(now - 7 * 86400000).n,
    };
    const where = { ALL: '1=1', WAITING: `status='ACTIVE'`, PAID: `status='PAID'`, EXPIRED: `status IN ('EXPIRED','DISABLED','CANCELLED')`, REFUNDED: 'refunded_amount > 0' }[f] || '1=1';
    const links = db.prepare(`SELECT * FROM pay_links WHERE ${where} ORDER BY id DESC LIMIT 200`).all().map(l => linkObj(l, u));
    sendJSON(res, 200, { kpis: Object.assign(k, { paidTodayText: sar(k.paidToday) }), links });
  });
  route('POST', /^\/api\/payments\/links$/, async (req, res) => {
    const u = me(req, res, 'payments.create'); if(!u) return;
    if(!isConnected()) return sendJSON(res, 409, { error: 'Lite is not connected yet.' });
    const b = await readBody(req);
    const purpose = PURPOSES[b.purpose] ? b.purpose : null;
    const name = String(b.guestName || '').trim().slice(0, 80);
    const phone = normPhone(b.phone, b.phoneCc);
    const amount = Math.round(Number(String(b.amount || '').replace(/,/g, '')) * 100);
    const hours = EXPIRY_HOURS.includes(Number(b.expiresHours)) ? Number(b.expiresHours) : 24;
    const room = String(b.room || '').trim().slice(0, 12);
    const errs = [];
    if(!purpose) errs.push('Choose a purpose.');
    if(name.length < 2) errs.push('Enter the guest name.');
    if(!phone) errs.push('Enter a valid mobile number (e.g. 05XXXXXXXX or +9665XXXXXXXX).');
    if(!Number.isFinite(amount) || amount < 100 || amount > 10000000) errs.push('Enter an amount between 1 and 100,000 SAR.');
    if(errs.length) return sendJSON(res, 400, { error: errs.join(' ') });
    const description = (String(b.description || '').trim() || (PURPOSES[purpose] + (room ? ' · Room ' + room : ''))).slice(0, 200);
    const ref = newRef(), now = Date.now(), expiresAt = now + hours * 3600000;
    const c = cfg();
    const parts = name.split(/\s+/);
    const body = { mode: 'SINGLE_USE', amount, currency: 'SAR', merchant_reference_id: ref, description,
      customer: { first_name: parts[0].slice(0, 40), last_name: (parts.slice(1).join(' ') || parts[0]).slice(0, 40), phone_country_code: '+' + phone.cc, phone_number: phone.number },
      metadata: { nas_ref: ref, purpose, room: room || null }, expires_at: new Date(expiresAt).toISOString() };
    if(c.channel) body.channel_id = c.channel;
    let d;
    try{ d = unwrap(await lite('POST', '/payment-links', body, { idem: ref })); }
    catch(e){
      if(e instanceof LiteError && (e.status === 400 || e.status === 422) && /customer|phone|name/i.test(e.message)){
        const b2 = Object.assign({}, body); delete b2.customer;
        try{ d = unwrap(await lite('POST', '/payment-links', b2, { idem: ref + '-2' })); }catch(e2){ return fail(res, e2); }
      } else return fail(res, e);
    }
    const liteId = pick(d, 'id'), url = pick(d, 'hostedUrl', 'hosted_url', 'url');
    if(!liteId || !url) return sendJSON(res, 502, { error: 'Lite did not return a payment link.' });
    const exp = pick(d, 'expiresAt', 'expires_at');
    const info = db.prepare(`INSERT INTO pay_links (ref, lite_id, purpose, guest_name, phone_cc, phone, room, amount, currency, description, hosted_url, status, mode, created_by, created_at, expires_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(ref, String(liteId), purpose, name, phone.cc, phone.number, room || null, amount, 'SAR', description, String(url), 'ACTIVE', c.mode, u.id, now, exp ? (Date.parse(exp) || expiresAt) : expiresAt);
    const id = Number(info.lastInsertRowid);
    event(id, 'created', u.id, `${sar(amount)} SAR`);
    AUDIT.logAudit(u.id, 'payments.create', 'pay_link', id, `${ref} ${sar(amount)} SAR ${purpose}`);
    sendJSON(res, 201, { link: linkObj(getLink(id), u) });
  });
  route('GET', /^\/api\/payments\/links\/(\d+)$/, async (req, res, p) => {
    const u = me(req, res, 'payments.view'); if(!u) return;
    const l = getLink(Number(p[0])); if(!l) return sendJSON(res, 404, { error: 'Not found.' });
    const events = db.prepare('SELECT * FROM pay_events WHERE link_id=? ORDER BY id').all(l.id).map(e => ({ kind: e.kind, by: e.actor_id ? userName(e.actor_id) : null, info: e.info, at: e.at }));
    sendJSON(res, 200, { link: linkObj(l, u), events });
  });
  route('POST', /^\/api\/payments\/links\/(\d+)\/refresh$/, async (req, res, p) => {
    const u = me(req, res, 'payments.view'); if(!u) return;
    const l = getLink(Number(p[0])); if(!l) return sendJSON(res, 404, { error: 'Not found.' });
    sendJSON(res, 200, { link: linkObj(await refresh(l), u) });
  });
  route('POST', /^\/api\/payments\/links\/(\d+)\/shared$/, async (req, res, p) => {
    const u = me(req, res, 'payments.create'); if(!u) return;
    const l = getLink(Number(p[0])); if(!l) return sendJSON(res, 404, { error: 'Not found.' });
    const b = await readBody(req); const via = b.via === 'whatsapp' ? 'WhatsApp' : 'copied link';
    event(l.id, 'sent', u.id, via); sendJSON(res, 200, { ok: true });
  });
  route('POST', /^\/api\/payments\/links\/(\d+)\/disable$/, async (req, res, p) => {
    const u = me(req, res, 'payments.create'); if(!u) return;
    const l = getLink(Number(p[0])); if(!l) return sendJSON(res, 404, { error: 'Not found.' });
    if(l.status !== 'ACTIVE') return sendJSON(res, 409, { error: 'Only a waiting link can be disabled.' });
    const fresh = await refresh(l); if(fresh.status !== 'ACTIVE') return sendJSON(res, 409, { error: 'This link is already ' + fresh.status.toLowerCase() + '.', link: linkObj(fresh, u) });
    try{ await lite('PATCH', '/payment-links/' + encodeURIComponent(l.lite_id), { status: 'DISABLED' }, { idem: l.ref + '-disable' }); }catch(e){ return fail(res, e); }
    db.prepare(`UPDATE pay_links SET status='DISABLED' WHERE id=?`).run(l.id); event(l.id, 'disabled', u.id);
    AUDIT.logAudit(u.id, 'payments.disable', 'pay_link', l.id, l.ref);
    sendJSON(res, 200, { link: linkObj(getLink(l.id), u) });
  });
  route('POST', /^\/api\/payments\/links\/(\d+)\/refund$/, async (req, res, p) => {
    const u = me(req, res, 'payments.refund'); if(!u) return;
    let l = getLink(Number(p[0])); if(!l) return sendJSON(res, 404, { error: 'Not found.' });
    if(l.status !== 'PAID') return sendJSON(res, 409, { error: 'Only a paid link can be refunded.' });
    const b = await readBody(req);
    const reason = String(b.reason || '').trim().slice(0, 200);
    const left = l.amount - l.refunded_amount;
    const amount = b.amount === undefined || b.amount === null || b.amount === '' ? left : Math.round(Number(b.amount) * 100);
    if(!reason) return sendJSON(res, 400, { error: 'Enter a reason for the refund.' });
    if(!Number.isFinite(amount) || amount < 1 || amount > left) return sendJSON(res, 400, { error: `Refund between 0.01 and ${sar(left)} SAR.` });
    if(!l.payment_id){ const pay = await findPayment(l); if(pay){ db.prepare('UPDATE pay_links SET payment_id=?, method=COALESCE(method, ?) WHERE id=?').run(pay.id, pay.method || null, l.id); l = getLink(l.id); } }
    if(!l.payment_id) return sendJSON(res, 409, { error: 'Lite has not given us this payment\'s ID yet. Please refund it from the Lite dashboard (Payments).' });
    try{ await lite('POST', '/payments/' + encodeURIComponent(l.payment_id) + '/refund', { amount, reason, metadata: { nas_ref: l.ref, by: u.id } }, { idem: l.ref + '-refund-' + (l.refunded_amount + amount) }); }
    catch(e){ return fail(res, e); }
    db.prepare('UPDATE pay_links SET refunded_amount = refunded_amount + ? WHERE id=?').run(amount, l.id);
    event(l.id, 'refunded', u.id, `${sar(amount)} SAR · ${reason}`);
    AUDIT.logAudit(u.id, 'payments.refund', 'pay_link', l.id, `${l.ref} ${sar(amount)} SAR · ${reason}`);
    sendJSON(res, 200, { link: linkObj(getLink(l.id), u) });
  });
  route('GET', /^\/api\/payments\/alerts$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    if(!PERMS.can(u, 'payments.view')) return sendJSON(res, 200, { alerts: [] });
    const rows = db.prepare(`SELECT l.* FROM pay_alerts a JOIN pay_links l ON l.id=a.link_id WHERE a.user_id=? AND a.closed_at IS NULL AND a.created_at > ? ORDER BY a.created_at`).all(u.id, Date.now() - 12 * 3600000);
    sendJSON(res, 200, { alerts: rows.map(l => ({ payId: l.id, amountText: sar(l.amount), currency: l.currency, guestName: l.guest_name, purposeLabel: PURPOSES[l.purpose] || l.purpose, method: l.method, createdByName: l.source === 'guest-qr' ? 'Guest · room QR' : userName(l.created_by), paidAt: l.paid_at })) });
  });
  route('POST', /^\/api\/payments\/alerts\/(\d+)\/ack$/, async (req, res, p) => {
    const u = me(req, res); if(!u) return;
    db.prepare('UPDATE pay_alerts SET closed_at=? WHERE link_id=? AND user_id=? AND closed_at IS NULL').run(Date.now(), Number(p[0]), u.id);
    sendJSON(res, 200, { ok: true });
  });
  // Lite webhook (public URL, set in the Lite dashboard). A valid signature lets us
  // store the payment id; either way we re-check the links with Lite itself.
  route('POST', /^\/api\/payments\/lite-webhook$/, async (req, res) => {
    const b = await readBody(req);
    const data = b && b.data, c = cfg();
    const valid = verify(data, req.headers['x-lite-signature'], c.secret);
    const key = String(req.headers['x-idempotency-key'] || '').slice(0, 200);
    if(key){ const seen = db.prepare('SELECT 1 FROM pay_webhooks WHERE key=?').get(key); if(seen) return sendJSON(res, 200, { ok: true, duplicate: true });
      db.prepare('INSERT INTO pay_webhooks (key, event, valid, received_at) VALUES (?,?,?,?)').run(key, String(b && b.event || '').slice(0, 60), valid ? 1 : 0, Date.now()); }
    sendJSON(res, 200, { ok: true });
    if(!isConnected()) return;
    if(valid && data && data.orderId){
      const l = db.prepare('SELECT * FROM pay_links WHERE ref=?').get(String(data.orderId));
      if(l && !l.payment_id && data.id) db.prepare('UPDATE pay_links SET payment_id=?, method=COALESCE(method, ?) WHERE id=?').run(String(data.id), data.paymentMethod ? String(data.paymentMethod) : null, l.id);
    }
    if(Date.now() - lastWake > (valid ? 0 : 15000)){ lastWake = Date.now(); setTimeout(() => pollOnce(), valid ? 0 : 500); }
  });
}

module.exports = { register, start, pollOnce, refresh, isConnected, normPhone, verify, PURPOSES, createInternal, onLinkChange, getLink, sar, _setFetch: f => { fetchImpl = f; } };
