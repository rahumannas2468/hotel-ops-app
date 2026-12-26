'use strict';
/* =========================================================
   Guest accounts for the hotel website

   An account is required to book and to open a booking (since 26 Dec 2026):
   sign in with Google or with email + password, saved details that fill
   the booking form, "My bookings" (upcoming / past / cancelled), free
   cancellation inside the policy window, profile, password change and
   reset, and account deletion. Loyalty points: "coming soon" (website only).

   - Google: the website gets a Google ID token (Google Identity Services);
     this server checks its signature against Google's public keys and that
     it was issued for GOOGLE_CLIENT_ID. No Google secret is stored.
   - Passwords: scrypt (auth.js), never stored or logged in plain text.
     New email accounts must confirm their email before signing in.
   - Session: random token in an HttpOnly, Secure, SameSite=Lax cookie on the
     guest API host; only its SHA-256 is stored. 30 days.
   - Bookings made before that date join an account only when its email is
     verified and is the booking's email (linkOlderBookings).
   - Every request that changes something must come from an origin in
     BOOKING_ALLOWED_ORIGINS (CSRF protection in addition to SameSite).
   - Additive only: new gx_* tables + guarded bk_bookings.guest_id column.
   ========================================================= */
const crypto = require('crypto');
const { db } = require('./db');
const AUTH = require('./auth');
const EMAIL = require('./email');
const AUDIT = require('./audit');

db.exec(`
CREATE TABLE IF NOT EXISTS gx_guests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  email_verified INTEGER NOT NULL DEFAULT 0,
  password_hash TEXT,
  google_sub TEXT UNIQUE,
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  phone TEXT,
  lang TEXT NOT NULL DEFAULT 'en',
  created_at INTEGER NOT NULL,
  last_login INTEGER,
  status TEXT NOT NULL DEFAULT 'ACTIVE'
);
CREATE TABLE IF NOT EXISTS gx_sessions (
  token_hash TEXT PRIMARY KEY,
  guest_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gx_sessions_guest ON gx_sessions(guest_id);
CREATE TABLE IF NOT EXISTS gx_tokens (
  token_hash TEXT PRIMARY KEY,
  guest_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
`);
if(!db.prepare('PRAGMA table_info(bk_bookings)').all().some(c => c.name === 'guest_id')) db.exec('ALTER TABLE bk_bookings ADD COLUMN guest_id INTEGER');
for(const [col, type] of [['cancelled_by_guest', 'INTEGER'], ['refund_due', 'INTEGER']]){
  if(!db.prepare('PRAGMA table_info(bk_bookings)').all().some(c => c.name === col)) db.exec(`ALTER TABLE bk_bookings ADD COLUMN ${col} ${type}`);
}

const SESSION_MS = 30 * 86400000, COOKIE = 'nas_guest';
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const now = () => Date.now();
const allowedOrigins = () => String(process.env.BOOKING_ALLOWED_ORIGINS || '').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
const clean = (s, n) => String(s || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const emailOk = s => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(s) && s.length <= 120;
const normEmail = s => String(s || '').trim().toLowerCase();
const siteUrl = () => (allowedOrigins().find(o => !/ops\./.test(o)) || allowedOrigins()[0] || '') + '/';

/* ---------- HTTP helpers (CORS with credentials, cookies) ---------- */
function send(req, res, status, obj, extra){
  const body = JSON.stringify(obj), origin = String(req.headers.origin || '');
  const h = Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Vary': 'Origin' }, extra || {});
  if(origin && allowedOrigins().includes(origin)){ h['Access-Control-Allow-Origin'] = origin; h['Access-Control-Allow-Credentials'] = 'true'; }
  res.writeHead(status, h); res.end(body);
}
function cookies(req){ const o = {}; String(req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if(i > 0) o[p.slice(0, i).trim()] = p.slice(i + 1).trim(); }); return o; }
const setCookie = (token, maxAgeS) => ({ 'Set-Cookie': `${COOKIE}=${token}; Path=/api/guest; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeS}` });
// State-changing requests must come from our own website.
function originOk(req){ const o = String(req.headers.origin || ''); return !o ? false : allowedOrigins().includes(o); }

function guestFromReq(req){
  const t = cookies(req)[COOKIE]; if(!t || !/^[a-f0-9]{64}$/.test(t)) return null;
  const s = db.prepare('SELECT * FROM gx_sessions WHERE token_hash=?').get(sha(t));
  if(!s || s.expires_at < now()){ if(s) db.prepare('DELETE FROM gx_sessions WHERE token_hash=?').run(s.token_hash); return null; }
  const g = db.prepare(`SELECT * FROM gx_guests WHERE id=? AND status='ACTIVE'`).get(s.guest_id);
  return g || null;
}
function startSession(g){
  const t = AUTH.genToken();
  db.prepare('INSERT INTO gx_sessions (token_hash, guest_id, created_at, expires_at) VALUES (?,?,?,?)').run(sha(t), g.id, now(), now() + SESSION_MS);
  db.prepare('UPDATE gx_guests SET last_login=? WHERE id=?').run(now(), g.id);
  db.prepare('DELETE FROM gx_sessions WHERE expires_at < ?').run(now());
  return setCookie(t, Math.floor(SESSION_MS / 1000));
}
function guestObj(g){
  return { firstName: g.first_name, lastName: g.last_name, email: g.email, phone: g.phone || '', lang: g.lang,
    hasPassword: !!g.password_hash, google: !!g.google_sub, memberSince: g.created_at };
}

/* ---------- rate limit ---------- */
const hits = new Map();
function limited(key, max, ms){ const t = now(); const l = (hits.get(key) || []).filter(x => t - x < ms); if(l.length >= max){ hits.set(key, l); return true; } l.push(t); hits.set(key, l); return false; }
setInterval(() => { const t = now(); for(const [k, v] of hits){ const f = v.filter(x => t - x < 3600000); if(f.length) hits.set(k, f); else hits.delete(k); } }, 600000).unref();

/* ---------- one-time tokens (email verification, password reset) ---------- */
function newToken(guestId, kind, ms){
  const t = crypto.randomBytes(24).toString('hex');
  db.prepare('UPDATE gx_tokens SET used_at=? WHERE guest_id=? AND kind=? AND used_at IS NULL').run(now(), guestId, kind);
  db.prepare('INSERT INTO gx_tokens (token_hash, guest_id, kind, expires_at) VALUES (?,?,?,?)').run(sha(t), guestId, kind, now() + ms);
  return t;
}
function useToken(t, kind){
  if(!/^[a-f0-9]{48}$/.test(String(t || ''))) return null;
  const r = db.prepare('SELECT * FROM gx_tokens WHERE token_hash=? AND kind=?').get(sha(t), kind);
  if(!r || r.used_at || r.expires_at < now()) return null;
  db.prepare('UPDATE gx_tokens SET used_at=? WHERE token_hash=?').run(now(), r.token_hash);
  return r;
}

/* ---------- emails (EN + AR) ---------- */
const escH = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function mailHtml(lang, title, lines, btnText, btnUrl){
  const rtl = lang === 'ar';
  return '<!doctype html><html><body style="margin:0;background:#f4f1ee;font-family:Arial,Tahoma,sans-serif">'
    + '<table width="100%" cellpadding="0" cellspacing="0" style="padding:24px 0"><tr><td align="center"><table width="520" cellpadding="0" cellspacing="0" dir="' + (rtl ? 'rtl' : 'ltr') + '" style="max-width:94%;background:#fff;border-radius:8px;overflow:hidden">'
    + '<tr><td style="background:#002E6D;color:#fff;padding:18px 24px;font-size:18px;letter-spacing:.08em">NAS HOTEL · ' + (rtl ? 'فندق ناس' : 'Al Khobar') + '</td></tr>'
    + '<tr><td style="padding:24px;color:#222;font-size:15px;line-height:1.7"><div style="font-size:19px;color:#002E6D;margin-bottom:10px">' + escH(title) + '</div>'
    + lines.map(l => '<div>' + l + '</div>').join('')
    + (btnUrl ? '<div style="margin:22px 0"><a href="' + escH(btnUrl) + '" style="background:#002E6D;color:#fff;text-decoration:none;padding:12px 26px;border-radius:999px;display:inline-block">' + escH(btnText) + '</a></div>' : '')
    + '</td></tr><tr><td style="background:#F8EDEE;padding:12px 24px;font-size:12px;color:#666">NAS Hotel, Olaya, Al Khobar · +966 13 811 1688</td></tr></table></td></tr></table></body></html>';
}
async function mail(to, subject, html){ try{ await EMAIL.sendEmail({ to, subject, html }); return true; }catch(e){ console.error('guest email', e && e.code, e && e.status, String(e && e.message || '').slice(0, 200)); return false; } }
function verifyMail(g, token){
  const url = siteUrl() + '?account=verify&token=' + token, ar = g.lang === 'ar';
  return mail(g.email, ar ? 'تأكيد بريدك الإلكتروني · فندق ناس' : 'Confirm your email · NAS Hotel',
    mailHtml(g.lang, ar ? 'تأكيد البريد الإلكتروني' : 'Confirm your email', [ar ? 'مرحباً ' + escH(g.first_name) + '، اضغط الزر لتأكيد بريدك الإلكتروني وتفعيل حسابك. الرابط صالح لمدة 24 ساعة.' : 'Hello ' + escH(g.first_name) + ', please confirm your email to activate your account. The link is valid for 24 hours.'], ar ? 'تأكيد البريد' : 'Confirm email', url));
}
function resetMail(g, token){
  const url = siteUrl() + '?account=reset&token=' + token, ar = g.lang === 'ar';
  return mail(g.email, ar ? 'إعادة تعيين كلمة المرور · فندق ناس' : 'Reset your password · NAS Hotel',
    mailHtml(g.lang, ar ? 'إعادة تعيين كلمة المرور' : 'Reset your password', [ar ? 'طلبت إعادة تعيين كلمة المرور. الرابط صالح لمدة 30 دقيقة ولمرة واحدة. إذا لم تطلب ذلك، تجاهل هذه الرسالة.' : 'You asked to reset your password. The link works once and for 30 minutes. If you did not ask for this, ignore this email.'], ar ? 'كلمة مرور جديدة' : 'Choose a new password', url));
}

/* ---------- Google ID token check ---------- */
let jwks = { at: 0, keys: [] };
async function googleKeys(){
  if(now() - jwks.at < 3600000 && jwks.keys.length) return jwks.keys;
  const r = await fetch('https://www.googleapis.com/oauth2/v3/certs', { signal: AbortSignal.timeout(8000) });
  if(!r.ok) throw new Error('google keys ' + r.status);
  jwks = { at: now(), keys: (await r.json()).keys || [] };
  return jwks.keys;
}
const b64u = s => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
async function verifyGoogle(idToken){
  const clientId = process.env.GOOGLE_CLIENT_ID; if(!clientId) return null;
  const parts = String(idToken || '').split('.'); if(parts.length !== 3) return null;
  let head, pay; try{ head = JSON.parse(b64u(parts[0])); pay = JSON.parse(b64u(parts[1])); }catch(e){ return null; }
  if(head.alg !== 'RS256') return null;
  const jwk = (await googleKeys()).find(k => k.kid === head.kid); if(!jwk) return null;
  const ok = crypto.createVerify('RSA-SHA256').update(parts[0] + '.' + parts[1]).verify(crypto.createPublicKey({ key: jwk, format: 'jwk' }), b64u(parts[2]));
  if(!ok) return null;
  if(!['accounts.google.com', 'https://accounts.google.com'].includes(pay.iss) || pay.aud !== clientId || !(pay.exp * 1000 > now()) || !pay.sub) return null;
  if(!pay.email || pay.email_verified !== true) return null;
  return { sub: String(pay.sub), email: normEmail(pay.email), first: clean(pay.given_name || '', 60), last: clean(pay.family_name || '', 60) };
}

/* ---------- bookings of a guest ---------- */
const atHotel = b => b.pay_method === 'HOTEL'; // pays at reception: nothing was charged online
const FREE_CANCEL_HOURS = 24, CHECKIN_HOUR = 15; // policy: free cancellation until 24 h before check-in (3:00 PM Saudi time)
// Pay at hotel has no cancellation charge: free until check-in time itself.
function freeCancelUntil(checkIn, payMethod){ return Date.parse(checkIn + 'T' + String(CHECKIN_HOUR).padStart(2, '0') + ':00:00+03:00') - (payMethod === 'HOTEL' ? 0 : FREE_CANCEL_HOURS * 3600000); }
function refundLine(b, ar){
  if(atHotel(b)) return ar ? 'لم يتم خصم أي مبلغ عبر الإنترنت، لذا لا يوجد مبلغ للاسترداد.' : 'Nothing was charged online, so there is nothing to refund.';
  return ar ? 'سيتم استرداد المبلغ ' + (b.total / 100).toFixed(2) + ' ريال إلى البطاقة المستخدمة في الدفع.' : 'We will refund ' + (b.total / 100).toFixed(2) + ' SAR to the card you paid with.';
}
// Bookings without an account join this one only when its email is verified (Google, or the link we emailed) and is the booking's email.
function linkOlderBookings(g){
  if(g.email_verified) db.prepare('UPDATE bk_bookings SET guest_id=? WHERE guest_id IS NULL AND lower(trim(email))=?').run(g.id, g.email);
}
function guestBookings(g){
  linkOlderBookings(g);
  return db.prepare(`SELECT * FROM bk_bookings WHERE guest_id=? AND status IN ('CONFIRMED','CANCELLED','NO_SHOW','PAID_NO_ROOM') ORDER BY check_in DESC, id DESC LIMIT 200`).all(g.id);
}
function ownBooking(g, ref){
  linkOlderBookings(g);
  return db.prepare('SELECT * FROM bk_bookings WHERE ref=? AND guest_id=?').get(ref, g.id) || null;
}
function roomName(code, lang){ const t = db.prepare('SELECT * FROM bk_room_types WHERE code=?').get(code); return t ? (lang === 'ar' ? t.name_ar : t.name_en) : code; }
function myBookingObj(b, lang){
  const today = new Date(now() + 3 * 3600000).toISOString().slice(0, 10);
  const until = freeCancelUntil(b.check_in, b.pay_method);
  return { ref: b.ref, roomType: b.room_type, roomName: roomName(b.room_type, lang), checkIn: b.check_in, checkOut: b.check_out, nights: b.nights, adults: b.adults,
    total: b.total, discount: b.discount, status: b.status === 'CONFIRMED' ? (b.check_out <= today ? 'completed' : 'upcoming') : b.status === 'CANCELLED' || b.status === 'NO_SHOW' ? 'cancelled' : 'review',
    canCancel: b.status === 'CONFIRMED' && now() < until, freeCancelUntil: until, guestName: b.first_name + ' ' + b.last_name, createdAt: b.created_at,
    payMethod: atHotel(b) ? 'hotel' : 'online', payLabel: atHotel(b) ? (lang === 'ar' ? 'الدفع في الفندق' : 'Pay at hotel') : (lang === 'ar' ? 'مدفوع عبر الإنترنت' : 'Paid online'),
    arrivalTime: b.arrival_time || null, requests: (function(){ try{ return JSON.parse(b.guest_requests || '[]'); }catch(e){ return []; } })(), noShow: b.status === 'NO_SHOW', refundDue: b.refund_due || 0, voucherUrl: b.status === 'CONFIRMED' && b.voucher_token ? siteUrl() + '?lang=' + lang + '&booking=' + encodeURIComponent(b.ref) + '&vt=' + encodeURIComponent(b.voucher_token) : null, breakfast: (function(){ try{ return JSON.parse(b.breakfast || 'null'); }catch(e){ return null; } })() };
}

function register({ route, sendJSON, readBody, authenticate, notifyStaff }){
  const ip = req => String((process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '');
  const P = '/api/guest/account';
  const guard = (req, res) => { if(!originOk(req)){ send(req, res, 403, { error: 'origin' }); return false; } return true; };

  route('GET', new RegExp('^' + P + '/config$'), async (req, res) => {
    send(req, res, 200, { google: !!process.env.GOOGLE_CLIENT_ID, googleClientId: process.env.GOOGLE_CLIENT_ID || null, email: EMAIL.isConfigured(), loyalty: 'coming_soon', freeCancelHours: FREE_CANCEL_HOURS });
  });
  route('GET', new RegExp('^' + P + '/me$'), async (req, res) => {
    const g = guestFromReq(req);
    send(req, res, 200, g ? { signedIn: true, guest: guestObj(g) } : { signedIn: false });
  });
  route('POST', new RegExp('^' + P + '/register$'), async (req, res) => {
    if(!guard(req, res)) return;
    if(limited('reg:' + ip(req), 5, 3600000)) return send(req, res, 429, { error: 'too_many' });
    const b = await readBody(req);
    const email = normEmail(b.email), first = clean(b.firstName, 60), last = clean(b.lastName, 60), pw = String(b.password || ''), lang = b.lang === 'ar' ? 'ar' : 'en';
    if(first.length < 2 || last.length < 2 || !emailOk(email)) return send(req, res, 400, { error: 'details_invalid' });
    if(pw.length < 10 || pw.length > 200 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return send(req, res, 400, { error: 'password_weak' });
    if(!EMAIL.isConfigured()) return send(req, res, 503, { error: 'email_unavailable' });
    const ex = db.prepare('SELECT * FROM gx_guests WHERE email=?').get(email);
    if(ex && ex.status === 'ACTIVE'){
      // Never reveal whether an email has an account: same answer; the owner gets a reset email instead.
      if(ex.email_verified) await resetMail(ex, newToken(ex.id, 'reset', 30 * 60000)); else {
        // Not confirmed yet: whoever registered first may not own this email, so the latest details and password count.
        db.prepare('UPDATE gx_guests SET password_hash=?, first_name=?, last_name=?, phone=?, lang=? WHERE id=?').run(AUTH.hashPassword(pw), first, last, clean(b.phone, 20) || null, lang, ex.id);
        await verifyMail(db.prepare('SELECT * FROM gx_guests WHERE id=?').get(ex.id), newToken(ex.id, 'verify', 86400000));
      }
      return send(req, res, 200, { ok: true, verifySent: true });
    }
    const id = Number(db.prepare(`INSERT INTO gx_guests (email, email_verified, password_hash, first_name, last_name, phone, lang, created_at, status) VALUES (?,0,?,?,?,?,?,?,'ACTIVE')`)
      .run(email, AUTH.hashPassword(pw), first, last, clean(b.phone, 20) || null, lang, now()).lastInsertRowid);
    const g = db.prepare('SELECT * FROM gx_guests WHERE id=?').get(id);
    await verifyMail(g, newToken(id, 'verify', 86400000));
    AUDIT.logAudit('website', 'guest.register', 'guest', id, 'email');
    send(req, res, 201, { ok: true, verifySent: true });
  });
  route('POST', new RegExp('^' + P + '/verify$'), async (req, res) => {
    if(!guard(req, res)) return;
    const b = await readBody(req); const t = useToken(b.token, 'verify');
    if(!t) return send(req, res, 400, { error: 'link_invalid' });
    db.prepare('UPDATE gx_guests SET email_verified=1 WHERE id=?').run(t.guest_id);
    const g = db.prepare(`SELECT * FROM gx_guests WHERE id=? AND status='ACTIVE'`).get(t.guest_id); if(!g) return send(req, res, 400, { error: 'link_invalid' });
    send(req, res, 200, { ok: true, guest: guestObj(g) }, startSession(g));
  });
  route('POST', new RegExp('^' + P + '/login$'), async (req, res) => {
    if(!guard(req, res)) return;
    const b = await readBody(req); const email = normEmail(b.email);
    if(limited('li:' + ip(req) + ':' + email, 8, 15 * 60000)) return send(req, res, 429, { error: 'too_many' });
    const g = db.prepare(`SELECT * FROM gx_guests WHERE email=? AND status='ACTIVE'`).get(email);
    if(!g || !g.password_hash || !AUTH.verifyPassword(String(b.password || ''), g.password_hash)) return send(req, res, 401, { error: 'login_failed' });
    if(!g.email_verified){ await verifyMail(g, newToken(g.id, 'verify', 86400000)); return send(req, res, 403, { error: 'email_not_verified' }); }
    send(req, res, 200, { ok: true, guest: guestObj(g) }, startSession(g));
  });
  route('POST', new RegExp('^' + P + '/google$'), async (req, res) => {
    if(!guard(req, res)) return;
    if(limited('go:' + ip(req), 20, 15 * 60000)) return send(req, res, 429, { error: 'too_many' });
    const b = await readBody(req);
    let p; try{ p = await verifyGoogle(b.credential); }catch(e){ p = null; }
    if(!p) return send(req, res, 401, { error: 'google_failed' });
    let g = db.prepare(`SELECT * FROM gx_guests WHERE google_sub=?`).get(p.sub) || db.prepare(`SELECT * FROM gx_guests WHERE email=?`).get(p.email);
    if(g && g.status !== 'ACTIVE') return send(req, res, 403, { error: 'account_closed' });
    if(g){
      // Registered with a password but never confirmed: Google proves who owns the email, so that password (maybe a stranger's) is dropped.
      if(!g.email_verified) db.prepare('UPDATE gx_guests SET password_hash=NULL WHERE id=?').run(g.id);
      db.prepare('UPDATE gx_guests SET google_sub=?, email_verified=1, first_name=CASE WHEN first_name=\'\' THEN ? ELSE first_name END, last_name=CASE WHEN last_name=\'\' THEN ? ELSE last_name END WHERE id=?').run(p.sub, p.first, p.last, g.id);
    } else {
      const id = Number(db.prepare(`INSERT INTO gx_guests (email, email_verified, google_sub, first_name, last_name, lang, created_at, status) VALUES (?,1,?,?,?,?,?,'ACTIVE')`)
        .run(p.email, p.sub, p.first, p.last, b.lang === 'ar' ? 'ar' : 'en', now()).lastInsertRowid);
      AUDIT.logAudit('website', 'guest.register', 'guest', id, 'google');
      g = { id };
    }
    g = db.prepare('SELECT * FROM gx_guests WHERE id=?').get(g.id);
    send(req, res, 200, { ok: true, guest: guestObj(g) }, startSession(g));
  });
  route('POST', new RegExp('^' + P + '/logout$'), async (req, res) => {
    const t = cookies(req)[COOKIE]; if(t) db.prepare('DELETE FROM gx_sessions WHERE token_hash=?').run(sha(t));
    send(req, res, 200, { ok: true }, setCookie('', 0));
  });
  route('POST', new RegExp('^' + P + '/forgot$'), async (req, res) => {
    if(!guard(req, res)) return;
    const b = await readBody(req); const email = normEmail(b.email);
    if(limited('fg:' + ip(req), 5, 3600000)) return send(req, res, 429, { error: 'too_many' });
    const g = emailOk(email) && db.prepare(`SELECT * FROM gx_guests WHERE email=? AND status='ACTIVE'`).get(email);
    if(g) await resetMail(g, newToken(g.id, 'reset', 30 * 60000));
    send(req, res, 200, { ok: true }); // same answer whether or not the email exists
  });
  route('POST', new RegExp('^' + P + '/reset$'), async (req, res) => {
    if(!guard(req, res)) return;
    const b = await readBody(req); const pw = String(b.password || '');
    if(pw.length < 10 || pw.length > 200 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return send(req, res, 400, { error: 'password_weak' });
    const t = useToken(b.token, 'reset'); if(!t) return send(req, res, 400, { error: 'link_invalid' });
    db.prepare('UPDATE gx_guests SET password_hash=?, email_verified=1 WHERE id=?').run(AUTH.hashPassword(pw), t.guest_id);
    db.prepare('DELETE FROM gx_sessions WHERE guest_id=?').run(t.guest_id);
    const g = db.prepare(`SELECT * FROM gx_guests WHERE id=? AND status='ACTIVE'`).get(t.guest_id); if(!g) return send(req, res, 400, { error: 'link_invalid' });
    send(req, res, 200, { ok: true, guest: guestObj(g) }, startSession(g));
  });
  route('POST', new RegExp('^' + P + '/profile$'), async (req, res) => {
    if(!guard(req, res)) return;
    const g = guestFromReq(req); if(!g) return send(req, res, 401, { error: 'signed_out' });
    const b = await readBody(req);
    const first = clean(b.firstName, 60), last = clean(b.lastName, 60), phone = clean(b.phone, 20), lang = b.lang === 'ar' ? 'ar' : 'en';
    if(first.length < 2 || last.length < 2 || (phone && !/^\+?[0-9 ]{9,16}$/.test(phone))) return send(req, res, 400, { error: 'details_invalid' });
    db.prepare('UPDATE gx_guests SET first_name=?, last_name=?, phone=?, lang=? WHERE id=?').run(first, last, phone || null, lang, g.id);
    send(req, res, 200, { ok: true, guest: guestObj(db.prepare('SELECT * FROM gx_guests WHERE id=?').get(g.id)) });
  });
  route('POST', new RegExp('^' + P + '/password$'), async (req, res) => {
    if(!guard(req, res)) return;
    const g = guestFromReq(req); if(!g) return send(req, res, 401, { error: 'signed_out' });
    const b = await readBody(req); const pw = String(b.newPassword || '');
    if(limited('pw:' + g.id, 8, 15 * 60000)) return send(req, res, 429, { error: 'too_many' });
    if(g.password_hash && !AUTH.verifyPassword(String(b.currentPassword || ''), g.password_hash)) return send(req, res, 401, { error: 'password_wrong' });
    if(pw.length < 10 || pw.length > 200 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return send(req, res, 400, { error: 'password_weak' });
    db.prepare('UPDATE gx_guests SET password_hash=? WHERE id=?').run(AUTH.hashPassword(pw), g.id);
    const t = cookies(req)[COOKIE]; db.prepare('DELETE FROM gx_sessions WHERE guest_id=? AND token_hash != ?').run(g.id, sha(t || ''));
    send(req, res, 200, { ok: true, guest: guestObj(db.prepare('SELECT * FROM gx_guests WHERE id=?').get(g.id)) });
  });
  route('POST', new RegExp('^' + P + '/delete$'), async (req, res) => {
    if(!guard(req, res)) return;
    const g = guestFromReq(req); if(!g) return send(req, res, 401, { error: 'signed_out' });
    const b = await readBody(req);
    if(String(b.confirm || '').trim().toLowerCase() !== g.email) return send(req, res, 400, { error: 'confirm_email' });
    // Bookings stay (the hotel must keep stay records); the account and its login data are removed.
    db.prepare('UPDATE bk_bookings SET guest_id=NULL WHERE guest_id=?').run(g.id);
    db.prepare('DELETE FROM gx_sessions WHERE guest_id=?').run(g.id);
    db.prepare('DELETE FROM gx_tokens WHERE guest_id=?').run(g.id);
    db.prepare('DELETE FROM gx_guests WHERE id=?').run(g.id);
    AUDIT.logAudit('website', 'guest.delete', 'guest', g.id, null);
    send(req, res, 200, { ok: true }, setCookie('', 0));
  });
  route('GET', new RegExp('^' + P + '/bookings$'), async (req, res) => {
    const g = guestFromReq(req); if(!g) return send(req, res, 401, { error: 'signed_out' });
    const lang = new URL(req.url, 'http://x').searchParams.get('lang') === 'ar' ? 'ar' : 'en';
    send(req, res, 200, { bookings: guestBookings(g).map(b => myBookingObj(b, lang)) });
  });
  // Free cancellation by the guest (inside the policy window). The room is released at once;
  // the refund is done by the hotel (staff are alerted: "refund due").
  route('POST', /^\/api\/guest\/account\/bookings\/(NB-[A-Z0-9]{8})\/cancel$/, async (req, res, p) => {
    if(!guard(req, res)) return;
    const g = guestFromReq(req); if(!g) return send(req, res, 401, { error: 'signed_out' });
    const b = ownBooking(g, p[0]); if(!b) return send(req, res, 404, { error: 'not_found' });
    if(b.status !== 'CONFIRMED') return send(req, res, 409, { error: 'not_active' });
    if(now() >= freeCancelUntil(b.check_in, b.pay_method)) return send(req, res, 409, { error: 'cancel_window_passed' });
    const r = db.prepare(`UPDATE bk_bookings SET status='CANCELLED', cancelled_at=?, cancelled_by=?, cancel_reason=?, cancelled_by_guest=1, refund_due=? WHERE id=? AND status='CONFIRMED'`)
      .run(now(), 'Guest (website)', 'Cancelled by the guest (free cancellation)', atHotel(b) ? 0 : b.total, b.id);
    if(!r.changes) return send(req, res, 409, { error: 'not_active' });
    AUDIT.logAudit('website', 'booking.guest_cancel', 'booking', b.id, `${b.ref} ${atHotel(b) ? 'pay at hotel, nothing to refund' : 'refund due ' + (b.total / 100).toFixed(2) + ' SAR'}`);
    try{ if(notifyStaff) await notifyStaff(db.prepare('SELECT * FROM bk_bookings WHERE id=?').get(b.id), `Guest cancelled ${b.ref} · ${atHotel(b) ? 'pay at hotel, no refund' : 'refund ' + (b.total / 100).toFixed(2) + ' SAR due'}`); }catch(e){}
    try{ await require('./booking').staffEmail(db.prepare('SELECT * FROM bk_bookings WHERE id=?').get(b.id), 'guest_cancel'); }catch(e){}
    const ar = g.lang === 'ar';
    await mail(b.email, ar ? 'تم إلغاء حجزك · فندق ناس' : 'Your booking is cancelled · NAS Hotel',
      mailHtml(g.lang, ar ? 'تم إلغاء الحجز' : 'Booking cancelled', [ar ? 'رقم الحجز: <b dir="ltr">' + escH(b.ref) + '</b>' : 'Booking reference: <b>' + escH(b.ref) + '</b>',
        refundLine(b, ar)]));
    send(req, res, 200, { ok: true, booking: myBookingObj(db.prepare('SELECT * FROM bk_bookings WHERE id=?').get(b.id), g.lang) });
  });
  // "Find my booking": by reference, among the signed-in guest's own bookings.
  route('POST', new RegExp('^' + P + '/lookup$'), async (req, res) => {
    if(!guard(req, res)) return;
    if(limited('lk:' + ip(req), 15, 15 * 60000)) return send(req, res, 429, { error: 'too_many' });
    const g = guestFromReq(req); if(!g) return send(req, res, 401, { error: 'signed_out' });
    const b = await readBody(req);
    const r = ownBooking(g, String(b.ref || '').trim().toUpperCase());
    if(!r || !['CONFIRMED', 'CANCELLED', 'NO_SHOW', 'PAID_NO_ROOM'].includes(r.status)) return send(req, res, 404, { error: 'not_found' });
    send(req, res, 200, { booking: myBookingObj(r, b.lang === 'ar' ? 'ar' : 'en') });
  });
}

/* Full booking confirmation (voucher) as an email — NAS Hotel format, EN/AR */
function voucherMail(b, v){
  const ar = b.lang === 'ar', d = ar ? 'rtl' : 'ltr', al = ar ? 'right' : 'left', ar2 = ar ? 'left' : 'right';
  const sar = n => (Number(n || 0) / 100).toFixed(2);
  const vurl = b.voucher_token ? siteUrl() + '?lang=' + (ar ? 'ar' : 'en') + '&booking=' + encodeURIComponent(b.ref) + '&vt=' + encodeURIComponent(b.voucher_token) : siteUrl() + '?account=bookings';
  const fmt = ymd => { try{ return new Date(ymd + 'T12:00:00Z').toLocaleDateString(ar ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); }catch(e){ return ymd; } };
  const ksa = ms => { const t = new Date(ms + 3 * 3600000).toISOString(); return t.slice(0, 10) + ' ' + t.slice(11, 16); };
  const WEB = { suite: ['One-Bedroom Suite', 'جناح بغرفة نوم واحدة'], double: ['Twin Room', 'غرفة بسريرين منفصلين'], single: ['King Room', 'غرفة بسرير كينج'] };
  const room = WEB[b.room_type] ? WEB[b.room_type][ar ? 1 : 0] : ((ar ? v.roomNameAr : v.roomNameEn) || roomName(b.room_type, b.lang));
  const name = escH(((v.guest.firstName || '') + ' ' + (v.guest.lastName || '')).trim());
  const idType = v.guest.idType ? ({ nid: ar ? 'الهوية الوطنية' : 'National ID', national_id: ar ? 'الهوية الوطنية' : 'National ID', passport: ar ? 'جواز السفر' : 'Passport' }[String(v.guest.idType).toLowerCase()] || escH(v.guest.idType)) : '';
  const row = (k, val, bold) => '<tr><td style="padding:7px 0;color:#6b7280;font-size:14px;text-align:' + al + '">' + k + '</td><td style="padding:7px 0;font-size:14px;color:#111;text-align:' + ar2 + ';' + (bold ? 'font-weight:bold' : '') + '">' + val + '</td></tr>';
  const sec = (title, inner) => '<tr><td style="padding:18px 28px 4px"><div style="font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#002E6D;font-weight:bold;border-bottom:1px solid #e5e7eb;padding-bottom:6px;margin-bottom:6px">' + title + '</div><table width="100%" cellpadding="0" cellspacing="0" dir="' + d + '">' + inner + '</table></td></tr>';
  const bf = v.breakfast && v.breakfast.days && v.breakfast.days.length ? v.breakfast : null;
  const box = (lbl, date, time) => '<td width="50%" style="padding:6px"><div style="border:1px solid #e5e7eb;border-radius:10px;padding:14px;text-align:' + al + '"><div style="font-size:12px;color:#6b7280;text-transform:uppercase;letter-spacing:.08em">' + lbl + '</div><div style="font-size:17px;font-weight:bold;color:#002E6D;margin:4px 0">' + escH(fmt(date)) + '</div><div style="font-size:13px;color:#374151">' + time + '</div></div></td>';
  const nights = v.nights || 1;
  let price = '';
  (v.nightly || []).forEach(n => { if(n && n.date) price += row(escH(fmt(n.date)), sar(n.price != null ? n.price : n.rate) + (ar ? ' ريال' : ' SAR')); });
  if(!price) price = row((ar ? 'الإقامة' : 'Room') + ' · ' + nights + (ar ? ' ليلة' : ' night(s)'), sar(v.subtotal) + (ar ? ' ريال' : ' SAR'));
  if(v.discount) price += row((ar ? 'الخصم' : 'Discount') + (v.couponCode ? ' (' + escH(v.couponCode) + ')' : ''), '−' + sar(v.discount) + (ar ? ' ريال' : ' SAR'));
  if(bf) price += row((ar ? 'الإفطار' : 'Breakfast') + ' · ' + bf.persons + ' × ' + bf.days.length, sar(v.breakfastTotal) + (ar ? ' ريال' : ' SAR'));
  if(v.tax) price += row((ar ? 'ضريبة القيمة المضافة' : 'VAT') + (v.vatPercent ? ' ' + v.vatPercent + '%' : '') + (v.taxIncluded ? (ar ? ' (مشمولة)' : ' (included)') : ''), sar(v.tax) + (ar ? ' ريال' : ' SAR'));
  const html = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="margin:0;background:#f4f1ee;font-family:Arial,Tahoma,sans-serif">'
    + '<table width="100%" cellpadding="0" cellspacing="0" style="padding:20px 0"><tr><td align="center">'
    + '<table width="600" cellpadding="0" cellspacing="0" dir="' + d + '" style="max-width:96%;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,.06)">'
    + '<tr><td style="padding:24px 28px;border-bottom:4px solid #002E6D"><table width="100%" cellpadding="0" cellspacing="0" dir="' + d + '"><tr>'
    + '<td style="text-align:' + al + '"><img src="https://hotelnas.com.sa/assets/nas-logo.png" alt="NAS Hotel" width="120" style="display:block;width:120px;height:auto;border:0"></td>'
    + '<td style="text-align:' + ar2 + ';vertical-align:middle"><span style="display:inline-block;background:#e7f6ec;color:#15803d;font-weight:bold;font-size:13px;padding:6px 14px;border-radius:999px">✓ ' + (ar ? 'مؤكد' : 'Confirmed') + '</span></td></tr></table></td></tr>'
    + '<tr><td style="padding:22px 28px 6px;text-align:' + al + '"><div style="font-size:22px;color:#002E6D;font-weight:bold">' + (ar ? 'تأكيد الحجز' : 'Booking confirmation') + '</div>'
    + '<div style="font-size:15px;color:#374151;margin-top:6px">' + (ar ? 'مرحباً ' + name + '، شكراً لاختيارك فندق ناس. حجزك مؤكد.' : 'Dear ' + name + ', thank you for choosing NAS Hotel. Your booking is confirmed.') + '</div>'
    + '<div style="margin-top:12px;font-size:14px;color:#6b7280">' + (ar ? 'رقم الحجز' : 'Booking reference') + ': <b dir="ltr" style="color:#111;font-size:16px;letter-spacing:.05em">' + escH(b.ref) + '</b></div></td></tr>'
    + '<tr><td style="padding:10px 22px"><table width="100%" cellpadding="0" cellspacing="0" dir="' + d + '"><tr>' + box(ar ? 'الوصول' : 'Check-in', v.checkIn, ar ? 'من 3:00 مساءً' : 'from 3:00 PM') + box(ar ? 'المغادرة' : 'Check-out', v.checkOut, ar ? 'حتى 12:00 ظهراً' : 'until 12:00 PM') + '</tr></table>'
    + '<div style="text-align:center;font-size:13px;color:#6b7280;margin-top:4px">' + nights + (ar ? ' ليلة' : (nights > 1 ? ' nights' : ' night')) + '</div></td></tr>'
    + sec(ar ? 'إقامتك' : 'Your stay', row(ar ? 'الغرفة' : 'Room', escH(room), true) + row(ar ? 'الضيوف' : 'Guests', v.adults + (ar ? ' بالغ' : ' adult(s)')) + row(ar ? 'الإفطار' : 'Breakfast', bf ? bf.persons + (ar ? ' شخص × ' : ' person(s) × ') + bf.days.length + (ar ? ' صباح' : ' morning(s)') : (ar ? 'غير مشمول' : 'Not included')) + (v.notes ? row(ar ? 'ملاحظات' : 'Requests', escH(v.notes)) : ''))
    + sec(ar ? 'بيانات الضيف' : 'Guest details', row(ar ? 'الاسم' : 'Name', name, true) + (idType ? row(idType, '<span dir="ltr">' + escH(v.guest.idNumber || '') + '</span>') : '') + (v.guest.phone ? row(ar ? 'الجوال' : 'Mobile', '<span dir="ltr">' + escH(v.guest.phone) + '</span>') : '') + row(ar ? 'البريد' : 'Email', escH(v.guest.email || '')))
    + sec(ar ? 'تفاصيل السعر' : 'Price details', price)
    + '<tr><td style="padding:10px 28px"><table width="100%" cellpadding="0" cellspacing="0" dir="' + d + '" style="background:#002E6D;border-radius:10px"><tr><td style="padding:14px 18px;color:#fff;font-size:15px;text-align:' + al + '">' + (atHotel(b) ? (ar ? 'المبلغ المستحق عند الوصول' : 'To pay at the hotel') : (ar ? 'المبلغ المدفوع' : 'Total paid')) + '</td><td style="padding:14px 18px;color:#fff;font-size:20px;font-weight:bold;text-align:' + ar2 + '">' + sar(v.total) + (ar ? ' ريال' : ' SAR') + '</td></tr></table></td></tr>'
    + (atHotel(b) ? '<tr><td style="padding:6px 28px;font-size:14px;color:#374151;text-align:' + al + '">' + (ar ? 'لم يتم خصم أي مبلغ عبر الإنترنت. يرجى الدفع في الاستقبال عند وصولك. سنتصل بك للتحقق من الحجز.' : 'Nothing was charged online. Please pay at reception when you arrive. We will call you to verify the booking.') + '</td></tr>' : '')
    + sec(ar ? 'الإلغاء وتسجيل الدخول' : 'Cancellation & check-in', (v.freeCancelUntil ? row(ar ? 'إلغاء مجاني حتى' : 'Free cancellation until', '<span dir="ltr">' + ksa(v.freeCancelUntil) + '</span>' + (ar ? ' (بتوقيت السعودية)' : ' (Saudi time)')) : '') + '<tr><td colspan="2" style="padding:7px 0;font-size:14px;color:#374151;text-align:' + al + '">' + (ar ? 'يرجى إحضار هوية سارية (الهوية الوطنية أو جواز السفر) عند تسجيل الدخول.' : 'Please bring a valid ID (National ID or Passport) at check-in.') + '</td></tr>')
    + '<tr><td align="center" style="padding:22px 28px 8px"><a href="' + escH(vurl) + '" style="background:#002E6D;color:#fff;text-decoration:none;padding:13px 28px;border-radius:999px;display:inline-block;font-size:15px">' + (ar ? 'تنزيل PDF / طباعة' : 'Download PDF / Print') + '</a>'
    + '<div style="margin-top:12px;font-size:13px"><a href="' + escH(vurl) + '" style="color:#002E6D">' + (ar ? 'إدارة الحجز أو إلغاؤه' : 'Manage or cancel booking') + '</a></div></td></tr>'
    + '<tr><td style="padding:14px 28px 22px;text-align:center;font-size:14px;color:#374151">' + (ar ? 'نتطلع لاستقبالك في فندق ناس.' : 'We look forward to welcoming you at NAS Hotel.') + '</td></tr>'
    + '<tr><td style="background:#002E6D;color:#cfd8e6;padding:16px 28px;font-size:12px;line-height:1.7;text-align:center">NAS Hotel · ' + (ar ? 'فندق ناس، الخبر' : 'Olaya, Al Khobar, Saudi Arabia') + '<br><span dir="ltr">+966 13 811 1688</span> · <a href="https://hotelnas.com.sa" style="color:#fff">hotelnas.com.sa</a><br>' + (ar ? 'رقم الترخيص' : 'Licence no.') + ' 10006548</td></tr>'
    + '</table></td></tr></table></body></html>';
  return html;
}
async function bookingConfirmedMail(b, v){
  if(!b || !b.email) return;
  if(v && v.guest){ const ar = b.lang === 'ar'; return mail(b.email, (b.ref === 'TEST-ONLY' ? '[TEST] ' : '') + (ar ? 'تأكيد حجزك · فندق ناس ' + b.ref : 'Booking confirmed · NAS Hotel ' + b.ref), voucherMail(b, v)); }
  const ar = b.lang === 'ar', until = new Date(freeCancelUntil(b.check_in, b.pay_method) + 3 * 3600000);
  const untilTxt = until.toISOString().slice(0, 10) + ' ' + until.toISOString().slice(11, 16);
  await mail(b.email, ar ? 'تأكيد حجزك · فندق ناس ' + b.ref : 'Booking confirmed · NAS Hotel ' + b.ref, mailHtml(b.lang, ar ? 'تم تأكيد حجزك' : 'Your booking is confirmed', [
    (ar ? 'رقم الحجز: ' : 'Booking reference: ') + '<b dir="ltr">' + escH(b.ref) + '</b>',
    (ar ? 'الغرفة: ' : 'Room: ') + escH(roomName(b.room_type, b.lang)) + ' · ' + b.adults + (ar ? ' بالغين' : ' adult(s)'),
    (ar ? 'الوصول: ' : 'Check-in: ') + escH(b.check_in) + (ar ? ' من 3:00 مساءً' : ' from 3:00 PM'),
    (ar ? 'المغادرة: ' : 'Check-out: ') + escH(b.check_out) + (ar ? ' حتى 12:00 ظهراً' : ' by 12:00 PM'),
    ...(function(){ let f = null; try{ f = JSON.parse(b.breakfast || 'null'); }catch(e){} if(!f || !f.days || !f.days.length) return [];
      return [(ar ? 'الإفطار: ' : 'Breakfast: ') + f.persons + (ar ? ' شخص × ' : ' person(s) × ') + f.days.length + (ar ? ' يوم' : ' morning(s)') + ' · ' + escH(f.days.join(', '))]; })(),
    (atHotel(b) ? (ar ? 'المبلغ المستحق عند الوصول: ' : 'To pay at the hotel: ') : (ar ? 'المبلغ المدفوع: ' : 'Paid: ')) + (b.total / 100).toFixed(2) + (ar ? ' ريال (شامل الضريبة)' : ' SAR (VAT included)'),
    (ar ? 'الإلغاء المجاني حتى: ' : 'Free cancellation until: ') + untilTxt + (ar ? ' (بتوقيت السعودية)' : ' (Saudi time)'),
    ar ? 'يرجى إحضار هوية سارية عند تسجيل الدخول.' : 'Please bring a valid ID at check-in.',
    (ar ? 'لإدارة الحجز أو إلغائه: ' : 'To manage or cancel: ') + '<a href="' + escH(siteUrl() + '?account=bookings') + '">' + (ar ? 'حجوزاتي' : 'My bookings') + '</a>'
  ], ar ? 'عرض وتنزيل تأكيد الحجز' : 'View & download confirmation', b.voucher_token ? siteUrl() + '?lang=' + (ar ? 'ar' : 'en') + '&booking=' + encodeURIComponent(b.ref) + '&vt=' + encodeURIComponent(b.voucher_token) : siteUrl() + '?account=bookings'));
}

function manageUrl(b){ return siteUrl() + '?lang=' + (b.lang === 'ar' ? 'ar' : 'en') + '&booking=' + encodeURIComponent(b.ref) + '&vt=' + encodeURIComponent(b.voucher_token); }
async function bookingCancelledMail(b){
  if(!b || !b.email) return;
  const ar = b.lang === 'ar';
  return mail(b.email, ar ? 'تم إلغاء حجزك · فندق ناس ' + b.ref : 'Your booking is cancelled · NAS Hotel ' + b.ref,
    mailHtml(b.lang, ar ? 'تم إلغاء الحجز' : 'Booking cancelled', [ar ? 'رقم الحجز: <b dir="ltr">' + escH(b.ref) + '</b>' : 'Booking reference: <b>' + escH(b.ref) + '</b>',
      (ar ? 'الإقامة: ' : 'Stay: ') + '<span dir="ltr">' + escH(b.check_in) + ' → ' + escH(b.check_out) + '</span>',
      refundLine(b, ar),
      ar ? 'نأمل أن نستقبلك في وقت آخر.' : 'We hope to welcome you another time.'], ar ? 'عرض الحجز' : 'View booking', b.voucher_token ? manageUrl(b) : null));
}
async function manageLinkMail(b){
  if(!b || !b.email || !b.voucher_token) return;
  const ar = b.lang === 'ar';
  return mail(b.email, ar ? 'رابط إدارة حجزك · فندق ناس ' + b.ref : 'Manage your booking · NAS Hotel ' + b.ref,
    mailHtml(b.lang, ar ? 'إدارة الحجز' : 'Manage your booking', [ar ? 'رقم الحجز: <b dir="ltr">' + escH(b.ref) + '</b>' : 'Booking reference: <b>' + escH(b.ref) + '</b>',
      ar ? 'اضغط الزر لعرض حجزك وتنزيله أو إلغائه أو إرسال طلب للفندق. ستحتاج إلى تسجيل الدخول إلى حسابك.' : 'Use the button to view, download or cancel your booking, or send a request to the hotel. You will need to sign in to your account.'],
      ar ? 'إدارة الحجز' : 'Manage booking', manageUrl(b)));
}

module.exports = { register, guestFromReq, ownBooking, bookingConfirmedMail, bookingCancelledMail, manageLinkMail, freeCancelUntil, _send: send };
