'use strict';
/* =========================================================
   Management Dashboard — Phase 1 (2026-12)

   A separate page (/management) for the Owner / Manager: today's key numbers
   from data OPS already has (tasks, Lite payments), plus figures management
   types in by hand until the outside sources are connected:
   - Night Audit figures (revenue, rooms, arrivals) — later from Jaras PMS;
   - competitor hotel rates — later from a licensed rate-shopping service
     (never read from Booking.com / Agoda pages: their terms forbid it).

   - Read-only for everything that already exists: tasks and pay_links are
     only SELECTed here. New tables only (mgmt_daily_stats, comp_hotels,
     comp_rates); nothing existing is changed or deleted.
   - Every route checks its own permission on the server (permissions.js:
     mgmt.view, mgmt.revenue, mgmt.competitors, payments.reports).
   - MGMT_DASHBOARD=0 switches the whole module off (routes answer 404).
   - Money is stored in halalas (SAR x 100), like pay_links.
========================================================= */
const { db } = require('./db');
const PERMS = require('./permissions');
const AUDIT = require('./audit');
const SHARED = require('./shared-data');
const REVIEWS = require('./mgmt-reviews'); // Google + OTA guest reviews (2026-12)
const SOCIAL = require('./mgmt-social');   // social media followers (2026-12)

db.exec(`
CREATE TABLE IF NOT EXISTS mgmt_daily_stats (
  business_date TEXT PRIMARY KEY,
  rooms_total INTEGER,
  rooms_occupied INTEGER,
  rooms_ooo INTEGER,
  room_revenue INTEGER,
  total_revenue INTEGER,
  arrivals INTEGER,
  departures INTEGER,
  audit_done_at INTEGER,
  source TEXT NOT NULL,
  entered_by TEXT,
  entered_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS comp_hotels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS comp_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hotel_id INTEGER,
  own INTEGER NOT NULL DEFAULT 0,
  stay_date TEXT NOT NULL,
  source TEXT NOT NULL,
  room_type TEXT,
  meal_plan TEXT,
  refundable INTEGER,
  price INTEGER NOT NULL,
  entered_by TEXT,
  entered_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comp_rates_stay ON comp_rates(stay_date);
`);

const enabled = () => process.env.MGMT_DASHBOARD !== '0';
const RIYADH = 3 * 3600000, DAY = 86400000;
const sar = n => (n / 100).toFixed(2);
const ymd = ms => new Date(ms + RIYADH).toISOString().slice(0, 10);          // Riyadh calendar day
const dayStart = ms => Date.parse(ymd(ms) + 'T00:00:00Z') - RIYADH;          // Riyadh midnight
const SOURCES = ['Booking.com', 'Agoda', 'Expedia', 'Trip.com', 'Almosafer', 'Google Hotels', 'Hotel website', 'Phone call', 'Other'];
const MEALS = ['Room only', 'Breakfast', 'Half board', 'Full board'];

// Period → [from, to) in ms, plus the previous period of the same length.
function range(period, now = Date.now()){
  const today = dayStart(now), end = today + DAY;
  const d = new Date(now + RIYADH);
  let from;
  if(period === 'week') from = today - 6 * DAY;
  else if(period === 'month') from = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - RIYADH;
  else if(period === 'year') from = Date.UTC(d.getUTCFullYear(), 0, 1) - RIYADH;
  else { period = 'today'; from = today; }
  const len = end - from;
  return { period, from, to: end, prevFrom: from - len, prevTo: from, days: Math.round(len / DAY) };
}

function revenueBlock(r){
  const sum = (a, b) => db.prepare(`SELECT COUNT(*) days, SUM(rooms_total) rt, SUM(rooms_occupied) ro, SUM(rooms_ooo) rooo, SUM(room_revenue) rr, SUM(total_revenue) tr, SUM(arrivals) arr, SUM(departures) dep, MAX(audit_done_at) audit
    FROM mgmt_daily_stats WHERE business_date >= ? AND business_date < ?`).get(ymd(a), ymd(b));
  const shape = s => {
    if(!s || !s.days) return null;
    const avail = (s.rt || 0) - (s.rooo || 0);
    return { days: s.days, roomRevenue: s.rr || 0, totalRevenue: s.tr || 0, roomRevenueText: sar(s.rr || 0), totalRevenueText: sar(s.tr || 0),
      occupancy: avail > 0 ? Math.round((s.ro || 0) / avail * 1000) / 10 : null,
      adrText: s.ro ? sar(Math.round((s.rr || 0) / s.ro)) : null,
      revparText: avail > 0 ? sar(Math.round((s.rr || 0) / avail)) : null,
      occupied: s.ro || 0, available: avail, ooo: s.rooo || 0, arrivals: s.arr || 0, departures: s.dep || 0, auditDoneAt: s.audit || null };
  };
  const last = db.prepare('SELECT business_date, source, entered_at FROM mgmt_daily_stats ORDER BY business_date DESC LIMIT 1').get();
  return { connected: false, source: last ? last.source : 'none', lastDate: last ? last.business_date : null, lastEnteredAt: last ? last.entered_at : null,
    current: shape(sum(r.from, r.to)), previous: shape(sum(r.prevFrom, r.prevTo)) };
}

function paymentsBlock(r, liteConnected){
  const tot = (a, b) => db.prepare(`SELECT COALESCE(SUM(amount - refunded_amount),0) n, COUNT(*) c FROM pay_links WHERE status='PAID' AND paid_at >= ? AND paid_at < ?`).get(a, b);
  const cur = tot(r.from, r.to), prev = tot(r.prevFrom, r.prevTo);
  // Bars: one per day (up to 31 days), else one per month.
  const bars = [];
  if(r.days <= 31){
    const n = Math.max(r.days, 7), start = r.to - n * DAY;
    for(let i = 0; i < n; i++){ const a = start + i * DAY; bars.push({ label: ymd(a), total: tot(a, a + DAY).n }); }
  } else {
    const d = new Date(r.from + RIYADH);
    for(let m = 0; m < 12; m++){
      const a = Date.UTC(d.getUTCFullYear(), m, 1) - RIYADH, b = Date.UTC(d.getUTCFullYear(), m + 1, 1) - RIYADH;
      if(a >= r.to) break;
      bars.push({ label: ymd(a).slice(0, 7), total: tot(a, b).n });
    }
  }
  bars.forEach(b => { b.totalText = sar(b.total); });
  return { connected: liteConnected, total: cur.n, totalText: sar(cur.n), count: cur.c, prevTotal: prev.n, prevTotalText: sar(prev.n),
    waiting: db.prepare(`SELECT COUNT(*) n FROM pay_links WHERE status='ACTIVE'`).get().n, bars };
}

function tasksBlock(r, now = Date.now()){
  const open = db.prepare(`SELECT t.id, t.dept, t.priority, t.created_at, t.assigned_id, t.due_at,
      (SELECT COUNT(*) FROM task_assignees a WHERE a.task_id = t.id) AS team
    FROM tasks t WHERE t.status NOT IN ('COMPLETED','CANCELLED')`).all();
  const late = t => t.due_at ? now > t.due_at : (now - t.created_at) > (SHARED.SLA_MIN[t.priority] || SHARED.SLA_MIN.Normal) * 60000;
  const byDept = {};
  open.forEach(t => { byDept[t.dept] = (byDept[t.dept] || 0) + 1; });
  const done = (a, b) => db.prepare(`SELECT COUNT(*) n, AVG(completed_at - created_at) avg FROM tasks WHERE status='COMPLETED' AND completed_at >= ? AND completed_at < ?`).get(a, b);
  const cur = done(r.from, r.to), prev = done(r.prevFrom, r.prevTo);
  return { open: open.length, overdue: open.filter(late).length, unassigned: open.filter(t => !t.assigned_id && !t.team).length,
    completed: cur.n, prevCompleted: prev.n, avgMinutes: cur.avg ? Math.round(cur.avg / 60000) : null,
    byDept: Object.entries(byDept).sort((a, b) => b[1] - a[1]).map(([dept, n]) => ({ dept, open: n })) };
}

function rateObj(x){
  return { id: x.id, hotelId: x.hotel_id, own: !!x.own, hotel: x.own ? 'NAS Hotel' : (x.hotel_name || '—'), stayDate: x.stay_date, source: x.source,
    roomType: x.room_type || '', mealPlan: x.meal_plan || '', refundable: x.refundable == null ? null : !!x.refundable,
    price: x.price, priceText: sar(x.price), enteredAt: x.entered_at };
}
// Latest rate per hotel (and NAS) for one stay date.
function competitorBlock(stayDate){
  const date = stayDate || (db.prepare('SELECT stay_date FROM comp_rates WHERE stay_date >= ? ORDER BY stay_date LIMIT 1').get(ymd(Date.now())) || {}).stay_date
    || (db.prepare('SELECT stay_date FROM comp_rates ORDER BY stay_date DESC LIMIT 1').get() || {}).stay_date || ymd(Date.now());
  const rows = db.prepare(`SELECT r.*, h.name hotel_name FROM comp_rates r LEFT JOIN comp_hotels h ON h.id = r.hotel_id
    WHERE r.stay_date = ? AND r.id IN (SELECT MAX(id) FROM comp_rates WHERE stay_date = ? GROUP BY own, hotel_id) ORDER BY r.own DESC, r.price`).all(date, date).map(rateObj);
  const comp = rows.filter(x => !x.own), own = rows.find(x => x.own) || null;
  const prices = comp.map(x => x.price);
  const avg = prices.length ? Math.round(prices.reduce((a, b) => a + b, 0) / prices.length) : null;
  return { connected: false, source: rows.length ? 'manual' : 'none', stayDate: date, hotels: db.prepare('SELECT COUNT(*) n FROM comp_hotels WHERE active=1').get().n,
    own, rows, minText: prices.length ? sar(Math.min(...prices)) : null, maxText: prices.length ? sar(Math.max(...prices)) : null,
    avg, avgText: avg != null ? sar(avg) : null, diffPct: own && avg ? Math.round((own.price - avg) / avg * 1000) / 10 : null,
    lastUpdated: rows.reduce((m, x) => Math.max(m, x.enteredAt), 0) || null };
}

function integrationsList(liteConnected){
  return [
    { key: 'lite', name: 'Lite payments', status: liteConnected ? 'connected' : 'not_connected', note: liteConnected ? 'Payment links and webhook' : 'Set LITE_API_KEY in Railway' },
    { key: 'jaras', name: 'Jaras PMS', status: 'not_connected', note: 'Phase 2 · Night Audit figures are entered by hand until then' },
    (() => { const g = REVIEWS.gstate; const on = REVIEWS.googleConnected();
      return { key: 'google', name: 'Google reviews', status: on ? (g.lastError ? 'error' : 'connected') : 'not_connected',
        note: on ? (g.lastError ? 'Last sync failed: ' + g.lastError : g.lastSync ? 'Last sync ' + new Date(g.lastSync + RIYADH).toISOString().slice(0, 16).replace('T', ' ') : 'Connected · first sync pending') : 'Needs Google Business Profile API approval (Railway variables GOOGLE_*)' }; })(),
    { key: 'ota', name: 'OTA reviews', status: 'not_connected', note: 'Booking.com, Agoda, Expedia, Trip.com: upload each extranet export (CSV / .xlsx)' },
    { key: 'rates', name: 'Competitor rates', status: 'not_connected', note: 'Phase 4 · rates are entered by hand until a provider is chosen' },
    (() => { const m = SOCIAL.mstate; const on = SOCIAL.metaConnected();
      return { key: 'social', name: 'Social media (Instagram / Facebook)', status: on ? (m.lastError ? 'error' : 'connected') : 'not_connected',
        note: on ? (m.lastError ? 'Last sync failed: ' + m.lastError : m.lastSync ? 'Last sync ' + new Date(m.lastSync + RIYADH).toISOString().slice(0, 16).replace('T', ' ') : 'Connected · first sync pending') : 'Needs a Meta Graph API token (Railway variables META_*). TikTok, Snapchat, X, YouTube: typed in' }; })(),
  ];
}

const int = (v, max) => { const n = Number(v); return Number.isInteger(n) && n >= 0 && n <= max ? n : null; };
const money = v => { if(v === '' || v == null) return null; const n = Math.round(Number(String(v).replace(/,/g, '')) * 100); return Number.isFinite(n) && n >= 0 && n <= 1e10 ? n : NaN; };
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(Date.parse(s + 'T00:00:00Z'));
const csvCell = v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? '"' + (/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""') + '"' : s; };

// ---------------------------------------------------------------- Night Audit file upload (2026-12)
// Until the Jaras API is connected, Accounts / the Owner can upload the Night
// Audit report exported from Jaras (CSV or Excel .xlsx). Two layouts work:
//  - a table: a header row (Date, Total rooms, Occupied, ...) and one row per day;
//  - a summary report: a label in one cell and its number in the next
//    ("Room Revenue | 13,500.00"), one business day per file.
// Labels are matched in English and Arabic. Nothing is saved until the person
// checks the preview and presses Save; saved rows are marked source 'upload'.
const zlib = require('zlib');
const FIELDS = {
  date: ['business date', 'audit date', 'night audit date', 'report date', 'date', 'تاريخ العمل', 'التاريخ'],
  rt: ['total rooms', 'rooms total', 'number of rooms', 'room count', 'إجمالي الغرف', 'عدد الغرف'],
  ro: ['occupied rooms', 'rooms occupied', 'rooms sold', 'room nights', 'occupied', 'الغرف المشغولة', 'الغرف المباعة', 'مشغولة'],
  ooo: ['out of order', 'ooo rooms', 'ooo', 'out of service', 'خارج الخدمة'],
  rr: ['room revenue', 'rooms revenue', 'accommodation revenue', 'إيراد الغرف', 'إيرادات الغرف'],
  tr: ['total revenue', 'grand total', 'total income', 'إجمالي الإيراد', 'إجمالي الإيرادات'],
  arr: ['arrivals', 'check-ins', 'check ins', 'الوصول', 'القادمون'],
  dep: ['departures', 'check-outs', 'check outs', 'المغادرة', 'المغادرون'],
};
const norm = s => String(s == null ? '' : s).toLowerCase().replace(/[ً-ْ]/g, '').replace(/[_:.()\-]+/g, ' ').replace(/\s+/g, ' ').trim();
function fieldOf(label){
  const n = norm(label); if(!n || n.length > 60) return null;
  let best = null, len = 0;
  for(const [k, list] of Object.entries(FIELDS)) for(const w of list){ if((n === w || n.startsWith(w + ' ') || n.endsWith(' ' + w) || n.includes(w)) && w.length > len){ best = k; len = w.length; } }
  return best;
}
const num = v => { if(typeof v === 'number') return v; const s = String(v == null ? '' : v).replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660).replace(/[,\s]|SAR|ر\.?س/gi, ''); if(!/^-?\d+(\.\d+)?$/.test(s)) return null; return Number(s); };
function toDate(v){
  if(typeof v === 'number' && v > 30000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);  // Excel serial day
  const s = String(v == null ? '' : v).trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/); if(m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/); if(m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;  // day/month/year (Saudi style)
  const t = Date.parse(s); return isNaN(t) || !/\d{4}/.test(s) ? null : new Date(t + 3 * 3600000).toISOString().slice(0, 10);
}
function parseCsv(text){
  text = text.replace(/^﻿/, '');
  const delim = (text.split('\n')[0].match(/;/g) || []).length > (text.split('\n')[0].match(/,/g) || []).length ? ';' : (text.includes('\t') && !text.includes(',') ? '\t' : ',');
  const rows = []; let row = [], cell = '', q = false;
  for(let i = 0; i < text.length; i++){
    const c = text[i];
    if(q){ if(c === '"'){ if(text[i + 1] === '"'){ cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if(c === '"') q = true; else if(c === delim){ row.push(cell); cell = ''; } else if(c === '\n'){ row.push(cell); rows.push(row); row = []; cell = ''; } else if(c !== '\r') cell += c;
  }
  if(cell || row.length){ row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => String(x).trim()));
}
// Minimal .xlsx reader: first worksheet, shared + inline strings, numbers. No outside libraries.
function parseXlsx(buf){
  const files = {};
  let eocd = -1; for(let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--){ if(buf.readUInt32LE(i) === 0x06054b50){ eocd = i; break; } }
  if(eocd < 0) throw new Error('This is not a valid .xlsx file.');
  let p = buf.readUInt32LE(eocd + 16); const count = buf.readUInt16LE(eocd + 10);
  for(let n = 0; n < count; n++){
    if(buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    if(/^xl\/(sharedStrings\.xml|worksheets\/sheet\d+\.xml|workbook\.xml)$/.test(name)){
      const ln = buf.readUInt16LE(off + 26), le = buf.readUInt16LE(off + 28), data = buf.slice(off + 30 + ln + le, off + 30 + ln + le + csize);
      if(csize > 20 * 1024 * 1024) throw new Error('The file is too large.');
      files[name] = (method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: 50 * 1024 * 1024 }) : data).toString('utf8');
    }
    p += 46 + nlen + elen + clen;
  }
  const dec = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(d)).replace(/&amp;/g, '&');
  const shared = [...(files['xl/sharedStrings.xml'] || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => dec([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join('')));
  const sheetName = Object.keys(files).filter(n => /worksheets/.test(n)).sort()[0];
  if(!sheetName) throw new Error('No worksheet found in the file.');
  const rows = [];
  for(const r of files[sheetName].matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)){
    const row = [];
    for(const c of r[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)){
      const ref = (c[1].match(/r="([A-Z]+)\d+"/) || [])[1] || '', type = (c[1].match(/t="(\w+)"/) || [])[1];
      const col = ref ? [...ref].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1 : row.length;
      const v = ((c[2] || '').match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      let val = '';
      if(type === 's') val = shared[Number(v)] || '';
      else if(type === 'inlineStr') val = dec([...(c[2] || '').matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join(''));
      else if(type === 'str' || type === 'b') val = v != null ? dec(v) : '';
      else val = v != null && v !== '' ? Number(v) : '';
      row[col] = val;
    }
    for(let i = 0; i < row.length; i++) if(row[i] === undefined) row[i] = '';
    if(row.some(x => String(x).trim())) rows.push(row);
  }
  return rows;
}
// Grid → day rows. Returns { layout, rows:[{date, rt, ro, ooo, rr, tr, arr, dep}], missing:[...] }
function gridToDays(grid, fallbackDate){
  // 1) table layout: a row whose cells name >= 3 fields, with a date column or one data row
  for(let h = 0; h < Math.min(grid.length, 15); h++){
    const map = {}; grid[h].forEach((cell, i) => { const f = fieldOf(cell); if(f && map[f] == null && typeof cell === 'string') map[f] = i; });
    const metric = ['rt', 'ro', 'rr', 'tr'].filter(k => map[k] != null).length;
    if(metric >= 2 && Object.keys(map).length >= 3){
      const rows = [];
      for(const r of grid.slice(h + 1)){
        const d = map.date != null ? toDate(r[map.date]) : fallbackDate;
        const o = { date: d }; for(const k of ['rt', 'ro', 'ooo', 'rr', 'tr', 'arr', 'dep']) o[k] = map[k] != null ? num(r[map[k]]) : null;
        if(!o.date && !o.rr && !o.ro) continue;
        if(['rt', 'ro', 'rr', 'tr'].every(k => o[k] == null)) continue;
        rows.push(o);
      }
      if(rows.length) return { layout: 'table', rows };
    }
  }
  // 2) summary layout: label cell followed by its value (first number to the right)
  const o = { date: null, rt: null, ro: null, ooo: null, rr: null, tr: null, arr: null, dep: null };
  for(const r of grid) for(let i = 0; i < r.length; i++){
    const f = fieldOf(r[i]); if(!f || typeof r[i] !== 'string') continue;
    for(let j = i + 1; j < Math.min(r.length, i + 6); j++){
      if(f === 'date'){ const d = toDate(r[j]); if(d){ if(!o.date) o.date = d; break; } }
      else { const v = num(r[j]); if(v != null){ if(o[f] == null) o[f] = v; break; } }
    }
  }
  if(!o.date) o.date = fallbackDate || null;
  const found = ['rt', 'ro', 'ooo', 'rr', 'tr', 'arr', 'dep'].filter(k => o[k] != null).length;
  return { layout: 'summary', rows: found ? [o] : [] };
}
function parseUpload(buf, filename, fallbackDate){
  const ext = String(filename || '').toLowerCase().split('.').pop();
  let grid;
  if(ext === 'xlsx') grid = parseXlsx(buf);
  else if(ext === 'csv' || ext === 'txt') grid = parseCsv(buf.toString('utf8'));
  else if(ext === 'xls') throw new Error('Old .xls files cannot be read. In Excel, choose File → Save As → .xlsx (or CSV) and upload that.');
  else throw new Error('Upload a .csv or .xlsx file.');
  const out = gridToDays(grid, fallbackDate);
  if(!out.rows.length) throw new Error('No Night Audit figures were found in this file. Check that it has labels such as Total rooms, Occupied rooms and Room revenue.');
  return out;
}

// One day of Night Audit figures (amounts in halalas) → list of problems (empty = OK).
function dayErrors(v){
  const errs = [];
  if(!isDate(v.date) || v.date > ymd(Date.now())) errs.push('Choose the business date (today or earlier).');
  if(v.rt == null || v.rt < 1) errs.push('Enter the total number of rooms.');
  if(v.ro == null) errs.push('Enter the occupied rooms.');
  if(v.ooo == null) errs.push('Out-of-order rooms must be a whole number.');
  if(v.rt != null && v.ro != null && v.ooo != null && v.ro + v.ooo > v.rt) errs.push('Occupied + out-of-order rooms cannot be more than the total rooms.');
  if(v.rr == null || Number.isNaN(v.rr)) errs.push('Enter the room revenue (SAR).');
  if(Number.isNaN(v.tr) || v.tr == null) errs.push('Enter the total revenue (SAR).');
  if(v.rr != null && v.tr != null && !Number.isNaN(v.rr) && !Number.isNaN(v.tr) && v.tr < v.rr) errs.push('Total revenue cannot be less than room revenue.');
  if(v.arr == null || v.dep == null) errs.push('Arrivals and departures must be whole numbers.');
  return errs;
}
function saveDay(v, source, userId){
  const now = Date.now();
  db.prepare(`INSERT INTO mgmt_daily_stats (business_date, rooms_total, rooms_occupied, rooms_ooo, room_revenue, total_revenue, arrivals, departures, audit_done_at, source, entered_by, entered_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(business_date) DO UPDATE SET rooms_total=excluded.rooms_total, rooms_occupied=excluded.rooms_occupied, rooms_ooo=excluded.rooms_ooo, room_revenue=excluded.room_revenue,
      total_revenue=excluded.total_revenue, arrivals=excluded.arrivals, departures=excluded.departures, audit_done_at=excluded.audit_done_at, source=excluded.source, entered_by=excluded.entered_by, entered_at=excluded.entered_at`)
    .run(v.date, v.rt, v.ro, v.ooo, v.rr, v.tr, v.arr, v.dep, now, source, userId, now);
}

function register({ route, authenticate, sendJSON, readBody, liteConnected }){
  const me = (req, res, perm) => {
    if(!enabled()){ sendJSON(res, 404, { error: 'The Management Dashboard is switched off.' }); return null; }
    const a = authenticate(req); if(!a){ sendJSON(res, 401, { error: 'Not authenticated.' }); return null; }
    if(!PERMS.can(a.user, 'mgmt.view') || (perm && !PERMS.can(a.user, perm))){ sendJSON(res, 403, { error: 'You do not have access to this part of the Management Dashboard.' }); return null; }
    return a.user;
  };
  const lite = () => { try{ return !!liteConnected(); }catch(e){ return false; } };
  const q = req => new URL(req.url, 'http://x').searchParams;

  route('GET', /^\/api\/mgmt\/overview$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    const r = range(q(req).get('period'));
    sendJSON(res, 200, {
      period: r.period, from: ymd(r.from), to: ymd(r.to - 1), generatedAt: Date.now(), user: { name: u.name, role: u.role },
      can: { revenue: PERMS.can(u, 'mgmt.revenue'), competitors: PERMS.can(u, 'mgmt.competitors'), payments: PERMS.can(u, 'payments.reports') },
      revenue: PERMS.can(u, 'mgmt.revenue') ? revenueBlock(r) : null,
      payments: PERMS.can(u, 'payments.reports') ? paymentsBlock(r, lite()) : null,
      tasks: tasksBlock(r),
      competitors: competitorBlock(),
      reviews: REVIEWS.summary(30),
      social: SOCIAL.summary(),
      integrations: integrationsList(lite()),
    });
  });

  // Night Audit figures typed in by hand (until Jaras is connected).
  route('GET', /^\/api\/mgmt\/revenue$/, async (req, res) => {
    const u = me(req, res, 'mgmt.revenue'); if(!u) return;
    const r = range(q(req).get('period') || 'month');
    const days = db.prepare('SELECT * FROM mgmt_daily_stats WHERE business_date >= ? AND business_date < ? ORDER BY business_date DESC').all(ymd(r.from), ymd(r.to)).map(d => {
      const avail = (d.rooms_total || 0) - (d.rooms_ooo || 0);
      return { date: d.business_date, roomsTotal: d.rooms_total, roomsOccupied: d.rooms_occupied, roomsOoo: d.rooms_ooo, roomRevenueText: sar(d.room_revenue || 0), totalRevenueText: sar(d.total_revenue || 0),
        occupancy: avail > 0 ? Math.round(d.rooms_occupied / avail * 1000) / 10 : null, adrText: d.rooms_occupied ? sar(Math.round(d.room_revenue / d.rooms_occupied)) : null,
        arrivals: d.arrivals, departures: d.departures, source: d.source, enteredAt: d.entered_at };
    });
    sendJSON(res, 200, { period: r.period, summary: revenueBlock(r), days });
  });
  route('POST', /^\/api\/mgmt\/revenue$/, async (req, res) => {
    const u = me(req, res, 'mgmt.revenue'); if(!u) return;
    const b = await readBody(req);
    const v = { date: String(b.date || ''), rt: int(b.roomsTotal, 2000), ro: int(b.roomsOccupied, 2000), ooo: int(b.roomsOoo || 0, 2000), rr: money(b.roomRevenue), tr: money(b.totalRevenue), arr: int(b.arrivals || 0, 2000), dep: int(b.departures || 0, 2000) };
    const errs = dayErrors(v);
    if(errs.length) return sendJSON(res, 400, { error: errs.join(' ') });
    const source = b.source === 'upload' ? 'upload' : 'manual';
    saveDay(v, source, u.id);
    AUDIT.logAudit(u.id, 'mgmt.revenue.save', 'mgmt_daily_stats', v.date, `${source} · rooms ${v.ro}/${v.rt} · room revenue ${sar(v.rr)} SAR`);
    sendJSON(res, 200, { ok: true });
  });
  // Night Audit file upload: { filename, data (base64), date? (for a one-day report without a date), commit? }
  // Without commit it only reads the file and answers a preview; with commit it saves every valid day.
  route('POST', /^\/api\/mgmt\/revenue\/import$/, async (req, res) => {
    const u = me(req, res, 'mgmt.revenue'); if(!u) return;
    const b = await readBody(req);
    const filename = String(b.filename || '').slice(0, 120);
    let buf; try{ buf = Buffer.from(String(b.data || ''), 'base64'); }catch(e){ buf = null; }
    if(!buf || !buf.length) return sendJSON(res, 400, { error: 'Choose a file to upload.' });
    if(buf.length > 5 * 1024 * 1024) return sendJSON(res, 400, { error: 'The file is larger than 5 MB.' });
    let parsed;
    try{ parsed = parseUpload(buf, filename, isDate(b.date) ? b.date : null); }catch(e){ return sendJSON(res, 400, { error: e.message }); }
    const rows = parsed.rows.slice(0, 400).map(r => {
      const v = { date: r.date || '', rt: r.rt == null ? null : Math.round(r.rt), ro: r.ro == null ? null : Math.round(r.ro), ooo: Math.round(r.ooo || 0), rr: r.rr == null ? null : Math.round(r.rr * 100), tr: r.tr == null ? (r.rr == null ? null : Math.round(r.rr * 100)) : Math.round(r.tr * 100), arr: Math.round(r.arr || 0), dep: Math.round(r.dep || 0) };
      const errs = dayErrors(v);
      return { date: v.date || null, roomsTotal: v.rt, roomsOccupied: v.ro, roomsOoo: v.ooo, roomRevenue: v.rr == null ? null : sar(v.rr), totalRevenue: v.tr == null ? null : sar(v.tr), arrivals: v.arr, departures: v.dep,
        totalFromFile: r.tr != null, ok: !errs.length, errors: errs, exists: !!(v.date && db.prepare('SELECT 1 FROM mgmt_daily_stats WHERE business_date=?').get(v.date)), _v: v };
    });
    if(b.commit){
      const good = rows.filter(r => r.ok);
      if(!good.length) return sendJSON(res, 400, { error: 'Nothing to save: ' + (rows[0] ? rows[0].errors.join(' ') : 'no rows') });
      good.forEach(r => saveDay(r._v, 'upload', u.id));
      AUDIT.logAudit(u.id, 'mgmt.revenue.upload', 'mgmt_daily_stats', good.map(r => r.date).slice(0, 5).join(','), `${filename} · ${good.length} day(s) saved`);
      return sendJSON(res, 200, { ok: true, saved: good.length, skipped: rows.length - good.length });
    }
    rows.forEach(r => { delete r._v; });
    sendJSON(res, 200, { layout: parsed.layout, filename, rows });
  });

  // Competitor hotels and rates (typed in by hand until a provider is connected).
  route('GET', /^\/api\/mgmt\/competitors$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    const d = q(req).get('date');
    const date = isDate(d) ? d : null;
    const block = competitorBlock(date);
    const history = db.prepare(`SELECT r.*, h.name hotel_name FROM comp_rates r LEFT JOIN comp_hotels h ON h.id = r.hotel_id ORDER BY r.id DESC LIMIT 60`).all().map(rateObj);
    sendJSON(res, 200, { canEdit: PERMS.can(u, 'mgmt.competitors'), hotels: db.prepare('SELECT id, name FROM comp_hotels WHERE active=1 ORDER BY name').all(),
      sources: SOURCES, meals: MEALS, summary: block, history });
  });
  route('POST', /^\/api\/mgmt\/competitors\/hotels$/, async (req, res) => {
    const u = me(req, res, 'mgmt.competitors'); if(!u) return;
    const b = await readBody(req);
    const name = String(b.name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    if(name.length < 2) return sendJSON(res, 400, { error: 'Enter the hotel name.' });
    if(db.prepare('SELECT 1 FROM comp_hotels WHERE active=1 AND lower(name)=lower(?)').get(name)) return sendJSON(res, 400, { error: 'This hotel is already on the list.' });
    const id = db.prepare('INSERT INTO comp_hotels (name, active, created_by, created_at) VALUES (?,1,?,?)').run(name, u.id, Date.now()).lastInsertRowid;
    AUDIT.logAudit(u.id, 'mgmt.competitor.add', 'comp_hotel', id, name);
    sendJSON(res, 200, { ok: true, id: Number(id) });
  });
  route('POST', /^\/api\/mgmt\/competitors\/hotels\/(\d+)\/remove$/, async (req, res, p) => {
    const u = me(req, res, 'mgmt.competitors'); if(!u) return;
    const h = db.prepare('SELECT * FROM comp_hotels WHERE id=? AND active=1').get(Number(p[0]));
    if(!h) return sendJSON(res, 404, { error: 'Hotel not found.' });
    db.prepare('UPDATE comp_hotels SET active=0 WHERE id=?').run(h.id);   // kept for the price history
    AUDIT.logAudit(u.id, 'mgmt.competitor.remove', 'comp_hotel', h.id, h.name);
    sendJSON(res, 200, { ok: true });
  });
  route('POST', /^\/api\/mgmt\/competitors\/rates$/, async (req, res) => {
    const u = me(req, res, 'mgmt.competitors'); if(!u) return;
    const b = await readBody(req);
    const own = !!b.own;
    const hotel = own ? null : db.prepare('SELECT * FROM comp_hotels WHERE id=? AND active=1').get(Number(b.hotelId));
    const price = money(b.price);
    const errs = [];
    if(!own && !hotel) errs.push('Choose the hotel.');
    if(!isDate(b.stayDate)) errs.push('Choose the stay date.');
    if(!SOURCES.includes(b.source)) errs.push('Choose where the rate was seen.');
    if(price == null || Number.isNaN(price) || price < 100 || price > 10000000) errs.push('Enter a price between 1 and 100,000 SAR.');
    if(b.mealPlan && !MEALS.includes(b.mealPlan)) errs.push('Choose a meal plan from the list.');
    if(errs.length) return sendJSON(res, 400, { error: errs.join(' ') });
    const id = db.prepare('INSERT INTO comp_rates (hotel_id, own, stay_date, source, room_type, meal_plan, refundable, price, entered_by, entered_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(hotel ? hotel.id : null, own ? 1 : 0, b.stayDate, b.source, String(b.roomType || '').trim().slice(0, 60) || null, b.mealPlan || null,
        b.refundable === true ? 1 : b.refundable === false ? 0 : null, price, u.id, Date.now()).lastInsertRowid;
    AUDIT.logAudit(u.id, 'mgmt.rate.add', 'comp_rate', id, `${own ? 'NAS Hotel' : hotel.name} ${b.stayDate} ${sar(price)} SAR (${b.source})`);
    sendJSON(res, 200, { ok: true, id: Number(id) });
  });

  // Lite payments report (+ CSV download).
  route('GET', /^\/api\/mgmt\/payments$/, async (req, res) => {
    const u = me(req, res, 'payments.reports'); if(!u) return;
    const r = range(q(req).get('period') || 'month');
    const rows = db.prepare(`SELECT ref, purpose, guest_name, room, amount, refunded_amount, currency, status, created_at, paid_at, method FROM pay_links
      WHERE (paid_at >= ? AND paid_at < ?) OR (paid_at IS NULL AND created_at >= ? AND created_at < ?) ORDER BY COALESCE(paid_at, created_at) DESC LIMIT 2000`).all(r.from, r.to, r.from, r.to);
    if(q(req).get('format') === 'csv'){
      const head = ['Reference', 'Purpose', 'Guest', 'Room', 'Amount (SAR)', 'Refunded (SAR)', 'Status', 'Created (Riyadh)', 'Paid (Riyadh)', 'Method'];
      const t = ms => ms ? new Date(ms + RIYADH).toISOString().slice(0, 16).replace('T', ' ') : '';
      const body = rows.map(x => [x.ref, x.purpose, x.guest_name, x.room, sar(x.amount), sar(x.refunded_amount), x.status, t(x.created_at), t(x.paid_at), x.method].map(csvCell).join(','));
      const csv = '﻿' + [head.join(',')].concat(body).join('\r\n');
      AUDIT.logAudit(u.id, 'mgmt.payments.export', 'pay_links', null, `${r.period} · ${rows.length} rows`);
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="nas-payments-${ymd(r.from)}-to-${ymd(r.to - 1)}.csv"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(csv);
    }
    sendJSON(res, 200, { period: r.period, summary: paymentsBlock(r, lite()),
      rows: rows.slice(0, 300).map(x => ({ ref: x.ref, purpose: x.purpose, guest: x.guest_name, room: x.room, amountText: sar(x.amount), refundedText: sar(x.refunded_amount), status: x.status, createdAt: x.created_at, paidAt: x.paid_at, method: x.method })) });
  });

  // Guest reviews (Google + OTAs) — routes live in mgmt-reviews.js, same sign-in and permission check.
  REVIEWS.register({ route, sendJSON, readBody, me, parseCsv, parseXlsx });
  REVIEWS.start();
  SOCIAL.register({ route, sendJSON, readBody, me });
  SOCIAL.start();

  route('GET', /^\/api\/mgmt\/integrations$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    sendJSON(res, 200, { canManage: PERMS.can(u, 'integrations.manage'), integrations: integrationsList(lite()) });
  });
}

module.exports = { register, enabled, range, ymd, SOURCES, MEALS, parseUpload, parseXlsx, parseCsv };
