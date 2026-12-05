'use strict';
/* =========================================================
   Management Dashboard — Social media (2026-12)

   Followers, posts, reach and engagement for NAS Hotel's accounts, with a
   30-day change and a simple history chart.

   - Instagram + Facebook: the official Meta Graph API. Switched on only when
     these Railway variables are set (never in code): META_ACCESS_TOKEN plus
     META_IG_USER_ID and/or META_PAGE_ID. OPS then saves one snapshot a day
     (checked every 6 hours). Until then: "Not connected".
   - TikTok, Snapchat, X, YouTube (and Instagram / Facebook before Meta is
     connected): figures are typed in from each app's insights screen.
   - Read-only: OPS never posts to any account.
   - New table only (mgmt_social_stats). Nothing existing is changed.
========================================================= */
const { db } = require('./db');
const PERMS = require('./permissions');
const AUDIT = require('./audit');

db.exec(`
CREATE TABLE IF NOT EXISTS mgmt_social_stats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  stat_date TEXT NOT NULL,
  followers INTEGER,
  posts INTEGER,
  reach INTEGER,
  engagement INTEGER,
  mode TEXT NOT NULL,
  entered_by TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(platform, stat_date)
);
`);

const PLATFORMS = { instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', snapchat: 'Snapchat', x: 'X (Twitter)', youtube: 'YouTube' };
const RIYADH = 3 * 3600000;
const ymd = t => new Date(t + RIYADH).toISOString().slice(0, 10);
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(Date.parse(s + 'T00:00:00Z'));
const cnt = v => { if(v === '' || v == null) return null; const n = Number(String(v).replace(/[,\s]/g, '')); return Number.isInteger(n) && n >= 0 && n <= 1e10 ? n : NaN; };

function save(v, mode, userId){
  db.prepare(`INSERT INTO mgmt_social_stats (platform, stat_date, followers, posts, reach, engagement, mode, entered_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(platform, stat_date) DO UPDATE SET followers=excluded.followers, posts=excluded.posts, reach=COALESCE(excluded.reach, reach),
      engagement=COALESCE(excluded.engagement, engagement), mode=excluded.mode, entered_by=excluded.entered_by, created_at=excluded.created_at`)
    .run(v.platform, v.date, v.followers, v.posts, v.reach, v.engagement, mode, userId || null, Date.now());
}

/* ---------------------------------------------------------------- Meta Graph API */
const mcfg = () => ({ token: process.env.META_ACCESS_TOKEN || '', ig: process.env.META_IG_USER_ID || '', page: process.env.META_PAGE_ID || '',
  base: process.env.META_API_BASE || 'https://graph.facebook.com/v21.0' });
const okUrl = u => /^https:\/\//.test(u) || (process.env.META_ALLOW_LOCAL_TEST === '1' && /^http:\/\/127\.0\.0\.1:\d+/.test(u));
function metaConnected(){ const c = mcfg(); return !!(c.token && (c.ig || c.page) && okUrl(c.base)); }
let fetchImpl = (...a) => fetch(...a);
const mstate = { lastSync: null, lastError: null };
async function graph(path){
  const c = mcfg();
  const r = await fetchImpl(c.base + path, { headers: { Authorization: 'Bearer ' + c.token } });   // token in the header, never in the URL
  const d = await r.json().catch(() => ({}));
  if(!r.ok) throw new Error('Meta: ' + ((d.error && d.error.message) || r.status));
  return d;
}
async function metaSync(){
  if(!metaConnected()) return { skipped: true };
  const c = mcfg(), date = ymd(Date.now()), saved = [];
  try{
    if(c.ig){
      const d = await graph('/' + encodeURIComponent(c.ig) + '?fields=followers_count,media_count');
      let reach = null;
      try{ const ins = await graph('/' + encodeURIComponent(c.ig) + '/insights?metric=reach&period=day'); const v = ins.data && ins.data[0] && ins.data[0].values; if(v && v.length) reach = Number(v[v.length - 1].value) || 0; }catch(e){ /* insights need extra approval — followers still saved */ }
      save({ platform: 'instagram', date, followers: Number(d.followers_count) || 0, posts: Number(d.media_count) || 0, reach, engagement: null }, 'meta_api', null); saved.push('instagram');
    }
    if(c.page){
      const d = await graph('/' + encodeURIComponent(c.page) + '?fields=followers_count,fan_count');
      save({ platform: 'facebook', date, followers: Number(d.followers_count != null ? d.followers_count : d.fan_count) || 0, posts: null, reach: null, engagement: null }, 'meta_api', null); saved.push('facebook');
    }
    Object.assign(mstate, { lastSync: Date.now(), lastError: null });
    return { saved };
  }catch(e){ Object.assign(mstate, { lastSync: Date.now(), lastError: e.message }); return { error: e.message }; }
}

/* ---------------------------------------------------------------- summary */
function summary(){
  const today = ymd(Date.now()), ago30 = ymd(Date.now() - 30 * 86400000), since = ymd(Date.now() - 90 * 86400000);
  const out = [];
  for(const [k, label] of Object.entries(PLATFORMS)){
    const last = db.prepare('SELECT * FROM mgmt_social_stats WHERE platform=? ORDER BY stat_date DESC LIMIT 1').get(k);
    if(!last) continue;
    const base = db.prepare('SELECT followers FROM mgmt_social_stats WHERE platform=? AND stat_date<=? AND followers IS NOT NULL ORDER BY stat_date DESC LIMIT 1').get(k, ago30);
    const hist = db.prepare('SELECT stat_date, followers FROM mgmt_social_stats WHERE platform=? AND stat_date>=? AND followers IS NOT NULL ORDER BY stat_date').all(k, since);
    out.push({ platform: k, label, date: last.stat_date, followers: last.followers, posts: last.posts, reach: last.reach, engagement: last.engagement, mode: last.mode,
      change30: base && last.followers != null ? last.followers - base.followers : null, history: hist.map(h => ({ date: h.stat_date, followers: h.followers })) });
  }
  return { today, totalFollowers: out.reduce((s, p) => s + (p.followers || 0), 0), change30: out.some(p => p.change30 != null) ? out.reduce((s, p) => s + (p.change30 || 0), 0) : null,
    platforms: out, meta: { connected: metaConnected(), lastSync: mstate.lastSync, lastError: mstate.lastError } };
}

function register({ route, sendJSON, readBody, me }){
  route('GET', /^\/api\/mgmt\/social$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    const recent = db.prepare('SELECT * FROM mgmt_social_stats ORDER BY stat_date DESC, id DESC LIMIT 60').all()
      .map(r => ({ id: r.id, platform: r.platform, label: PLATFORMS[r.platform] || r.platform, date: r.stat_date, followers: r.followers, posts: r.posts, reach: r.reach, engagement: r.engagement, mode: r.mode }));
    sendJSON(res, 200, { canEdit: PERMS.can(u, 'mgmt.social'), platforms: PLATFORMS, summary: summary(), recent });
  });
  route('POST', /^\/api\/mgmt\/social$/, async (req, res) => {           // type figures in from the app's insights
    const u = me(req, res, 'mgmt.social'); if(!u) return;
    const b = await readBody(req);
    const v = { platform: PLATFORMS[b.platform] ? b.platform : null, date: b.date, followers: cnt(b.followers), posts: cnt(b.posts), reach: cnt(b.reach), engagement: cnt(b.engagement) };
    const errs = [];
    if(!v.platform) errs.push('Choose the platform.');
    if(!isDate(v.date) || v.date > ymd(Date.now())) errs.push('Choose a date that is not in the future.');
    if(v.followers == null || Number.isNaN(v.followers)) errs.push('Enter the number of followers.');
    for(const k of ['posts', 'reach', 'engagement']) if(Number.isNaN(v[k])) errs.push('Enter ' + k + ' as a whole number (or leave it empty).');
    if(errs.length) return sendJSON(res, 400, { error: errs.join(' ') });
    save(v, 'manual', u.id);
    AUDIT.logAudit(u.id, 'mgmt.social.save', 'mgmt_social', null, `${PLATFORMS[v.platform]} ${v.date} · ${v.followers} followers`);
    sendJSON(res, 200, { ok: true });
  });
  route('POST', /^\/api\/mgmt\/social\/sync$/, async (req, res) => {
    const u = me(req, res, 'mgmt.social'); if(!u) return;
    if(!metaConnected()) return sendJSON(res, 409, { error: 'Meta (Instagram / Facebook) is not connected yet.' });
    const r = await metaSync();
    if(r.error) return sendJSON(res, 502, { error: r.error });
    sendJSON(res, 200, Object.assign({ ok: true }, r));
  });
}
let timer = null;
function start(){ if(timer) return; timer = setInterval(() => { metaSync().catch(() => {}); }, Number(process.env.SOCIAL_POLL_MS) || 6 * 3600000); timer.unref(); setTimeout(() => metaSync().catch(() => {}), 8000).unref(); }

module.exports = { register, start, summary, metaConnected, metaSync, mstate, _setFetch: f => { fetchImpl = f; } };
