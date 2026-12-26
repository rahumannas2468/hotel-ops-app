'use strict';
/* =========================================================
   Online Booking — NAS Hotel's own booking engine

   The hotel website (EN/AR) asks this server for availability and prices,
   creates a booking and sends the guest to Lite's hosted payment page
   (payments.js createInternal). The booking is CONFIRMED only when
   payments.js has checked with Lite itself that the link is PAID
   (onLinkChange) — never because a browser or redirect says so.

   - Prices, offers, coupons and the number of rooms sold online are set by
     the hotel in the Booking Manager page (/booking-admin/). Every price is
     calculated here on the server; the website only displays it.
   - A new booking holds the room while the guest pays (BOOKING_HOLD = the
     Lite link's life, 1 hour). Unpaid holds are released automatically.
   - Inventory is an online allotment: "rooms of this type we sell online".
     There is no channel manager: keep the OTA allotments separate, or close
     dates here (stop-sell) when the hotel is full.
   - Public API lives under /api/guest/booking/* so it also works on the
     guest domain (GUEST_HOST). Browsers may call it only from the origins in
     BOOKING_ALLOWED_ORIGINS (comma separated). Requests are "simple" CORS
     requests (GET, or POST with text/plain), so no pre-flight is needed.
   - Pay at hotel (setting pay_at_hotel, off until switched on): no payment link;
     the booking is CONFIRMED at once and holds the room, the team is alerted,
     reception calls the guest to verify, and staff can mark a no-show (frees the room).
   - Switched off until the Owner turns "Online booking open" on.
   - Additive only: new tables bk_*; no existing table is changed.
   ========================================================= */
const crypto = require('crypto');
const { db } = require('./db');
const PERMS = require('./permissions');
const PUSH = require('./push');
const AUDIT = require('./audit');
const PAY = require('./payments');
const EMAIL = require('./email');

db.exec(`
CREATE TABLE IF NOT EXISTS bk_settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS bk_room_types (
  code TEXT PRIMARY KEY,
  name_en TEXT NOT NULL,
  name_ar TEXT NOT NULL,
  units INTEGER NOT NULL DEFAULT 0,
  max_adults INTEGER NOT NULL DEFAULT 2,
  base_rate INTEGER,
  weekend_rate INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS bk_calendar_capacity (
  room_type TEXT, night TEXT, units INTEGER NOT NULL, PRIMARY KEY(room_type,night)
);
CREATE TABLE IF NOT EXISTS bk_calendar_stay (
  room_type TEXT, night TEXT, rate_id INTEGER, minimum INTEGER NOT NULL, PRIMARY KEY(room_type,night)
);
CREATE TABLE IF NOT EXISTS bk_night_limits (
  room_type TEXT NOT NULL, night TEXT NOT NULL,
  units INTEGER NOT NULL CHECK(units >= 0), PRIMARY KEY(room_type,night)
);
CREATE TABLE IF NOT EXISTS bk_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_type TEXT NOT NULL,
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  rate INTEGER NOT NULL,
  min_nights INTEGER,
  note TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bk_closures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_type TEXT,
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  reason TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bk_offers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name_en TEXT NOT NULL,
  name_ar TEXT NOT NULL,
  kind TEXT NOT NULL,
  value INTEGER NOT NULL,
  stay_from TEXT, stay_to TEXT,
  book_from TEXT, book_to TEXT,
  room_types TEXT,
  min_nights INTEGER NOT NULL DEFAULT 1,
  min_lead_days INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT, created_at INTEGER NOT NULL,
  updated_by TEXT, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS bk_coupons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  value INTEGER NOT NULL,
  valid_from TEXT, valid_to TEXT,
  stay_from TEXT, stay_to TEXT,
  room_types TEXT,
  min_nights INTEGER NOT NULL DEFAULT 1,
  max_uses INTEGER,
  once_per_phone INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT, created_at INTEGER NOT NULL,
  updated_by TEXT, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS bk_bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL UNIQUE,
  room_type TEXT NOT NULL,
  check_in TEXT NOT NULL,
  check_out TEXT NOT NULL,
  nights INTEGER NOT NULL,
  adults INTEGER NOT NULL,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  phone_cc TEXT, phone TEXT,
  email TEXT,
  notes TEXT,
  lang TEXT,
  nightly TEXT NOT NULL,
  subtotal INTEGER NOT NULL,
  discount INTEGER NOT NULL DEFAULT 0,
  discount_label TEXT,
  offer_id INTEGER,
  coupon_id INTEGER,
  coupon_code TEXT,
  tax INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'SAR',
  status TEXT NOT NULL,
  pay_link_id INTEGER,
  hold_until INTEGER,
  created_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  cancelled_at INTEGER,
  cancelled_by TEXT,
  cancel_reason TEXT,
  pms_entered_at INTEGER,
  pms_entered_by TEXT,
  ip TEXT
);
CREATE INDEX IF NOT EXISTS idx_bk_bookings_dates ON bk_bookings(room_type, check_in, check_out);
CREATE INDEX IF NOT EXISTS idx_bk_bookings_status ON bk_bookings(status);
`);
// Guest ID: ID type + number, required for new website bookings (Shomoos / Jaras check-in).
for(const [col, type] of [['id_type', 'TEXT'], ['id_number', 'TEXT']]){
  if(!db.prepare('PRAGMA table_info(bk_bookings)').all().some(c => c.name === col)) db.exec(`ALTER TABLE bk_bookings ADD COLUMN ${col} ${type}`);
}
// Account / guest-cancel columns (owned by guest-accounts.js, created here too so either module can load first).
// Breakfast add-on: JSON {mode, persons, days[], unit, total} + its amount in halalas (included in total).
// voucher_token: secret in the guest's return link / email that opens the printable confirmation.
for(const [col, type] of [['breakfast', 'TEXT'], ['breakfast_total', 'INTEGER'], ['voucher_token', 'TEXT']]){
  if(!db.prepare('PRAGMA table_info(bk_bookings)').all().some(c => c.name === col)) db.exec(`ALTER TABLE bk_bookings ADD COLUMN ${col} ${type}`);
}
// Manage booking: guest arrival time + requests sent from the manage page (JSON list).
for(const [col, type] of [['guest_id', 'INTEGER'], ['cancelled_by_guest', 'INTEGER'], ['refund_due', 'INTEGER'], ['arrival_time', 'TEXT'], ['guest_requests', 'TEXT']]){
  if(!db.prepare('PRAGMA table_info(bk_bookings)').all().some(c => c.name === col)) db.exec(`ALTER TABLE bk_bookings ADD COLUMN ${col} ${type}`);
}
// Pay at hotel: pay_method NULL/'ONLINE' = paid with Lite, 'HOTEL' = guest pays at reception.
for(const [col, type] of [['pay_method', 'TEXT'], ['verified_at', 'INTEGER'], ['verified_by', 'TEXT'], ['no_show_at', 'INTEGER'], ['no_show_by', 'TEXT']]){
  if(!db.prepare('PRAGMA table_info(bk_bookings)').all().some(c => c.name === col)) db.exec(`ALTER TABLE bk_bookings ADD COLUMN ${col} ${type}`);
}
const atHotel = b => b.pay_method === 'HOTEL';
const HOTEL_MAX_ACTIVE = 2; // unpaid bookings one guest (mobile or email) may hold at a time
const ID_TYPES = { national_id: 'National ID', passport: 'Passport' };
function cleanId(type, raw){
  const v = String(raw || '').toUpperCase().replace(/[\s-]/g, '');
  if(type === 'national_id') return /^[12]\d{9}$/.test(v) ? v : null; // Saudi ID (1…) or resident ID (2…), 10 digits
  if(type === 'passport') return /^[A-Z0-9]{5,20}$/.test(v) ? v : null;
  return null;
}

/* ---------- defaults (no prices: the hotel enters them) ---------- */
const DEFAULT_TYPES = [
  ['suite', 'Luxury suite', 'جناح فاخر', 2, 1],
  ['double', 'Double room', 'غرفة مزدوجة', 4, 2],
  ['single', 'Single room', 'غرفة فردية', 2, 3],
];
{
  const ins = db.prepare('INSERT OR IGNORE INTO bk_room_types (code, name_en, name_ar, units, max_adults, base_rate, weekend_rate, active, sort) VALUES (?,?,?,0,?,NULL,NULL,1,?)');
  for(const [c, en, ar, ad, s] of DEFAULT_TYPES) ins.run(c, en, ar, ad, s);
}
const SETTING_DEFAULTS = {
  open: '0',                 // online booking switched off until the Owner opens it
  weekend_days: '[4,5]',     // nights that use the weekend rate (0=Sun … 6=Sat); Thu+Fri by default
  prices_include_vat: '1',   // rates entered are what the guest pays
  vat_percent: '15',
  extra_fee_percent: '0',    // e.g. a municipality fee, if the hotel charges one
  extra_fee_label_en: '', extra_fee_label_ar: '',
  max_nights: '30', max_advance_days: '365', same_day_cutoff_hour: '22',
  policy_en: '', policy_ar: '',
  pay_at_hotel: '0',         // "Pay at hotel (reception)" on the website; the Owner switches it on
  // Added to the policy above while pay at hotel is on (and shown on every pay-at-hotel confirmation).
  hotel_policy_en: 'Pay at hotel: if you choose this option, nothing is charged online. Your booking is confirmed at once and you pay the full amount at reception when you arrive. The price is the same as paying online.\nOur reception will call you to verify a pay-at-hotel booking, so please give a mobile number you can answer.\nPay-at-hotel bookings can also be cancelled free of charge up to 24 hours before the check-in date (3:00 PM, Saudi time). If you do not arrive, the booking is marked as a no-show and the room is released.\nThe points above about online payment and card refunds apply only to bookings paid online.',
  hotel_policy_ar: 'الدفع في الفندق: عند اختيار هذه الطريقة لا يُخصم أي مبلغ عبر الإنترنت. يتم تأكيد حجزك فوراً وتدفع المبلغ كاملاً في الاستقبال عند وصولك، وبنفس سعر الدفع عبر الإنترنت.\nسيتصل بك موظف الاستقبال للتحقق من الحجز، لذا يرجى إدخال رقم جوال يمكنك الرد عليه.\nيمكن أيضاً إلغاء حجوزات الدفع في الفندق مجاناً حتى 24 ساعة قبل تاريخ الوصول (الساعة 3:00 مساءً بتوقيت السعودية). في حال عدم الحضور، يُسجَّل الحجز كعدم حضور وتُتاح الغرفة لضيوف آخرين.\nالبنود أعلاه المتعلقة بالدفع عبر الإنترنت واسترداد المبلغ إلى البطاقة تنطبق فقط على الحجوزات المدفوعة عبر الإنترنت.',
  breakfast_on: '1',         // guests can add breakfast when booking
  breakfast_price: '1500',   // halalas per person per morning (SAR 15), same VAT rule as room prices
  // Staff who get an email for every new / cancelled booking and every guest request (comma separated).
  notify_emails: 'A.Alshammri@defaf.com,o.aladwani@defaf.com,Saud@defaf.com,turki@defaf.com,it@defaf.com',
};
function setting(k){ const r = db.prepare('SELECT value FROM bk_settings WHERE key=?').get(k); return r ? r.value : SETTING_DEFAULTS[k]; }
const num = (k) => Number(setting(k)) || 0;
function settingsObj(){
  const o = {}; for(const k of Object.keys(SETTING_DEFAULTS)) o[k] = setting(k);
  return { open: o.open === '1', weekendDays: safeJson(o.weekend_days, [4, 5]), pricesIncludeVat: o.prices_include_vat === '1', vatPercent: Number(o.vat_percent) || 0,
    extraFeePercent: Number(o.extra_fee_percent) || 0, extraFeeLabelEn: o.extra_fee_label_en, extraFeeLabelAr: o.extra_fee_label_ar,
    maxNights: Number(o.max_nights) || 30, maxAdvanceDays: Number(o.max_advance_days) || 365, sameDayCutoffHour: Number(o.same_day_cutoff_hour), policyEn: o.policy_en, policyAr: o.policy_ar,
    payAtHotel: o.pay_at_hotel === '1', hotelPolicyEn: o.hotel_policy_en, hotelPolicyAr: o.hotel_policy_ar,
    breakfastOn: o.breakfast_on === '1', breakfastPrice: Number(o.breakfast_price) || 0, notifyEmails: notifyList(o.notify_emails) };
}
// Full policy text; withHotel adds the pay-at-hotel paragraph.
const policyText = (S, withHotel) => ({ en: [S.policyEn, withHotel && S.hotelPolicyEn].filter(Boolean).join('\n'), ar: [S.policyAr, withHotel && S.hotelPolicyAr].filter(Boolean).join('\n') });
function notifyList(v){ return [...new Set(String(v || '').split(/[\s,;]+/).map(x => x.trim().toLowerCase()).filter(x => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(x)))].slice(0, 20);
}
function safeJson(s, d){ try{ const v = JSON.parse(s); return v == null ? d : v; }catch(e){ return d; } }

/* ---------- dates (hotel time = Asia/Riyadh, UTC+3, no DST) ---------- */
const DAY = 86400000;
const ymdRe = /^\d{4}-\d{2}-\d{2}$/;
function validYmd(s){ if(!ymdRe.test(String(s || ''))) return false; const d = new Date(s + 'T00:00:00Z'); return !isNaN(d) && d.toISOString().slice(0, 10) === s; }
const todayYmd = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
const riyadhHour = () => new Date(Date.now() + 3 * 3600000).getUTCHours();
const addDays = (ymd, n) => new Date(Date.parse(ymd + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const diffDays = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);
const dow = ymd => new Date(ymd + 'T00:00:00Z').getUTCDay();
function nightsOf(checkIn, checkOut){ const out = []; for(let d = checkIn; d < checkOut; d = addDays(d, 1)) out.push(d); return out; }
const inRange = (d, from, to) => (!from || d >= from) && (!to || d <= to);
const sar = h => (h / 100).toFixed(2);

/* ---------- inventory ---------- */
function roomType(code){ return db.prepare('SELECT * FROM bk_room_types WHERE code=?').get(code); }
function activeTypes(){ return db.prepare('SELECT * FROM bk_room_types WHERE active=1 ORDER BY sort, code').all(); }
// Bookings that hold a room right now: confirmed ones, and unpaid ones still inside their hold.
function soldOn(type, night, now, exceptId){
  return db.prepare(`SELECT COUNT(*) n FROM bk_bookings WHERE room_type=? AND check_in <= ? AND check_out > ? AND id != ?
    AND (status='CONFIRMED' OR (status='PENDING' AND hold_until > ?))`).get(type, night, night, exceptId || 0, now).n;
}
// Explicit calendar allocations apply only on the selected night.
function nightLimit(t, night){
  const extra=db.prepare('SELECT units FROM bk_calendar_capacity WHERE room_type=? AND night=?').get(t.code,night);
  if(extra) return extra.units;
  const row = db.prepare('SELECT units FROM bk_night_limits WHERE room_type=? AND night=?').get(t.code, night);
  return row ? Math.min(t.units, row.units) : t.units;
}
function closedOn(type, night){
  return !!db.prepare('SELECT 1 FROM bk_closures WHERE (room_type IS NULL OR room_type=?) AND from_date <= ? AND to_date >= ? LIMIT 1').get(type, night, night);
}
function rateRow(type, night){
  return db.prepare('SELECT * FROM bk_rates WHERE room_type=? AND from_date <= ? AND to_date >= ? ORDER BY id DESC LIMIT 1').get(type, night, night);
}
function nightRate(t, night, weekend){
  const r = rateRow(t.code, night);
  const override=db.prepare('SELECT minimum FROM bk_calendar_stay WHERE room_type=? AND night=? AND rate_id=?').get(t.code,night,r?.id||0);
  if(r) return { rate: r.rate, minNights: override?.minimum ?? (r.min_nights || 0) };
  const isWe = weekend.includes(dow(night));
  const rate = isWe && t.weekend_rate ? t.weekend_rate : t.base_rate;
  return { rate: rate || null, minNights: override?.minimum || 0 };
}

/* ---------- offers & coupons ---------- */
function typesOk(json, code){ const list = safeJson(json, null); return !Array.isArray(list) || !list.length || list.includes(code); }
function discountOf(kind, value, subtotal){
  if(kind === 'PCT') return Math.min(subtotal - 100, Math.round(subtotal * Math.min(value, 90) / 100));   // value = percent (max 90)
  return Math.max(0, Math.min(subtotal - 100, value));                                                     // value = halalas
}
function bestOffer(t, checkIn, nights, subtotal, today){
  let best = null;
  const lead = diffDays(today, checkIn);
  for(const o of db.prepare('SELECT * FROM bk_offers WHERE active=1').all()){
    if(!typesOk(o.room_types, t.code)) continue;
    if(nights.length < (o.min_nights || 1) || lead < (o.min_lead_days || 0)) continue;
    if(!inRange(today, o.book_from, o.book_to)) continue;
    if(!nights.every(n => inRange(n, o.stay_from, o.stay_to))) continue;
    const amount = discountOf(o.kind, o.value, subtotal);
    if(amount > 0 && (!best || amount > best.amount)) best = { amount, offer: o };
  }
  return best;
}
function couponUses(c, now){
  return db.prepare(`SELECT COUNT(*) n FROM bk_bookings WHERE coupon_id=? AND (status='CONFIRMED' OR (status='PENDING' AND hold_until > ?))`).get(c.id, now).n;
}
// Returns { coupon, amount } or { error } (error keys are translated on the website).
function checkCoupon(code, t, nights, subtotal, phone, today, now){
  const c = db.prepare('SELECT * FROM bk_coupons WHERE code=? AND active=1').get(String(code || '').trim().toUpperCase());
  if(!c) return { error: 'coupon_invalid' };
  if(!inRange(today, c.valid_from, c.valid_to)) return { error: 'coupon_expired' };
  if(!typesOk(c.room_types, t.code) || nights.length < (c.min_nights || 1) || !nights.every(n => inRange(n, c.stay_from, c.stay_to))) return { error: 'coupon_not_for_stay' };
  if(c.max_uses != null && couponUses(c, now) >= c.max_uses) return { error: 'coupon_used_up' };
  if(c.once_per_phone && phone && db.prepare(`SELECT 1 FROM bk_bookings WHERE coupon_id=? AND phone_cc=? AND phone=? AND (status='CONFIRMED' OR (status='PENDING' AND hold_until > ?)) LIMIT 1`).get(c.id, phone.cc, phone.number, now)) return { error: 'coupon_already_used' };
  const amount = discountOf(c.kind, c.value, subtotal);
  return amount > 0 ? { coupon: c, amount } : { error: 'coupon_not_for_stay' };
}

/* ---------- the price engine (the only place prices are calculated) ---------- */
// q = { checkIn, checkOut, adults, type, coupon, phone, exceptId }
function stayCheck(checkIn, checkOut){
  const S = settingsObj(), today = todayYmd();
  if(!validYmd(checkIn) || !validYmd(checkOut) || checkOut <= checkIn) return 'dates_invalid';
  if(checkIn < today) return 'dates_past';
  if(checkIn === today && riyadhHour() >= S.sameDayCutoffHour) return 'same_day_closed';
  if(diffDays(checkIn, checkOut) > S.maxNights) return 'too_long';
  if(diffDays(today, checkIn) > S.maxAdvanceDays) return 'too_far';
  return null;
}
// Breakfast: mornings of the stay are the day after each night (check-in + 1 … check-out).
// mode 'all' = every morning; 'custom' = the mornings the guest ticked. persons: 1 … adults.
function breakfastMornings(checkIn, checkOut){ return nightsOf(checkIn, checkOut).map(n => addDays(n, 1)); }
function parseBreakfast(raw, checkIn, checkOut, adults, S){
  if(!raw || raw === 'none' || raw.mode === 'none' || !raw.mode) return { value: null };
  if(!S.breakfastOn || !(S.breakfastPrice > 0)) return { error: 'breakfast_unavailable' };
  const mornings = breakfastMornings(checkIn, checkOut);
  const persons = parseInt(raw.persons, 10);
  if(!(persons >= 1 && persons <= adults)) return { error: 'breakfast_invalid' };
  let days;
  if(raw.mode === 'all') days = mornings;
  else if(raw.mode === 'custom'){
    if(!Array.isArray(raw.days)) return { error: 'breakfast_invalid' };
    days = [...new Set(raw.days.map(String))].filter(d => mornings.includes(d)).sort();
    if(!days.length || days.length !== new Set(raw.days.map(String)).size) return { error: 'breakfast_invalid' };
  } else return { error: 'breakfast_invalid' };
  return { value: { mode: raw.mode, persons, days, unit: S.breakfastPrice, total: persons * days.length * S.breakfastPrice } };
}
function quote(t, q, now){
  const S = settingsObj(), today = todayYmd(), nights = nightsOf(q.checkIn, q.checkOut);
  const res = { type: t.code, available: false, reason: null };
  if(!t.active) return Object.assign(res, { reason: 'not_sold' });
  if(q.adults > t.max_adults) return Object.assign(res, { reason: 'too_many_guests' });
  const nightly = []; let minNights = 0;
  for(const n of nights){
    const r = nightRate(t, n, S.weekendDays);
    if(!r.rate) return Object.assign(res, { reason: 'no_rate' });
    if(closedOn(t.code, n)) return Object.assign(res, { reason: 'closed' });
    if(soldOn(t.code, n, now, q.exceptId) >= nightLimit(t, n)) return Object.assign(res, { reason: 'sold_out' });
    minNights = Math.max(minNights, r.minNights);
    nightly.push({ date: n, rate: r.rate });
  }
  if(nights.length < minNights) return Object.assign(res, { reason: 'min_nights', minNights });
  const subtotal = nightly.reduce((a, x) => a + x.rate, 0);
  let discount = 0, label = null, offerId = null, couponId = null, couponCode = null, couponError = null;
  const off = bestOffer(t, q.checkIn, nights, subtotal, today);
  if(off){ discount = off.amount; offerId = off.offer.id; label = { en: off.offer.name_en, ar: off.offer.name_ar, kind: off.offer.kind, value: off.offer.value }; }
  if(q.coupon){
    const c = checkCoupon(q.coupon, t, nights, subtotal, q.phone, today, now);
    if(c.error) couponError = c.error;
    else if(c.amount > discount){ discount = c.amount; offerId = null; couponId = c.coupon.id; couponCode = c.coupon.code; label = { en: 'Code ' + c.coupon.code, ar: 'الرمز ' + c.coupon.code, kind: c.coupon.kind, value: c.coupon.value, coupon: true }; }
    else couponError = 'coupon_offer_better';
  }
  const net = subtotal - discount;
  const bf = q.breakfast || null, extra = bf ? bf.total : 0;   // breakfast is never discounted
  const gross = v => S.pricesIncludeVat ? v : v + Math.round(v * (S.vatPercent + S.extraFeePercent) / 100);
  let tax, total;
  if(S.pricesIncludeVat){ total = net + extra; tax = Math.round(total - total / (1 + S.vatPercent / 100)); }
  else { tax = Math.round((net + extra) * (S.vatPercent + S.extraFeePercent) / 100); total = net + extra + tax; }
  return Object.assign(res, { available: true, nights: nights.length, nightly, subtotal, discount, discountLabel: label, offerId, couponId, couponCode, couponError,
    breakfast: bf, breakfastTotal: bf ? gross(extra) : 0,
    tax, total, nightlyAvg: Math.round(gross(net) / nights.length), taxIncluded: S.pricesIncludeVat });
}

/* ---------- guests ---------- */
function normPhone(raw){
  let d = String(raw || '').replace(/\D/g, '');
  if(!d) return null;
  if(d.startsWith('00')) d = d.slice(2);
  if(d.startsWith('966')) return d.length === 12 ? { cc: '966', number: d.slice(3) } : null;
  if(d.startsWith('05') && d.length === 10) return { cc: '966', number: d.slice(1) };
  if(d.startsWith('5') && d.length === 9) return { cc: '966', number: d };
  if(String(raw).trim().startsWith('+') && d.length >= 8 && d.length <= 15) return { cc: '', number: d }; // international: kept as typed
  return null;
}
const cleanName = s => String(s || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
const emailOk = s => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(s) && s.length <= 120;
function newRef(){
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; const b = crypto.randomBytes(8);
  let s = ''; for(let i = 0; i < 8; i++) s += A[b[i] % A.length];
  return 'NB-' + s;
}

/* ---------- booking lifecycle ---------- */
const HOLD_MS = 60 * 60000; // = the Lite link life (payments.js: 1 hour minimum)
const getBooking = id => db.prepare('SELECT * FROM bk_bookings WHERE id=?').get(id);
const byRef = ref => db.prepare('SELECT * FROM bk_bookings WHERE ref=?').get(ref);
function alertRecipients(){
  const ids = new Set();
  for(const u of db.prepare(`SELECT * FROM users WHERE status='ACTIVE'`).all()){
    if(!PERMS.can(u, 'booking.view')) continue;
    if(u.role === 'Owner / Admin' || u.role === 'Manager' || PUSH.onShiftNow(u.id)) ids.add(u.id);
  }
  return [...ids];
}
async function notifyStaff(b, title){
  for(const uid of alertRecipients()){
    try{ await PUSH.sendToUser(uid, { title, body: `${b.first_name} ${b.last_name} · ${b.room_type} · ${b.check_in} → ${b.check_out}${b.breakfast_total ? ' · breakfast' : ''} · ${sar(b.total)} SAR`, tag: 'bk-' + b.id, url: '/booking-admin/?b=' + b.id }); }catch(e){}
  }
}
/* Email alert to the hotel team (settings: notify_emails). kind: confirmed | hotel | paid_no_room | guest_cancel | staff_cancel | request */
const escH = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WEB_NAMES = { suite: 'One-Bedroom Suite', double: 'Twin Room', single: 'King Room' };
async function staffEmail(b, kind, extra){
  const to = settingsObj().notifyEmails; if(!b || !to.length) return 0;
  const head = { confirmed: ['✅ New online booking', '#15803d'], hotel: ['🏨 New booking, PAY AT HOTEL: call the guest to verify', '#b45309'], paid_no_room: ['⚠️ Paid but no room free — refund or move', '#b45309'],
    guest_cancel: ['❌ Booking cancelled by the guest', '#b3261e'], staff_cancel: ['❌ Booking cancelled by staff', '#b3261e'], request: ['✉️ Guest request', '#002E6D'], test: ['🧪 TEST email — not a real booking (email check only)', '#7c3aed'] }[kind] || ['Booking update', '#002E6D'];
  let bf = null; try{ bf = JSON.parse(b.breakfast || 'null'); }catch(e){}
  const room = WEB_NAMES[b.room_type] || b.room_type;
  const rows = [['Reference', b.ref], ['Guest', b.first_name + ' ' + b.last_name], ['Mobile', b.phone ? '+' + (b.phone_cc || '') + b.phone : ''], ['Email', b.email],
    ['ID', b.id_type ? (ID_TYPES[b.id_type] || b.id_type) + ' · ' + (b.id_number || '') : ''], ['Room', room + ' · ' + b.adults + ' adult(s)'],
    ['Stay', b.check_in + ' → ' + b.check_out + ' (' + b.nights + ' night' + (b.nights > 1 ? 's' : '') + ')'],
    ['Breakfast', bf && bf.days && bf.days.length ? bf.persons + ' person(s) × ' + bf.days.length + ' morning(s) · ' + bf.days.join(', ') : 'No'],
    ['Coupon / offer', b.discount ? (b.discount_label || b.coupon_code || '') + ' · −' + sar(b.discount) + ' SAR' : ''],
    ['Total', sar(b.total) + (atHotel(b) ? ' SAR — NOT PAID, collect at reception' : ' SAR (paid online)')], ['Arrival time', b.arrival_time || ''], ['Guest notes', b.notes || ''], ['Language', b.lang === 'ar' ? 'Arabic' : 'English']]
    .concat(kind === 'guest_cancel' || kind === 'staff_cancel' ? [['Cancelled', (b.cancelled_by || '') + (b.cancel_reason ? ' · ' + b.cancel_reason : '')], ['Refund due', b.refund_due ? sar(b.refund_due) + ' SAR — refund in Payments (Lite)' : '—']] : [])
    .concat(extra ? [[extra.label || 'Request', extra.text || '']] : []).filter(r => r[1]);
  const html = '<!doctype html><html><body style="margin:0;background:#f4f1ee;font-family:Arial,sans-serif"><table width="100%" cellpadding="0" cellspacing="0" style="padding:20px 0"><tr><td align="center">'
    + '<table width="600" cellpadding="0" cellspacing="0" style="max-width:96%;background:#fff;border-radius:10px;overflow:hidden">'
    + '<tr><td style="background:#002E6D;color:#fff;padding:14px 22px;font-size:15px;letter-spacing:.06em">NAS HOTEL · Online booking</td></tr>'
    + '<tr><td style="padding:18px 22px 6px;font-size:19px;font-weight:bold;color:' + head[1] + '">' + head[0] + '</td></tr>'
    + '<tr><td style="padding:6px 22px 16px"><table width="100%" cellpadding="0" cellspacing="0">' + rows.map(r => '<tr><td style="padding:6px 0;color:#6b7280;font-size:14px;width:150px;vertical-align:top">' + escH(r[0]) + '</td><td style="padding:6px 0;font-size:14px;color:#111">' + escH(r[1]) + '</td></tr>').join('') + '</table></td></tr>'
    + '<tr><td style="padding:4px 22px 22px"><a href="https://ops.hotelnas.com.sa/booking-admin/?b=' + b.id + '" style="background:#002E6D;color:#fff;text-decoration:none;padding:11px 22px;border-radius:999px;display:inline-block;font-size:14px">Open in Hotel Ops</a>'
    + (kind === 'confirmed' || kind === 'hotel' ? '<div style="font-size:13px;color:#6b7280;margin-top:10px">' + (kind === 'hotel' ? 'Call the guest to verify the booking and tap “Guest verified”. ' : '') + 'Please enter this booking in Jaras and mark it done in Hotel Ops.</div>' : '') + '</td></tr></table></td></tr></table></body></html>';
  const subject = head[0].replace(/^\S+\s/, '') + (extra && extra.label ? ' (' + extra.label + ')' : '') + ' · ' + b.ref + ' · ' + b.first_name + ' ' + b.last_name + ' · ' + b.check_in;
  let n = 0;
  const errs = [];
  for(const addr of to){ try{ await EMAIL.sendEmail({ to: addr, subject, html }); n++; }catch(e){ const m = String(e && e.message || '').slice(0, 200); errs.push({ to: addr, code: e && e.code, status: e && e.status, message: m }); console.error('staff email', e && e.code, e && e.status, m); }
    await new Promise(r => setTimeout(r, 600)); } // Resend: max 2 requests per second
  staffEmail.lastErrors = errs;
  return n;
}
// Called by payments.js whenever a link changes (PAID / EXPIRED / DISABLED …).
async function onPayLink(l){
  if(!l || l.source !== 'website-booking') return;
  const b = byRef(String(l.source_id || '')); if(!b) return;
  const now = Date.now();
  if(l.status === 'PAID' && (b.status === 'PENDING' || b.status === 'EXPIRED')){
    const t = roomType(b.room_type);
    // Hold ran out before the money arrived? Confirm only if the room is still free.
    let free = true;
    if(b.status === 'EXPIRED' || b.hold_until <= now) for(const n of nightsOf(b.check_in, b.check_out)){ if(!t || soldOn(b.room_type, n, now, b.id) >= t.units){ free = false; break; } }
    const st = free ? 'CONFIRMED' : 'PAID_NO_ROOM';
    const r = db.prepare(`UPDATE bk_bookings SET status=?, confirmed_at=? WHERE id=? AND status IN ('PENDING','EXPIRED')`).run(st, now, b.id);
    if(!r.changes) return;
    AUDIT.logAudit('system', free ? 'booking.confirmed' : 'booking.paid_no_room', 'booking', b.id, `${b.ref} ${sar(b.total)} SAR`);
    await notifyStaff(getBooking(b.id), free ? `New online booking · ${sar(b.total)} SAR` : `⚠ Paid but no room free · refund or move · ${b.ref}`);
    try{ await staffEmail(getBooking(b.id), free ? 'confirmed' : 'paid_no_room'); }catch(e){ console.error('staff email', e && e.message); }
    if(free){ try{ await require('./guest-accounts').bookingConfirmedMail(getBooking(b.id), voucherObj(getBooking(b.id))); }catch(e){ console.error('booking mail', e && e.message); } }
  } else if(['EXPIRED', 'DISABLED', 'CANCELLED'].includes(l.status) && b.status === 'PENDING'){
    db.prepare(`UPDATE bk_bookings SET status='EXPIRED' WHERE id=? AND status='PENDING'`).run(b.id);
  }
}
// New pay-at-hotel booking: push + email to the team, confirmation to the guest.
async function hotelAlerts(id){
  await notifyStaff(getBooking(id), `PAY AT HOTEL · new booking · call guest to verify`);
  try{ await staffEmail(getBooking(id), 'hotel'); }catch(e){ console.error('staff email', e && e.message); }
  const b = getBooking(id);
  if(b.status === 'CONFIRMED') try{ await require('./guest-accounts').bookingConfirmedMail(b, voucherObj(b)); }catch(e){ console.error('booking mail', e && e.message); }
}
let tickBusy = false;
async function tick(){
  if(tickBusy) return; tickBusy = true;
  try{
    // Holds past their time: ask Lite once more before releasing (a payment may have just gone through).
    const late = db.prepare(`SELECT * FROM bk_bookings WHERE status='PENDING' AND hold_until < ?`).all(Date.now());
    for(const b of late){
      const l = b.pay_link_id ? PAY.getLink(b.pay_link_id) : null;
      if(l && l.status === 'ACTIVE' && PAY.isConnected()){ try{ await PAY.refresh(l); }catch(e){} }
      const fresh = getBooking(b.id);
      if(fresh.status === 'PENDING' && fresh.hold_until < Date.now() - 10 * 60000) db.prepare(`UPDATE bk_bookings SET status='EXPIRED' WHERE id=? AND status='PENDING'`).run(b.id);
    }
  }catch(e){ console.error('booking tick', e && e.message); }
  finally{ tickBusy = false; }
}
let timer = null;
function start(){ if(timer) clearInterval(timer); timer = setInterval(tick, 60000); if(timer.unref) timer.unref(); }
PAY.onLinkChange(onPayLink);

/* ---------- public CORS + rate limit ---------- */
const allowedOrigins = () => String(process.env.BOOKING_ALLOWED_ORIGINS || '').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
function sendPublic(req, res, status, obj){
  const body = JSON.stringify(obj);
  const origin = String(req.headers.origin || '');
  const h = { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Vary': 'Origin' };
  if(origin && allowedOrigins().includes(origin)){ h['Access-Control-Allow-Origin'] = origin; h['Access-Control-Allow-Credentials'] = 'true'; }
  res.writeHead(status, h); res.end(body);
}
const hits = new Map();
function limited(key, max, windowMs){
  const now = Date.now(); const list = (hits.get(key) || []).filter(t => now - t < windowMs);
  if(list.length >= max){ hits.set(key, list); return true; }
  list.push(now); hits.set(key, list); return false;
}
setInterval(() => { const now = Date.now(); for(const [k, v] of hits){ const f = v.filter(t => now - t < 3600000); if(f.length) hits.set(k, f); else hits.delete(k); } }, 10 * 60000).unref();

/* ---------- API objects ---------- */
function typeObj(t){ return { code: t.code, nameEn: t.name_en, nameAr: t.name_ar, units: t.units, maxAdults: t.max_adults, baseRate: t.base_rate, weekendRate: t.weekend_rate, active: !!t.active, sort: t.sort }; }
function bookingObj(b){
  return { id: b.id, ref: b.ref, roomType: b.room_type, checkIn: b.check_in, checkOut: b.check_out, nights: b.nights, adults: b.adults,
    guest: { firstName: b.first_name, lastName: b.last_name, phone: b.phone ? '+' + b.phone_cc + b.phone : null, email: b.email, idType: b.id_type ? ID_TYPES[b.id_type] || b.id_type : null, idNumber: b.id_number || null }, notes: b.notes, lang: b.lang,
    nightly: safeJson(b.nightly, []), subtotal: b.subtotal, discount: b.discount, discountLabel: b.discount_label, couponCode: b.coupon_code, tax: b.tax, total: b.total, totalText: sar(b.total), currency: b.currency,
    payMethod: atHotel(b) ? 'HOTEL' : 'ONLINE', verifiedAt: b.verified_at || null, verifiedBy: b.verified_by || null, noShowAt: b.no_show_at || null, noShowBy: b.no_show_by || null,
      canNoShow: canNoShow(b), status: b.status, payLinkId: b.pay_link_id, holdUntil: b.hold_until, createdAt: b.created_at, confirmedAt: b.confirmed_at,
    cancelledAt: b.cancelled_at, cancelledBy: b.cancelled_by, cancelReason: b.cancel_reason, pmsEnteredAt: b.pms_entered_at, pmsEnteredBy: b.pms_entered_by,
    account: !!b.guest_id, cancelledByGuest: !!b.cancelled_by_guest, refundDue: b.refund_due || 0,
    breakfast: safeJson(b.breakfast, null), breakfastTotal: b.breakfast_total || 0, arrivalTime: b.arrival_time || null, requests: safeJson(b.guest_requests, []) };
}
// No-show: pay-at-hotel bookings only, from check-in time (3:00 PM Saudi time) on the arrival day.
const checkInMs = ymd => Date.parse(ymd + 'T15:00:00+03:00');
function canNoShow(b){ return b.status === 'CONFIRMED' && atHotel(b) && Date.now() >= checkInMs(b.check_in); }
function voucherObj(b){
  const S = settingsObj(), t = roomType(b.room_type) || {};
  let freeUntil = null; try{ freeUntil = require('./guest-accounts').freeCancelUntil(b.check_in); }catch(e){}
  const canCancel = b.status === 'CONFIRMED' && freeUntil != null && Date.now() < freeUntil;
  return { ref: b.ref, status: b.status === 'CANCELLED' ? 'cancelled' : 'confirmed', canCancel, cancelledAt: b.cancelled_at || null, refundDue: b.refund_due || 0,
    arrivalTime: b.arrival_time || null, requests: safeJson(b.guest_requests, []), createdAt: b.created_at, confirmedAt: b.confirmed_at, lang: b.lang,
    roomType: b.room_type, roomNameEn: t.name_en, roomNameAr: t.name_ar, checkIn: b.check_in, checkOut: b.check_out, nights: b.nights, adults: b.adults,
    guest: { firstName: b.first_name, lastName: b.last_name, email: b.email, phone: b.phone ? '+' + b.phone_cc + b.phone : null, idType: b.id_type || null, idNumber: b.id_number || null },
    notes: b.notes || null, breakfast: safeJson(b.breakfast, null), breakfastTotal: b.breakfast_total || 0,
    nightly: safeJson(b.nightly, []), subtotal: b.subtotal, discount: b.discount, discountLabel: b.discount_label, couponCode: b.coupon_code,
    tax: b.tax, total: b.total, currency: b.currency, taxIncluded: S.pricesIncludeVat, vatPercent: S.vatPercent,
    freeCancelUntil: freeUntil, policy: policyText(S, atHotel(b)), paidOnline: !atHotel(b), payMethod: atHotel(b) ? 'hotel' : 'online', amountDue: atHotel(b) && b.status === 'CONFIRMED' ? b.total : 0 };
}
function publicQuote(q){
  if(!q.available) return { type: q.type, available: false, reason: q.reason, minNights: q.minNights || undefined };
  return { type: q.type, available: true, nights: q.nights, subtotal: q.subtotal, discount: q.discount, offer: q.discountLabel, couponError: q.couponError || undefined,
    breakfast: q.breakfast || null, breakfastTotal: q.breakfastTotal || 0,
    tax: q.tax, taxIncluded: q.taxIncluded, total: q.total, nightlyAvg: q.nightlyAvg, currency: 'SAR' };
}

/* ---------- admin validation helpers ---------- */
const halalas = v => { if(v === '' || v == null) return null; const n = Math.round(Number(String(v).replace(/,/g, '')) * 100); return Number.isFinite(n) && n >= 100 && n <= 10000000 ? n : NaN; };
const optYmd = v => (v === '' || v == null) ? null : (validYmd(v) ? v : NaN);
const typeList = v => { if(!Array.isArray(v) || !v.length) return null; const ok = v.filter(c => roomType(c)); return ok.length ? JSON.stringify(ok) : null; };
function discountInput(b){
  const kind = b.kind === 'AMT' ? 'AMT' : 'PCT';
  const value = kind === 'PCT' ? Math.round(Number(b.value)) : halalas(b.value);
  if(kind === 'PCT' && !(value >= 1 && value <= 90)) return { error: 'Percent must be between 1 and 90.' };
  if(kind === 'AMT' && !(value >= 100)) return { error: 'Enter the discount amount in SAR.' };
  return { kind, value };
}

function calendarNight(t,d,now,weekend){
  const limit=nightLimit(t,d), sold=soldOn(t.code,d,now);
  const rate=nightRate(t,d,weekend), closed=closedOn(t.code,d);
  const rangeClosed=closed && !!db.prepare('SELECT 1 FROM bk_closures WHERE (room_type IS NULL OR room_type=?) AND from_date<=? AND to_date>=? AND (room_type IS NULL OR from_date<>to_date)').get(t.code,d,d);
  return {type:t.code,limit,sold,baseUnits:t.units,rangeClosed,minNights:rate.minNights,rate:rate.rate,left:closed?null:Math.max(0,limit-sold)};
}
function register({ route, authenticate, sendJSON, readBody }){
  const me = (req, res, perm) => {
    const a = authenticate(req); if(!a){ sendJSON(res, 401, { error: 'Not authenticated.' }); return null; }
    if(perm && !PERMS.can(a.user, perm)){ sendJSON(res, 403, { error: 'You do not have access to this part of Online Booking.' }); return null; }
    return a.user;
  };
  const ip = req => String((process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '');

  /* ===== public (website) ===== */
  route('GET', /^\/api\/guest\/booking\/config$/, async (req, res) => {
    const S = settingsObj();
    sendPublic(req, res, 200, { open: S.open && PAY.isConnected(), currency: 'SAR', maxNights: S.maxNights, maxAdvanceDays: S.maxAdvanceDays,
      taxIncluded: S.pricesIncludeVat, vatPercent: S.vatPercent, extraFeePercent: S.extraFeePercent,
      policy: policyText(S, S.payAtHotel), payAtHotel: S.payAtHotel, breakfast: { on: S.breakfastOn && S.breakfastPrice > 0, price: S.breakfastPrice }, roomTypes: activeTypes().map(t => ({ code: t.code, nameEn: t.name_en, nameAr: t.name_ar, maxAdults: t.max_adults })) });
  });
  route('GET', /^\/api\/guest\/booking\/availability$/, async (req, res) => {
    if(limited('av:' + ip(req), 120, 10 * 60000)) return sendPublic(req, res, 429, { error: 'too_many' });
    const S = settingsObj(); if(!S.open || !PAY.isConnected()) return sendPublic(req, res, 409, { error: 'closed' });
    const p = new URL(req.url, 'http://x').searchParams;
    const checkIn = p.get('checkIn'), checkOut = p.get('checkOut'), adults = Math.max(1, Math.min(8, parseInt(p.get('adults'), 10) || 1));
    const bad = stayCheck(checkIn, checkOut); if(bad) return sendPublic(req, res, 400, { error: bad });
    const now = Date.now();
    sendPublic(req, res, 200, { currency: 'SAR', checkIn, checkOut, adults, rooms: activeTypes().map(t => publicQuote(quote(t, { checkIn, checkOut, adults }, now))) });
  });
  // Price for one room with an optional coupon (the website's "Apply" button).
  route('POST', /^\/api\/guest\/booking\/quote$/, async (req, res) => {
    if(limited('q:' + ip(req), 40, 10 * 60000)) return sendPublic(req, res, 429, { error: 'too_many' });
    const S = settingsObj(); if(!S.open || !PAY.isConnected()) return sendPublic(req, res, 409, { error: 'closed' });
    const b = await readBody(req);
    const bad = stayCheck(b.checkIn, b.checkOut); if(bad) return sendPublic(req, res, 400, { error: bad });
    const t = roomType(String(b.roomType || '')); if(!t || !t.active) return sendPublic(req, res, 400, { error: 'room_invalid' });
    const qa = Math.max(1, parseInt(b.adults, 10) || 1);
    const bf = parseBreakfast(b.breakfast, b.checkIn, b.checkOut, qa, S); if(bf.error) return sendPublic(req, res, 400, { error: bf.error });
    const q = quote(t, { checkIn: b.checkIn, checkOut: b.checkOut, adults: qa, coupon: String(b.coupon || '').slice(0, 30), phone: normPhone(b.phone), breakfast: bf.value }, Date.now());
    sendPublic(req, res, 200, publicQuote(q));
  });
  route('POST', /^\/api\/guest\/booking\/bookings$/, async (req, res) => {
    const who = ip(req);
    if(limited('bk:' + who, 10, 30 * 60000)) return sendPublic(req, res, 429, { error: 'too_many' });
    const S = settingsObj(); if(!S.open || !PAY.isConnected()) return sendPublic(req, res, 409, { error: 'closed' });
    const b = await readBody(req);
    const bad = stayCheck(b.checkIn, b.checkOut); if(bad) return sendPublic(req, res, 400, { error: bad });
    const t = roomType(String(b.roomType || '')); if(!t || !t.active) return sendPublic(req, res, 400, { error: 'room_invalid' });
    const g = b.guest || {};
    const first = cleanName(g.firstName), last = cleanName(g.lastName), phone = normPhone(g.phone), email = String(g.email || '').trim().toLowerCase();
    if(first.length < 2 || last.length < 2 || !phone || !emailOk(email)) return sendPublic(req, res, 400, { error: 'guest_invalid' });
    const idType = ID_TYPES[g.idType] ? g.idType : null, idNumber = idType ? cleanId(idType, g.idNumber) : null;
    if(!idType || !idNumber) return sendPublic(req, res, 400, { error: 'id_invalid' });
    if(b.agree !== true) return sendPublic(req, res, 400, { error: 'agree_required' });
    const adults = Math.max(1, parseInt(b.adults, 10) || 1), lang = b.lang === 'ar' ? 'ar' : 'en';
    // Return address after payment: only our own website.
    let returnUrl = null;
    try{ const u = new URL(String(b.returnUrl || '')); if(u.protocol === 'https:' && allowedOrigins().includes(u.origin)) returnUrl = u.origin + u.pathname; }catch(e){}
    if(!returnUrl) return sendPublic(req, res, 400, { error: 'return_invalid' });
    const hotelPay = b.payMethod === 'hotel';
    if(b.payMethod !== undefined && !['online', 'hotel'].includes(b.payMethod)) return sendPublic(req, res, 400, { error: 'pay_method_invalid' });
    if(hotelPay && !S.payAtHotel) return sendPublic(req, res, 409, { error: 'pay_at_hotel_unavailable' });
    const now = Date.now(), ref = newRef(), vtoken = crypto.randomBytes(18).toString('base64url');
    // Price + availability check and the insert run in one synchronous step,
    // so two guests can never take the last room at the same moment.
    const bf = parseBreakfast(b.breakfast, b.checkIn, b.checkOut, adults, S); if(bf.error) return sendPublic(req, res, 400, { error: bf.error });
    const q = quote(t, { checkIn: b.checkIn, checkOut: b.checkOut, adults, coupon: String(b.coupon || '').slice(0, 30), phone, breakfast: bf.value }, now);
    if(!q.available) return sendPublic(req, res, 409, { error: q.reason, minNights: q.minNights });
    if(b.coupon && q.couponError && q.couponError !== 'coupon_offer_better') return sendPublic(req, res, 409, { error: q.couponError });
    if(Number.isInteger(b.expectedTotal) && b.expectedTotal !== q.total) return sendPublic(req, res, 409, { error: 'price_changed', total: q.total });
    // No money is taken, so one guest cannot hold many rooms.
    if(hotelPay && db.prepare(`SELECT COUNT(*) n FROM bk_bookings WHERE status='CONFIRMED' AND pay_method='HOTEL' AND check_out > ? AND ((phone_cc=? AND phone=?) OR email=?)`).get(todayYmd(), phone.cc, phone.number, email).n >= HOTEL_MAX_ACTIVE)
      return sendPublic(req, res, 409, { error: 'pay_at_hotel_limit' });
    const info = db.prepare(`INSERT INTO bk_bookings (ref, room_type, check_in, check_out, nights, adults, first_name, last_name, phone_cc, phone, email, id_type, id_number, notes, lang, nightly, subtotal, discount, discount_label, offer_id, coupon_id, coupon_code, tax, total, currency, created_at, ip, breakfast, breakfast_total, status, hold_until, pay_method, confirmed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'SAR',?,?,?,?,?,?,?,?)`).run(ref, t.code, b.checkIn, b.checkOut, q.nights, adults, first, last, phone.cc, phone.number, email, idType, idNumber,
      String(b.notes || '').replace(/[<>]/g, '').trim().slice(0, 500) || null, lang, JSON.stringify(q.nightly), q.subtotal, q.discount, q.discountLabel ? (lang === 'ar' ? q.discountLabel.ar : q.discountLabel.en) : null,
      q.offerId, q.couponId, q.couponCode, q.tax, q.total, now, who.slice(0, 60), q.breakfast ? JSON.stringify(q.breakfast) : null, q.breakfastTotal || 0,
      hotelPay ? 'CONFIRMED' : 'PENDING', hotelPay ? null : now + HOLD_MS, hotelPay ? 'HOTEL' : 'ONLINE', hotelPay ? now : null);
    db.prepare('UPDATE bk_bookings SET voucher_token=? WHERE ref=?').run(vtoken, ref);
    const id = Number(info.lastInsertRowid);
    const linkGuest = () => { try{ const gid = require('./guest-accounts').guestIdFromReq(req); if(gid) db.prepare('UPDATE bk_bookings SET guest_id=? WHERE id=?').run(gid, id); }catch(e){} };
    const backUrl = returnUrl + '?lang=' + lang + '&booking=' + ref + '&vt=' + vtoken;
    if(hotelPay){
      linkGuest();
      AUDIT.logAudit('website', 'booking.confirmed_pay_at_hotel', 'booking', id, `${ref} ${t.code} ${b.checkIn}→${b.checkOut} ${sar(q.total)} SAR`);
      sendPublic(req, res, 201, { ref, status: 'confirmed', payMethod: 'hotel', confirmationUrl: backUrl, total: q.total });
      // Alerts go out after the guest has the answer: a slow or failing email never delays or undoes the booking.
      hotelAlerts(id).catch(e => console.error('pay at hotel alerts', e && e.message));
      return;
    }
    let link;
    try{
      link = await PAY.createInternal({ purpose: 'BOOKING', amount: q.total, guestName: first + ' ' + last,
        description: `NAS Hotel · ${t.name_en} · ${q.nights} night${q.nights > 1 ? 's' : ''} · ${b.checkIn} to ${b.checkOut}${q.breakfast ? ` · breakfast ${q.breakfast.persons}×${q.breakfast.days.length}` : ''} · ${ref}`,
        expiresHours: 1, source: 'website-booking', sourceId: ref, redirectUrl: backUrl });
    }catch(e){
      db.prepare(`UPDATE bk_bookings SET status='FAILED' WHERE id=?`).run(id);
      console.error('booking: payment link failed', e && e.message);
      return sendPublic(req, res, 502, { error: 'payment_unavailable' });
    }
    db.prepare('UPDATE bk_bookings SET pay_link_id=? WHERE id=?').run(link.id, id);
    linkGuest();
    AUDIT.logAudit('website', 'booking.created', 'booking', id, `${ref} ${t.code} ${b.checkIn}→${b.checkOut} ${sar(q.total)} SAR`);
    sendPublic(req, res, 201, { ref, paymentUrl: link.hosted_url, total: q.total, holdUntil: now + HOLD_MS });
  });
  // Status after the guest comes back from Lite. Asks Lite first if still waiting.
  route('GET', /^\/api\/guest\/booking\/bookings\/(NB-[A-Z0-9]{8})\/status$/, async (req, res, p) => {
    if(limited('st:' + ip(req), 60, 10 * 60000)) return sendPublic(req, res, 429, { error: 'too_many' });
    let b = byRef(p[0]); if(!b) return sendPublic(req, res, 404, { error: 'not_found' });
    if(b.status === 'PENDING' && b.pay_link_id){ const l = PAY.getLink(b.pay_link_id); if(l && l.status === 'ACTIVE'){ try{ await PAY.refresh(l); }catch(e){} } b = byRef(p[0]); }
    const map = { CONFIRMED: 'confirmed', PENDING: 'pending', EXPIRED: 'expired', FAILED: 'failed', CANCELLED: 'cancelled', NO_SHOW: 'cancelled', PAID_NO_ROOM: 'paid_review' };
    sendPublic(req, res, 200, { status: map[b.status] || 'pending', ref: b.ref, checkIn: b.check_in, checkOut: b.check_out, roomType: b.room_type, payMethod: atHotel(b) ? 'hotel' : 'online', total: b.status === 'CONFIRMED' ? b.total : undefined });
  });
  // Printable confirmation (voucher): needs the secret token from the guest's return link or email.
  route('GET', /^\/api\/guest\/booking\/bookings\/(NB-[A-Z0-9]{8})\/voucher$/, async (req, res, p) => {
    if(limited('vc:' + ip(req), 60, 10 * 60000)) return sendPublic(req, res, 429, { error: 'too_many' });
    const tok = String(new URL(req.url, 'http://x').searchParams.get('t') || '');
    const b = byRef(p[0]);
    const ok = b && b.voucher_token && tok.length === b.voucher_token.length && crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(b.voucher_token));
    if(!ok) return sendPublic(req, res, 404, { error: 'not_found' });
    if(b.status !== 'CONFIRMED' && !(b.status === 'CANCELLED' && b.confirmed_at)) return sendPublic(req, res, 409, { error: 'not_confirmed', status: b.status });
    sendPublic(req, res, 200, voucherObj(b));
  });
  /* ----- Manage booking (secret link from the confirmation email / return page; no account needed) ----- */
  const manageAuth = (b, tok) => !!(b && b.voucher_token && typeof tok === 'string' && tok.length === b.voucher_token.length && crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(b.voucher_token)));
  route('POST', /^\/api\/guest\/booking\/bookings\/(NB-[A-Z0-9]{8})\/cancel$/, async (req, res, p) => {
    if(limited('mc:' + ip(req), 10, 30 * 60000)) return sendPublic(req, res, 429, { error: 'too_many' });
    const body = await readBody(req); const b = byRef(p[0]);
    if(!manageAuth(b, body.t)) return sendPublic(req, res, 404, { error: 'not_found' });
    if(b.status !== 'CONFIRMED') return sendPublic(req, res, 409, { error: 'not_active' });
    const GA = require('./guest-accounts');
    if(Date.now() >= GA.freeCancelUntil(b.check_in)) return sendPublic(req, res, 409, { error: 'cancel_window_passed' });
    const r = db.prepare(`UPDATE bk_bookings SET status='CANCELLED', cancelled_at=?, cancelled_by=?, cancel_reason=?, cancelled_by_guest=1, refund_due=? WHERE id=? AND status='CONFIRMED'`)
      .run(Date.now(), 'Guest (manage link)', String(body.reason || 'Cancelled by the guest (free cancellation)').replace(/[<>]/g, '').trim().slice(0, 200) || 'Cancelled by the guest', atHotel(b) ? 0 : b.total, b.id);
    if(!r.changes) return sendPublic(req, res, 409, { error: 'not_active' });
    AUDIT.logAudit('website', 'booking.guest_cancel', 'booking', b.id, `${b.ref} ${atHotel(b) ? 'pay at hotel, nothing to refund' : 'refund due ' + sar(b.total) + ' SAR'} (manage link)`);
    const nb = getBooking(b.id);
    try{ await notifyStaff(nb, `Guest cancelled ${b.ref} · ${atHotel(b) ? 'pay at hotel, no refund' : 'refund ' + sar(b.total) + ' SAR due'}`); }catch(e){}
    try{ await staffEmail(nb, 'guest_cancel'); }catch(e){}
    try{ await GA.bookingCancelledMail(nb); }catch(e){}
    sendPublic(req, res, 200, voucherObj(nb));
  });
  // Requests the hotel handles by hand: change dates, arrival time, special request, add breakfast.
  route('POST', /^\/api\/guest\/booking\/bookings\/(NB-[A-Z0-9]{8})\/request$/, async (req, res, p) => {
    if(limited('mr:' + ip(req), 12, 30 * 60000)) return sendPublic(req, res, 429, { error: 'too_many' });
    const body = await readBody(req); const b = byRef(p[0]);
    if(!manageAuth(b, body.t)) return sendPublic(req, res, 404, { error: 'not_found' });
    if(b.status !== 'CONFIRMED') return sendPublic(req, res, 409, { error: 'not_active' });
    const kind = ['dates', 'arrival', 'special', 'breakfast'].includes(body.kind) ? body.kind : null; if(!kind) return sendPublic(req, res, 400, { error: 'request_invalid' });
    const msg = String(body.message || '').replace(/[<>]/g, '').trim().slice(0, 600);
    let text, label;
    if(kind === 'arrival'){
      const at = String(body.arrivalTime || ''); if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) return sendPublic(req, res, 400, { error: 'request_invalid' });
      db.prepare('UPDATE bk_bookings SET arrival_time=? WHERE id=?').run(at, b.id); label = 'Arrival time'; text = at + (msg ? ' · ' + msg : '');
    } else if(kind === 'dates'){
      const ci = String(body.checkIn || ''), co = String(body.checkOut || '');
      if(!validYmd(ci) || !validYmd(co) || co <= ci) return sendPublic(req, res, 400, { error: 'request_invalid' });
      label = 'Change dates request'; text = 'New dates wanted: ' + ci + ' → ' + co + (msg ? ' · ' + msg : '') + ' (not changed yet — please check availability and contact the guest)';
    } else {
      if(msg.length < 2) return sendPublic(req, res, 400, { error: 'request_invalid' });
      label = kind === 'breakfast' ? 'Add breakfast request' : 'Special request'; text = msg;
    }
    const list = safeJson(b.guest_requests, []); list.push({ kind, text, at: Date.now() });
    db.prepare('UPDATE bk_bookings SET guest_requests=? WHERE id=?').run(JSON.stringify(list.slice(-30)), b.id);
    AUDIT.logAudit('website', 'booking.guest_request', 'booking', b.id, `${b.ref} ${kind}`);
    const nb = getBooking(b.id);
    try{ await notifyStaff(nb, `Guest request · ${label} · ${b.ref}`); }catch(e){}
    try{ await staffEmail(nb, 'request', { label, text }); }catch(e){}
    sendPublic(req, res, 200, voucherObj(nb));
  });
  route('POST', /^\/api\/guest\/booking\/bookings\/(NB-[A-Z0-9]{8})\/resend$/, async (req, res, p) => {
    if(limited('ms:' + ip(req), 3, 60 * 60000)) return sendPublic(req, res, 429, { error: 'too_many' });
    const body = await readBody(req); const b = byRef(p[0]);
    if(!manageAuth(b, body.t)) return sendPublic(req, res, 404, { error: 'not_found' });
    if(b.status !== 'CONFIRMED') return sendPublic(req, res, 409, { error: 'not_active' });
    try{ await require('./guest-accounts').bookingConfirmedMail(b, voucherObj(b)); }catch(e){ return sendPublic(req, res, 502, { error: 'email_failed' }); }
    sendPublic(req, res, 200, { ok: true });
  });
  // "Manage booking" without the link: reference + email → we email the secret link (never shown on screen).
  route('POST', /^\/api\/guest\/booking\/manage-link$/, async (req, res) => {
    if(limited('ml:' + ip(req), 6, 30 * 60000)) return sendPublic(req, res, 429, { error: 'too_many' });
    const body = await readBody(req);
    const ref = String(body.ref || '').trim().toUpperCase(), email = String(body.email || '').trim().toLowerCase();
    const b = /^NB-[A-Z0-9]{8}$/.test(ref) ? byRef(ref) : null;
    if(b && b.voucher_token && b.email && b.email.toLowerCase() === email && (b.status === 'CONFIRMED' || b.status === 'CANCELLED') && !limited('mlr:' + ref, 3, 60 * 60000)){
      try{ await require('./guest-accounts').manageLinkMail(b); }catch(e){}
    }
    sendPublic(req, res, 200, { ok: true }); // same answer either way
  });

  /* ===== staff (Booking Manager page) ===== */
  const TO_VERIFY = `pay_method='HOTEL' AND status='CONFIRMED' AND verified_at IS NULL AND check_out >= date('now','+3 hours')`; // hotel time
  route('GET', /^\/api\/booking\/admin$/, async (req, res) => {
    const u = me(req, res, 'booking.view'); if(!u) return;
    const now = Date.now(), today = todayYmd();
    const types = db.prepare('SELECT * FROM bk_room_types ORDER BY sort, code').all();
    const cfg = settingsObj();
    const requested = new URL(req.url, 'http://x').searchParams.get('start');
    const start = validYmd(requested) && requested >= today && requested <= addDays(today, cfg.maxAdvanceDays) ? requested : today;
    const days = [];
    for(let i = 0; i < 21; i++){
      const d = addDays(start, i);
      days.push({date:d,rooms:types.map(t=>calendarNight(t,d,now,cfg.weekendDays))});
    }
    const k = {
      confirmedToday: db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(total),0) s FROM bk_bookings WHERE status='CONFIRMED' AND confirmed_at >= ?`).get(Date.parse(today + 'T00:00:00Z') - 3 * 3600000),
      arrivalsToday: db.prepare(`SELECT COUNT(*) n FROM bk_bookings WHERE status='CONFIRMED' AND check_in=?`).get(today).n,
      notInPms: db.prepare(`SELECT COUNT(*) n FROM bk_bookings WHERE status='CONFIRMED' AND pms_entered_at IS NULL`).get().n,
      needsReview: db.prepare(`SELECT COUNT(*) n FROM bk_bookings WHERE status='PAID_NO_ROOM' OR refund_due > 0`).get().n,
      toVerify: db.prepare(`SELECT COUNT(*) n FROM bk_bookings WHERE ${TO_VERIFY}`).get().n,
    };
    sendJSON(res, 200, {
      user: { name: u.name, role: u.role }, can: { act: PERMS.can(u, 'booking.act'), rates: PERMS.can(u, 'booking.rates'), offers: PERMS.can(u, 'booking.offers') },
      liteConnected: PAY.isConnected(), allowedOrigins: allowedOrigins(), settings: settingsObj(), types: types.map(typeObj), days,
      rates: db.prepare('SELECT * FROM bk_rates WHERE to_date >= ? ORDER BY from_date, room_type').all(today),
      closures: db.prepare('SELECT * FROM bk_closures WHERE to_date >= ? ORDER BY from_date').all(today),
      offers: db.prepare('SELECT * FROM bk_offers ORDER BY active DESC, id DESC').all().map(o => Object.assign(o, { room_types: safeJson(o.room_types, null) })),
      coupons: db.prepare('SELECT * FROM bk_coupons ORDER BY active DESC, id DESC').all().map(c => Object.assign(c, { room_types: safeJson(c.room_types, null), uses: couponUses(c, now) })),
      kpis: { confirmedToday: k.confirmedToday.n, confirmedTodayText: sar(k.confirmedToday.s), arrivalsToday: k.arrivalsToday, notInPms: k.notInPms, needsReview: k.needsReview, toVerify: k.toVerify },
    });
  });
  route('GET', /^\/api\/booking\/admin\/bookings$/, async (req, res) => {
    const u = me(req, res, 'booking.view'); if(!u) return;
    const f = new URL(req.url, 'http://x').searchParams.get('filter') || 'UPCOMING';
    const today = todayYmd();
    const where = { UPCOMING: `status IN ('CONFIRMED','PAID_NO_ROOM') AND check_out >= '${today}'`, TODO: `(status='CONFIRMED' AND pms_entered_at IS NULL) OR status='PAID_NO_ROOM' OR refund_due > 0 OR (${TO_VERIFY})`, HOTEL: `pay_method='HOTEL' AND status='CONFIRMED' AND check_out >= '${today}'`,
      PENDING: `status='PENDING'`, ALL: '1=1', CANCELLED: `status IN ('CANCELLED','NO_SHOW','EXPIRED','FAILED')` }[f] || '1=1';
    const order = f === 'UPCOMING' || f === 'HOTEL' ? 'check_in, id' : 'id DESC';
    sendJSON(res, 200, { bookings: db.prepare(`SELECT * FROM bk_bookings WHERE ${where} ORDER BY ${order} LIMIT 300`).all().map(bookingObj) });
  });
  route('POST', /^\/api\/booking\/admin\/bookings\/(\d+)\/pms$/, async (req, res, p) => {
    const u = me(req, res, 'booking.act'); if(!u) return;
    const b = getBooking(Number(p[0])); if(!b) return sendJSON(res, 404, { error: 'Not found.' });
    if(b.status !== 'CONFIRMED') return sendJSON(res, 409, { error: 'Only a confirmed booking can be marked as entered in Jaras.' });
    db.prepare('UPDATE bk_bookings SET pms_entered_at=?, pms_entered_by=? WHERE id=?').run(Date.now(), u.name, b.id);
    AUDIT.logAudit(u.id, 'booking.pms_entered', 'booking', b.id, b.ref);
    sendJSON(res, 200, { booking: bookingObj(getBooking(b.id)) });
  });
  route('POST', /^\/api\/booking\/admin\/bookings\/(\d+)\/cancel$/, async (req, res, p) => {
    const u = me(req, res, 'booking.act'); if(!u) return;
    const b = getBooking(Number(p[0])); if(!b) return sendJSON(res, 404, { error: 'Not found.' });
    const body = await readBody(req); const reason = String(body.reason || '').trim().slice(0, 200);
    if(!reason) return sendJSON(res, 400, { error: 'Enter a reason.' });
    if(!['CONFIRMED', 'PAID_NO_ROOM'].includes(b.status)) return sendJSON(res, 409, { error: 'This booking is not active.' });
    db.prepare(`UPDATE bk_bookings SET status='CANCELLED', cancelled_at=?, cancelled_by=?, cancel_reason=? WHERE id=?`).run(Date.now(), u.name, reason, b.id);
    AUDIT.logAudit(u.id, 'booking.cancel', 'booking', b.id, `${b.ref} · ${reason}`);
    try{ await staffEmail(getBooking(b.id), 'staff_cancel'); }catch(e){}
    sendJSON(res, 200, { booking: bookingObj(getBooking(b.id)), note: atHotel(b) ? 'The room is free again. Nothing was paid online, so there is no refund.' : 'The room is free again. Any refund is done in Payments (Refund), by someone allowed to refund.' });
  });
  // Pay at hotel: reception called the guest and the booking is real.
  route('POST', /^\/api\/booking\/admin\/bookings\/(\d+)\/verified$/, async (req, res, p) => {
    const u = me(req, res, 'booking.act'); if(!u) return;
    const b = getBooking(Number(p[0])); if(!b) return sendJSON(res, 404, { error: 'Not found.' });
    const r = db.prepare(`UPDATE bk_bookings SET verified_at=?, verified_by=? WHERE id=? AND pay_method='HOTEL' AND status='CONFIRMED' AND verified_at IS NULL`).run(Date.now(), u.name, b.id);
    if(!r.changes) return sendJSON(res, 409, { error: 'Only a confirmed pay-at-hotel booking that is not verified yet can be marked as verified.' });
    AUDIT.logAudit(u.id, 'booking.verified', 'booking', b.id, b.ref);
    sendJSON(res, 200, { booking: bookingObj(getBooking(b.id)) });
  });
  // Pay at hotel: the guest did not arrive. The remaining nights can be sold again.
  route('POST', /^\/api\/booking\/admin\/bookings\/(\d+)\/no-show$/, async (req, res, p) => {
    const u = me(req, res, 'booking.act'); if(!u) return;
    const b = getBooking(Number(p[0])); if(!b) return sendJSON(res, 404, { error: 'Not found.' });
    if(!atHotel(b) || b.status !== 'CONFIRMED') return sendJSON(res, 409, { error: 'Only a confirmed pay-at-hotel booking can be marked as a no-show.' });
    if(!canNoShow(b)) return sendJSON(res, 409, { error: 'A no-show can be marked from 3:00 PM on the arrival day.' });
    const r = db.prepare(`UPDATE bk_bookings SET status='NO_SHOW', no_show_at=?, no_show_by=? WHERE id=? AND status='CONFIRMED'`).run(Date.now(), u.name, b.id);
    if(!r.changes) return sendJSON(res, 409, { error: 'This booking is not active.' });
    AUDIT.logAudit(u.id, 'booking.no_show', 'booking', b.id, b.ref);
    sendJSON(res, 200, { booking: bookingObj(getBooking(b.id)) });
  });

  route('POST', /^\/api\/booking\/admin\/bookings\/(\d+)\/refunded$/, async (req, res, p) => {
    const u = me(req, res, 'booking.act'); if(!u) return;
    const b = getBooking(Number(p[0])); if(!b) return sendJSON(res, 404, { error: 'Not found.' });
    if(!(b.refund_due > 0)) return sendJSON(res, 409, { error: 'No refund is due on this booking.' });
    db.prepare('UPDATE bk_bookings SET refund_due=0 WHERE id=?').run(b.id);
    AUDIT.logAudit(u.id, 'booking.refund_done', 'booking', b.id, `${b.ref} ${sar(b.refund_due)} SAR`);
    sendJSON(res, 200, { booking: bookingObj(getBooking(b.id)) });
  });

  // ---- rates & settings (booking.rates)
  route('PUT', /^\/api\/booking\/admin\/settings$/, async (req, res) => {
    const u = me(req, res, 'booking.rates'); if(!u) return;
    const b = await readBody(req), set = {};
    if(b.open !== undefined){
      if(b.open === true){
        if(!PAY.isConnected()) return sendJSON(res, 409, { error: 'Connect Lite first (LITE_API_KEY in Railway).' });
        if(!activeTypes().some(t => t.units > 0 && t.base_rate)) return sendJSON(res, 409, { error: 'Enter rooms for sale and a price for at least one room type first.' });
        const pe = b.policyEn !== undefined ? String(b.policyEn) : setting('policy_en'), pa = b.policyAr !== undefined ? String(b.policyAr) : setting('policy_ar');
        if(!pe.trim() || !pa.trim()) return sendJSON(res, 409, { error: 'Enter the booking & cancellation policy in English and Arabic first.' });
      }
      set.open = b.open === true ? '1' : '0';
    }
    if(b.payAtHotel !== undefined){
      const he = b.hotelPolicyEn !== undefined ? String(b.hotelPolicyEn) : setting('hotel_policy_en'), ha = b.hotelPolicyAr !== undefined ? String(b.hotelPolicyAr) : setting('hotel_policy_ar');
      if(b.payAtHotel === true && (!he.trim() || !ha.trim())) return sendJSON(res, 409, { error: 'Enter the pay-at-hotel policy in English and Arabic first.' });
      set.pay_at_hotel = b.payAtHotel === true ? '1' : '0';
    }
    if(Array.isArray(b.weekendDays)) set.weekend_days = JSON.stringify([...new Set(b.weekendDays.map(Number).filter(n => n >= 0 && n <= 6))].sort());
    if(b.pricesIncludeVat !== undefined) set.prices_include_vat = b.pricesIncludeVat ? '1' : '0';
    if(b.notifyEmails !== undefined){ const l = notifyList(Array.isArray(b.notifyEmails) ? b.notifyEmails.join(',') : b.notifyEmails); set.notify_emails = l.join(','); }
    if(b.breakfastOn !== undefined) set.breakfast_on = b.breakfastOn ? '1' : '0';
    if(b.breakfastPrice !== undefined){ const h = halalas(b.breakfastPrice); if(!(h >= 100 && h <= 50000)) return sendJSON(res, 400, { error: 'Breakfast price must be between 1 and 500 SAR.' }); set.breakfast_price = String(h); }
    for(const [k, key, lo, hi] of [['vatPercent', 'vat_percent', 0, 30], ['extraFeePercent', 'extra_fee_percent', 0, 20], ['maxNights', 'max_nights', 1, 90], ['maxAdvanceDays', 'max_advance_days', 1, 730], ['sameDayCutoffHour', 'same_day_cutoff_hour', 0, 24]]){
      if(b[k] === undefined) continue;
      const n = Number(b[k]); if(!Number.isFinite(n) || n < lo || n > hi) return sendJSON(res, 400, { error: `${k} must be between ${lo} and ${hi}.` });
      set[key] = String(n);
    }
    for(const [k, key, max] of [['extraFeeLabelEn', 'extra_fee_label_en', 60], ['extraFeeLabelAr', 'extra_fee_label_ar', 60], ['policyEn', 'policy_en', 3000], ['policyAr', 'policy_ar', 3000], ['hotelPolicyEn', 'hotel_policy_en', 2000], ['hotelPolicyAr', 'hotel_policy_ar', 2000]]){
      if(b[k] !== undefined) set[key] = String(b[k]).replace(/[<>]/g, '').trim().slice(0, max);
    }
    const up = db.prepare('INSERT INTO bk_settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
    for(const [k, v] of Object.entries(set)) up.run(k, v);
    AUDIT.logAudit(u.id, 'booking.settings', 'booking_settings', 'settings', Object.entries(set).map(([k, v]) => k + '=' + (k.includes('policy') ? '(text)' : v)).join(', ').slice(0, 480));
    sendJSON(res, 200, { settings: settingsObj() });
  });
  route('PUT', /^\/api\/booking\/admin\/types\/([a-z]+)$/, async (req, res, p) => {
    const u = me(req, res, 'booking.rates'); if(!u) return;
    const t = roomType(p[0]); if(!t) return sendJSON(res, 404, { error: 'Unknown room type.' });
    const b = await readBody(req);
    const units = b.units === undefined ? t.units : parseInt(b.units, 10);
    const maxAdults = b.maxAdults === undefined ? t.max_adults : parseInt(b.maxAdults, 10);
    const base = b.baseRate === undefined ? t.base_rate : halalas(b.baseRate);
    const we = b.weekendRate === undefined ? t.weekend_rate : halalas(b.weekendRate);
    if(!(units >= 0 && units <= 500)) return sendJSON(res, 400, { error: 'Rooms for sale must be 0–500.' });
    if(!(maxAdults >= 1 && maxAdults <= 8)) return sendJSON(res, 400, { error: 'Max adults must be 1–8.' });
    if(Number.isNaN(base) || Number.isNaN(we)) return sendJSON(res, 400, { error: 'Prices must be between 1 and 100,000 SAR.' });
    const nameEn = b.nameEn === undefined ? t.name_en : String(b.nameEn).replace(/[<>]/g, '').trim().slice(0, 60);
    const nameAr = b.nameAr === undefined ? t.name_ar : String(b.nameAr).replace(/[<>]/g, '').trim().slice(0, 60);
    if(!nameEn || !nameAr) return sendJSON(res, 400, { error: 'Enter the English and Arabic names.' });
    const active = b.active === undefined ? t.active : (b.active ? 1 : 0);
    db.prepare('UPDATE bk_room_types SET name_en=?, name_ar=?, units=?, max_adults=?, base_rate=?, weekend_rate=?, active=?, updated_by=?, updated_at=? WHERE code=?')
      .run(nameEn, nameAr, units, maxAdults, base, we, active, u.id, Date.now(), t.code);
    AUDIT.logAudit(u.id, 'booking.type', 'booking_type', t.code, `units ${t.units}→${units}, rate ${t.base_rate == null ? '—' : sar(t.base_rate)}→${base == null ? '—' : sar(base)}, weekend ${t.weekend_rate == null ? '—' : sar(t.weekend_rate)}→${we == null ? '—' : sar(we)}, active ${active}`);
    sendJSON(res, 200, { type: typeObj(roomType(t.code)) });
  });
  route('POST', /^\/api\/booking\/admin\/calendar$/, async (req,res) => {
    const u=me(req,res,'booking.rates'); if(!u) return;
    const changes=(await readBody(req))?.changes;
    const fail=(error,status=400)=>sendJSON(res,status,{error});
    if(!Array.isArray(changes)||!changes.length||changes.length>100) return fail('Invalid change list.');
    const now=Date.now(), today=todayYmd(), cfg=settingsObj(), seen=new Set(), plan=[];
    for(const item of changes){
      const {code,date,before,values}=item||{};
      const t=typeof code==='string' && roomType(code), key=code+'@'+date;
      if(!t || !t.active || !validYmd(date) || date<today || date>addDays(today,cfg.maxAdvanceDays) ||
         seen.has(key) || !before || !values || !Object.keys(values).length ||
         Object.keys(values).some(k=>!['available','rate','min','stop'].includes(k))) return fail('Invalid calendar cell.');
      seen.add(key);
      const state=calendarNight(t,date,now,cfg.weekendDays);
      if(['limit','sold','rate','minNights','left','rangeClosed','baseUnits'].some(k=>before[k]!==state[k]))
        return fail('Availability or rates changed. Cancel edits and reload the calendar.',409);
      const {available,rate,min,stop}=values;
      if(available!==undefined && (!Number.isInteger(available)||available<0||available+state.sold>45))
        return fail('Check the room count including existing bookings.');
      if(rate!==undefined && (!Number.isInteger(rate)||rate<100||rate>10000000)) return fail('Invalid nightly rate.');
      if(min!==undefined && (!Number.isInteger(min)||min<1||min>30)) return fail('Minimum stay must be 1–30 nights.');
      if(stop!==undefined && (typeof stop!=='boolean'||state.rangeClosed)) return fail('Manage this closure in Rooms & prices.');
      plan.push({code,date,values,state});
    }
    db.exec('SAVEPOINT calendar_batch');
    try{
      for(const {code,date,values:v,state} of plan){
        if(v.available!==undefined){
          const units=v.available+state.sold;
          db.prepare('DELETE FROM bk_night_limits WHERE room_type=? AND night=?').run(code,date);
          db.prepare('DELETE FROM bk_calendar_capacity WHERE room_type=? AND night=?').run(code,date);
          if(units>state.baseUnits) db.prepare('INSERT INTO bk_calendar_capacity VALUES(?,?,?)').run(code,date,units);
          else if(units<state.baseUnits) db.prepare('INSERT INTO bk_night_limits VALUES(?,?,?)').run(code,date,units);
        }
        if(v.rate!==undefined){
          db.prepare('INSERT INTO bk_rates(room_type,from_date,to_date,rate,min_nights,note,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)')
            .run(code,date,date,v.rate,v.min??(state.minNights||1),'Inline calendar',u.id,now);
        }else if(v.min!==undefined){
          db.prepare('INSERT OR REPLACE INTO bk_calendar_stay VALUES(?,?,?,?)').run(code,date,rateRow(code,date)?.id||0,v.min);
        }
        if(v.stop===true && state.left!==null)
          db.prepare('INSERT INTO bk_closures(room_type,from_date,to_date,reason,created_by,created_at) VALUES(?,?,?,?,?,?)').run(code,date,date,'Calendar stop sell',u.id,now);
        if(v.stop===false)
          db.prepare('DELETE FROM bk_closures WHERE room_type=? AND from_date=? AND to_date=?').run(code,date,date);
      }
      for(const date of new Set(plan.filter(p=>p.values.available!==undefined).map(p=>p.date))){
        if(activeTypes().reduce((sum,t)=>sum+nightLimit(t,date),0)>45) throw Error('Hotel capacity exceeded');
      }
      AUDIT.logAudit(u.id,'booking.calendar','booking_type','website',JSON.stringify(changes.map(({code,date,values})=>({code,date,values}))));
      db.exec('RELEASE calendar_batch');
    }catch(e){
      db.exec('ROLLBACK TO calendar_batch; RELEASE calendar_batch');
      if(e.message==='Hotel capacity exceeded') return fail('Total website allocation exceeds 45 rooms.');
      throw e;
    }
    sendJSON(res,200,{ok:true});
  });
  route('POST', /^\/api\/booking\/admin\/night-limits$/, async (req,res) => {
    const u = me(req,res,'booking.rates'); if(!u) return;
    const {roomType:code, fromDate, toDate, limit} = await readBody(req);
    const t = typeof code === 'string' && roomType(code);
    const today = todayYmd();
    if(!t || !validYmd(fromDate) || !validYmd(toDate) || fromDate < today || toDate < fromDate ||
        toDate > addDays(today,settingsObj().maxAdvanceDays) ||
        !(limit === null || (Number.isInteger(limit) && limit >= 0 && limit <= t.units))){
      return sendJSON(res,400,{error:'Check dates and the current online allotment.'});
    }
    const dates = nightsOf(fromDate,addDays(toDate,1));
    const now = Date.now();
    if(limit !== null && dates.some(d => soldOn(code,d,now) > limit)){
      return sendJSON(res,409,{error:'Existing bookings or holds exceed this limit. Use Stop sell to block new sales.'});
    }
    const remove = db.prepare('DELETE FROM bk_night_limits WHERE room_type=? AND night=?');
    const set = db.prepare('INSERT OR REPLACE INTO bk_night_limits(room_type,night,units) VALUES(?,?,?)');
    db.exec('SAVEPOINT night_limits');
    try {
      for(const date of dates){
        db.prepare('DELETE FROM bk_calendar_capacity WHERE room_type=? AND night=?').run(code,date);
        if(limit === null) remove.run(code,date);
        else set.run(code,date,limit);
      }
      db.exec('RELEASE night_limits');
    } catch(e){
      db.exec('ROLLBACK TO night_limits; RELEASE night_limits');
      throw e;
    }
    AUDIT.logAudit(u.id,'booking.night_limit','booking_type',code,fromDate+' to '+toDate+' limit '+(limit ?? 'default'));
    sendJSON(res,200,{ok:true});
  });
  route('POST', /^\/api\/booking\/admin\/rates$/, async (req, res) => {
    const u = me(req, res, 'booking.rates'); if(!u) return;
    const b = await readBody(req);
    const types = Array.isArray(b.roomTypes) ? b.roomTypes.filter(c => roomType(c)) : [];
    const rate = halalas(b.rate), from = optYmd(b.fromDate), to = optYmd(b.toDate);
    const minN = b.minNights === '' || b.minNights == null ? null : parseInt(b.minNights, 10);
    if(!types.length) return sendJSON(res, 400, { error: 'Choose at least one room type.' });
    if(!from || !to || Number.isNaN(from) || Number.isNaN(to) || to < from) return sendJSON(res, 400, { error: 'Choose the first and last night.' });
    if(!rate || Number.isNaN(rate)) return sendJSON(res, 400, { error: 'Enter the price per night in SAR.' });
    if(minN != null && !(minN >= 1 && minN <= 30)) return sendJSON(res, 400, { error: 'Minimum nights must be 1–30.' });
    const note = String(b.note || '').replace(/[<>]/g, '').trim().slice(0, 80) || null;
    for(const c of types) db.prepare('INSERT INTO bk_rates (room_type, from_date, to_date, rate, min_nights, note, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)').run(c, from, to, rate, minN, note, u.id, Date.now());
    AUDIT.logAudit(u.id, 'booking.rate_add', 'booking_rate', types.join(','), `${from}→${to} ${sar(rate)} SAR${minN ? ' min ' + minN : ''}${note ? ' · ' + note : ''}`);
    sendJSON(res, 201, { ok: true });
  });
  route('DELETE', /^\/api\/booking\/admin\/rates\/(\d+)$/, async (req, res, p) => {
    const u = me(req, res, 'booking.rates'); if(!u) return;
    const r = db.prepare('SELECT * FROM bk_rates WHERE id=?').get(Number(p[0])); if(!r) return sendJSON(res, 404, { error: 'Not found.' });
    db.prepare('DELETE FROM bk_rates WHERE id=?').run(r.id);
    AUDIT.logAudit(u.id, 'booking.rate_delete', 'booking_rate', r.room_type, `${r.from_date}→${r.to_date} ${sar(r.rate)} SAR`);
    sendJSON(res, 200, { ok: true });
  });
  route('POST', /^\/api\/booking\/admin\/closures$/, async (req, res) => {
    const u = me(req, res, 'booking.rates'); if(!u) return;
    const b = await readBody(req);
    const type = b.roomType ? (roomType(b.roomType) ? b.roomType : undefined) : null;
    const from = optYmd(b.fromDate), to = optYmd(b.toDate);
    if(type === undefined) return sendJSON(res, 400, { error: 'Unknown room type.' });
    if(!from || !to || Number.isNaN(from) || Number.isNaN(to) || to < from) return sendJSON(res, 400, { error: 'Choose the first and last night.' });
    const reason = String(b.reason || '').replace(/[<>]/g, '').trim().slice(0, 80) || null;
    db.prepare('INSERT INTO bk_closures (room_type, from_date, to_date, reason, created_by, created_at) VALUES (?,?,?,?,?,?)').run(type, from, to, reason, u.id, Date.now());
    AUDIT.logAudit(u.id, 'booking.close', 'booking_closure', type || 'all', `${from}→${to}${reason ? ' · ' + reason : ''}`);
    sendJSON(res, 201, { ok: true });
  });
  route('DELETE', /^\/api\/booking\/admin\/closures\/(\d+)$/, async (req, res, p) => {
    const u = me(req, res, 'booking.rates'); if(!u) return;
    const r = db.prepare('SELECT * FROM bk_closures WHERE id=?').get(Number(p[0])); if(!r) return sendJSON(res, 404, { error: 'Not found.' });
    db.prepare('DELETE FROM bk_closures WHERE id=?').run(r.id);
    AUDIT.logAudit(u.id, 'booking.reopen', 'booking_closure', r.room_type || 'all', `${r.from_date}→${r.to_date}`);
    sendJSON(res, 200, { ok: true });
  });

  // ---- offers & coupons (booking.offers)
  function offerInput(b){
    const d = discountInput(b); if(d.error) return d;
    const o = { name_en: String(b.nameEn || '').replace(/[<>]/g, '').trim().slice(0, 60), name_ar: String(b.nameAr || '').replace(/[<>]/g, '').trim().slice(0, 60),
      kind: d.kind, value: d.value, stay_from: optYmd(b.stayFrom), stay_to: optYmd(b.stayTo), book_from: optYmd(b.bookFrom), book_to: optYmd(b.bookTo),
      room_types: typeList(b.roomTypes), min_nights: Math.max(1, parseInt(b.minNights, 10) || 1), min_lead_days: Math.max(0, parseInt(b.minLeadDays, 10) || 0) };
    if(!o.name_en || !o.name_ar) return { error: 'Enter the offer name in English and Arabic.' };
    if([o.stay_from, o.stay_to, o.book_from, o.book_to].some(Number.isNaN)) return { error: 'Check the dates.' };
    if((o.stay_from && o.stay_to && o.stay_to < o.stay_from) || (o.book_from && o.book_to && o.book_to < o.book_from)) return { error: 'An end date is before its start date.' };
    return o;
  }
  route('POST', /^\/api\/booking\/admin\/offers$/, async (req, res) => {
    const u = me(req, res, 'booking.offers'); if(!u) return;
    const o = offerInput(await readBody(req)); if(o.error) return sendJSON(res, 400, o);
    const info = db.prepare(`INSERT INTO bk_offers (name_en, name_ar, kind, value, stay_from, stay_to, book_from, book_to, room_types, min_nights, min_lead_days, active, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?,?)`)
      .run(o.name_en, o.name_ar, o.kind, o.value, o.stay_from, o.stay_to, o.book_from, o.book_to, o.room_types, o.min_nights, o.min_lead_days, u.id, Date.now());
    AUDIT.logAudit(u.id, 'booking.offer_add', 'booking_offer', Number(info.lastInsertRowid), `${o.name_en} ${o.kind === 'PCT' ? o.value + '%' : sar(o.value) + ' SAR'}`);
    sendJSON(res, 201, { ok: true });
  });
  route('POST', /^\/api\/booking\/admin\/offers\/(\d+)\/active$/, async (req, res, p) => {
    const u = me(req, res, 'booking.offers'); if(!u) return;
    const o = db.prepare('SELECT * FROM bk_offers WHERE id=?').get(Number(p[0])); if(!o) return sendJSON(res, 404, { error: 'Not found.' });
    const on = (await readBody(req)).active === true;
    db.prepare('UPDATE bk_offers SET active=?, updated_by=?, updated_at=? WHERE id=?').run(on ? 1 : 0, u.id, Date.now(), o.id);
    AUDIT.logAudit(u.id, on ? 'booking.offer_on' : 'booking.offer_off', 'booking_offer', o.id, o.name_en);
    sendJSON(res, 200, { ok: true });
  });
  route('POST', /^\/api\/booking\/admin\/coupons$/, async (req, res) => {
    const u = me(req, res, 'booking.offers'); if(!u) return;
    const b = await readBody(req);
    const d = discountInput(b); if(d.error) return sendJSON(res, 400, d);
    const code = String(b.code || '').trim().toUpperCase();
    if(!/^[A-Z0-9-]{4,20}$/.test(code)) return sendJSON(res, 400, { error: 'Code: 4–20 letters, numbers or -.' });
    if(db.prepare('SELECT 1 FROM bk_coupons WHERE code=?').get(code)) return sendJSON(res, 409, { error: 'That code already exists.' });
    const c = { valid_from: optYmd(b.validFrom), valid_to: optYmd(b.validTo), stay_from: optYmd(b.stayFrom), stay_to: optYmd(b.stayTo) };
    if(Object.values(c).some(Number.isNaN)) return sendJSON(res, 400, { error: 'Check the dates.' });
    const maxUses = b.maxUses === '' || b.maxUses == null ? null : parseInt(b.maxUses, 10);
    if(maxUses != null && !(maxUses >= 1 && maxUses <= 100000)) return sendJSON(res, 400, { error: 'Max uses must be 1 or more (empty = no limit).' });
    const info = db.prepare(`INSERT INTO bk_coupons (code, kind, value, valid_from, valid_to, stay_from, stay_to, room_types, min_nights, max_uses, once_per_phone, note, active, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`)
      .run(code, d.kind, d.value, c.valid_from, c.valid_to, c.stay_from, c.stay_to, typeList(b.roomTypes), Math.max(1, parseInt(b.minNights, 10) || 1), maxUses, b.oncePerPhone === false ? 0 : 1,
        String(b.note || '').replace(/[<>]/g, '').trim().slice(0, 80) || null, u.id, Date.now());
    AUDIT.logAudit(u.id, 'booking.coupon_add', 'booking_coupon', Number(info.lastInsertRowid), `${code} ${d.kind === 'PCT' ? d.value + '%' : sar(d.value) + ' SAR'}`);
    sendJSON(res, 201, { ok: true });
  });
  // Change a coupon's dates / limit (the code and discount stay the same, so used counts are kept).
  route('PUT', /^\/api\/booking\/admin\/coupons\/(\d+)$/, async (req, res, p) => {
    const u = me(req, res, 'booking.offers'); if(!u) return;
    const c0 = db.prepare('SELECT * FROM bk_coupons WHERE id=?').get(Number(p[0])); if(!c0) return sendJSON(res, 404, { error: 'Not found.' });
    const b = await readBody(req), set = {};
    for(const [k, col] of [['validFrom', 'valid_from'], ['validTo', 'valid_to'], ['stayFrom', 'stay_from'], ['stayTo', 'stay_to']]){
      if(b[k] === undefined) continue; const v = optYmd(b[k]); if(Number.isNaN(v)) return sendJSON(res, 400, { error: 'Check the dates.' }); set[col] = v;
    }
    const vf = set.valid_from !== undefined ? set.valid_from : c0.valid_from, vt = set.valid_to !== undefined ? set.valid_to : c0.valid_to;
    if(vf && vt && vt < vf) return sendJSON(res, 400, { error: 'The end date is before the start date.' });
    if(b.maxUses !== undefined){ const m = b.maxUses === '' || b.maxUses == null ? null : parseInt(b.maxUses, 10); if(m != null && !(m >= 1 && m <= 100000)) return sendJSON(res, 400, { error: 'Max uses must be 1 or more (empty = no limit).' }); set.max_uses = m; }
    if(!Object.keys(set).length) return sendJSON(res, 400, { error: 'Nothing to change.' });
    db.prepare(`UPDATE bk_coupons SET ${Object.keys(set).map(k => k + '=?').join(', ')}, updated_by=?, updated_at=? WHERE id=?`).run(...Object.values(set), u.id, Date.now(), c0.id);
    AUDIT.logAudit(u.id, 'booking.coupon_edit', 'booking_coupon', c0.id, `${c0.code} ${Object.entries(set).map(([k, v]) => k + '=' + v).join(', ')}`.slice(0, 480));
    sendJSON(res, 200, { ok: true });
  });
  route('POST', /^\/api\/booking\/admin\/coupons\/(\d+)\/active$/, async (req, res, p) => {
    const u = me(req, res, 'booking.offers'); if(!u) return;
    const c = db.prepare('SELECT * FROM bk_coupons WHERE id=?').get(Number(p[0])); if(!c) return sendJSON(res, 404, { error: 'Not found.' });
    const on = (await readBody(req)).active === true;
    db.prepare('UPDATE bk_coupons SET active=?, updated_by=?, updated_at=? WHERE id=?').run(on ? 1 : 0, u.id, Date.now(), c.id);
    AUDIT.logAudit(u.id, on ? 'booking.coupon_on' : 'booking.coupon_off', 'booking_coupon', c.id, c.code);
    sendJSON(res, 200, { ok: true });
  });
  // Price check for staff: exactly what a guest would be charged (works even while booking is closed).
  // Email check: sends a sample team alert + a sample guest confirmation to every team address. Nothing is booked or saved.
  route('POST', /^\/api\/booking\/admin\/test-email$/, async (req, res) => {
    const u = me(req, res, 'booking.act'); if(!u) return;
    if(limited('te:' + u.id, 3, 30 * 60000)) return sendJSON(res, 429, { error: 'Too many test emails. Wait 30 minutes.' });
    const to = settingsObj().notifyEmails; if(!to.length) return sendJSON(res, 409, { error: 'No team emails in Settings.' });
    const ci = addDays(todayYmd(), 7), co = addDays(ci, 1), t = roomType('single') || {}, rate = nightRate(t, ci, settingsObj().weekendDays).rate || 38000;
    const S = settingsObj(), tax = S.pricesIncludeVat ? Math.round(rate - rate / (1 + S.vatPercent / 100)) : 0;
    const fake = { id: 0, ref: 'TEST-ONLY', room_type: 'single', check_in: ci, check_out: co, nights: 1, adults: 2, first_name: 'TEST', last_name: 'Not a real booking', phone_cc: '966', phone: '500000000',
      email: '', id_type: 'passport', id_number: 'TEST0000', notes: 'Email check sent by ' + u.name + ' — please ignore', lang: 'en', nightly: JSON.stringify([{ date: ci, rate }]), subtotal: rate, discount: 0,
      tax, total: rate, currency: 'SAR', status: 'CONFIRMED', created_at: Date.now(), confirmed_at: Date.now(), breakfast: null, breakfast_total: 0, voucher_token: null };
    let team = 0, guest = 0;
    team = await staffEmail(fake, 'test');
    const GA = require('./guest-accounts');
    for(const addr of to){ try{ const b = Object.assign({}, fake, { email: addr }); if(await GA.bookingConfirmedMail(b, voucherObj(b))) guest++; }catch(e){ console.error('test guest email', e && e.message); } await new Promise(r => setTimeout(r, 600)); }
    AUDIT.logAudit(u.id, 'booking.test_email', 'booking_settings', 'settings', `test emails to ${to.length} address(es)`);
    sendJSON(res, 200, { sentTo: to, team, guest, errors: staffEmail.lastErrors || [] });
  });
  route('POST', /^\/api\/booking\/admin\/preview$/, async (req, res) => {
    const u = me(req, res, 'booking.view'); if(!u) return;
    const b = await readBody(req);
    const bad = stayCheck(b.checkIn, b.checkOut); if(bad) return sendJSON(res, 400, { error: bad });
    const now = Date.now(), adults = Math.max(1, parseInt(b.adults, 10) || 1);
    sendJSON(res, 200, { rooms: activeTypes().map(t => { const q = quote(t, { checkIn: b.checkIn, checkOut: b.checkOut, adults, coupon: String(b.coupon || '').slice(0, 30) }, now); return Object.assign({ name: t.name_en }, q); }) });
  });
}

module.exports = { register, start, tick, quote, onPayLink, settingsObj, normPhone, notifyStaff, staffEmail, _nightsOf: nightsOf };


