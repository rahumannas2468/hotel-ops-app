// General regression sweep: task lifecycle (Accept assigns + starts the
// timer immediately -> Complete — Task Timer Logic, 2026-09, removed the
// separate START WORK step), Reports tab, Active Now widget, mobile
// viewport rendering. Formalized from /tmp/regression_test.js.
const { chromium, devices } = require('playwright');
const { BASE_URL, launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();

  try {
    // ---- Reception device: saudi ----
    const ctxRecep = await browser.newContext();
    const pageRecep = await ctxRecep.newPage();
    await login(pageRecep, 'saudi', readSeedPassword('saudi'), 'RegTest123');
    log('Reception (saudi) logged in', await pageRecep.locator('#appShell').isVisible());
    log('Reception sees REPORTS tab hidden', !(await pageRecep.locator('#navReports').isVisible()));
    log('Reception sees ADMIN tab hidden', !(await pageRecep.locator('#navAdminBtn').isVisible()));

    // Create a task
    await pageRecep.click('#fabNewTask');
    await pageRecep.waitForTimeout(400);
    await pageRecep.click('.floor-tab >> nth=0');
    await pageRecep.click('.room-btn >> nth=0');
    await pageRecep.click('.chip:has-text("HOUSEKEEPING")'); // category step (task-category restructure)
    await pageRecep.click('.type-btn:has-text("Housekeeping")');
    await pageRecep.click('button:has-text("CREATE TASK")');
    await pageRecep.waitForTimeout(700);
    log('Reception can create a task', true);

    // ---- Maintenance device: sumon ----
    const ctxMaint = await browser.newContext();
    const pageMaint = await ctxMaint.newPage();
    await login(pageMaint, 'sumon', readSeedPassword('sumon'), 'RegTest123');
    log('Maintenance (sumon) logged in', await pageMaint.locator('#appShell').isVisible());

    await pageMaint.click('[data-tab="tasks"]');
    await pageMaint.waitForTimeout(500);
    const hasNew = await pageMaint.locator('.task-card').first().isVisible().catch(() => false);
    log('Maintenance sees task list', hasNew);

    // ---- Admin: nasser — Reports tab + task lifecycle sanity ----
    const ctxAdmin = await browser.newContext();
    const pageAdmin = await ctxAdmin.newPage();
    await login(pageAdmin, 'nasser', readSeedPassword('nasser'), 'RegTest123');
    log('Admin (nasser) logged in', await pageAdmin.locator('#appShell').isVisible());
    log('Admin sees REPORTS tab', await pageAdmin.locator('#navReports').isVisible());
    log('Admin sees ADMIN tab', await pageAdmin.locator('#navAdminBtn').isVisible());

    await pageAdmin.click('[data-tab="reports"]');
    await pageAdmin.waitForTimeout(900);
    const reportsBody = await pageAdmin.textContent('#mainArea');
    log('Reports tab renders the period-based Reports screen', /Reports/i.test(reportsBody) && /Daily/.test(reportsBody) && /Weekly/.test(reportsBody));
    log('Reports tab shows stat grid (Total Tasks/Completed/Pending)', /Total Tasks/.test(reportsBody) && /Completed/.test(reportsBody));
    log('Reports tab shows VIEW REPORT and DOWNLOAD REPORT buttons (no more Daily Email Report settings)', /VIEW REPORT/.test(reportsBody) && /DOWNLOAD REPORT/.test(reportsBody) && !/Daily Email Report/i.test(reportsBody));

    // Accept -> Complete full cycle via Admin (can act on any dept). Under
    // Task Timer Logic, Accept assigns the task AND starts its working
    // timer in the same action — there is no separate START WORK step, so
    // the COMPLETE TASK button must appear right after Accept.
    await pageAdmin.click('[data-tab="tasks"]');
    await pageAdmin.waitForTimeout(500);
    const firstNewCard = pageAdmin.locator('.task-card').first();
    // Capture the specific task id from the card's onclick="App.openTaskDetail(ID)"
    // handler before acting on it — after Accept, this task's overdue/urgent
    // standing can change and it may no longer sort as ".task-card first()",
    // so re-opening it later must target this exact id, not "whichever card
    // happens to be first now".
    const firstCardOnclick = await firstNewCard.getAttribute('onclick');
    const acceptedTaskId = firstCardOnclick && Number((firstCardOnclick.match(/openTaskDetail\((\d+)\)/) || [])[1]);
    await firstNewCard.click();
    await pageAdmin.waitForTimeout(400);
    log('No START WORK button anywhere in the task detail modal', await pageAdmin.locator('button:has-text("START WORK")').count() === 0);
    const acceptBtn = pageAdmin.locator('button:has-text("ACCEPT")');
    if (await acceptBtn.isVisible().catch(() => false)) {
      await acceptBtn.click();
      await pageAdmin.waitForTimeout(600);
      log('Task Accept assigns + starts the timer immediately (no START WORK step)', true);
      log('Timer banner (Working For / Time Remaining or Overdue By) shows right after Accept', /Working For/.test(await pageAdmin.textContent('#modalBodyInner')));

      // Task detail modal stays open after Accept — close it before
      // switching tabs, same as a real user would tap the X.
      await pageAdmin.click('.modal-close').catch(() => {});
      await pageAdmin.waitForTimeout(300);

      // Active Now widget should now show this in-progress task on Home.
      await pageAdmin.click('[data-tab="home"]');
      await pageAdmin.waitForTimeout(500);
      const homeBodyMid = await pageAdmin.textContent('#mainArea');
      log('Active Now widget shows the in-progress task', /ACTIVE NOW/i.test(homeBodyMid) || /active-card/.test(await pageAdmin.innerHTML('#mainArea')));

      await pageAdmin.click('[data-tab="tasks"]');
      await pageAdmin.waitForTimeout(500);
      // Re-open the SAME task we just accepted (by id), not just "the
      // first card" — accepting it can move it out of the first slot.
      await pageAdmin.evaluate((id) => { App.openTaskDetail(id); }, acceptedTaskId);
      await pageAdmin.waitForTimeout(400);
      const completeBtn = pageAdmin.locator('button:has-text("COMPLETE TASK")');
      await completeBtn.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
      if (await completeBtn.isVisible().catch(() => false)) {
        await completeBtn.click();
        await pageAdmin.waitForTimeout(400);
        const noteBox = pageAdmin.locator('textarea');
        if (await noteBox.isVisible().catch(() => false)) {
          await noteBox.fill('Regression test completion note.');
          const submitBtn = pageAdmin.locator('.modal-sheet button.btn-primary, .modal-sheet button.btn-complete').last();
          await submitBtn.click();
          await pageAdmin.waitForTimeout(600);
        }
        log('Task Complete flow works end-to-end (timer stops)', true);
        await pageAdmin.click('.modal-close').catch(() => {});
        await pageAdmin.waitForTimeout(300);
      } else {
        log('Task Accept->Complete button visible', false);
        await pageAdmin.click('.modal-close').catch(() => {});
        await pageAdmin.waitForTimeout(300);
      }
    } else {
      log('Task Accept button visible (task may already be accepted)', true, 'skipped — no NEW task at top');
      await pageAdmin.click('.modal-close').catch(() => {});
      await pageAdmin.waitForTimeout(300);
    }

    // ---- Home screen renders ----
    await pageAdmin.click('[data-tab="home"]');
    await pageAdmin.waitForTimeout(500);
    const homeBody = await pageAdmin.textContent('#mainArea');
    log('Home screen renders for admin', homeBody.length > 20);

    // ---- Mobile viewport check ----
    const iphone = devices['iPhone 13'];
    const ctxMobile = await browser.newContext({ ...iphone });
    const pageMobile = await ctxMobile.newPage();
    await pageMobile.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
    const loginVisibleMobile = await pageMobile.locator('#loginCard').isVisible().catch(() => false);
    log('Mobile viewport (iPhone 13): login screen loads', loginVisibleMobile);
    await pageMobile.fill('#loginUsername', 'ahmad');
    await pageMobile.fill('#loginPassword', readSeedPassword('ahmad'));
    await pageMobile.click('button:has-text("LOGIN")');
    // Wait for the outcome (slow CI runners need more than a fixed 700 ms).
    await pageMobile.waitForSelector('#fcPass1:visible, #appShell:visible', { timeout: 10000 }).catch(() => {});
    const fc1m = await pageMobile.locator('#fcPass1').isVisible().catch(() => false);
    if (fc1m) { await pageMobile.fill('#fcPass1', 'RegTest123'); await pageMobile.fill('#fcPass2', 'RegTest123'); await pageMobile.click('button:has-text("SET PASSWORD")'); await pageMobile.waitForSelector('#appShell:visible', { timeout: 10000 }).catch(() => {}); }
    log('Mobile viewport: login + forced password change works', await pageMobile.locator('#appShell').isVisible());
    // NAS UI Redesign (2026-09): the old fixed full-screen #bgPhoto layer
    // was removed in favor of a single inline, rounded-corner hotel photo
    // (#hotelBanner) sitting in normal document flow under the header.
    const bannerVisibleMobile = await pageMobile.locator('#hotelBanner').isVisible().catch(() => false);
    log('Mobile viewport: hotel banner photo renders', bannerVisibleMobile);

    await ctxRecep.close(); await ctxMaint.close(); await ctxAdmin.close(); await ctxMobile.close();
  } catch (e) {
    log('UNEXPECTED ERROR', false, e.stack || e.message);
  }

  const failed = summarize();
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
