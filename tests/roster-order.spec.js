// Schedule rows in start-time order (2026-11). Inside each department the
// person who starts earliest comes first (8AM, then 9AM, ...); OFF / leave go
// last. With a date tapped, that day's times decide; otherwise each person's
// usual shift. Display only. run-all.js starts this server with ROSTER_V2_ALLOWED=1.
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');
const { BASE_URL, launchOpts, makeLog } = require('./helpers/login');

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const jsErrors = [];
  const sessionOf = (userId) => {
    const t = 'test-' + crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(t, userId, Date.now() + 3600000);
    db.prepare('UPDATE users SET must_change_password=0 WHERE id=?').run(userId);
    return t;
  };
  try {
    const OWNER = sessionOf('nasser');
    const sw = await fetch(BASE_URL + '/api/roster/admin/switch', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + OWNER }, body: JSON.stringify({ on: true }) });
    log('Setup: schedule switched on', sw.status === 200);
    const st = await (await fetch(BASE_URL + '/api/roster/status', { headers: { Authorization: 'Bearer ' + OWNER } })).json();
    const T = st.today;
    // Test data: every future day of the window, Reception staff on fixed times.
    const setAll = db.prepare(`UPDATE roster_assignments SET kind=?, start=?, end=? WHERE user_id=? AND work_date>=?`);
    setAll.run('SHIFT', '15:00', '23:00', 'saudi', T);   // usual 3PM
    setAll.run('SHIFT', '09:00', '18:00', 'amnah', T);   // usual 9AM
    setAll.run('SHIFT', '08:00', '16:00', 'turkey', T);  // usual 8AM
    setAll.run('SHIFT', '23:00', '07:00', 'omer', T);    // usual 11PM (night, after evening)
    // On TODAY only: Turkey is OFF, SaUdi starts 7AM.
    const setDay = db.prepare(`UPDATE roster_assignments SET kind=?, start=?, end=? WHERE user_id=? AND work_date=?`);
    setDay.run('OFF', null, null, 'turkey', T);
    setDay.run('SHIFT', '07:00', '15:00', 'saudi', T);

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const p = await ctx.newPage();
    p.on('pageerror', e => jsErrors.push(e.message));
    await p.addInitScript(t => localStorage.setItem('hotelops_token', t), OWNER);
    await p.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
    await p.waitForSelector('#appShell:visible', { timeout: 10000 });
    await p.click('[data-tab="shifts"]');
    await p.waitForSelector('button.filter-chip:has-text("Month")', { timeout: 10000 });
    await p.click('button.filter-chip:has-text("Month")');
    await p.waitForSelector('table.rs-month', { timeout: 10000 });
    await p.click('button.filter-chip:has-text("Reception")'); await p.waitForTimeout(1200);
    await p.waitForSelector('table.rs-month');
    const rows = () => p.$$eval('table.rs-month tbody tr:not(.dep) .rs-nmn', els => els.map(e => e.textContent));

    const usual = await rows();
    log('Month: Reception rows by usual start (8AM, 9AM, 3PM, 11PM)', usual.join(',') === 'Turkey,Amnah Mam,SaUdi,Adwani Omer', usual.join(','));

    await p.click(`table.rs-month th.rs-dh[data-day="${T}"]`); await p.waitForSelector('#rsDayPanel', { timeout: 5000 });
    const today = await rows();
    log('Date tapped: that day\'s times decide, OFF goes last (7AM, 9AM, 11PM, OFF)', today.join(',') === 'SaUdi,Amnah Mam,Adwani Omer,Turkey', today.join(','));

    await p.click('#rsDayPanel button[aria-label="Close"]'); await p.waitForTimeout(300);
    log('Closing the date goes back to the usual order', (await rows()).join(',') === usual.join(','));

    await p.click('button.filter-chip:has-text("All")'); await p.waitForTimeout(1200);
    await p.waitForSelector('table.rs-month');
    const deps = await p.$$eval('table.rs-month tbody tr.dep', els => els.map(e => e.textContent));
    log('All departments: department order unchanged, each still grouped', deps.length >= 3 && new Set(deps).size === deps.length, deps.join(','));
    const recepBlock = await p.evaluate(() => {
      const out = []; let inR = false;
      document.querySelectorAll('table.rs-month tbody tr').forEach(tr => { if (tr.classList.contains('dep')) inR = tr.textContent === 'Reception'; else if (inR) out.push(tr.querySelector('.rs-nmn').textContent); });
      return out;
    });
    log('All departments: Reception block keeps the time order', recepBlock.join(',') === usual.join(','), recepBlock.join(','));
    log('No JavaScript errors', jsErrors.length === 0, jsErrors.join(' | '));
    await ctx.close();
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    await browser.close();
    process.exit(summarize() ? 1 : 0);
  }
})();
