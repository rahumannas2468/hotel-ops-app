// Fresh Home photo + task alert sound (2026-11).
// 1. API answers are never cached (Cache-Control: no-store); every page,
//    script and stylesheet is served "no-cache" so phones always get the
//    latest app after a deploy.
// 2. The Home photo: /api/dashboard-image?known=<updatedAt> answers
//    "unchanged" without the image when nothing changed; the app checks every
//    minute and whenever it comes back to the front, so a new photo shows
//    up without logging out or clearing cookies.
// 3. Alert sound + vibration for new tasks assigned to me AND new unassigned
//    tasks of my own department (not ones I created, not other departments).
//    "Test notification sound" button in My Profile.
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');
const { BASE_URL, launchOpts, makeLog } = require('./helpers/login');

const PNG1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const call = async (method, path, body, bearer) => {
    const h = { 'Content-Type': 'application/json' }; if (bearer) h.Authorization = 'Bearer ' + bearer;
    const r = await fetch(BASE_URL + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch (e) {}
    return { status: r.status, data, headers: r.headers };
  };
  // Test-only sessions written straight into the TEST database.
  const sessionOf = (userId) => {
    const t = 'test-' + crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(t, userId, Date.now() + 3600000);
    db.prepare('UPDATE users SET must_change_password=0 WHERE id=?').run(userId);
    return t;
  };
  const jsErrors = [];

  try {
    const OWNER = sessionOf('nasser'), HK = sessionOf('juwel'), RECEP = sessionOf('saudi');

    // ================================================== 1. caching headers
    const me = await call('GET', '/api/me', null, HK);
    log('API answers are not cached (no-store)', /no-store/.test(me.headers.get('cache-control') || ''));
    const cc = {};
    for (const f of ['/', '/app.js', '/roster-ui.js', '/leave2-ui.js', '/permissions-ui.js', '/style.css', '/hotel-bg.jpg']) cc[f] = (await fetch(BASE_URL + f)).headers.get('cache-control') || '';
    log('Every page, script, stylesheet and the default photo is "no-cache"', Object.values(cc).every(v => /no-cache/.test(v)), JSON.stringify(cc));

    // ================================================== 2. Home photo version check
    const g0 = await call('GET', '/api/dashboard-image', null, HK);
    log('Without "known" the full answer comes back (no custom photo yet)', g0.status === 200 && g0.data.image === null);
    log('"known" empty + no photo → unchanged', (await call('GET', '/api/dashboard-image?known=', null, HK)).data.unchanged === true);
    const up1 = await call('PUT', '/api/admin/dashboard-image', { dataUri: PNG1 }, OWNER);
    const v1 = String(up1.data.image.updatedAt);
    const g1 = await call('GET', '/api/dashboard-image?known=', null, HK);
    log('After the Admin uploads, an old version gets the new photo', g1.data.image && g1.data.image.dataUri === PNG1 && !g1.data.unchanged);
    const g2 = await call('GET', '/api/dashboard-image?known=' + v1, null, HK);
    log('The current version gets "unchanged" (no image data sent)', g2.data.unchanged === true && !('image' in g2.data));
    log('No session → 401', (await call('GET', '/api/dashboard-image?known=' + v1)).status === 401);

    // ================================================== 3. UI: staff phone picks up a new photo without re-login
    const ctx = await browser.newContext({ viewport: { width: 430, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => jsErrors.push(e.message));
    await page.addInitScript(t => localStorage.setItem('hotelops_token', t), HK);
    await page.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#appShell:visible', { timeout: 10000 });
    await page.waitForFunction(p => document.getElementById('hotelBanner').src === p, PNG1, { timeout: 8000 }).catch(() => {});
    log('UI: the phone shows the current photo', (await page.evaluate(() => document.getElementById('hotelBanner').src)) === PNG1);
    await new Promise(r => setTimeout(r, 5));
    await call('PUT', '/api/admin/dashboard-image', { dataUri: PNG2 }, OWNER);
    // The app is "brought back to the front": the browser fires visibilitychange.
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForFunction(p => document.getElementById('hotelBanner').src === p, PNG2, { timeout: 8000 }).catch(() => {});
    log('UI: coming back to the app shows the new photo (no logout / cookie clearing)', (await page.evaluate(() => document.getElementById('hotelBanner').src)) === PNG2);
    // Minute check: forced by moving the last check time back.
    await call('PUT', '/api/admin/dashboard-image', { dataUri: PNG1 }, OWNER);
    await page.evaluate(async () => { State.dashboardImageCheckedAt = 0; await refreshData(); });
    await page.waitForFunction(p => document.getElementById('hotelBanner').src === p, PNG1, { timeout: 8000 }).catch(() => {});
    log('UI: the regular refresh also picks up a changed photo', (await page.evaluate(() => document.getElementById('hotelBanner').src)) === PNG1);

    // ================================================== 4. UI: alert sound for new tasks
    await page.evaluate(() => { window.__chimes = 0; window.playChime = function(){ window.__chimes++; }; });
    const chimes = () => page.evaluate(() => window.__chimes);
    const poll = () => page.evaluate(async () => { await refreshData(); });
    await poll();
    const t1 = await call('POST', '/api/tasks', { room: 105, type: 'Room Cleaning', priority: 'Normal', description: 'pool task' }, RECEP);
    await poll();
    log('A new unassigned Housekeeping task rings for Housekeeping staff', t1.status === 201 && (await chimes()) === 1, 'status ' + t1.status + ' chimes ' + await chimes());
    log('…and shows the new-task banner', await page.evaluate(() => document.getElementById('newTaskBanner').classList.contains('show')));
    const t2 = await call('POST', '/api/tasks', { room: 106, type: 'AC Problem', priority: 'Normal', description: 'other dept' }, RECEP);
    await poll();
    log('A Maintenance task does not ring for Housekeeping', t2.status === 201 && (await chimes()) === 1);
    const t3 = await call('POST', '/api/tasks', { room: 107, type: 'Room Cleaning', priority: 'Normal', description: 'own task' }, HK);
    await poll();
    log('A task I created myself does not ring', (t3.status === 201 || t3.status === 403) && (await chimes()) === 1, 'status ' + t3.status);
    const t4 = await call('POST', '/api/tasks', { room: 108, type: 'Room Cleaning', priority: 'Normal', description: 'assigned', assignedId: 'juwel' }, OWNER);
    await poll();
    log('A task assigned to me rings', t4.status === 201 && (await chimes()) === 2, 'chimes ' + await chimes());
    await poll();
    log('Nothing rings twice for the same task', (await chimes()) === 2);

    // ================================================== 5. Test sound button
    await page.evaluate(() => App.openAccount());
    await page.waitForSelector('#accTestSound', { timeout: 5000 });
    await page.click('#accTestSound');
    log('UI: My Profile has "Test notification sound" and it plays the alert', (await chimes()) === 3);
    await ctx.close();
    log('No JavaScript errors', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    await browser.close();
    const failed = summarize();
    process.exit(failed ? 1 : 0);
  }
})();
