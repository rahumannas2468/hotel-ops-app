// Owner / Admin desktop layout (2026-11, display only). The Owner asked for a
// professional desktop look for the admin account ONLY — phones and every
// other role must stay exactly as before. Proves: on a 1440px screen the
// Owner gets the left sidebar + desktop Dashboard (real numbers that match the
// task list, live tasks table, week chart), sidebar links open the same
// screens as the phone app, a task row opens the normal task detail; on an
// iPhone 13 the Owner sees the old phone app; a Reception user on a 1440px
// screen sees the old app; shrinking the window switches back; no JS errors.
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
  const jsErrors = [];
  const pageFor = async (token, ctxOpts) => {
    const ctx = await browser.newContext(ctxOpts || { viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => jsErrors.push(e.message));
    page.on('dialog', d => d.accept());
    await page.addInitScript(t => localStorage.setItem('hotelops_token', t), token);
    await page.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#appShell:visible', { timeout: 10000 });
    await page.waitForTimeout(400);
    return { ctx, page };
  };
  const visible = (page, sel) => page.$eval(sel, e => { const s = getComputedStyle(e); return s.display !== 'none' && s.visibility !== 'hidden' && e.getBoundingClientRect().width > 0; }).catch(() => false);

  try {
    const OWNER = sessionOf('nasser');
    const RECEP = sessionOf('saudi');

    // ================================================== desktop, Owner
    const dk = await pageFor(OWNER);
    const d = dk.page;
    await d.waitForSelector('#adDash', { timeout: 10000 });
    log('Desktop Owner: body has the desktop layout class', await d.evaluate(() => document.body.classList.contains('ad-desk')));
    log('Desktop Owner: left sidebar is visible', await visible(d, '#adSide'));
    log('Desktop Owner: phone bottom bar and + button are hidden', !(await visible(d, '.bottomnav')) && !(await visible(d, '#fabNewTask')));
    const groups = await d.$$eval('#adSide .gl', els => els.map(e => e.textContent.trim()));
    log('Sidebar groups: OPERATIONS, GUESTS, MANAGEMENT', groups.join() === 'OPERATIONS,GUESTS,MANAGEMENT', groups.join());
    log('Sidebar: Dashboard is the active item', await d.$eval('#adNav-home', e => e.classList.contains('on')));
    const mainW = await d.$eval('#mainArea', e => e.getBoundingClientRect().width);
    log('Desktop Owner: work area is wide (not the 520px phone column)', mainW > 900, String(mainW));
    log('Desktop Owner: no horizontal page scroll', await d.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

    // KPIs match the real task list
    const real = await d.evaluate(() => {
      const open = State.tasks.filter(t => t.status !== 'COMPLETED' && t.status !== 'CANCELLED');
      return { open: open.length, late: open.filter(isTaskOverdue).length };
    });
    const kOpen = await d.$eval('#adKOpen .v', e => e.textContent.trim());
    log('KPI "Open tasks" equals the real number of open tasks', kOpen === String(real.open), kOpen + ' vs ' + real.open);
    const kOpenD = await d.$eval('#adKOpen .d', e => e.textContent);
    log('KPI shows the real overdue count', real.late ? kOpenD.includes(real.late + ' overdue') : kOpenD.includes('none overdue'), kOpenD);
    await d.waitForFunction(() => { const e = document.querySelector('#adKPay .v'); return e && !e.textContent.includes('…'); }, null, { timeout: 8000 }).catch(() => {});
    const kPay = await d.$eval('#adKPay', e => e.textContent).catch(() => '');
    log('KPI "Payments today" loads from the Payments service', /Payments today/.test(kPay) && /SAR/.test(kPay) && !kPay.includes('…'), kPay);

    // Live tasks table
    const rows = await d.$$eval('#adLive tr.rw', els => els.map(e => +e.dataset.task));
    log('Live tasks table lists the open tasks', rows.length === Math.min(14, real.open), rows.length + ' rows');
    const heads = await d.$$eval('#adLive th', els => els.map(e => e.textContent.trim()));
    log('Table columns: Room, Task, Department, Assigned, Waiting, Status', heads.join() === 'Room,Task,Department,Assigned,Waiting,Status', heads.join());
    await d.click('#adTab-DONE'); await d.waitForTimeout(200);
    log('"Done today" tab switches the table', await d.$eval('#adTab-DONE', e => e.classList.contains('on')));
    await d.click('#adTab-OPEN'); await d.waitForTimeout(200);
    log('Right panels: week chart, by department, waiting for you', await visible(d, '#adWeek') && await visible(d, '#adDepts') && await visible(d, '#adWait'));
    log('Week chart has 7 days', (await d.$$('#adWeek .ad-bars > div')).length === 7);

    // Task row opens the normal task detail
    if (rows.length) {
      await d.click('#adLive tr.rw >> nth=0');
      await d.waitForTimeout(500);
      const modal = await d.evaluate(() => !!document.querySelector('.modal-sheet, .modal-overlay.open, #modalRoot *'));
      log('Clicking a task row opens the task detail', modal);
      await d.keyboard.press('Escape'); await d.evaluate(() => App.closeModal && App.closeModal()); await d.waitForTimeout(200);
    }

    // Sidebar navigation uses the same screens
    for (const [key, tab] of [['tasks', 'tasks'], ['staff', 'staff'], ['reports', 'reports'], ['admin', 'admin'], ['shifts', 'shifts']]) {
      await d.click('#adNav-' + key); await d.waitForTimeout(400);
      const at = await d.evaluate(() => State.activeTab);
      const on = await d.$eval('#adNav-' + key, e => e.classList.contains('on'));
      log('Sidebar "' + key + '" opens the ' + tab + ' screen and is highlighted', at === tab && on, at);
    }
    await d.click('#adNav-rooms'); await d.waitForTimeout(600);
    log('Sidebar "Room Status" opens the Ops tools (Room Status)', await d.evaluate(() => State.activeTab) === 'ops' && await d.$eval('#adNav-rooms', e => e.classList.contains('on')));
    await d.evaluate(() => App.closeModal && App.closeModal());
    await d.click('#adNav-home'); await d.waitForSelector('#adDash', { timeout: 5000 });
    log('Sidebar "Dashboard" returns to the desktop dashboard', true);
    log('"New task" button opens the normal new-task form', await d.click('#adNewTask').then(() => d.waitForTimeout(400)).then(() => d.evaluate(() => !!document.querySelector('.modal-sheet'))));
    await d.evaluate(() => App.closeModal && App.closeModal());

    // Shrink the window → back to the phone layout
    await d.setViewportSize({ width: 800, height: 900 }); await d.waitForTimeout(600);
    log('Narrow window (800px): desktop layout switches off', !(await d.evaluate(() => document.body.classList.contains('ad-desk'))) && !(await visible(d, '#adSide')) && await visible(d, '.bottomnav'));
    await d.setViewportSize({ width: 1440, height: 900 }); await d.waitForTimeout(600);
    log('Wide again (1440px): desktop layout comes back', await d.evaluate(() => document.body.classList.contains('ad-desk')) && await visible(d, '#adSide'));
    await dk.ctx.close();

    // ================================================== phone, Owner
    const ph = await pageFor(OWNER, { ...devices['iPhone 13'] });
    const p = ph.page;
    log('Phone Owner (iPhone 13): no desktop layout, no sidebar', !(await p.evaluate(() => document.body.classList.contains('ad-desk'))) && !(await visible(p, '#adSide')));
    log('Phone Owner: bottom bar and phone home are unchanged', await visible(p, '.bottomnav') && !(await p.$('#adDash')));
    log('Phone Owner: no horizontal page scroll', await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await ph.ctx.close();

    // ================================================== desktop, Reception
    const rc = await pageFor(RECEP);
    const r = rc.page;
    log('Desktop Reception: keeps the normal app (no sidebar, no desktop dashboard)', !(await r.evaluate(() => document.body.classList.contains('ad-desk'))) && !(await visible(r, '#adSide')) && !(await r.$('#adDash')));
    log('Desktop Reception: bottom bar still shown', await visible(r, '.bottomnav'));
    await rc.ctx.close();

    log('No JavaScript errors on any page', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Unexpected error: ' + e.message, false, e.stack);
  } finally {
    await browser.close();
    summarize();
  }
})();
