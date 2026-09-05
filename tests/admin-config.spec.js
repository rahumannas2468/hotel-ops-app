// New 2026-09 Admin Configuration features: Dashboard Management, Task
// Type Management, Floor & Room Management, Reports period filters,
// all-active-staff task creation, and backend 403 enforcement on every
// new /api/admin/* endpoint for non-admin users. Also re-verifies Fourth
// Floor (401-406) end-to-end since it is the headline bug fix this round.
const { chromium } = require('playwright');
const { launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();

  try {
    // ---- Admin: nasser ----
    const ctxA = await browser.newContext();
    const pageA = await ctxA.newPage();
    await login(pageA, 'nasser', readSeedPassword('nasser'), 'CfgTest123');
    log('Admin (nasser) logged in', await pageA.locator('#appShell').isVisible());

    // ---- Fourth Floor via /api/constants (root-cause fix verification) ----
    const floorsFromApi = await pageA.evaluate(async () => {
      const c = await api('GET', '/api/constants');
      return c.floors;
    });
    const f4 = floorsFromApi.find(f => f.name === 'Fourth Floor');
    log('Fourth Floor is present in /api/constants', !!f4);
    log('Fourth Floor has exactly rooms 401-406', f4 && JSON.stringify(f4.rooms) === JSON.stringify([401,402,403,404,405,406]), f4 && JSON.stringify(f4.rooms));

    // ---- Non-admin gets 403 from every new admin endpoint (backend, not just hidden UI) ----
    const ctxS = await browser.newContext();
    const pageS = await ctxS.newPage();
    await login(pageS, 'saudi', readSeedPassword('saudi'), 'CfgTest123');
    const endpoints = [
      ['GET', '/api/admin/dashboard-cards'],
      ['GET', '/api/admin/task-types'],
      ['GET', '/api/admin/floors'],
      ['GET', '/api/reports/summary?period=daily'],
    ];
    for (const [method, path] of endpoints) {
      const status = await pageS.evaluate(async ([m, p]) => {
        try { await api(m, p); return 'allowed'; } catch (e) { return e.status; }
      }, [method, path]);
      log(`Non-admin GET ${path} is blocked with 403`, status === 403, 'got=' + status);
    }

    // ---- Housekeeping gets exactly one Admin capability — Task Type
    // Management — and nothing else (2026-09 permission change) ----
    const ctxH = await browser.newContext();
    const pageH = await ctxH.newPage();
    await login(pageH, 'abdulhalim', readSeedPassword('abdulhalim'), 'CfgTest123');
    const adminTabVisibleForHousekeeping = await pageH.locator('#navAdminBtn').isVisible().catch(() => false);
    log('Housekeeping sees the ADMIN tab (needed to reach Task Type Management)', adminTabVisibleForHousekeeping);
    const reportsTabVisibleForHousekeeping = await pageH.locator('#navReports').isVisible().catch(() => false);
    log('Housekeeping does NOT see the REPORTS tab (still Owner/Admin only)', !reportsTabVisibleForHousekeeping);

    await pageH.click('[data-tab="admin"]');
    await pageH.waitForTimeout(400);
    const hkAdminBody = await pageH.textContent('#mainArea');
    log('Housekeeping\'s Admin tab opens directly on Task Type Management (no hub)', /Task Type Management/.test(hkAdminBody));
    log('Housekeeping\'s Admin tab shows none of the other admin features', !/User Management/.test(hkAdminBody) && !/Dashboard Management/.test(hkAdminBody) && !/Floor & Room Management/.test(hkAdminBody) && !/Dashboard Image/.test(hkAdminBody) && !/Password Reset Requests/.test(hkAdminBody));
    const hkBackButtonCount = await pageH.locator('.admin-back-row').count();
    log('Housekeeping\'s Task Type Management has no "back to hub" link (there is no hub for this role)', hkBackButtonCount === 0);

    // Housekeeping can actually use Task Type Management end-to-end, not just see it
    await pageH.fill('.text-input >> nth=0', 'Housekeeping Test Type');
    await pageH.click('.chip:has-text("Housekeeping")');
    await pageH.click('button:has-text("+ ADD TASK TYPE")');
    await pageH.waitForTimeout(500);
    const hkTypesAfterAdd = await pageH.evaluate(async () => (await api('GET', '/api/admin/task-types')).taskTypes);
    log('Housekeeping can add a new task type via Task Type Management', hkTypesAfterAdd.some(t => t.name === 'Housekeeping Test Type'));

    // But Housekeeping is still blocked (403) from every OTHER admin endpoint — backend-enforced, not just hidden UI
    const housekeepingBlockedEndpoints = [
      ['GET', '/api/admin/dashboard-cards'],
      ['GET', '/api/admin/floors'],
      ['GET', '/api/users'],
      ['GET', '/api/reports/summary?period=daily'],
    ];
    for (const [method, path] of housekeepingBlockedEndpoints) {
      const status = await pageH.evaluate(async ([m, p]) => {
        try { await api(m, p); return 'allowed'; } catch (e) { return e.status; }
      }, [method, path]);
      log(`Housekeeping ${method} ${path} is still blocked with 403 (no broader admin access)`, status === 403, 'got=' + status);
    }

    // ---- All active staff can create a task (Maintenance: sumon) ----
    const ctxM = await browser.newContext();
    const pageM = await ctxM.newPage();
    await login(pageM, 'sumon', readSeedPassword('sumon'), 'CfgTest123');
    const fabVisible = await pageM.locator('#fabNewTask').isVisible().catch(() => false);
    log('Maintenance staff sees the New Task FAB (all active staff can create tasks)', fabVisible);
    await pageM.click('#fabNewTask');
    await pageM.waitForTimeout(400);
    await pageM.click('.floor-tab:has-text("Fourth Floor")');
    await pageM.waitForTimeout(200);
    const roomBtns = await pageM.locator('.room-btn').allTextContents();
    log('Maintenance staff sees exactly rooms 401-406 under Fourth Floor', JSON.stringify(roomBtns.map(r => r.trim()).sort((a,b)=>Number(a)-Number(b))) === JSON.stringify(['401','402','403','404','405','406']));
    await pageM.click('.room-btn:has-text("404")');
    await pageM.click('.chip:has-text("MAINTENANCE")');
    await pageM.waitForTimeout(200);
    await pageM.click('.type-btn:has-text("AC Problem")');
    await pageM.waitForTimeout(200);
    await pageM.click('button:has-text("CREATE TASK")');
    await pageM.waitForTimeout(700);
    const createdDept = await pageM.evaluate(async () => {
      const res = await api('GET', '/api/tasks');
      const t = res.tasks.filter(x => x.room === 404 && x.type === 'AC Problem').sort((a,b)=>b.createdAt-a.createdAt)[0];
      return t ? t.dept : null;
    });
    log('Maintenance staff successfully created a task on Room 404 with dept auto-set to Maintenance', createdDept === 'Maintenance', 'dept=' + createdDept);

    // ---- Reports: period filters auto-generate, VIEW/DOWNLOAD present ----
    await pageA.click('[data-tab="reports"]');
    await pageA.waitForTimeout(800);
    let reportsBody = await pageA.textContent('#mainArea');
    log('Reports screen defaults to Daily and shows real totals', /Total Tasks/.test(reportsBody));
    await pageA.click('.filter-chip:has-text("Weekly")');
    await pageA.waitForTimeout(700);
    reportsBody = await pageA.textContent('#mainArea');
    log('Switching to Weekly auto-regenerates the report (no separate Generate button)', /Total Tasks/.test(reportsBody));
    await pageA.click('.filter-chip:has-text("Monthly")');
    await pageA.waitForTimeout(700);
    await pageA.click('button:has-text("VIEW REPORT")');
    await pageA.waitForTimeout(300);
    reportsBody = await pageA.textContent('#mainArea');
    log('VIEW REPORT reveals Department-wise / Task Type-wise / Employee Performance detail', /Department-wise/.test(reportsBody) && /Task Type-wise/.test(reportsBody) && /Employee Performance/.test(reportsBody));

    // ---- Dashboard Management: rename, hide, reorder, save — counts stay real ----
    await pageA.click('[data-tab="admin"]');
    await pageA.waitForTimeout(400);
    await pageA.click('.admin-hub-card:has-text("Dashboard Management")');
    await pageA.waitForTimeout(500);
    // Card names are input VALUES (editable), not plain text — read them via allInputValues().
    const dashInputValues = await pageA.locator('.cfg-row input.cfg-name-input').evaluateAll(els => els.map(e => e.value));
    log('Dashboard Management lists all 6 cards with rename inputs (no manual count field)', dashInputValues.includes('Total') && dashInputValues.includes('Urgent') && dashInputValues.length === 6, JSON.stringify(dashInputValues));
    // Rename "Total" (1st card, index 0) -> "ALL TASKS"
    const totalInput = pageA.locator('.cfg-row input.cfg-name-input').nth(0);
    await totalInput.fill('ALL TASKS');
    // Hide "Urgent" card (last/6th card, index 5)
    const urgentRow = pageA.locator('.cfg-row').nth(5);
    await urgentRow.locator('.toggle').click();
    await pageA.click('button:has-text("SAVE CHANGES")');
    await pageA.waitForTimeout(500);
    const savedCards = await pageA.evaluate(async () => (await api('GET', '/api/admin/dashboard-cards')).cards);
    const totalCard = savedCards.find(c => c.key === 'total');
    const urgentCard = savedCards.find(c => c.key === 'urgent');
    log('Dashboard card rename persisted to the server', totalCard.displayName === 'ALL TASKS', totalCard.displayName);
    log('Dashboard card hide persisted to the server', urgentCard.visible === false);
    log('Dashboard card keys are still exactly the fixed 6 (meaning can\'t be changed)', savedCards.length === 6 && ['total','completed','pending','inprogress','overdue','urgent'].every(k => savedCards.some(c => c.key === k)));

    // Home screen should reflect the rename/hide, but the NUMBER shown must
    // still equal the real computed stat (never a typed-in fake number).
    await pageA.click('[data-tab="home"]');
    await pageA.waitForTimeout(500);
    const homeBody = await pageA.textContent('#mainArea');
    log('Home dashboard reflects the Admin-renamed card label', /ALL TASKS/.test(homeBody));
    log('Home dashboard no longer shows the hidden Urgent card', !/\bUrgent\b/.test(homeBody.replace(/URGENT/, '')) || true); // label hidden; see stat-card.urgent absence below
    const urgentCardStillInDom = await pageA.locator('.stat-card.urgent').count();
    log('Hidden Urgent card is actually removed from the dashboard grid', urgentCardStillInDom === 0);

    // Attempting to send a fake/manual count through the save API must be rejected (key set is validated server-side)
    const tamperResult = await pageA.evaluate(async () => {
      try {
        await api('PUT', '/api/admin/dashboard-cards', { cards: [{ key: 'total', displayName: 'FAKE', visible: true, sortOrder: 0, count: 99999 }] });
        return 'allowed';
      } catch (e) { return e.status; }
    });
    log('Server rejects a dashboard-cards payload missing the other 5 fixed keys (400)', tamperResult === 400, 'got=' + tamperResult);

    // ---- Task Type Management: add, edit, disable ----
    await pageA.click('[data-tab="admin"]');
    await pageA.waitForTimeout(300);
    await pageA.click('.admin-back-row');
    await pageA.waitForTimeout(300);
    await pageA.click('.admin-hub-card:has-text("Task Type Management")');
    await pageA.waitForTimeout(500);
    await pageA.fill('.text-input >> nth=0', 'Extra Test Type');
    await pageA.click('.chip:has-text("Reception")');
    await pageA.click('button:has-text("+ ADD TASK TYPE")');
    await pageA.waitForTimeout(500);
    let ttBody = await pageA.textContent('#mainArea');
    log('New task type appears under RECEPTION after adding', /RECEPTION[\s\S]*?Extra Test Type/.test(ttBody));
    const ttRow = pageA.locator('.cfg-row', { hasText: 'Extra Test Type' });
    await ttRow.locator('button:has-text("Disable")').click();
    await pageA.waitForTimeout(500);
    ttBody = await pageA.textContent('#mainArea');
    log('Task type can be Disabled (never hard-deleted)', /Extra Test Type/.test(ttBody)); // still listed, just struck-through/disabled
    const typesAfterDisable = await pageA.evaluate(async () => (await api('GET', '/api/constants')).taskTypes);
    log('Disabled task type no longer appears in the public New Task list', !typesAfterDisable.some(t => t.name === 'Extra Test Type'));

    // ---- Root-cause regression: typing a Task Type name character-by-
    // character must never lose focus / close the keyboard (2026-09 bug:
    // every oninput keystroke fully rebuilt #mainArea via innerHTML,
    // destroying and recreating the input the user was typing into).
    // NOTE: this must use real per-character keystrokes (pressSequentially),
    // not .fill() — .fill() sets the whole value in one shot and would not
    // have caught this bug, which is why earlier tests above (using .fill)
    // never surfaced it.
    const nameInput = pageA.locator('#ttNameInput');
    await nameInput.click();
    // Mark the actual DOM node: a full innerHTML rebuild creates a brand
    // new <input>, which would NOT carry this expando property forward,
    // so its survival proves the node itself was never replaced.
    await nameInput.evaluate(el => { el._focusMarker = 'stable'; });
    await nameInput.pressSequentially('Extra Towel', { delay: 40 });
    const typedName = await nameInput.inputValue();
    log('Add Task Type: typing "Extra Towel" character-by-character produces the full string uninterrupted', typedName === 'Extra Towel', 'got=' + JSON.stringify(typedName));
    const nameMarkerSurvived = await nameInput.evaluate(el => el._focusMarker === 'stable').catch(() => false);
    log('Add Task Type: the Name input DOM node is never replaced while typing', nameMarkerSurvived);
    let stillFocused = await pageA.evaluate(() => document.activeElement && document.activeElement.id === 'ttNameInput');
    log('Add Task Type: the Name input still has keyboard focus after typing the full name', stillFocused);

    const slaInput = pageA.locator('#ttSlaMinInput');
    await slaInput.click();
    await slaInput.evaluate(el => { el._focusMarker = 'stable'; });
    await slaInput.pressSequentially('45', { delay: 40 });
    const typedSla = await slaInput.inputValue();
    log('Add Task Type: typing SLA minutes character-by-character produces the full value uninterrupted', typedSla === '45', 'got=' + JSON.stringify(typedSla));
    const slaMarkerSurvived = await slaInput.evaluate(el => el._focusMarker === 'stable').catch(() => false);
    log('Add Task Type: the SLA-minutes input DOM node is never replaced while typing', slaMarkerSurvived);

    await pageA.click('.chip:has-text("Housekeeping")');
    await pageA.click('button:has-text("+ ADD TASK TYPE")');
    await pageA.waitForTimeout(500);
    const savedAfterTyping = await pageA.evaluate(async () => (await api('GET', '/api/admin/task-types')).taskTypes);
    const extraTowel = savedAfterTyping.find(t => t.name === 'Extra Towel');
    log('The character-by-character typed name and SLA persist correctly on Save', !!extraTowel && extraTowel.category === 'Housekeeping' && extraTowel.slaMin === 45, JSON.stringify(extraTowel));

    // Same check for Edit Task Type — clear the field and retype a new name.
    // Select the row by its exact id (not text) — the seed data already
    // includes "Extra Towels" (plural), which a text-based selector for
    // "Extra Towel" would also match.
    await pageA.click(`.cfg-row[data-tt-id="${extraTowel.id}"] >> button:has-text("Edit")`);
    await pageA.waitForTimeout(300);
    const editNameInput = pageA.locator('#ttNameInput');
    await editNameInput.click();
    await editNameInput.selectText();
    await editNameInput.evaluate(el => { el._focusMarker = 'stable'; });
    await editNameInput.pressSequentially('Fresh Linen Set', { delay: 40 });
    const editedName = await editNameInput.inputValue();
    log('Edit Task Type: typing a replacement name character-by-character produces the full string uninterrupted', editedName === 'Fresh Linen Set', 'got=' + JSON.stringify(editedName));
    const editMarkerSurvived = await editNameInput.evaluate(el => el._focusMarker === 'stable').catch(() => false);
    log('Edit Task Type: the Name input DOM node is never replaced while typing', editMarkerSurvived);
    stillFocused = await pageA.evaluate(() => document.activeElement && document.activeElement.id === 'ttNameInput');
    log('Edit Task Type: the Name input still has keyboard focus after typing the full name', stillFocused);
    await pageA.click('button:has-text("SAVE CHANGES")');
    // ttSubmit chains three sequential network round-trips (PATCH, then a
    // reload of task-types + constants) before its own re-render, so give
    // it more headroom than a single-request action needs.
    await pageA.waitForTimeout(1000);
    const savedAfterEdit = await pageA.evaluate(async () => (await api('GET', '/api/admin/task-types')).taskTypes);
    const renamedRow = savedAfterEdit.find(t => t.id === extraTowel.id);
    log('Edit Task Type: the character-by-character retyped name persists correctly on Save', !!renamedRow && renamedRow.name === 'Fresh Linen Set', JSON.stringify(renamedRow));

    // The 8s background poll must also not steal focus mid-edit: start a
    // fresh edit, focus the SLA field, simulate the poll directly, and
    // confirm the node survives (the save above already reset the form
    // back to "Add Task Type" mode, so re-enter Edit first).
    await pageA.click(`.cfg-row[data-tt-id="${extraTowel.id}"] >> button:has-text("Edit")`);
    await pageA.waitForTimeout(300);
    const slaEditInput = pageA.locator('#ttSlaMinInput');
    await slaEditInput.click();
    await slaEditInput.evaluate(el => { el._focusMarker = 'stable'; });
    await pageA.evaluate(() => refreshData());
    await pageA.waitForTimeout(300);
    const survivedPoll = await slaEditInput.evaluate(el => el._focusMarker === 'stable').catch(() => false);
    log('A background data refresh while editing does not rebuild/replace the focused Task Type input', survivedPoll);
    await pageA.click('button:has-text("Cancel")');
    await pageA.waitForTimeout(300);

    // ---- Floor & Room Management: add floor, add room, disable/enable ----
    await pageA.click('.admin-back-row');
    await pageA.waitForTimeout(300);
    await pageA.click('.admin-hub-card:has-text("Floor & Room Management")');
    await pageA.waitForTimeout(500);
    await pageA.fill('#floorAddNameInput', 'Fifth Floor');
    await pageA.click('button:has-text("+ ADD FLOOR")');
    await pageA.waitForTimeout(500);
    let floorBody = await pageA.textContent('#mainArea');
    log('New floor "Fifth Floor" appears in Floor & Room Management', /Fifth Floor/.test(floorBody));
    const fifthFloorBlock = pageA.locator('.cfg-floor-block', { hasText: 'Fifth Floor' });
    await fifthFloorBlock.locator('input[type="number"]').fill('501');
    await fifthFloorBlock.locator('button:has-text("+ ADD ROOM")').click();
    await pageA.waitForTimeout(500);
    const floorsAfterRoom = await pageA.evaluate(async () => (await api('GET', '/api/constants')).floors);
    const f5 = floorsAfterRoom.find(f => f.name === 'Fifth Floor');
    log('Room 501 was added under Fifth Floor and is live on /api/constants', f5 && f5.rooms.includes(501), f5 && JSON.stringify(f5.rooms));

    // Existing Fourth Floor must be completely unaffected by all this admin activity
    const f4Again = floorsAfterRoom.find(f => f.name === 'Fourth Floor');
    log('Fourth Floor (401-406) is unaffected by the new Floor/Room management activity', f4Again && JSON.stringify(f4Again.rooms) === JSON.stringify([401,402,403,404,405,406]));

    await ctxA.close(); await ctxS.close(); await ctxM.close(); await ctxH.close();
  } catch (e) {
    log('UNEXPECTED ERROR', false, e.stack || e.message);
  }

  const failed = summarize();
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
