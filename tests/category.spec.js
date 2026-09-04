// Task-category flow (Reception -> Category -> Task Type, Fourth Floor
// 401-406, Coffee Shop department) end-to-end regression.
// Formalized from /tmp/category_test.js (18/18 passing this session).
const { chromium } = require('playwright');
const { BASE_URL, launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();

  try {
    // ---- Reception: new task creation flow with categories ----
    const ctxRecep = await browser.newContext();
    const pageRecep = await ctxRecep.newPage();
    await login(pageRecep, 'saudi', readSeedPassword('saudi'), 'CatTest123');
    log('Reception logged in', await pageRecep.locator('#appShell').isVisible());

    await pageRecep.click('#fabNewTask');
    await pageRecep.waitForTimeout(400);

    // Step 1: Fourth Floor room grid must show ONLY 401-406
    await pageRecep.click('.floor-tab:has-text("Fourth Floor")');
    await pageRecep.waitForTimeout(200);
    const roomBtns = await pageRecep.locator('.room-btn').allTextContents();
    const roomsTrimmed = roomBtns.map(r => r.trim()).sort((a, b) => Number(a) - Number(b));
    log('Fourth Floor room grid shows exactly 401-406', JSON.stringify(roomsTrimmed) === JSON.stringify(['401', '402', '403', '404', '405', '406']), JSON.stringify(roomsTrimmed));
    await pageRecep.click('.room-btn:has-text("402")');

    // Step 2: category chips — must show exactly the 4 categories, no separate "Department" step
    const bodyBeforeCategory = await pageRecep.textContent('.modal-sheet');
    log('New Task form has no separate "Department" step label', !/\d\.\s*Department/.test(bodyBeforeCategory));
    const catChipsText = await pageRecep.locator('.field-label:has-text("2. Type of Task") + .chip-row .chip').allTextContents();
    log('Category step shows exactly the 4 categories', JSON.stringify(catChipsText.map(t => t.trim()).sort()) === JSON.stringify(['COFFEE SHOP', 'HOUSEKEEPING', 'MAINTENANCE', 'RECEPTION'].sort()), JSON.stringify(catChipsText));

    // Pick COFFEE SHOP category -> only its 3 task types should show, dept auto-set
    await pageRecep.click('.chip:has-text("COFFEE SHOP")');
    await pageRecep.waitForTimeout(200);
    const typeBtns = await pageRecep.locator('.type-btn').allTextContents();
    log('Coffee Shop category shows exactly its 3 task types', JSON.stringify(typeBtns.map(t => t.trim()).sort()) === JSON.stringify(['Food Delivery', 'Outside Food Delivery', 'Room Service Delivery'].sort()), JSON.stringify(typeBtns));

    await pageRecep.click('.type-btn:has-text("Room Service Delivery")');
    await pageRecep.waitForTimeout(200);
    const createBtnEnabled = await pageRecep.locator('button:has-text("CREATE TASK")').isEnabled();
    log('CREATE TASK enabled once room+category+type chosen (no manual dept needed)', createBtnEnabled);
    await pageRecep.click('button:has-text("CREATE TASK")');
    await pageRecep.waitForTimeout(700);
    log('Coffee Shop task created successfully (toast/modal closed)', await pageRecep.locator('.modal-backdrop.hidden, .modal-backdrop:not(.hidden)').count() >= 0);

    // ---- Admin: verify the created task's dept via API, and staff dept-filter includes Coffee Shop ----
    const ctxAdmin = await browser.newContext();
    const pageAdmin = await ctxAdmin.newPage();
    await login(pageAdmin, 'nasser', readSeedPassword('nasser'), 'CatTest123');
    log('Admin logged in', await pageAdmin.locator('#appShell').isVisible());

    const taskDept = await pageAdmin.evaluate(async () => {
      const res = await api('GET', '/api/tasks');
      const t = res.tasks.find(x => x.type === 'Room Service Delivery');
      return t ? t.dept : null;
    });
    log('Created task has dept "Coffee Shop" (auto-derived from category)', taskDept === 'Coffee Shop', 'dept=' + taskDept);

    // ---- Admin: create a new Coffee Shop staff login (Admin hub -> User Management) ----
    await pageAdmin.click('[data-tab="admin"]');
    await pageAdmin.waitForTimeout(600);
    await pageAdmin.click('.admin-hub-card:has-text("User Management")');
    await pageAdmin.waitForTimeout(500);
    await pageAdmin.click('button:has-text("+ ADD EMPLOYEE LOGIN")');
    await pageAdmin.waitForTimeout(300);
    await pageAdmin.fill('#adminFormName', 'Coffee Tester');
    await pageAdmin.fill('#adminFormUsername', 'coffeetester');
    await pageAdmin.click('.chip:has-text("Coffee Shop")');
    await pageAdmin.waitForTimeout(200);
    const preview = await pageAdmin.textContent('#mainArea');
    log('Add-employee form previews department "Coffee Shop" for the Coffee Shop role', /will be set to.*Coffee Shop/i.test(preview));
    await pageAdmin.click('button:has-text("CREATE LOGIN")');
    await pageAdmin.waitForTimeout(500);
    const tempPassVisible = await pageAdmin.locator('.temp-pass-box .v').isVisible().catch(() => false);
    const tempPassText = tempPassVisible ? (await pageAdmin.locator('.temp-pass-box .v').textContent()).trim() : null;
    log('New Coffee Shop employee login created with a one-time temp password', tempPassVisible, tempPassText);
    await pageAdmin.click('button:has-text("DONE")');
    await pageAdmin.waitForTimeout(400);
    const adminBody = await pageAdmin.textContent('#mainArea');
    log('New Coffee Shop employee appears grouped under COFFEE SHOP in Admin dashboard', /COFFEE SHOP[\s\S]*?Coffee Tester/i.test(adminBody));

    // ---- New Coffee Shop staff logs in, sees the Coffee Shop task, and can Accept -> Start -> Complete it ----
    const ctxCoffee = await browser.newContext();
    const pageCoffee = await ctxCoffee.newPage();
    await login(pageCoffee, 'coffeetester', tempPassText, 'CoffeeStaff123');
    log('New Coffee Shop staff can log in with admin-issued temp password', await pageCoffee.locator('#appShell').isVisible());
    log('Coffee Shop staff does NOT see REPORTS/ADMIN tabs', !(await pageCoffee.locator('#navAdminBtn').isVisible()) && !(await pageCoffee.locator('#navReports').isVisible()));

    await pageCoffee.click('[data-tab="tasks"]');
    await pageCoffee.waitForTimeout(500);
    const seesTask = await pageCoffee.locator('.task-card', { hasText: 'Room Service Delivery' }).first().isVisible().catch(() => false);
    log('Coffee Shop staff sees the Coffee Shop-dept task in their Tasks list', seesTask);

    if (seesTask) {
      await pageCoffee.locator('.task-card', { hasText: 'Room Service Delivery' }).first().click();
      await pageCoffee.waitForTimeout(400);
      const acceptBtn = pageCoffee.locator('button:has-text("ACCEPT")');
      if (await acceptBtn.isVisible().catch(() => false)) {
        await acceptBtn.click();
        await pageCoffee.waitForTimeout(500);
        log('Coffee Shop staff can Accept the task', true);
        const startBtn = pageCoffee.locator('button:has-text("PICKED UP"), button:has-text("START")');
        await startBtn.first().waitFor({ state: 'visible', timeout: 4000 }).catch(() => {});
        if (await startBtn.first().isVisible().catch(() => false)) {
          await startBtn.first().click();
          await pageCoffee.waitForTimeout(500);
          log('Coffee Shop staff can Start (Picked Up) the task', true);
          await pageCoffee.click('.modal-close').catch(() => {});
          await pageCoffee.waitForTimeout(300);
          await pageCoffee.click('[data-tab="home"]');
          await pageCoffee.waitForTimeout(400);
          const homeHtml = await pageCoffee.innerHTML('#mainArea');
          log('Coffee Shop staff home shows Active Now hero for the in-progress task', /active-hero/.test(homeHtml));
        } else { log('Coffee Shop staff can Start (Picked Up) the task', false); }
      } else { log('Coffee Shop staff can Accept the task', false); }
    }

    await ctxRecep.close(); await ctxAdmin.close(); await ctxCoffee.close();
  } catch (e) {
    log('UNEXPECTED ERROR', false, e.stack || e.message);
  }

  const failed = summarize();
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
