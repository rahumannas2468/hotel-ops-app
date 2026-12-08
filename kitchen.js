'use strict';
/*
 * NAS Kitchen Hub — module for NAS Hotel Ops (additive).
 * Kitchen, coffee shop, purchasing, supplier invoices, inventory, packing.
 * - Uses the Ops login: the Kitchen page sends the same Bearer token (localStorage 'hotelops_token').
 * - Own tables only (kc_*) in the same SQLite database; no existing Ops table is altered.
 * - Kitchen roles: Owner / Admin -> admin, Accounts -> accountant, Ops roles named Chef/Kitchen -> chef,
 *   or set per user by a Kitchen admin (table kc_roles).
 * - Page: /kitchen.html redirects to /api/kc/app (served from kitchen/app.html + kitchen/vendor/*.gz).
 * - Switch off with KITCHEN_HUB=0.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { db } = require('./db');

const DIR = path.join(__dirname, 'kitchen');
const DB_DIR = process.env.HOTEL_DB_PATH ? path.dirname(path.resolve(process.env.HOTEL_DB_PATH)) : __dirname;
const FILES_DIR = process.env.KC_FILES_DIR || path.join(DB_DIR, 'kitchen-files');
const PERMS = JSON.parse(fs.readFileSync(path.join(DIR, 'perms.json'), 'utf8')); PERMS.admin = ['*'];
const KROLES = ['admin', 'accountant', 'chef'];
const now = () => new Date().toISOString();
function httpErr(status, msg, extra) { const e = new Error(msg); e.status = status; e.extra = extra; return e; }

function init() {
  db.exec(`
CREATE TABLE IF NOT EXISTS kc_records(coll TEXT NOT NULL, id TEXT NOT NULL, json TEXT, ver INTEGER NOT NULL, chg INTEGER NOT NULL,
  updated_at TEXT NOT NULL, updated_by TEXT, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(coll,id));
CREATE INDEX IF NOT EXISTS kc_records_chg ON kc_records(chg);
CREATE TABLE IF NOT EXISTS kc_singles(key TEXT PRIMARY KEY, json TEXT NOT NULL, ver INTEGER NOT NULL, chg INTEGER NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT);
CREATE INDEX IF NOT EXISTS kc_singles_chg ON kc_singles(chg);
CREATE TABLE IF NOT EXISTS kc_seq(prefix TEXT PRIMARY KEY, n INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS kc_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kc_audit(id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, server_at TEXT NOT NULL, user_id TEXT, user_name TEXT, role TEXT,
  action TEXT, entity TEXT, ref TEXT, detail TEXT, extra TEXT, ip TEXT);
CREATE TABLE IF NOT EXISTS kc_files(id TEXT PRIMARY KEY, mime TEXT, size INTEGER, sha256 TEXT, path TEXT, previews TEXT, uploaded_by TEXT, uploaded_at TEXT);
CREATE TABLE IF NOT EXISTS kc_roles(user_id TEXT PRIMARY KEY, role TEXT NOT NULL, set_by TEXT, set_at TEXT);
`);
  fs.mkdirSync(FILES_DIR, { recursive: true });
  seedIfEmpty();
}
const meta = (k, v) => { if (v === undefined) { const r = db.prepare('SELECT value FROM kc_meta WHERE key=?').get(k); return r ? r.value : null; } db.prepare('INSERT INTO kc_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v)); };
function nextChg() { const n = Number(meta('chg') || 0) + 1; meta('chg', n); return n; }
let inTx = false;
function tx(fn) { if (inTx) return fn(); db.exec('BEGIN IMMEDIATE'); inTx = true; try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } finally { inTx = false; } }
const COLLS = ['ingredients', 'suppliers', 'dishes', 'flags', 'customers', 'orders', 'extras', 'purchaseRequests', 'invoices', 'stock', 'counts', 'waste', 'cafe.items', 'cafe.sales'];
const SERVER_ONLY = new Set(['users', 'audit', 'seq']);

function seedIfEmpty() {
  if (meta('seeded')) return;
  const st = JSON.parse(fs.readFileSync(path.join(DIR, 'seed-state.json'), 'utf8'));
  tx(() => {
    const chg = nextChg(); const at = now();
    const insR = db.prepare('INSERT INTO kc_records(coll,id,json,ver,chg,updated_at,updated_by) VALUES(?,?,?,?,?,?,?)');
    const insS = db.prepare('INSERT INTO kc_singles(key,json,ver,chg,updated_at,updated_by) VALUES(?,?,?,?,?,?)');
    for (const [k, v] of Object.entries(st)) {
      if (SERVER_ONLY.has(k)) continue;
      if (k === 'cafe') {
        for (const [ck, cv] of Object.entries(v)) { const key = 'cafe.' + ck; if (COLLS.includes(key)) cv.forEach(r => insR.run(key, r.id, JSON.stringify(r), 1, chg, at, 'seed')); else insS.run(key, JSON.stringify(cv), 1, chg, at, 'seed'); }
      } else if (COLLS.includes(k)) v.forEach(r => insR.run(k, r.id, JSON.stringify(r), 1, chg, at, 'seed'));
      else insS.run(k, JSON.stringify(v), 1, chg, at, 'seed');
    }
    const insQ = db.prepare('INSERT INTO kc_seq(prefix,n) VALUES(?,?) ON CONFLICT(prefix) DO UPDATE SET n=MAX(n,excluded.n)');
    for (const [p, n] of Object.entries(st.seq || {})) if (p !== 'U') insQ.run(p, n);
    meta('seeded', at);
  });
  console.log('[kitchen] seeded Kitchen Hub data from the Excel import (no sample customers/orders).');
}
function nextSeq(prefix) { return db.prepare('INSERT INTO kc_seq(prefix,n) VALUES(?,1) ON CONFLICT(prefix) DO UPDATE SET n=n+1 RETURNING n').get(prefix).n; }

/* ---- roles: Ops users -> Kitchen roles ---- */
function defaultRole(u) {
  if (u.role === 'Owner / Admin') return 'admin';
  if (u.role === 'Accounts') return 'accountant';
  if (/chef|kitchen|cook|مطبخ|شيف|طباخ/i.test(String(u.role || '') + ' ' + String(u.title || ''))) return 'chef';
  return null;
}
function kitchenRole(u) {
  if (!u || u.status !== 'ACTIVE') return null;
  if (u.role === 'Owner / Admin') return 'admin';
  const r = db.prepare('SELECT role FROM kc_roles WHERE user_id=?').get(u.id);
  if (r) return KROLES.includes(r.role) ? r.role : null;
  return defaultRole(u);
}
const kuser = (u, role) => ({ id: u.id, username: u.username, name: u.name, role, active: true, lastLogin: u.last_login ? new Date(u.last_login).toISOString() : null });
function kitchenUsers() { return db.prepare("SELECT * FROM users WHERE status='ACTIVE' ORDER BY name").all().map(u => { const r = kitchenRole(u); return r ? kuser(u, r) : null; }).filter(Boolean); }
const can = (u, p) => { const ps = PERMS[u.role] || []; return ps.includes('*') || ps.includes(p); };
const canAny = (u, ...ps) => ps.some(p => can(u, p));

/* ------------------------------------------------------------------ server-side rules for every write */
const same = (a, b, keys) => keys.every(k => JSON.stringify(a ? a[k] : undefined) === JSON.stringify(b ? b[k] : undefined));
const changed = (a, b, k) => JSON.stringify(a ? a[k] : undefined) !== JSON.stringify(b ? b[k] : undefined);
const RULES = {
  ingredients: (u, b, a) => canAny(u, 'price.ingredient', 'edit.minstock', 'review.invoice') || 'ingredients',
  suppliers: (u, b, a) => canAny(u, 'edit.supplier', 'approve.supplier', 'review.invoice') || 'suppliers',
  flags: (u, b, a) => can(u, 'resolve.review') || 'review flags',
  dishes: (u, b, a) => {
    if (can(u, '*')) return true;
    const priceSame = same(b, a, ['price', 'priceHistory']);
    if (canAny(u, 'edit.recipe', 'toggle.dish', 'create.dish') && priceSame) return true;
    if (can(u, 'approve.price') && same(b, a, ['lines', 'versions', 'portions'])) return true;
    return 'menu prices / recipes';
  },
  customers: (u) => canAny(u, 'edit.customer', 'edit.packing') || 'customers',
  orders: (u, b, a) => b ? (canAny(u, 'edit.order', 'status.order', 'post.roomcharge', 'edit.packing') || 'orders') : (can(u, 'edit.order') || 'new orders'),
  extras: (u) => can(u, 'edit.production') || 'production extras',
  purchaseRequests: (u, b, a) => {
    if (!canAny(u, 'create.pr', 'approve.pr')) return 'purchase requests';
    if (changed(b, a, 'status') && ['approved', 'returned', 'rejected'].includes(a && a.status) && !can(u, 'approve.pr')) return 'purchase request approval';
    return true;
  },
  invoices: (u, b, a) => {
    if (!canAny(u, 'upload.invoice', 'review.invoice')) return 'invoices';
    if (b && a && changed(b, a, 'status')) {
      if (['in_review', 'approved', 'posted', 'rejected', 'returned'].includes(a.status) && !can(u, 'review.invoice')) return 'invoice review';
      if (a.status === 'approved' || a.status === 'posted') {
        if (a.approvedById !== u.id) return 'invoice approval (approver must be the signed-in user)';
        if (a.createdById === u.id || a.submittedById === u.id) return 'approving your own invoice';
      }
    }
    if (b && ['approved', 'posted'].includes(b.status) && !can(u, '*') && changed(b, a, 'lines')) return 'changing an approved invoice';
    return true;
  },
  stock: (u, b, a) => (!b ? true : (can(u, '*') || 'stock movements are append-only')),
  counts: (u, b, a) => {
    if (!canAny(u, 'count.stock', 'approve.count')) return 'stock counts';
    if (b && a && changed(b, a, 'status') && a.status === 'approved') {
      if (!can(u, 'approve.count')) return 'count approval';
      if ((a.createdById && a.createdById === u.id) || (a.submittedById && a.submittedById === u.id)) return 'approving your own count';
    }
    return true;
  },
  waste: (u, b, a) => (!b ? (can(u, 'record.waste') || 'waste') : (can(u, 'void.waste') || 'voiding waste')),
  'cafe.items': (u) => canAny(u, 'edit.cafe.recipe', 'edit.cafe.price', 'confirm.cafe.vat') || 'coffee shop menu',
  'cafe.sales': (u) => canAny(u, 'import.sales', 'close.day') || 'coffee shop sales',
};
const SINGLE_RULES = {
  settings: u => canAny(u, 'edit.settings', 'confirm.settings'),
  settingsMeta: u => canAny(u, 'edit.settings', 'confirm.settings'),
  packing: u => can(u, 'edit.packing'),
  aliases: u => canAny(u, 'upload.invoice', 'review.invoice'),
  'cafe.settings': u => canAny(u, 'edit.cafe.price', 'confirm.cafe.vat'),
  'cafe.settingsMeta': u => canAny(u, 'edit.cafe.price', 'confirm.cafe.vat'),
  'cafe.aliases': u => canAny(u, 'import.sales', 'edit.cafe.recipe'),
  'cafe.mapping': u => canAny(u, 'import.sales'),
  'cafe.closes': u => canAny(u, 'close.day'),
};
const DELETABLE = new Set(['extras']);


/* ------------------------------------------------------------------ state */
function loadState() {
  const st = { cafe: {} };
  for (const r of db.prepare('SELECT key,json FROM kc_singles').all()) { if (r.key.startsWith('cafe.')) st.cafe[r.key.slice(5)] = JSON.parse(r.json); else st[r.key] = JSON.parse(r.json); }
  for (const c of COLLS) { const arr = db.prepare('SELECT json FROM kc_records WHERE coll=? AND deleted=0 ORDER BY rowid').all(c).map(r => JSON.parse(r.json)); if (c.startsWith('cafe.')) st.cafe[c.slice(5)] = arr; else st[c] = arr; }
  st.seq = Object.fromEntries(db.prepare('SELECT prefix,n FROM kc_seq').all().map(r => [r.prefix, r.n]));
  st.users = kitchenUsers();
  st.audit = db.prepare('SELECT * FROM kc_audit ORDER BY id DESC LIMIT 3000').all().map(auditRow);
  const vers = {};
  for (const r of db.prepare('SELECT coll,id,ver FROM kc_records WHERE deleted=0').all()) (vers[r.coll] = vers[r.coll] || {})[r.id] = r.ver;
  const sver = Object.fromEntries(db.prepare('SELECT key,ver FROM kc_singles').all().map(r => [r.key, r.ver]));
  return { state: st, vers, sver, chg: Number(meta('chg') || 0), auditId: (db.prepare('SELECT MAX(id) m FROM kc_audit').get().m || 0) };
}
function auditRow(r) { let x = {}; try { x = r.extra ? JSON.parse(r.extra) : {}; } catch (e) { } return { ...x, at: r.at, userId: r.user_id, userName: r.user_name, role: r.role, action: r.action, entity: r.entity, ref: r.ref, detail: r.detail, _aid: r.id }; }
function applySync(u, body, ip) {
  const { records = [], singles = [], audit = [] } = body || {};
  if (records.length > 5000 || singles.length > 100 || audit.length > 500) throw httpErr(413, 'Too many changes in one request');
  return tx(() => {
    const getR = db.prepare('SELECT * FROM kc_records WHERE coll=? AND id=?');
    const conflicts = [];
    for (const c of records) {
      if (!COLLS.includes(c.coll)) throw httpErr(403, 'Unknown collection ' + c.coll);
      const row = getR.get(c.coll, String(c.id));
      const curVer = row && !row.deleted ? row.ver : 0;
      if ((c.baseVer || 0) !== curVer) conflicts.push({ coll: c.coll, id: c.id, server: curVer, base: c.baseVer || 0 });
    }
    for (const s of singles) {
      if (SERVER_ONLY.has(s.key)) throw httpErr(403, 'Read-only: ' + s.key);
      const row = db.prepare('SELECT ver FROM kc_singles WHERE key=?').get(s.key);
      if ((s.baseVer || 0) !== (row ? row.ver : 0)) conflicts.push({ key: s.key, server: row ? row.ver : 0, base: s.baseVer || 0 });
    }
    if (conflicts.length) throw httpErr(409, 'Someone else changed the same data. Your screen has been refreshed — please check and repeat the change.', { conflicts });
    for (const c of records) {
      const row = getR.get(c.coll, String(c.id));
      const before = row && !row.deleted ? JSON.parse(row.json) : null;
      const after = c.json == null ? null : c.json;
      if (after && String(after.id) !== String(c.id)) throw httpErr(400, 'Record id mismatch');
      if (!after && !DELETABLE.has(c.coll) && !can(u, '*')) throw httpErr(403, 'Records cannot be deleted here (' + c.coll + ') — deactivate or void with a reason instead.');
      const rule = RULES[c.coll]; const ok = rule ? rule(u, before, after) : can(u, '*');
      if (ok !== true) throw httpErr(403, 'Not allowed for your role: ' + (typeof ok === 'string' ? ok : c.coll));
    }
    for (const s of singles) {
      const rule = SINGLE_RULES[s.key];
      const ok = rule ? rule(u) : can(u, '*');
      if (!ok) throw httpErr(403, 'Not allowed for your role: ' + s.key);
    }
    const chg = nextChg(); const at = now(); const out = { vers: [], sver: [] };
    for (const c of records) {
      const row = getR.get(c.coll, String(c.id)); const ver = (row ? row.ver : 0) + 1;
      if (c.json == null) db.prepare('UPDATE kc_records SET deleted=1,json=NULL,ver=?,chg=?,updated_at=?,updated_by=? WHERE coll=? AND id=?').run(ver, chg, at, u.id, c.coll, String(c.id));
      else if (row) db.prepare('UPDATE kc_records SET json=?,deleted=0,ver=?,chg=?,updated_at=?,updated_by=? WHERE coll=? AND id=?').run(JSON.stringify(c.json), ver, chg, at, u.id, c.coll, String(c.id));
      else db.prepare('INSERT INTO kc_records(coll,id,json,ver,chg,updated_at,updated_by) VALUES(?,?,?,?,?,?,?)').run(c.coll, String(c.id), JSON.stringify(c.json), ver, chg, at, u.id);
      out.vers.push([c.coll, String(c.id), c.json == null ? 0 : ver]);
    }
    for (const s of singles) {
      const row = db.prepare('SELECT ver FROM kc_singles WHERE key=?').get(s.key); const ver = (row ? row.ver : 0) + 1;
      db.prepare('INSERT INTO kc_singles(key,json,ver,chg,updated_at,updated_by) VALUES(?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json,ver=excluded.ver,chg=excluded.chg,updated_at=excluded.updated_at,updated_by=excluded.updated_by')
        .run(s.key, JSON.stringify(s.json), ver, chg, at, u.id);
      out.sver.push([s.key, ver]);
    }
    for (const e of audit.slice().reverse()) { if (e && (e.action === 'login' || e.action === 'logout')) continue; insertAudit(u, e, ip); }
    out.chg = chg;
    return out;
  });
}
function changesSince(since) {
  const recs = db.prepare('SELECT coll,id,json,ver,deleted FROM kc_records WHERE chg>?').all(since).map(r => ({ coll: r.coll, id: r.id, json: r.deleted ? null : JSON.parse(r.json), ver: r.deleted ? 0 : r.ver }));
  const singles = db.prepare('SELECT key,json,ver FROM kc_singles WHERE chg>?').all(since).map(r => ({ key: r.key, json: JSON.parse(r.json), ver: r.ver }));
  return { records: recs, singles, chg: Number(meta('chg') || 0) };
}


function insertAudit(u, e, ip) {
  const { at, action, entity, ref, detail, userId, userName, role, _aid, ...extra } = e || {};
  db.prepare('INSERT INTO kc_audit(at,server_at,user_id,user_name,role,action,entity,ref,detail,extra,ip) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(String(at || now()), now(), u ? u.id : null, u ? u.name : 'system', u ? u.role : '', String(action || ''), String(entity || ''), ref == null ? null : String(ref), String(detail || '').slice(0, 2000), JSON.stringify(extra).slice(0, 20000), ip || null);
}

/* ---- page ---- */
let PAGE = null, PAGE_GZ = null;
function buildPage() {
  const V = path.join(DIR, 'vendor');
  const js = f => zlib.gunzipSync(fs.readFileSync(path.join(V, f + '.gz'))).toString('utf8').replace(/<\/script/gi, '<\\/script');
  const b64 = f => fs.readFileSync(path.join(V, f)).toString('base64');
  const libs = ['jsQR.js', 'xlsx.full.min.js', 'pdf.min.js', 'tesseract.min.js', 'pdf.worker.min.js'].map(f => '<script>' + js(f) + '</script>\n').join('')
    + '<script type="text/plain" id="emb-tworker">' + js('worker.min.js') + '</script>\n'
    + '<script type="text/plain" id="emb-tcore">' + js('tesseract-core-lstm.wasm.js') + '</script>\n'
    + '<script type="text/plain" id="emb-lang-ara">' + b64('ara.traineddata.gz') + '</script>\n'
    + '<script type="text/plain" id="emb-lang-eng">' + b64('eng.traineddata.gz') + '</script>\n';
  const html = fs.readFileSync(path.join(DIR, 'app.html'), 'utf8');
  PAGE = Buffer.from(html.replace('<!--KC_LIBS-->', () => libs), 'utf8'); PAGE_GZ = zlib.gzipSync(PAGE);
}
const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};
function rawBody(req, limit) {
  return new Promise((ok, ko) => { const parts = []; let n = 0; req.on('data', c => { n += c.length; if (n > limit) { ko(httpErr(413, 'Too large')); req.destroy(); } else parts.push(c); }); req.on('end', () => ok(Buffer.concat(parts))); req.on('error', ko); });
}
async function readJSON(req, limit) { const b = await rawBody(req, limit); try { return JSON.parse(b.toString('utf8') || '{}'); } catch (e) { throw httpErr(400, 'Bad JSON'); } }
const ipOf = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

function register({ route, authenticate, sendJSON }) {
  if (process.env.KITCHEN_HUB === '0') return;
  init();
  const wrap = fn => async (req, res, params) => {
    try { await fn(req, res, params); }
    catch (e) { const st = e.status || 500; if (st >= 500) console.error('[kitchen]', e); sendJSON(res, st, { error: st >= 500 ? 'Server error' : e.message, ...(e.extra || {}) }); }
  };
  const who = req => {
    const a = authenticate(req); if (!a) throw httpErr(401, 'not-signed-in');
    const role = kitchenRole(a.user); if (!role) throw httpErr(403, 'No Kitchen Hub access for this account.');
    return { ...a.user, role, opsRole: a.user.role };
  };
  route('GET', /^\/api\/kc\/app$/, wrap(async (req, res) => {
    if (!PAGE) buildPage();
    const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    res.writeHead(200, { ...PAGE_HEADERS, ...(gz ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}) }); res.end(gz ? PAGE_GZ : PAGE);
  }));
  route('GET', /^\/api\/kc\/access$/, wrap(async (req, res) => {
    const a = authenticate(req); if (!a) throw httpErr(401, 'not-signed-in');
    sendJSON(res, 200, { role: kitchenRole(a.user) });
  }));
  route('GET', /^\/api\/kc\/state$/, wrap(async (req, res) => { const u = who(req); sendJSON(res, 200, { user: kuser(u, u.role), ...loadState() }); }));
  route('GET', /^\/api\/kc\/changes$/, wrap(async (req, res) => {
    who(req); const url = new URL(req.url, 'http://x');
    const ch = changesSince(Number(url.searchParams.get('since') || 0)); ch.users = kitchenUsers();
    ch.audit = db.prepare('SELECT * FROM kc_audit WHERE id>? ORDER BY id DESC LIMIT 500').all(Number(url.searchParams.get('audit') || 0)).map(auditRow);
    sendJSON(res, 200, ch);
  }));
  route('POST', /^\/api\/kc\/sync$/, wrap(async (req, res) => { const u = who(req); sendJSON(res, 200, applySync(u, await readJSON(req, 20e6), ipOf(req))); }));
  route('POST', /^\/api\/kc\/seq$/, wrap(async (req, res) => {
    who(req); const { prefix } = await readJSON(req, 1e3); if (!/^[A-Z]{1,4}$/.test(String(prefix)) || prefix === 'U') throw httpErr(400, 'Bad prefix');
    sendJSON(res, 200, { n: nextSeq(prefix) });
  }));
  route('GET', /^\/api\/kc\/roles$/, wrap(async (req, res) => {
    const u = who(req); if (!can(u, '*')) throw httpErr(403, 'Admins only');
    const rows = db.prepare("SELECT * FROM users WHERE status='ACTIVE' ORDER BY name").all().map(x => { const e = db.prepare('SELECT role FROM kc_roles WHERE user_id=?').get(x.id); return { id: x.id, name: x.name, username: x.username, opsRole: x.role, explicit: e ? e.role : '', role: kitchenRole(x) }; });
    sendJSON(res, 200, { users: rows });
  }));
  route('POST', /^\/api\/kc\/roles$/, wrap(async (req, res) => {
    const u = who(req); if (!can(u, '*')) throw httpErr(403, 'Admins only');
    const { userId, role } = await readJSON(req, 1e4);
    const target = db.prepare('SELECT * FROM users WHERE id=?').get(String(userId || '')); if (!target) throw httpErr(404, 'No such user');
    if (target.id === u.id) throw httpErr(400, 'You cannot change your own Kitchen role');
    if (target.role === 'Owner / Admin') throw httpErr(400, 'Owner / Admin always has full Kitchen access');
    if (role === '' || role == null) db.prepare('DELETE FROM kc_roles WHERE user_id=?').run(target.id);
    else if ([...KROLES, 'none'].includes(role)) db.prepare('INSERT INTO kc_roles(user_id,role,set_by,set_at) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET role=excluded.role,set_by=excluded.set_by,set_at=excluded.set_at').run(target.id, role, u.id, now());
    else throw httpErr(400, 'Bad role');
    insertAudit(u, { action: 'update', entity: 'user', ref: target.id, detail: target.username + ' → Kitchen role: ' + (role || 'automatic') }, ipOf(req));
    sendJSON(res, 200, { ok: true });
  }));
  route('GET', /^\/api\/kc\/files\/([A-Za-z0-9_.:-]{1,80})(\/blob)?$/, wrap(async (req, res, params) => {
    who(req); const row = db.prepare('SELECT * FROM kc_files WHERE id=?').get(params[0]); if (!row) throw httpErr(404, 'No file');
    if (params[1]) { const buf = fs.readFileSync(row.path); res.writeHead(200, { 'Content-Type': row.mime || 'application/octet-stream', 'Content-Length': buf.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' }); return res.end(buf); }
    sendJSON(res, 200, { id: row.id, mime: row.mime, size: row.size, sha256: row.sha256, previews: JSON.parse(row.previews || '[]') });
  }));
  route('POST', /^\/api\/kc\/files\/([A-Za-z0-9_.:-]{1,80})(\/blob)?$/, wrap(async (req, res, params) => {
    const u = who(req); const fid = params[0]; const row = db.prepare('SELECT * FROM kc_files WHERE id=?').get(fid);
    if (params[1]) {
      if (!canAny(u, 'upload.invoice', 'review.invoice')) throw httpErr(403, 'Not allowed');
      if (row) throw httpErr(409, 'File already stored');
      const buf = await rawBody(req, 25e6); const sha = crypto.createHash('sha256').update(buf).digest('hex');
      const fp = path.join(FILES_DIR, fid.replace(/[^A-Za-z0-9_.-]/g, '_') + '-' + sha.slice(0, 12)); fs.writeFileSync(fp, buf);
      db.prepare('INSERT INTO kc_files(id,mime,size,sha256,path,previews,uploaded_by,uploaded_at) VALUES(?,?,?,?,?,?,?,?)').run(fid, String(req.headers['content-type'] || 'application/octet-stream').slice(0, 100), buf.length, sha, fp, '[]', u.id, now());
      return sendJSON(res, 200, { ok: true, sha256: sha });
    }
    if (!row) throw httpErr(404, 'Upload the file first');
    if (row.uploaded_by !== u.id && !can(u, 'review.invoice')) throw httpErr(403, 'Not allowed');
    const b = await readJSON(req, 30e6); const prev = Array.isArray(b.previews) ? b.previews.filter(x => typeof x === 'string' && x.startsWith('data:image/')).slice(0, 30) : [];
    db.prepare('UPDATE kc_files SET previews=? WHERE id=?').run(JSON.stringify(prev), fid); sendJSON(res, 200, { ok: true });
  }));
  route('GET', /^\/api\/kc\/backup$/, wrap(async (req, res) => {
    const u = who(req); if (!can(u, '*')) throw httpErr(403, 'Admins only');
    const st = loadState().state; st.audit = db.prepare('SELECT * FROM kc_audit ORDER BY id DESC').all().map(auditRow);
    const files = db.prepare('SELECT id,mime,size,sha256 FROM kc_files').all();
    insertAudit(u, { action: 'export', entity: 'backup', detail: 'Kitchen Hub backup · ' + files.length + ' file(s) listed' }, ipOf(req));
    sendJSON(res, 200, { kind: 'kc-server-backup', createdAt: now(), db: st, files });
  }));
  console.log('[kitchen] Kitchen Hub module ready at /kitchen.html');
}
module.exports = { register, kitchenRole };
