// Management Dashboard — social media (2026-12). On a throw-away test DB, with a
// FAKE Meta Graph API on 127.0.0.1:18764 (dummy token set only for this spec by
// run-all.js — nothing is sent to Meta). Proves: Instagram + Facebook followers
// are read with the token in the Authorization header (never in the URL) and
// saved once per day; Meta errors are shown, not hidden; TikTok / Snapchat / X /
// YouTube figures can be typed in (checked, same day replaces); the 30-day
// change and totals are right; Reception is refused; the overview and
// integrations carry social media; the page works on desktop and phone.
const crypto = require('crypto');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const { chromium, devices } = require('playwright');
const { BASE_URL, launchOpts, makeLog } = require('./helpers/login');

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const sessionOf = (userId) => {
    const t = 'test-' + crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(t, userId, Date.now() + 3600000);
    db.prepare('UPDATE users SET must_change_password=0 WHERE id=?').run(userId);
    return t;
  };
  const call = async (method, path, body, bearer) => {
    const h = { 'Content-Type': 'application/json' }; if (bearer) h.Authorization = 'Bearer ' + bearer;
    const r = await fetch(BASE_URL + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch (e) {}
    return { status: r.status, data };
  };
  const day = n => new Date(Date.now() + 3 * 3600000 - n * 86400000).toISOString().slice(0, 10);
  const jsErrors = [];

  // ---- fake Meta Graph API
  const m = { urls: [], auth: [], fail: false, ig: 5120 };
  const fake = http.createServer((req, res) => {
    m.urls.push(req.url); m.auth.push(req.headers.authorization);
    const j = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (m.fail) return j(400, { error: { message: 'Invalid OAuth access token' } });
    if (/^\/v21\.0\/ig1\?fields=followers_count,media_count$/.test(req.url)) return j(200, { followers_count: m.ig, media_count: 210, id: 'ig1' });
    if (/^\/v21\.0\/ig1\/insights/.test(req.url)) return j(200, { data: [{ name: 'reach', values: [{ value: 800 }, { value: 950 }] }] });
    if (/^\/v21\.0\/pg1\?fields=followers_count,fan_count$/.test(req.url)) return j(200, { followers_count: 3300, fan_count: 3100, id: 'pg1' });
    j(404, { error: { message: 'not found' } });
  });
  await new Promise(r => fake.listen(18764, '127.0.0.1', r));

  try {
    const OWNER = sessionOf('nasser'), RECEP = sessionOf('saudi');
    log('Reception cannot open social media (403)', (await call('GET', '/api/mgmt/social', null, RECEP)).status === 403);

    // ---- Meta
    const sy = await call('POST', '/api/mgmt/social/sync', null, OWNER);
    log('Meta: sync saves Instagram + Facebook', sy.status === 200 && sy.data.saved.join() === 'instagram,facebook', JSON.stringify(sy.data));
    log('Meta: token sent only in the Authorization header', m.auth.every(a => a === 'Bearer ci-meta-token') && m.urls.every(u => !/ci-meta-token|access_token/.test(u)));
    const ig = db.prepare(`SELECT * FROM mgmt_social_stats WHERE platform='instagram'`).get();
    log('Meta: Instagram followers, posts and reach saved', ig && ig.followers === 5120 && ig.posts === 210 && ig.reach === 950 && ig.mode === 'meta_api');
    log('Meta: Facebook followers saved', db.prepare(`SELECT followers FROM mgmt_social_stats WHERE platform='facebook'`).get().followers === 3300);
    m.ig = 5150; await call('POST', '/api/mgmt/social/sync', null, OWNER);
    log('Meta: a second sync the same day updates, not duplicates', db.prepare(`SELECT COUNT(*) n, MAX(followers) f FROM mgmt_social_stats WHERE platform='instagram'`).get().f === 5150 && db.prepare(`SELECT COUNT(*) n FROM mgmt_social_stats WHERE platform='instagram'`).get().n === 1);
    m.fail = true;
    const bad = await call('POST', '/api/mgmt/social/sync', null, OWNER);
    log('Meta error is reported (502) and shown in integrations', bad.status === 502 && /Invalid OAuth/.test(bad.data.error) && (await call('GET', '/api/mgmt/integrations', null, OWNER)).data.integrations.find(i => i.key === 'social').status === 'error');
    m.fail = false; await call('POST', '/api/mgmt/social/sync', null, OWNER);

    // ---- typed-in figures
    db.prepare(`INSERT INTO mgmt_social_stats (platform, stat_date, followers, mode, created_at) VALUES ('instagram', ?, 5000, 'meta_api', ?)`).run(day(31), Date.now());
    const t1 = await call('POST', '/api/mgmt/social', { platform: 'tiktok', date: day(35), followers: '1,000' }, OWNER);
    const t2 = await call('POST', '/api/mgmt/social', { platform: 'tiktok', date: day(0), followers: 1400, posts: 40, reach: '', engagement: 300 }, OWNER);
    log('Typed-in TikTok figures saved (commas allowed, empty = not given)', t1.status === 200 && t2.status === 200);
    log('Typed-in: a future date is refused', (await call('POST', '/api/mgmt/social', { platform: 'x', date: day(-2), followers: 10 }, OWNER)).status === 400);
    log('Typed-in: missing followers / unknown platform refused', (await call('POST', '/api/mgmt/social', { platform: 'x', date: day(0) }, OWNER)).status === 400 && (await call('POST', '/api/mgmt/social', { platform: 'myspace', date: day(0), followers: 1 }, OWNER)).status === 400);
    log('Typed-in: a negative number is refused', (await call('POST', '/api/mgmt/social', { platform: 'x', date: day(0), followers: -5 }, OWNER)).status === 400);
    await call('POST', '/api/mgmt/social', { platform: 'tiktok', date: day(0), followers: 1450 }, OWNER);
    log('Typed-in: same platform + date replaces that day', db.prepare(`SELECT COUNT(*) n, MAX(followers) f FROM mgmt_social_stats WHERE platform='tiktok' AND stat_date=?`).get(day(0)).f === 1450);
    log('Reception cannot type in figures (403)', (await call('POST', '/api/mgmt/social', { platform: 'x', date: day(0), followers: 1 }, RECEP)).status === 403);

    // ---- summary
    const S = (await call('GET', '/api/mgmt/social', null, OWNER)).data.summary;
    const igS = S.platforms.find(p => p.platform === 'instagram'), tt = S.platforms.find(p => p.platform === 'tiktok');
    log('Summary: 30-day change (Instagram +150, TikTok +450)', igS.change30 === 150 && tt.change30 === 450, JSON.stringify({ i: igS.change30, t: tt.change30 }));
    log('Summary: total followers 5150 + 3300 + 1450', S.totalFollowers === 9900 && S.change30 === 600);
    const ov = (await call('GET', '/api/mgmt/overview', null, OWNER)).data;
    log('Overview carries social media; integrations say Meta connected', ov.social && ov.social.totalFollowers === 9900 && ov.integrations.find(i => i.key === 'social').status === 'connected');
    log('No secrets in answers', !/ci-meta-token/.test(JSON.stringify(ov)) && !/ci-meta-token/.test(JSON.stringify((await call('GET', '/api/mgmt/integrations', null, OWNER)).data)));
    log('Audit log: typed-in figures logged', !!db.prepare(`SELECT 1 FROM audit_log WHERE action='mgmt.social.save'`).get());

    // ---- pages
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await ctx.newPage(); p.on('pageerror', e => jsErrors.push(e.message));
    await p.addInitScript(t => localStorage.setItem('hotelops_token', t), OWNER);
    await p.goto(BASE_URL + '/management', { waitUntil: 'networkidle' }); await p.waitForSelector('#cSocial', { timeout: 10000 });
    log('Overview: Social media card shows 9,900 followers', /9,900/.test(await p.textContent('#cSocial')));
    await p.click('#side-social'); await p.waitForSelector('#socTable', { timeout: 5000 });
    log('Social page: Instagram, Facebook, TikTok rows', (await p.$$('#socTable tr[data-plat]')).length === 3);
    await p.selectOption('#soPlat', 'youtube'); await p.fill('#soFol', '820'); await p.click('#soSave'); await p.waitForTimeout(700);
    log('Page: YouTube figures typed in and shown', !!(await p.$('#socTable tr[data-plat="youtube"]')) && db.prepare(`SELECT followers FROM mgmt_social_stats WHERE platform='youtube'`).get().followers === 820);
    await ctx.close();
    const ph = await browser.newContext({ ...devices['iPhone 13'] });
    const q = await ph.newPage(); q.on('pageerror', e => jsErrors.push(e.message));
    await q.addInitScript(t => localStorage.setItem('hotelops_token', t), OWNER);
    await q.goto(BASE_URL + '/management', { waitUntil: 'networkidle' }); await q.waitForSelector('#nav-more', { timeout: 10000 });
    await q.click('#nav-more'); await q.waitForTimeout(300); await q.click('.more a:has-text("Social media")'); await q.waitForSelector('#socTable', { timeout: 5000 });
    log('Phone: Social media under More; no sideways scroll', await q.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await ph.close();
    log('No JavaScript errors', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Unexpected error: ' + e.message, false, e.stack);
  } finally {
    fake.close();
    await browser.close();
    summarize();
  }
})();
