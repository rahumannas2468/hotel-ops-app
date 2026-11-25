// Hotel leave sheet from Accounts (2026-11) on the employee Leave form.
// Fresh TEST database; run-all.js starts this spec's server with ROSTER_V2_ALLOWED=1.
// Checks: only the sheet's types are offered (N/A hidden), each shows its
// allowed days + note, a longer request gets a warning (not blocked), a hidden
// type cannot be submitted, a new type goes through approval onto the schedule,
// and no balance is switched on.
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');
const { launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

const DAY = 86400000;
const todayR = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
const add = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const T = todayR();
  const jsErrors = [];
  try {
    const pages = {};
    async function as(u) {
      const ctx = await browser.newContext({ viewport: { width: 430, height: 900 } }); const page = await ctx.newPage();
      page.on('pageerror', e => jsErrors.push(e.message));
      await login(page, u, readSeedPassword(u), 'LeaveSheet123'); pages[u] = page;
    }
    for (const u of ['nasser', 'saudi', 'ahmad']) await as(u);
    const call = (u, m, p, b) => pages[u].evaluate(async ([m, p, b]) => { try { return { ok: true, data: await api(m, p, b) }; } catch (e) { return { ok: false, status: e.status, error: e.message }; } }, [m, p, b]);
    await call('nasser', 'POST', '/api/roster/admin/baseline');
    await call('nasser', 'POST', '/api/roster/admin/enable', { enabled: true });
    await call('nasser', 'PUT', '/api/roster/admin/permissions', { userId: 'nasser', perm: 'roster.final_approve', grant: true });
    await call('nasser', 'POST', '/api/leave2/admin/enable', { enabled: true });

    // ---------- the list
    const me = (await call('saudi', 'GET', '/api/leave2/me')).data;
    const by = Object.fromEntries(me.categories.map(c => [c.code, c]));
    log('Form offers exactly the sheet types', me.categories.map(c => c.code).join(',') === 'ANNUAL,SICK,MATERNITY,PATERNITY,MARRIAGE,BEREAVEMENT,HAJJ', me.categories.map(c => c.code).join(','));
    log('N/A types are hidden (Medical, Emergency, Emergency Vacation, Unpaid, Other)', ['MEDICAL', 'EMERGENCY', 'EMERGENCY_VAC', 'UNPAID', 'OTHER'].every(c => !by[c]));
    const want = { ANNUAL: 21, SICK: 120, MATERNITY: 84, PATERNITY: 3, MARRIAGE: 5, BEREAVEMENT: 5, HAJJ: 15 };
    log('Allowed days match the sheet', Object.entries(want).every(([c, n]) => by[c] && by[c].maxDays === n), JSON.stringify(me.categories.map(c => c.code + ':' + c.maxDays)));
    log('Every type has a plain note', me.categories.every(c => typeof c.note === 'string' && c.note.length > 5));
    log('Sick note explains the pay steps', /30 days full pay.*60 days 75%.*30 days unpaid/.test(by.SICK.note));
    log('Balance stays off (no policy / record)', me.balance && me.balance.active === false);

    // ---------- warnings, not blocks
    const p5 = (await call('saudi', 'POST', '/api/leave2/preview', { categoryCode: 'MARRIAGE', startDate: add(T, 10), endDate: add(T, 14) })).data;
    log('Marriage 5 days: no warning', p5.errors.length === 0 && p5.warnings.length === 0);
    const p7 = (await call('saudi', 'POST', '/api/leave2/preview', { categoryCode: 'MARRIAGE', startDate: add(T, 10), endDate: add(T, 16) })).data;
    log('Marriage 7 days: warning shown, not an error', p7.errors.length === 0 && p7.warnings.length === 1 && /5 day\(s\).*7 day\(s\)/.test(p7.warnings[0]), JSON.stringify(p7.warnings));
    const hid = await call('saudi', 'POST', '/api/leave2/applications', { categoryCode: 'UNPAID', startDate: add(T, 30), endDate: add(T, 30), reason: 'x' });
    log('A hidden type cannot be submitted', !hid.ok && hid.status === 400 && /valid leave type/.test(hid.error), hid.error);

    // ---------- a new type goes through the normal approvals onto the schedule
    const app = await call('saudi', 'POST', '/api/leave2/applications', { categoryCode: 'HAJJ', startDate: add(T, 20), endDate: add(T, 21), reason: 'Hajj' });
    log('Hajj leave submitted', app.ok && app.data.application.categoryName === 'Hajj Leave' && app.data.application.status === 'PENDING_ACCOUNTS', app.error);
    const id = app.ok && app.data.application.id;
    const a1 = await call('ahmad', 'POST', `/api/leave2/applications/${id}/approve`, {});
    const a2 = await call('nasser', 'POST', `/api/leave2/applications/${id}/approve`, {});
    const cell = db.prepare('SELECT kind, leave_category FROM roster_assignments WHERE user_id=? AND work_date=?').get('saudi', add(T, 20));
    log('Approved Hajj leave appears on the schedule as "Hajj Leave"', a1.ok && a2.ok && cell && cell.kind === 'LEAVE' && cell.leave_category === 'Hajj Leave', JSON.stringify([a1.error, a2.error, cell]));

    // ---------- UI
    const pg = pages.saudi;
    await pg.reload({ waitUntil: 'networkidle' });
    await pg.waitForSelector('#appShell:visible', { timeout: 10000 });
    await pg.evaluate(() => App.switchTab('leave'));
    await pg.waitForFunction(() => typeof L2 !== 'undefined' && L2.status && L2.status.enabled, null, { timeout: 8000 });
    await pg.evaluate(() => App.l2Apply());
    await pg.waitForSelector('#l2Cat', { timeout: 8000 });
    const opts = await pg.$$eval('#l2Cat option', os => os.map(o => o.textContent));
    log('UI: options show the allowed days', opts.some(t => /Marriage Leave · 5 days/.test(t)) && !opts.some(t => /Unpaid/.test(t)), JSON.stringify(opts));
    await pg.selectOption('#l2Cat', 'BEREAVEMENT');
    await pg.waitForSelector('#l2CatNote', { timeout: 5000 });
    log('UI: picking a type shows its note', /spouse, parent or child; 3 days for a brother or sister/.test(await pg.textContent('#l2CatNote')));
    await pg.fill('#l2From', add(T, 40)); await pg.dispatchEvent('#l2From', 'change');
    await pg.fill('#l2To', add(T, 46)); await pg.dispatchEvent('#l2To', 'change');
    await pg.waitForSelector('.rs-banner.rs-warn', { timeout: 5000 }).catch(() => {});
    const warn = await pg.$$eval('.rs-banner.rs-warn', els => els.map(e => e.textContent).join(' | '));
    log('UI: a longer request shows a warning', /Bereavement Leave is 5 day\(s\)/.test(warn), warn);
    log('No JavaScript errors', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    await browser.close();
    process.exit(summarize() ? 1 : 0);
  }
})();
