'use strict';
/* =========================================================
   Management Dashboard — Guest reviews (2026-12)

   One list for Google reviews and OTA reviews (Booking.com, Agoda, Expedia,
   Trip.com, ...), with rating trends, complaint categories, replies and
   "create an OPS task from this review".

   - Google: the official Business Profile API. Switched on only when these
     Railway variables are set (never in code): GOOGLE_CLIENT_ID,
     GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, GOOGLE_ACCOUNT_ID,
     GOOGLE_LOCATION_ID. Then OPS reads new reviews every 30 minutes and a
     reply typed here is posted to Google. Until then: "Not connected".
   - OTAs share reviews only with connected partners, so OTA reviews come in
     as a CSV / .xlsx export from each extranet (or are typed in). Replies to
     OTA reviews are saved here and must be posted on the OTA's extranet.
   - Categories (cleanliness, housekeeping, reception, AC, Wi-Fi, maintenance,
     breakfast, coffee shop, noise, value) are found by English + Arabic
     keywords — simple rules, no AI chatbot. Management can correct them.
   - New tables only (mgmt_reviews). Tasks are created with the normal task
     columns; nothing existing is changed.
========================================================= */
const crypto = require('crypto');
const { db } = require('./db');
const PERMS = require('./permissions');
const AUDIT = require('./audit');
const NOTIFY = require('./notify');
const CONFIG = require('./config');

db.exec(`
CREATE TABLE IF NOT EXISTS mgmt_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  ext_id TEXT NOT NULL,
  author TEXT,
  rating REAL,
  rating_scale INTEGER NOT NULL DEFAULT 5,
  title TEXT,
  body TEXT,
  review_date TEXT NOT NULL,
  reply_text TEXT,
  reply_status TEXT NOT NULL DEFAULT 'none',
  reply_by TEXT,
  reply_at INTEGER,
  categories TEXT,
  categories_manual INTEGER NOT NULL DEFAULT 0,
  task_id INTEGER,
  mode TEXT NOT NULL,
  entered_by TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(source, ext_id)
);
CREATE INDEX IF NOT EXISTS idx_mgmt_reviews_date ON mgmt_reviews(review_date);
`);

const SOURCES = { google: 'Google', booking: 'Booking.com', agoda: 'Agoda', expedia: 'Expedia', trip: 'Trip.com', almosafer: 'Almosafer', other: 'Other' };
const CATS = {
  cleanliness: { label: 'Room cleanliness', dept: 'Housekeeping', words: ['dirty', 'clean', 'dust', 'stain', 'smell', 'hair', 'نظيف', 'نظافة', 'وسخ', 'متسخ', 'رائحة', 'غبار'] },
  housekeeping: { label: 'Housekeeping', dept: 'Housekeeping', words: ['housekeeping', 'towel', 'sheets', 'linen', 'bed', 'pillow', 'منشفة', 'مناشف', 'شراشف', 'سرير', 'مخدة', 'تنظيف الغرف'] },
  reception: { label: 'Reception service', dept: 'Reception', words: ['reception', 'front desk', 'check-in', 'check in', 'checkout', 'check-out', 'staff', 'rude', 'friendly', 'welcom', 'الاستقبال', 'موظف', 'الموظفين', 'تسجيل الدخول', 'تعامل'] },
  ac: { label: 'Air conditioning', dept: 'Maintenance', words: ['air condition', 'aircon', 'a/c', ' ac ', 'cooling', 'too hot', 'hot room', 'تكييف', 'مكيف', 'المكيف', 'حار'] },
  wifi: { label: 'Wi-Fi', dept: 'Maintenance', words: ['wifi', 'wi-fi', 'internet', 'connection', 'انترنت', 'إنترنت', 'واي فاي', 'الواي فاي', 'الشبكة'] },
  maintenance: { label: 'Maintenance', dept: 'Maintenance', words: ['broken', 'leak', 'not working', "didn't work", 'repair', 'shower', 'toilet', 'water', 'elevator', 'lift', 'tv', 'خراب', 'معطل', 'تسريب', 'لا يعمل', 'دش', 'حمام', 'المصعد', 'تلفزيون', 'ماء'] },
  breakfast: { label: 'Breakfast', dept: 'Coffee Shop', words: ['breakfast', 'buffet', 'فطور', 'الإفطار', 'افطار', 'بوفيه'] },
  coffee: { label: 'Coffee shop', dept: 'Coffee Shop', words: ['coffee', 'cafe', 'café', 'latte', 'cappuccino', 'قهوة', 'كافيه', 'الكافي', 'مقهى'] },
  noise: { label: 'Noise', dept: 'Reception', words: ['noise', 'noisy', 'loud', 'ضوضاء', 'إزعاج', 'ازعاج', 'صوت عالي'] },
  value: { label: 'Price / value', dept: 'Reception', words: ['price', 'expensive', 'value for money', 'overpriced', 'سعر', 'غالي', 'مكلف'] },
};
const norm = s => String(s || '').toLowerCase().replace(/[ً-ْ]/g, '');
function classify(text){
  const t = ' ' + norm(text) + ' ';
  return Object.entries(CATS).filter(([, c]) => c.words.some(w => t.includes(norm(w)))).map(([k]) => k);
}
const to5 = r => r.rating == null ? null : (r.rating_scale === 10 ? r.rating / 2 : r.rating);
function sentiment(r){ const v = to5(r); return v == null ? 'neutral' : v >= 4 ? 'positive' : v <= 2.5 ? 'negative' : 'neutral'; }
function reviewObj(r){
  const cats = r.categories ? JSON.parse(r.categories) : [];
  return { id: r.id, source: r.source, sourceLabel: SOURCES[r.source] || r.source, author: r.author || 'Guest', rating: r.rating, scale: r.rating_scale, stars5: to5(r),
    title: r.title || '', body: r.body || '', date: r.review_date, reply: r.reply_text || '', replyStatus: r.reply_status, replyAt: r.reply_at,
    categories: cats.map(k => ({ key: k, label: (CATS[k] || {}).label || k })), sentiment: sentiment(r), taskId: r.task_id || null, mode: r.mode };
}
function upsert(v, mode, userId){
  const cats = JSON.stringify(classify((v.title || '') + ' ' + (v.body || '')));
  const ex = db.prepare('SELECT * FROM mgmt_reviews WHERE source=? AND ext_id=?').get(v.source, v.extId);
  if(ex){
    db.prepare(`UPDATE mgmt_reviews SET author=?, rating=?, rating_scale=?, title=?, body=?, review_date=?, categories=CASE WHEN categories_manual=1 THEN categories ELSE ? END,
      reply_text=COALESCE(?, reply_text), reply_status=CASE WHEN ? IS NOT NULL THEN 'posted' ELSE reply_status END WHERE id=?`)
      .run(v.author || null, v.rating, v.scale, v.title || null, v.body || null, v.date, cats, v.reply || null, v.reply || null, ex.id);
    return { id: ex.id, created: false };
  }
  const id = Number(db.prepare(`INSERT INTO mgmt_reviews (source, ext_id, author, rating, rating_scale, title, body, review_date, reply_text, reply_status, categories, mode, entered_by, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(v.source, v.extId, v.author || null, v.rating, v.scale, v.title || null, v.body || null, v.date, v.reply || null, v.reply ? 'posted' : 'none', cats, mode, userId || null, Date.now()).lastInsertRowid);
  return { id, created: true };
}

/* ---------------------------------------------------------------- Google Business Profile */
const gcfg = () => ({ id: process.env.GOOGLE_CLIENT_ID || '', secret: process.env.GOOGLE_CLIENT_SECRET || '', refresh: process.env.GOOGLE_REFRESH_TOKEN || '',
  account: process.env.GOOGLE_ACCOUNT_ID || '', location: process.env.GOOGLE_LOCATION_ID || '',
  base: process.env.GOOGLE_API_BASE || 'https://mybusiness.googleapis.com/v4', tokenUrl: process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token' });
const okUrl = u => /^https:\/\//.test(u) || (process.env.GOOGLE_ALLOW_LOCAL_TEST === '1' && /^http:\/\/127\.0\.0\.1:\d+/.test(u));
function googleConnected(){ const c = gcfg(); return !!(c.id && c.secret && c.refresh && c.account && c.location && okUrl(c.base) && okUrl(c.tokenUrl)); }
let fetchImpl = (...a) => fetch(...a);
let tokenCache = { t: null, exp: 0 };
const gstate = { lastSync: null, lastError: null, lastCount: 0 };
async function gtoken(){
  if(tokenCache.t && Date.now() < tokenCache.exp - 60000) return tokenCache.t;
  const c = gcfg();
  const r = await fetchImpl(c.tokenUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, refresh_token: c.refresh, grant_type: 'refresh_token' }).toString() });
  const d = await r.json().catch(() => ({}));
  if(!r.ok || !d.access_token) throw new Error('Google sign-in failed (' + r.status + ')');
  tokenCache = { t: d.access_token, exp: Date.now() + (Number(d.expires_in) || 3000) * 1000 };
  return tokenCache.t;
}
const STARS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
async function googleSync(){
  if(!googleConnected()) return { skipped: true };
  const c = gcfg();
  try{
    let page = '', added = 0, seen = 0;
    for(let i = 0; i < 10; i++){
      const r = await fetchImpl(`${c.base}/accounts/${encodeURIComponent(c.account)}/locations/${encodeURIComponent(c.location)}/reviews?pageSize=50${page ? '&pageToken=' + encodeURIComponent(page) : ''}`, { headers: { Authorization: 'Bearer ' + await gtoken() } });
      const d = await r.json().catch(() => ({}));
      if(!r.ok) throw new Error('Google reviews: ' + ((d.error && d.error.message) || r.status));
      for(const g of d.reviews || []){
        seen++;
        const res = upsert({ source: 'google', extId: g.reviewId, author: g.reviewer && g.reviewer.displayName, rating: STARS[g.starRating] || null, scale: 5,
          title: '', body: g.comment || '', date: String(g.createTime || '').slice(0, 10) || new Date().toISOString().slice(0, 10), reply: g.reviewReply && g.reviewReply.comment }, 'google_api', null);
        if(res.created){ added++; const rv = db.prepare('SELECT * FROM mgmt_reviews WHERE id=?').get(res.id); if(sentiment(rv) === 'negative') NOTIFY.notifyRole('Owner / Admin', 'guest_review', `New ${to5(rv)}-star Google review from ${rv.author || 'a guest'}`, { severity: 'high' }); }
      }
      if(!d.nextPageToken) break; page = d.nextPageToken;
    }
    Object.assign(gstate, { lastSync: Date.now(), lastError: null, lastCount: seen });
    return { added, seen };
  }catch(e){ Object.assign(gstate, { lastSync: Date.now(), lastError: e.message }); return { error: e.message }; }
}
async function googleReply(review, text){
  const c = gcfg();
  const r = await fetchImpl(`${c.base}/accounts/${encodeURIComponent(c.account)}/locations/${encodeURIComponent(c.location)}/reviews/${encodeURIComponent(review.ext_id)}/reply`,
    { method: 'PUT', headers: { Authorization: 'Bearer ' + await gtoken(), 'Content-Type': 'application/json' }, body: JSON.stringify({ comment: text }) });
  if(!r.ok){ const d = await r.json().catch(() => ({})); throw new Error('Google did not accept the reply: ' + ((d.error && d.error.message) || r.status)); }
}

/* ---------------------------------------------------------------- import (OTA exports) */
const REV_FIELDS = {
  source: ['source', 'channel', 'platform', 'المصدر'], extId: ['review id', 'reference', 'id', 'رقم'], author: ['guest name', 'guest', 'reviewer', 'name', 'author', 'الضيف', 'الاسم'],
  rating: ['overall score', 'review score', 'score', 'rating', 'stars', 'التقييم'], title: ['title', 'headline', 'العنوان'],
  body: ['review text', 'comment', 'comments', 'review', 'positive', 'text', 'التعليق', 'المراجعة'], neg: ['negative', 'dislikes', 'السلبيات'], date: ['review date', 'date', 'التاريخ'], reply: ['response', 'reply', 'الرد'],
};
function revField(h){ const n = norm(h).replace(/[_:]+/g, ' ').trim(); let best = null, len = 0; for(const [k, list] of Object.entries(REV_FIELDS)) for(const w of list) if((n === w || n.includes(w)) && w.length > len){ best = k; len = w.length; } return best; }
function srcKey(s, fallback){ const n = norm(s); for(const k of Object.keys(SOURCES)) if(n.includes(k) || n.includes(norm(SOURCES[k]))) return k; return fallback; }
function toYmd(v){
  if(typeof v === 'number' && v > 30000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
  const s = String(v || '').trim(); let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/); if(m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/); if(m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const t = Date.parse(s); return isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
}
function gridToReviews(grid, defSource){
  for(let h = 0; h < Math.min(grid.length, 10); h++){
    const map = {}; grid[h].forEach((c, i) => { const f = revField(c); if(f && map[f] == null) map[f] = i; });
    if(map.rating == null || (map.body == null && map.title == null)) continue;
    const out = [];
    for(const r of grid.slice(h + 1)){
      const get = k => map[k] != null ? r[map[k]] : '';
      const source = srcKey(get('source'), defSource);
      const raw = Number(String(get('rating')).replace(',', '.').replace(/[^\d.]/g, ''));
      const scale = ['booking', 'agoda', 'expedia', 'almosafer'].includes(source) || raw > 5 ? 10 : 5;
      const body = [get('body'), get('neg') ? 'Negative: ' + get('neg') : ''].filter(x => String(x).trim()).join('\n');
      if(!String(body).trim() && !String(get('title')).trim()) continue;
      const date = toYmd(get('date')) || new Date().toISOString().slice(0, 10);
      const author = String(get('author') || '').slice(0, 80);
      const extId = String(get('extId') || '').trim() || 'h' + crypto.createHash('sha1').update([source, date, author, body].join('|')).digest('hex').slice(0, 16);
      out.push({ source, extId, author, rating: raw > 0 ? Math.min(raw, scale) : null, scale, title: String(get('title') || '').slice(0, 200), body: String(body).slice(0, 4000), date, reply: String(get('reply') || '').trim() || null });
    }
    return out;
  }
  return [];
}

/* ---------------------------------------------------------------- summary for the overview */
function summary(days){
  const since = new Date(Date.now() - (days || 30) * 86400000).toISOString().slice(0, 10);
  const all = db.prepare('SELECT * FROM mgmt_reviews').all();
  const rated = all.filter(r => r.rating != null);
  const avg = list => list.length ? Math.round(list.reduce((s, r) => s + to5(r), 0) / list.length * 10) / 10 : null;
  const recent = all.filter(r => r.review_date >= since);
  const bySource = {}; for(const r of all){ (bySource[r.source] = bySource[r.source] || []).push(r); }
  const dist = [5, 4, 3, 2, 1].map(s => ({ stars: s, count: rated.filter(r => Math.round(to5(r)) === s).length }));
  const catCount = {}; for(const r of recent) for(const k of JSON.parse(r.categories || '[]')) if(sentiment(r) !== 'positive') catCount[k] = (catCount[k] || 0) + 1;
  const months = []; for(let i = 5; i >= 0; i--){ const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - i); const k = d.toISOString().slice(0, 7); const list = rated.filter(r => r.review_date.slice(0, 7) === k); months.push({ month: k, avg: avg(list), count: list.length }); }
  return { total: all.length, average: avg(rated), googleAverage: avg(rated.filter(r => r.source === 'google')), newCount: recent.length, unanswered: all.filter(r => r.reply_status === 'none').length,
    negative: recent.filter(r => sentiment(r) === 'negative').length, positive: recent.filter(r => sentiment(r) === 'positive').length,
    bySource: Object.entries(bySource).map(([k, l]) => ({ source: k, label: SOURCES[k] || k, count: l.length, average: avg(l.filter(r => r.rating != null)) })),
    distribution: dist, complaints: Object.entries(catCount).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ key: k, label: CATS[k].label, count: n })), months,
    latest: db.prepare('SELECT * FROM mgmt_reviews ORDER BY review_date DESC, id DESC LIMIT 3').all().map(reviewObj),
    google: { connected: googleConnected(), lastSync: gstate.lastSync, lastError: gstate.lastError } };
}

function register({ route, sendJSON, readBody, me, parseCsv, parseXlsx }){
  route('GET', /^\/api\/mgmt\/reviews$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    const q = new URL(req.url, 'http://x').searchParams;
    const where = [], args = [];
    if(SOURCES[q.get('source')]){ where.push('source=?'); args.push(q.get('source')); }
    if(q.get('filter') === 'unanswered') where.push(`reply_status='none'`);
    let rows = db.prepare(`SELECT * FROM mgmt_reviews ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY review_date DESC, id DESC LIMIT 300`).all(...args).map(reviewObj);
    if(q.get('filter') === 'negative') rows = rows.filter(r => r.sentiment === 'negative');
    sendJSON(res, 200, { canEdit: PERMS.can(u, 'mgmt.reviews'), sources: SOURCES, categories: Object.entries(CATS).map(([k, c]) => ({ key: k, label: c.label, dept: c.dept })),
      departments: ['Housekeeping', 'Maintenance', 'Reception', 'Coffee Shop', 'Laundry'], summary: summary(30), reviews: rows });
  });
  route('POST', /^\/api\/mgmt\/reviews$/, async (req, res) => {          // type one review in by hand
    const u = me(req, res, 'mgmt.reviews'); if(!u) return;
    const b = await readBody(req);
    const source = SOURCES[b.source] && b.source !== 'google' ? b.source : null;
    const scale = Number(b.scale) === 10 ? 10 : 5, rating = Number(b.rating);
    const date = toYmd(b.date), text = String(b.body || '').trim();
    const errs = [];
    if(!source) errs.push('Choose where the review was posted (Google reviews come in automatically once connected).');
    if(!(rating >= 1 && rating <= scale)) errs.push(`Enter a rating from 1 to ${scale}.`);
    if(!date) errs.push('Choose the review date.');
    if(text.length < 3) errs.push('Enter the review text.');
    if(errs.length) return sendJSON(res, 400, { error: errs.join(' ') });
    const extId = 'm' + crypto.createHash('sha1').update([source, date, b.author, text].join('|')).digest('hex').slice(0, 16);
    const r = upsert({ source, extId, author: String(b.author || '').trim().slice(0, 80), rating, scale, title: String(b.title || '').slice(0, 200), body: text.slice(0, 4000), date }, 'manual', u.id);
    AUDIT.logAudit(u.id, 'mgmt.review.add', 'mgmt_review', r.id, `${SOURCES[source]} ${rating}/${scale}`);
    sendJSON(res, 200, { ok: true, id: r.id, created: r.created });
  });
  route('POST', /^\/api\/mgmt\/reviews\/import$/, async (req, res) => {   // OTA export (CSV / .xlsx)
    const u = me(req, res, 'mgmt.reviews'); if(!u) return;
    const b = await readBody(req);
    const name = String(b.filename || '').toLowerCase();
    let buf; try{ buf = Buffer.from(String(b.data || ''), 'base64'); }catch(e){ buf = null; }
    if(!buf || !buf.length) return sendJSON(res, 400, { error: 'Choose a file to upload.' });
    if(buf.length > 5 * 1024 * 1024) return sendJSON(res, 400, { error: 'The file is larger than 5 MB.' });
    let grid;
    try{ grid = name.endsWith('.xlsx') ? parseXlsx(buf) : name.endsWith('.csv') ? parseCsv(buf.toString('utf8')) : null; }catch(e){ return sendJSON(res, 400, { error: e.message }); }
    if(!grid) return sendJSON(res, 400, { error: 'Upload a .csv or .xlsx export of the reviews.' });
    const defSource = SOURCES[b.source] && b.source !== 'google' ? b.source : 'other';
    const list = gridToReviews(grid, defSource);
    if(!list.length) return sendJSON(res, 400, { error: 'No reviews were found. The file needs a rating column and a review text column.' });
    if(!b.commit) return sendJSON(res, 200, { count: list.length, preview: list.slice(0, 5).map(r => ({ source: SOURCES[r.source], author: r.author, rating: r.rating, scale: r.scale, date: r.date, text: (r.title ? r.title + ' — ' : '') + r.body.slice(0, 140) })) });
    let added = 0; list.forEach(r => { if(upsert(r, 'import', u.id).created) added++; });
    AUDIT.logAudit(u.id, 'mgmt.review.import', 'mgmt_review', null, `${b.filename} · ${list.length} rows · ${added} new`);
    sendJSON(res, 200, { ok: true, total: list.length, added, updated: list.length - added });
  });
  route('POST', /^\/api\/mgmt\/reviews\/(\d+)\/reply$/, async (req, res, p) => {
    const u = me(req, res, 'mgmt.reviews'); if(!u) return;
    const r = db.prepare('SELECT * FROM mgmt_reviews WHERE id=?').get(Number(p[0]));
    if(!r) return sendJSON(res, 404, { error: 'Review not found.' });
    const text = String((await readBody(req)).text || '').trim();
    if(text.length < 2 || text.length > 4000) return sendJSON(res, 400, { error: 'Write a reply (up to 4,000 characters).' });
    let status = 'saved';
    if(r.source === 'google'){
      if(!googleConnected()) return sendJSON(res, 409, { error: 'Google is not connected yet, so the reply cannot be posted.' });
      try{ await googleReply(r, text); status = 'posted'; }catch(e){ return sendJSON(res, 502, { error: e.message }); }
    }
    db.prepare('UPDATE mgmt_reviews SET reply_text=?, reply_status=?, reply_by=?, reply_at=? WHERE id=?').run(text, status, u.id, Date.now(), r.id);
    AUDIT.logAudit(u.id, 'mgmt.review.reply', 'mgmt_review', r.id, `${SOURCES[r.source]} · ${status}`);
    sendJSON(res, 200, { ok: true, status, review: reviewObj(db.prepare('SELECT * FROM mgmt_reviews WHERE id=?').get(r.id)) });
  });
  route('POST', /^\/api\/mgmt\/reviews\/(\d+)\/categories$/, async (req, res, p) => {
    const u = me(req, res, 'mgmt.reviews'); if(!u) return;
    const r = db.prepare('SELECT * FROM mgmt_reviews WHERE id=?').get(Number(p[0]));
    if(!r) return sendJSON(res, 404, { error: 'Review not found.' });
    const b = await readBody(req);
    const list = Array.isArray(b.categories) ? [...new Set(b.categories.filter(k => CATS[k]))] : null;
    if(!list) return sendJSON(res, 400, { error: 'Choose the categories.' });
    db.prepare('UPDATE mgmt_reviews SET categories=?, categories_manual=1 WHERE id=?').run(JSON.stringify(list), r.id);   // kept on later syncs
    AUDIT.logAudit(u.id, 'mgmt.review.categories', 'mgmt_review', r.id, list.join(',') || '(none)');
    sendJSON(res, 200, { ok: true, review: reviewObj(db.prepare('SELECT * FROM mgmt_reviews WHERE id=?').get(r.id)) });
  });
  route('POST', /^\/api\/mgmt\/reviews\/(\d+)\/task$/, async (req, res, p) => {
    const u = me(req, res, 'mgmt.reviews'); if(!u) return;
    const r = db.prepare('SELECT * FROM mgmt_reviews WHERE id=?').get(Number(p[0]));
    if(!r) return sendJSON(res, 404, { error: 'Review not found.' });
    if(r.task_id) return sendJSON(res, 409, { error: 'A task was already created for this review (#' + r.task_id + ').' });
    const b = await readBody(req);
    const room = Number(b.room), dept = ['Housekeeping', 'Maintenance', 'Reception', 'Coffee Shop', 'Laundry'].includes(b.dept) ? b.dept : null;
    if(!CONFIG.isValidRoom(room)) return sendJSON(res, 400, { error: 'Enter the guest\'s room number.' });
    if(!dept) return sendJSON(res, 400, { error: 'Choose the department.' });
    const v = reviewObj(r);
    const desc = [`[Guest review · ${v.sourceLabel} · ${v.stars5 != null ? v.stars5 + '★' : ''} · ${v.date}]`, v.author ? 'Guest: ' + v.author : '', (v.title ? v.title + ' — ' : '') + v.body, b.note ? 'Note: ' + String(b.note).slice(0, 300) : ''].filter(Boolean).join('\n').slice(0, 2000);
    const now = Date.now();
    const taskId = Number(db.prepare(`INSERT INTO tasks (room,type,dept,priority,description,status,created_by,created_at) VALUES (?,?,?,?,?,'NEW',?,?)`)
      .run(room, 'Guest Complaint', dept, b.urgent ? 'Urgent' : 'Normal', desc, u.id, now).lastInsertRowid);
    db.prepare('UPDATE mgmt_reviews SET task_id=? WHERE id=?').run(taskId, r.id);
    NOTIFY.notifyRole(dept, 'guest_review', `Guest review → task #${taskId} · Room ${room}`, { refType: 'task', refId: taskId, severity: b.urgent ? 'high' : 'normal' });
    AUDIT.logAudit(u.id, 'mgmt.review.task', 'task', taskId, `review ${r.id} → ${dept} room ${room}`);
    sendJSON(res, 200, { ok: true, taskId });
  });
  route('POST', /^\/api\/mgmt\/reviews\/sync$/, async (req, res) => {
    const u = me(req, res, 'mgmt.reviews'); if(!u) return;
    if(!googleConnected()) return sendJSON(res, 409, { error: 'Google is not connected yet.' });
    const r = await googleSync();
    if(r.error) return sendJSON(res, 502, { error: r.error });
    sendJSON(res, 200, Object.assign({ ok: true }, r));
  });
}
let timer = null;
function start(){ if(timer) return; timer = setInterval(() => { googleSync().catch(() => {}); }, Number(process.env.REVIEWS_POLL_MS) || 30 * 60000); timer.unref(); setTimeout(() => googleSync().catch(() => {}), 5000).unref(); }

module.exports = { register, start, summary, googleConnected, googleSync, classify, gstate, _setFetch: f => { fetchImpl = f; tokenCache = { t: null, exp: 0 }; } };
