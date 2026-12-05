// Management Dashboard — Phase 1 (2026-12). Proves, on a throw-away test DB:
// - the API: Owner sees the overview (tasks match the DB, Lite payments after
//   refunds, revenue + competitor blocks "not connected" until figures are
//   typed in); Reception / Accounts get 403; Night Audit figures are validated
//   and give the right occupancy / ADR / RevPAR; competitor hotels + rates give
//   the right low / average / high and NAS difference; the payments CSV has a
//   BOM, the right rows and neutralised spreadsheet formulas; every change is in
//   the audit log; existing tasks are only read, never changed;
// - the pages: the Ops hub card shows only for the Owner and opens /management
//   in a NEW window; on an iPhone 13 the dashboard has the phone layout (bottom
//   menu, no side menu, no sideways scroll); at 1440 px the desktop layout
//   (side menu, five KPI cards in one row); the Night Audit form and the rate
//   form work from the page; signed out → "sign in to OPS"; no JS errors.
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
    const text = await r.text(); let data = null; try { data = JSON.parse(text); } catch (e) {}
    return { status: r.status, data, text, headers: r.headers };
  };
  const today = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
  const jsErrors = [];
  const watch = p => { p.on('pageerror', e => jsErrors.push(e.message)); p.on('dialog', d => d.accept()); };

  try {
    const OWNER = sessionOf('nasser'), RECEP = sessionOf('saudi'), ACCT = sessionOf('ahmad');
    const tasksBefore = db.prepare('SELECT COUNT(*) n, COALESCE(SUM(id),0) s, GROUP_CONCAT(status) st FROM tasks').get();

    // ---------------------------------------------------------------- API: access
    const ov0 = await call('GET', '/api/mgmt/overview?period=today', null, OWNER);
    log('Owner: overview answers 200', ov0.status === 200, String(ov0.status));
    log('Reception: overview is refused (403)', (await call('GET', '/api/mgmt/overview', null, RECEP)).status === 403);
    log('Accounts: overview is refused without mgmt.view (403)', (await call('GET', '/api/mgmt/overview', null, ACCT)).status === 403);
    log('Signed out: overview is refused (401)', (await call('GET', '/api/mgmt/overview')).status === 401);
    log('Reception cannot save revenue (403)', (await call('POST', '/api/mgmt/revenue', { date: today }, RECEP)).status === 403);

    // ---------------------------------------------------------------- API: tasks block = DB
    const o = ov0.data;
    const dbOpen = db.prepare(`SELECT COUNT(*) n FROM tasks WHERE status NOT IN ('COMPLETED','CANCELLED')`).get().n;
    log('Tasks: open count matches the database', o.tasks.open === dbOpen, o.tasks.open + ' vs ' + dbOpen);
    log('Tasks: open-by-department adds up to the open count', o.tasks.byDept.reduce((a, d) => a + d.open, 0) === dbOpen);
    log('Revenue: "not connected" and empty before any figures', o.revenue && o.revenue.connected === false && o.revenue.current === null);
    log('Competitors: empty before any rates', o.competitors.rows.length === 0 && o.competitors.avgText === null);
    log('Integrations: Lite listed; Jaras, Google, rates, social not connected', ['lite', 'jaras', 'google', 'rates', 'social'].every(k => o.integrations.some(i => i.key === k)) && o.integrations.filter(i => i.key !== 'lite').every(i => i.status === 'not_connected'));
    log('Integrations: no secret values in the answer', !/sk_|whsec_|LITE_API_KEY=/.test(JSON.stringify(o.integrations)));

    // ---------------------------------------------------------------- API: Night Audit figures
    const bad = await call('POST', '/api/mgmt/revenue', { date: today, roomsTotal: 60, roomsOccupied: 58, roomsOoo: 5, roomRevenue: 100, totalRevenue: 50 }, OWNER);
    log('Revenue: occupied + OOO > total and total < room revenue are refused', bad.status === 400 && /more than the total rooms/.test(bad.data.error) && /less than room revenue/.test(bad.data.error), bad.data && bad.data.error);
    log('Revenue: a future date is refused', (await call('POST', '/api/mgmt/revenue', { date: '2099-01-01', roomsTotal: 60, roomsOccupied: 1, roomRevenue: 1, totalRevenue: 1 }, OWNER)).status === 400);
    const good = await call('POST', '/api/mgmt/revenue', { date: today, roomsTotal: 60, roomsOccupied: 45, roomsOoo: 0, roomRevenue: '13500', totalRevenue: '15000', arrivals: 12, departures: 9 }, OWNER);
    log('Revenue: valid figures are saved', good.status === 200, JSON.stringify(good.data));
    const ov1 = (await call('GET', '/api/mgmt/overview?period=today', null, OWNER)).data;
    const c1 = ov1.revenue.current;
    log('Revenue: occupancy 75%, ADR 300.00, RevPAR 225.00, total 15000.00', c1 && c1.occupancy === 75 && c1.adrText === '300.00' && c1.revparText === '225.00' && c1.totalRevenueText === '15000.00', JSON.stringify(c1));
    await call('POST', '/api/mgmt/revenue', { date: today, roomsTotal: 60, roomsOccupied: 48, roomsOoo: 2, roomRevenue: '14400', totalRevenue: '16000' }, OWNER);
    const c2 = (await call('GET', '/api/mgmt/overview?period=today', null, OWNER)).data.revenue.current;
    log('Revenue: saving the same date replaces it (48 of 58 available = 82.8%)', c2.days === 1 && c2.occupancy === 82.8 && c2.available === 58, JSON.stringify(c2));

    // ---------------------------------------------------------------- API: competitor rates
    const h1 = await call('POST', '/api/mgmt/competitors/hotels', { name: 'Test Hotel Alpha' }, OWNER);
    const h2 = await call('POST', '/api/mgmt/competitors/hotels', { name: 'Test Hotel Beta' }, OWNER);
    log('Rates: two competitor hotels added', h1.status === 200 && h2.status === 200);
    log('Rates: a duplicate hotel name is refused', (await call('POST', '/api/mgmt/competitors/hotels', { name: 'test hotel alpha' }, OWNER)).status === 400);
    log('Rates: a rate without a valid source is refused', (await call('POST', '/api/mgmt/competitors/rates', { hotelId: h1.data.id, stayDate: today, source: 'Scraped', price: 300 }, OWNER)).status === 400);
    const r1 = await call('POST', '/api/mgmt/competitors/rates', { hotelId: h1.data.id, stayDate: today, source: 'Booking.com', price: '300', mealPlan: 'Breakfast', refundable: true }, OWNER);
    await call('POST', '/api/mgmt/competitors/rates', { hotelId: h2.data.id, stayDate: today, source: 'Agoda', price: '410' }, OWNER);
    await call('POST', '/api/mgmt/competitors/rates', { hotelId: h2.data.id, stayDate: today, source: 'Agoda', price: '400' }, OWNER);  // newer price wins
    await call('POST', '/api/mgmt/competitors/rates', { own: true, stayDate: today, source: 'Hotel website', price: '350' }, OWNER);
    log('Rates: rates saved', r1.status === 200);
    const cs = (await call('GET', '/api/mgmt/overview', null, OWNER)).data.competitors;
    log('Rates: latest price per hotel; low 300, average 350, high 400; NAS 350 = 0%', cs.rows.length === 3 && cs.minText === '300.00' && cs.avgText === '350.00' && cs.maxText === '400.00' && cs.own && cs.own.priceText === '350.00' && cs.diffPct === 0, JSON.stringify({ min: cs.minText, avg: cs.avgText, max: cs.maxText, diff: cs.diffPct, n: cs.rows.length }));
    const hist = (await call('GET', '/api/mgmt/competitors', null, OWNER)).data;
    log('Rates: history keeps every entry (4)', hist.history.length === 4 && hist.canEdit === true);
    log('Reception cannot add a competitor hotel (403)', (await call('POST', '/api/mgmt/competitors/hotels', { name: 'X Hotel' }, RECEP)).status === 403);

    // ---------------------------------------------------------------- API: payments (test rows in the TEST DB only)
    const ins = db.prepare(`INSERT INTO pay_links (ref, purpose, guest_name, room, amount, currency, status, created_by, created_at, paid_at, refunded_amount) VALUES (?,?,?,?,?,'SAR',?,?,?,?,?)`);
    const now = Date.now();
    ins.run('NAS-T1', 'DEPOSIT', 'Test Guest One', '201', 12500, 'PAID', 'nasser', now - 60000, now - 30000, 2500);
    ins.run('NAS-T2', 'ROOM', '=HYPERLINK("http://x")', '305', 5000, 'PAID', 'nasser', now - 50000, now - 20000, 0);
    ins.run('NAS-T3', 'ROOM', 'Waiting Guest', '110', 9900, 'ACTIVE', 'nasser', now - 40000, null, 0);
    const pv = (await call('GET', '/api/mgmt/overview?period=today', null, OWNER)).data.payments;
    log('Payments: today = 125 − 25 refund + 50 = 150.00 SAR, 2 paid', pv.totalText === '150.00' && pv.count === 2, JSON.stringify({ t: pv.totalText, c: pv.count }));
    const pr = await call('GET', '/api/mgmt/payments?period=today', null, OWNER);
    log('Payments report: lists paid and waiting links of the period', pr.status === 200 && pr.data.rows.length === 3 && pr.data.summary.waiting === 1);
    const csv = await call('GET', '/api/mgmt/payments?period=today&format=csv', null, OWNER);
    const raw = new Uint8Array(await (await fetch(BASE_URL + '/api/mgmt/payments?period=today&format=csv', { headers: { Authorization: 'Bearer ' + OWNER } })).arrayBuffer());
    log('CSV: text/csv attachment with a BOM (for Excel Arabic text) and a header row', csv.status === 200 && /text\/csv/.test(csv.headers.get('content-type')) && /attachment/.test(csv.headers.get('content-disposition')) && raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF && csv.text.includes('Reference,Purpose,Guest'));
    log('CSV: amounts in SAR and the refund shown', csv.text.includes('NAS-T1,DEPOSIT,Test Guest One,201,125.00,25.00,PAID'));
    log('CSV: a formula in a guest name is neutralised', csv.text.includes(`"'=HYPERLINK(""http://x"")"`) && !/,=HYPERLINK/.test(csv.text));
    log('Accounts cannot open the payments report without mgmt.view (403)', (await call('GET', '/api/mgmt/payments', null, ACCT)).status === 403);

    // ---------------------------------------------------------------- audit + read-only
    const acts = db.prepare(`SELECT action FROM audit_log WHERE action LIKE 'mgmt.%'`).all().map(a => a.action);
    log('Audit log: revenue, hotel, rate and CSV export are logged', ['mgmt.revenue.save', 'mgmt.competitor.add', 'mgmt.rate.add', 'mgmt.payments.export'].every(a => acts.includes(a)), [...new Set(acts)].join());
    const tasksAfter = db.prepare('SELECT COUNT(*) n, COALESCE(SUM(id),0) s, GROUP_CONCAT(status) st FROM tasks').get();
    log('Existing tasks are untouched (read only)', JSON.stringify(tasksBefore) === JSON.stringify(tasksAfter));

    // ---------------------------------------------------------------- pages: Ops card + new window
    const ctxP = await browser.newContext({ ...devices['iPhone 13'] });
    const p = await ctxP.newPage(); watch(p);
    await p.addInitScript(t => localStorage.setItem('hotelops_token', t), OWNER);
    await p.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
    await p.waitForSelector('#appShell:visible', { timeout: 10000 });
    await p.click('[data-tab="ops"]'); await p.waitForTimeout(500);
    const card = p.locator('.admin-hub-card:has-text("Management Dashboard")');
    log('OPS (phone, Owner): Ops hub shows the Management Dashboard card', await card.count() === 1);
    const [popup] = await Promise.all([ctxP.waitForEvent('page', { timeout: 10000 }), card.click()]);
    await popup.waitForLoadState('networkidle'); watch(popup);
    log('Card opens /management in a NEW window; OPS stays open', /\/management$/.test(popup.url()) && /\/$/.test(p.url()), popup.url());
    await popup.waitForSelector('#kRates', { timeout: 10000 });
    const vis = (pg, sel) => pg.$eval(sel, e => getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0).catch(() => false);
    log('Phone layout: bottom menu shown, side menu hidden', await vis(popup, '#nav') && !(await vis(popup, '#side')));
    log('Phone layout: no sideways scroll', await popup.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    const kp = await popup.$$eval('.kp .k', els => els.map(e => e.id));
    log('Overview: five cards incl. Competitor rates', kp.join() === 'kRevenue,kOcc,kPay,kRates,kTasks', kp.join());
    log('Overview: competitor card shows average 350 and NAS 350', /350/.test(await popup.textContent('#kRates')) && /NAS 350/.test(await popup.textContent('#kRates')));
    log('Overview: revenue card marked MANUAL with 16,000 SAR', /MANUAL/.test(await popup.textContent('#kRevenue')) && /16,000/.test(await popup.textContent('#kRevenue')));
    await ctxP.close();

    const ctxR = await browser.newContext({ ...devices['iPhone 13'] });
    const pr2 = await ctxR.newPage(); watch(pr2);
    await pr2.addInitScript(t => localStorage.setItem('hotelops_token', t), RECEP);
    await pr2.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
    await pr2.waitForSelector('#appShell:visible', { timeout: 10000 });
    await pr2.click('[data-tab="ops"]').catch(() => {}); await pr2.waitForTimeout(400);
    log('OPS (Reception): no Management Dashboard card', await pr2.locator('.admin-hub-card:has-text("Management Dashboard")').count() === 0);
    await pr2.goto(BASE_URL + '/management', { waitUntil: 'networkidle' }); await pr2.waitForTimeout(500);
    log('Reception opening /management directly sees "no access"', /does not have access/.test(await pr2.textContent('body')));
    await ctxR.close();

    // ---------------------------------------------------------------- desktop layout + forms
    const ctxD = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const d = await ctxD.newPage(); watch(d);
    await d.addInitScript(t => localStorage.setItem('hotelops_token', t), OWNER);
    await d.goto(BASE_URL + '/management', { waitUntil: 'networkidle' });
    await d.waitForSelector('#kRates', { timeout: 10000 });
    log('Desktop layout: side menu shown, bottom menu hidden', await vis(d, '#side') && !(await vis(d, '#nav')));
    const tops = await d.$$eval('.kp .k', els => els.map(e => Math.round(e.getBoundingClientRect().top)));
    log('Desktop layout: five KPI cards in one row', tops.length === 5 && new Set(tops).size === 1, tops.join());
    log('Desktop layout: no sideways scroll', await d.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await d.click('#side-revenue'); await d.waitForSelector('#fSave');
    const y = new Date(Date.now() + 3 * 3600000 - 86400000).toISOString().slice(0, 10);
    await d.fill('#fDate', y); await d.fill('#fRt', '60'); await d.fill('#fRo', '30'); await d.fill('#fRr', '9000'); await d.fill('#fTr', '9500');
    await d.click('#fSave'); await d.waitForTimeout(800);
    log('Revenue form (page): yesterday saved and listed', /Night Audit figures saved/.test(await d.textContent('#toast')) && db.prepare('SELECT room_revenue FROM mgmt_daily_stats WHERE business_date=?').get(y).room_revenue === 900000);
    await d.click('#side-rates'); await d.waitForSelector('#rSave');
    await d.selectOption('#rHotel', String(h1.data.id)); await d.fill('#rPrice', '320'); await d.click('#rSave'); await d.waitForTimeout(800);
    log('Rate form (page): new Alpha price 320 replaces 300 (average now 360)', /360/.test(await d.textContent('#cRates')));
    await d.click('#side-payments'); await d.waitForSelector('#csvBtn');
    log('Payments page: transactions listed with refund note', /NAS-T1/.test(await d.textContent('main')) && /refunded/.test(await d.textContent('main')));
    await d.click('#side-integrations'); await d.waitForTimeout(400);
    log('Integrations page: says keys are never shown', /never shown/.test(await d.textContent('main')));
    await ctxD.close();

    const ctxO = await browser.newContext();
    const so = await ctxO.newPage(); watch(so);
    await so.goto(BASE_URL + '/management', { waitUntil: 'networkidle' });
    log('Signed out: page asks to sign in to OPS', /sign in to the OPS app/.test(await so.textContent('body')));
    await ctxO.close();

    log('No JavaScript errors', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Unexpected error: ' + e.message, false, e.stack);
  } finally {
    await browser.close();
    summarize();
  }
})();
