// Plans calendar (2026-12) on a throw-away test DB. Proves: only Owner / Admin
// can use it (server-checked, Reception 403 + no OPS card); plans are shared
// between Owner / Admin accounts with names on every change; create / edit /
// status / comment work with validation; history and audit are kept; there is
// no delete; the OPS card opens /plans in a new window; the computer week grid
// shows numbered rows under each date with multi-day bars and a details panel
// (Change status / Edit / Comment); the phone shows a week strip + numbered
// day list + bottom sheet with no sideways scroll; no JavaScript errors.
const crypto = require('crypto');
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
  const today = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
  const add = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const ws = add(today, -new Date(today + 'T00:00:00Z').getUTCDay()), we = add(ws, 6);
  const jsErrors = []; const watch = p => p.on('pageerror', e => jsErrors.push(e.message));

  try {
    // A second Owner / Admin account (test DB only) to prove the calendar is shared.
    db.prepare(`INSERT INTO users (id, name, username, password_hash, role, department, title, status, must_change_password, created_at) VALUES ('admin2','Admin Two','admin2','x','Owner / Admin','Management','Admin','ACTIVE',0,?)`).run(Date.now());
    const OWNER = sessionOf('nasser'), ADMIN2 = sessionOf('admin2'), RECEP = sessionOf('saudi');

    log('Reception cannot open the Plans calendar (403)', (await call('GET', `/api/plans?from=${ws}&to=${we}`, null, RECEP)).status === 403);
    log('Reception cannot add a plan (403)', (await call('POST', '/api/plans', { title: 'x y', start: today, end: today }, RECEP)).status === 403);
    log('No sign-in → 401', (await call('GET', `/api/plans?from=${ws}&to=${we}`)).status === 401);

    // ---- validation
    log('Title is required', (await call('POST', '/api/plans', { title: '', start: today }, ADMIN2)).status === 400);
    log('End date before start date is refused', (await call('POST', '/api/plans', { title: 'Bad dates', start: today, end: add(today, -1) }, ADMIN2)).status === 400);
    log('Unknown department is refused', (await call('POST', '/api/plans', { title: 'Odd dept', start: today, department: 'Spa' }, ADMIN2)).status === 400);
    log('Bad date range on the list is refused', (await call('GET', '/api/plans?from=2026-13-01&to=2026-12-01', null, OWNER)).status === 400);

    // ---- create (Admin) → visible to Owner
    const a1 = await call('POST', '/api/plans', { title: 'Lobby AC service', start: today, department: 'Maintenance', responsible: 'Rahuman' }, ADMIN2);
    log('Admin adds a one-day plan (end = start, status Planning)', a1.status === 200 && a1.data.plan.end === today && a1.data.plan.status === 'planning' && a1.data.plan.createdBy === 'Admin Two', JSON.stringify(a1.data));
    const a2 = await call('POST', '/api/plans', { title: 'Ramadan menu launch', start: ws, end: add(ws, 3), department: 'Coffee Shop', status: 'processing', notes: 'Line 1\n<b>not html</b>' }, OWNER);
    const a3 = await call('POST', '/api/plans', { title: 'Fire drill', start: today, department: 'All staff' }, OWNER);
    for (let i = 0; i < 4; i++) await call('POST', '/api/plans', { title: 'Extra ' + (i + 1), start: today, department: 'Reception' }, OWNER);
    const L = (await call('GET', `/api/plans?from=${ws}&to=${we}`, null, OWNER)).data;
    log('Owner sees the plan the Admin wrote (shared calendar)', L.plans.some(p => p.id === a1.data.plan.id && p.createdBy === 'Admin Two'));
    log('List: 7 plans this week, counts by status', L.total === 7 && L.counts.planning === 6 && L.counts.processing === 1, JSON.stringify(L.counts));
    log('A plan outside the range is not listed', (await call('GET', `/api/plans?from=${add(we, 30)}&to=${add(we, 36)}`, null, OWNER)).data.total === 0);

    // ---- edit, status, comment, history
    const id = a1.data.plan.id;
    const e1 = await call('POST', '/api/plans/' + id, { title: 'Lobby AC service + filters', end: add(today, 1) }, OWNER);
    log('Owner edits the Admin’s plan (title, end date)', e1.status === 200 && e1.data.plan.title === 'Lobby AC service + filters' && e1.data.plan.end === add(today, 1) && e1.data.plan.updatedBy === 'Nasser Ahmad');
    log('Edit with an invalid date is refused', (await call('POST', '/api/plans/' + id, { end: add(today, -5) }, OWNER)).status === 400);
    log('Invalid status is refused', (await call('POST', '/api/plans/' + id + '/status', { status: 'finished' }, OWNER)).status === 400);
    for (const s of ['processing', 'in_progress', 'on_hold', 'in_progress', 'done']) await call('POST', '/api/plans/' + id + '/status', { status: s }, ADMIN2);
    log('Status moves Planning → Processing → In progress → On hold → … → Done', (await call('GET', '/api/plans/' + id, null, OWNER)).data.plan.status === 'done');
    const nOf = uid => db.prepare(`SELECT COUNT(*) n FROM notifications WHERE user_id=? AND type='plan_status'`).get(uid).n;
    const last = db.prepare(`SELECT message FROM notifications WHERE user_id='nasser' AND type='plan_status' ORDER BY id DESC LIMIT 1`).get();
    log('Notification: the Owner gets one per status change, with who changed it', nOf('nasser') === 5 && last && /In progress → Done \(by Admin Two\)/.test(last.message), last && last.message);
    log('Notification: not to the person who changed it, not to Reception', nOf('admin2') === 0 && nOf('saudi') === 0);
    log('No notification for edits or comments', (await call('POST', '/api/plans/' + id, { notes: 'note' }, ADMIN2), nOf('nasser') === 5));
    log('Empty comment is refused', (await call('POST', '/api/plans/' + id + '/comments', { body: '   ' }, OWNER)).status === 400);
    await call('POST', '/api/plans/' + id + '/comments', { body: 'Please share the final invoice.' }, OWNER);
    await call('POST', '/api/plans/' + id + '/comments', { body: 'Done, uploaded.' }, ADMIN2);
    const det = (await call('GET', '/api/plans/' + id, null, ADMIN2)).data;
    log('Comments from both accounts, with names', det.comments.length === 2 && det.comments[0].by === 'Nasser Ahmad' && det.comments[1].by === 'Admin Two');
    log('History keeps who changed what (created, 2 edits, 5 status changes, 2 comments)', det.history.length === 10 && det.history.some(h => h.action === 'status' && h.detail === 'On hold → In progress' && h.by === 'Admin Two') && det.history.some(h => h.action === 'edited' && /title/.test(h.detail)), JSON.stringify(det.history.map(h => h.action + ':' + h.detail)));
    const acts = db.prepare(`SELECT DISTINCT action FROM audit_log WHERE action LIKE 'plans.%'`).all().map(a => a.action);
    log('Audit log: create, edit, status, comment', ['plans.create', 'plans.edit', 'plans.status', 'plans.comment'].every(a => acts.includes(a)), acts.join());
    log('There is no delete route', [404, 405].includes((await call('DELETE', '/api/plans/' + id, null, OWNER)).status) && (await call('POST', '/api/plans/' + id + '/delete', {}, OWNER)).status === 404);
    log('Unknown plan → 404', (await call('GET', '/api/plans/999999', null, OWNER)).status === 404);

    // ---- OPS card + new window (phone)
    const ctxP = await browser.newContext({ ...devices['iPhone 13'] });
    const p = await ctxP.newPage(); watch(p);
    await p.addInitScript(t => localStorage.setItem('hotelops_token', t), OWNER);
    await p.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
    await p.waitForSelector('#appShell:visible', { timeout: 10000 });
    await p.click('[data-tab="ops"]'); await p.waitForTimeout(500);
    const card = p.locator('.admin-hub-card:has-text("Plans calendar")');
    log('OPS (Owner): Ops hub shows the Plans calendar card', await card.count() === 1);
    const [pop] = await Promise.all([ctxP.waitForEvent('page', { timeout: 10000 }), card.click()]);
    await pop.waitForLoadState('networkidle'); watch(pop);
    log('Card opens /plans in a new window', /\/plans$/.test(pop.url()), pop.url());
    await pop.waitForSelector('.strip', { timeout: 10000 });
    log('Phone: week strip and numbered list of today (1, 2, 3 …)', await pop.locator('.dayview-phone .row .n').count() >= 5 && (await pop.locator('.dayview-phone .row .n').first().textContent()).trim() === '1');
    log('Phone: no sideways scroll', await pop.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await pop.locator('.dayview-phone .row:has-text("Fire drill")').click();
    await pop.waitForSelector('#sheet:not([hidden]) #bStatus', { timeout: 5000 });
    log('Phone: a plan opens in a bottom sheet with Change status / Edit / Comment', await pop.locator('#sheetBox #bStatus, #sheetBox #bEdit, #sheetBox #bComment').count() === 3);
    await pop.click('#sheetBox #bStatus'); await pop.click('#sheetBox [data-status="in_progress"]'); await pop.waitForTimeout(700);
    log('Phone: status changed from the sheet', db.prepare('SELECT status FROM plan_items WHERE id=?').get(a3.data.plan.id).status === 'in_progress');
    log('Notification: the other Admin is told about the Owner’s change', db.prepare(`SELECT COUNT(*) n FROM notifications WHERE user_id='admin2' AND type='plan_status' AND message LIKE '%Fire drill%Planning → In progress (by Nasser Ahmad)%'`).get().n === 1);
    await pop.click('#sheetBox #bComment'); await pop.fill('#cmText', 'Drill at 10, all staff.'); await pop.click('#cmSend'); await pop.waitForTimeout(700);
    log('Phone: comment added from the sheet', db.prepare('SELECT COUNT(*) n FROM plan_comments WHERE plan_id=?').get(a3.data.plan.id).n === 1);
    await pop.click('#sheetBox [data-close]'); await pop.waitForTimeout(200);
    await pop.click('#fab'); await pop.waitForSelector('#fTitle');
    await pop.fill('#fTitle', 'Supplier visit'); await pop.click('#fSave'); await pop.waitForTimeout(800);
    log('Phone: new plan added with the + button', !!db.prepare(`SELECT 1 FROM plan_items WHERE title='Supplier visit' AND created_by='nasser'`).get());
    await ctxP.close();

    // ---- Reception: no card, no page
    const ctxR = await browser.newContext({ ...devices['iPhone 13'] });
    const r = await ctxR.newPage(); watch(r);
    await r.addInitScript(t => localStorage.setItem('hotelops_token', t), RECEP);
    await r.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
    await r.waitForSelector('#appShell:visible', { timeout: 10000 });
    await r.click('[data-tab="ops"]').catch(() => {}); await r.waitForTimeout(400);
    log('OPS (Reception): no Plans calendar card', await r.locator('.admin-hub-card:has-text("Plans calendar")').count() === 0);
    await r.goto(BASE_URL + '/plans', { waitUntil: 'networkidle' }); await r.waitForTimeout(500);
    log('Reception opening /plans directly sees "only for the Owner / Admin"', /only for the Owner \/ Admin/.test(await r.textContent('body')));
    await ctxR.close();

    // ---- computer: Teams-style week grid
    const ctxD = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const d = await ctxD.newPage(); watch(d);
    await d.addInitScript(t => localStorage.setItem('hotelops_token', t), ADMIN2);
    await d.goto(BASE_URL + '/plans', { waitUntil: 'networkidle' }); await d.waitForSelector('.grid', { timeout: 10000 });
    const rn = await d.$$eval('.grid .rn', els => els.map(e => e.textContent.trim()));
    log('Computer: numbered rows 1, 2, 3, 4 … under the dates (no hours)', rn.slice(0, 4).join() === '1,2,3,4' && rn.length >= 6, rn.join());
    log('Computer: 7 date columns, Sunday first', (await d.$$eval('.grid .gh small', els => els.map(e => e.textContent))).join() === 'SUN,MON,TUE,WED,THU,FRI,SAT');
    log('Computer: multi-day plan shown as a bar', /Ramadan menu launch/.test(await d.textContent('.glane')));
    log('Computer: status chips with counts', /Planning · \d/.test(await d.textContent('#chips')) && /On hold · 0/.test(await d.textContent('#chips')));
    await d.click('.gbar:has-text("Ramadan")'); await d.waitForSelector('#panel #bEdit');
    log('Computer: details panel on the right with Change status / Edit / Comment', await d.locator('#panel #bStatus, #panel #bEdit, #panel #bComment').count() === 3 && /Ramadan menu launch/.test(await d.textContent('#panel')), (await d.locator('#panel #bStatus, #panel #bEdit, #panel #bComment').count()) + ' | ' + (await d.textContent('#panel')).slice(0, 200));
    log('Notes are shown as text, not HTML', /<b>not html<\/b>/.test(await d.textContent('#panel')));
    await d.click('#panel #bEdit'); await d.waitForSelector('#fTitle');
    await d.fill('#fTitle', 'Ramadan menu launch 2027'); await d.click('#fSave'); await d.waitForTimeout(700);
    log('Computer: Edit saves (title)', db.prepare('SELECT title FROM plan_items WHERE id=?').get(a2.data.plan.id).title === 'Ramadan menu launch 2027');
    log('No Department / Responsible on the page (filter, form, details)', await d.locator('#dept, #fDept, #fResp').count() === 0 && !/Responsible|All departments/.test(await d.textContent('body')));
    await d.click('#chips [data-f="done"]'); await d.waitForTimeout(300);
    log('Computer: status filter shows only Done plans', /Lobby AC service/.test(await d.textContent('.grid')) && !/Fire drill|Ramadan/.test(await d.textContent('.grid')));
    await d.click('#chips [data-f=""]');
    await d.click('#views [data-v="month"]'); await d.waitForSelector('.month');
    log('Computer: Month view', (await d.$$('.month .mc')).length % 7 === 0 && /Fire drill/.test(await d.textContent('.month')));
    await d.click('#views [data-v="list"]'); await d.waitForTimeout(500);
    log('Computer: List view', /Supplier visit/.test(await d.textContent('main')));
    log('Computer: no sideways scroll', await d.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await ctxD.close();

    log('No JavaScript errors', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Unexpected error: ' + e.message, false, e.stack);
  } finally {
    await browser.close();
    summarize();
  }
})();
