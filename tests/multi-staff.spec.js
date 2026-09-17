// Housekeeping Multi-Staff Task Assignment (2026-09). Covers every rule in
// the feature spec's explicit test checklist:
//   1. Single-employee assignment (legacy path) still works, unchanged
//   2. Two Housekeeping employees can be assigned to one task
//   3. Both assigned employees can see the task (the notification precondition)
//   4. Each employee has their OWN Assigned -> Accepted -> Completed status
//   5. First employee accepting does not change the second's status
//   6. First employee completing does NOT complete the whole task
//   7. Only once the LAST employee completes does the task become COMPLETED
//   8. The task-level SLA timer (assignedAt/dueAt) never resets through any of this
//   9. The task is counted exactly once in the task list (never duplicated)
//  10. A historical/legacy single-assignee task still completes correctly end-to-end
//  11. An employee cannot update a colleague's own assignment status (403)
//  12. Department-mismatch and non-multi-staff-department guards
//  13. The New Task form's checkbox multi-select works end-to-end in the real UI
//  14. Leave Management still works (regression)
const { chromium } = require('playwright');
const { launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();

  try {
    // ---- Logins ----
    const ctxA = await browser.newContext();
    const pageA = await ctxA.newPage(); // nasser — Owner/Admin
    await login(pageA, 'nasser', readSeedPassword('nasser'), 'MultiTest123');
    log('Admin (nasser) logged in', await pageA.locator('#appShell').isVisible());

    const ctxH1 = await browser.newContext();
    const pageH1 = await ctxH1.newPage(); // abdulhalim — Housekeeping
    await login(pageH1, 'abdulhalim', readSeedPassword('abdulhalim'), 'MultiTest123');
    log('Housekeeping employee 1 (abdulhalim) logged in', await pageH1.locator('#appShell').isVisible());

    const ctxH2 = await browser.newContext();
    const pageH2 = await ctxH2.newPage(); // ridoy — Housekeeping
    await login(pageH2, 'ridoy', readSeedPassword('ridoy'), 'MultiTest123');
    log('Housekeeping employee 2 (ridoy) logged in', await pageH2.locator('#appShell').isVisible());

    const ctxH3 = await browser.newContext();
    const pageH3 = await ctxH3.newPage(); // rane — Housekeeping, NOT part of the task
    await login(pageH3, 'rane', readSeedPassword('rane'), 'MultiTest123');
    log('Uninvolved Housekeeping colleague (rane) logged in', await pageH3.locator('#appShell').isVisible());

    // ==========================================================
    // 1. Legacy single-employee assignment — must behave exactly as before
    // ==========================================================
    const legacyTask = await pageA.evaluate(async () => {
      const res = await api('POST', '/api/tasks', { room: 205, type: 'Room Cleaning', dept: 'Housekeeping', priority: 'Normal', assignedId: 'abdulhalim' });
      return res.task;
    });
    log('1 employee assignment: legacy single-assignee task starts IN_PROGRESS with assignedId set', legacyTask.status === 'IN_PROGRESS' && legacyTask.assignedId === 'abdulhalim', JSON.stringify(legacyTask.status));
    log('1 employee assignment: has NO task_assignees rows (pure legacy path, untouched)', Array.isArray(legacyTask.assignees) && legacyTask.assignees.length === 0);

    // ==========================================================
    // 12a. Department-mismatch guard: a Maintenance employee cannot be put
    // on a Housekeeping multi-staff task.
    // ==========================================================
    const deptMismatch = await pageA.evaluate(async () => {
      try { await api('POST', '/api/tasks', { room: 206, type: 'Room Cleaning', dept: 'Housekeeping', priority: 'Normal', assignedIds: ['abdulhalim', 'rahuman'] }); return { ok: true }; }
      catch (e) { return { ok: false, status: e.status, message: e.message }; }
    });
    log('Cannot assign a Maintenance employee onto a Housekeeping multi-staff task (400)', !deptMismatch.ok && deptMismatch.status === 400, JSON.stringify(deptMismatch));

    // 12b. Exactly 1 id sent via assignedIds falls back to the plain
    // single-assignee field — no task_assignees rows at all.
    const oneIdFallback = await pageA.evaluate(async () => {
      const res = await api('POST', '/api/tasks', { room: 207, type: 'Room Cleaning', dept: 'Housekeeping', priority: 'Normal', assignedIds: ['ridoy'] });
      return res.task;
    });
    log('Exactly 1 id via assignedIds falls back to the legacy single-assignee path', oneIdFallback.assignedId === 'ridoy' && oneIdFallback.assignees.length === 0, JSON.stringify(oneIdFallback));

    // ==========================================================
    // 2. Two Housekeeping employees assigned to one task
    // ==========================================================
    const beforeCreate = Date.now();
    const multiTask = await pageA.evaluate(async () => {
      const res = await api('POST', '/api/tasks', { room: 208, type: 'Room Cleaning', dept: 'Housekeeping', priority: 'Normal', description: 'Deep clean before VIP check-in', assignedIds: ['abdulhalim', 'ridoy'] });
      return res.task;
    });
    const afterCreate = Date.now();
    log('2 Housekeeping employees assignment: task created', !!multiTask.id, multiTask.id);
    log('Multi-staff task starts IN_PROGRESS immediately (task-level timer, same as single-assignee)', multiTask.status === 'IN_PROGRESS', multiTask.status);
    log('Multi-staff task has assignedId=null (no single owner)', multiTask.assignedId === null);
    log('Multi-staff task has exactly 2 assignee rows', multiTask.assignees.length === 2, JSON.stringify(multiTask.assignees));
    log('Both assignee rows start as ASSIGNED', multiTask.assignees.every(a => a.status === 'ASSIGNED'));
    const origAssignedAt = multiTask.assignedAt, origDueAt = multiTask.dueAt;
    log('Task-level assignedAt is set at creation (assignment-time SLA logic preserved)', origAssignedAt >= beforeCreate - 1000 && origAssignedAt <= afterCreate + 1000, origAssignedAt);
    log('Task-level dueAt is set at creation', !!origDueAt);

    // ==========================================================
    // 3. Both assigned employees can see it (notification precondition);
    // an uninvolved colleague in the SAME department must NOT see it as an
    // open/unassigned task (visibility scoping fix).
    // ==========================================================
    const visH1 = await pageH1.evaluate(async (id) => (await api('GET', '/api/tasks')).tasks.some(t => t.id === id), multiTask.id);
    const visH2 = await pageH2.evaluate(async (id) => (await api('GET', '/api/tasks')).tasks.some(t => t.id === id), multiTask.id);
    const visH3 = await pageH3.evaluate(async (id) => (await api('GET', '/api/tasks')).tasks.some(t => t.id === id), multiTask.id);
    log('notifications to both: assignee 1 (abdulhalim) sees the multi-staff task in their task list', visH1);
    log('notifications to both: assignee 2 (ridoy) sees the multi-staff task in their task list', visH2);
    log('An uninvolved Housekeeping colleague (rane) does NOT see it (not "unassigned", has real assignees)', !visH3);

    // ==========================================================
    // 11. Unauthorized employee cannot update another employee's
    // participation status (before any real accepts, so nothing here
    // pollutes the sequence below).
    // ==========================================================
    const ridoyTriesAbdulhalim = await pageH2.evaluate(async (id) => {
      try { await api('POST', `/api/tasks/${id}/assignees/abdulhalim/accept`); return { ok: true }; }
      catch (e) { return { ok: false, status: e.status }; }
    }, multiTask.id);
    log('unauthorized employee cannot update another employee\'s participation status: a co-assignee (ridoy) cannot accept on behalf of abdulhalim (403)', !ridoyTriesAbdulhalim.ok && ridoyTriesAbdulhalim.status === 403, JSON.stringify(ridoyTriesAbdulhalim));
    const raneTriesAbdulhalim = await pageH3.evaluate(async (id) => {
      try { await api('POST', `/api/tasks/${id}/assignees/abdulhalim/accept`); return { ok: true }; }
      catch (e) { return { ok: false, status: e.status }; }
    }, multiTask.id);
    log('An uninvolved colleague (rane) also cannot act on abdulhalim\'s row (403)', !raneTriesAbdulhalim.ok && raneTriesAbdulhalim.status === 403, JSON.stringify(raneTriesAbdulhalim));
    const afterAttack = await pageA.evaluate(async (id) => (await api('GET', '/api/tasks')).tasks.find(t => t.id === id), multiTask.id);
    log('abdulhalim\'s status is untouched by those blocked attempts (still ASSIGNED)', afterAttack.assignees.find(a => a.userId === 'abdulhalim').status === 'ASSIGNED');

    // ==========================================================
    // 5/6/7. Sequential accept/complete — each employee's own status,
    // independent of the other's.
    // ==========================================================
    const afterH1Accept = await pageH1.evaluate(async (id) => (await api('POST', `/api/tasks/${id}/assignees/abdulhalim/accept`)).task, multiTask.id);
    log('first employee Accept: abdulhalim is now ACCEPTED', afterH1Accept.assignees.find(a=>a.userId==='abdulhalim').status === 'ACCEPTED');
    log('first employee Accept: ridoy is STILL ASSIGNED (untouched by abdulhalim\'s accept)', afterH1Accept.assignees.find(a=>a.userId==='ridoy').status === 'ASSIGNED');
    log('Overall task is still IN_PROGRESS after only one accept', afterH1Accept.status === 'IN_PROGRESS');

    const afterH2Accept = await pageH2.evaluate(async (id) => (await api('POST', `/api/tasks/${id}/assignees/ridoy/accept`)).task, multiTask.id);
    log('second employee Accept: ridoy is now ACCEPTED', afterH2Accept.assignees.find(a=>a.userId==='ridoy').status === 'ACCEPTED');
    log('Both employees show independent ACCEPTED status in the UI-facing task object', afterH2Accept.assignees.every(a=>a.status==='ACCEPTED'));

    const afterH1Complete = await pageH1.evaluate(async (id) => (await api('POST', `/api/tasks/${id}/assignees/abdulhalim/complete`, { note: 'Bathroom and bedroom cleaned.' })).task, multiTask.id);
    log('first employee Complete: abdulhalim is now COMPLETED', afterH1Complete.assignees.find(a=>a.userId==='abdulhalim').status === 'COMPLETED');
    log('task இன்னும் Completed ஆகக்கூடாது — task overall status is still IN_PROGRESS (ridoy not done yet)', afterH1Complete.status === 'IN_PROGRESS', afterH1Complete.status);
    log('task.completedAt is still null (not completed yet)', !afterH1Complete.completedAt);

    const afterH2Complete = await pageH2.evaluate(async (id) => (await api('POST', `/api/tasks/${id}/assignees/ridoy/complete`, { note: 'Vacuumed and restocked amenities.' })).task, multiTask.id);
    log('second employee Complete: ridoy is now COMPLETED', afterH2Complete.assignees.find(a=>a.userId==='ridoy').status === 'COMPLETED');
    log('second employee Complete -> Task Completed: overall task is now COMPLETED', afterH2Complete.status === 'COMPLETED', afterH2Complete.status);
    log('task.completedAt is now set', !!afterH2Complete.completedAt);
    log('task.completionNote captures both employees\' individual notes', /abdulhalim/i.test(afterH2Complete.completionNote) && /ridoy/i.test(afterH2Complete.completionNote), afterH2Complete.completionNote);

    // ==========================================================
    // 8. SLA does not reset — assignedAt/dueAt identical to creation time,
    // through every accept/complete above.
    // ==========================================================
    log('SLA does not reset: assignedAt is unchanged from task creation', afterH2Complete.assignedAt === origAssignedAt, `orig=${origAssignedAt} now=${afterH2Complete.assignedAt}`);
    log('SLA does not reset: dueAt is unchanged from task creation', afterH2Complete.dueAt === origDueAt, `orig=${origDueAt} now=${afterH2Complete.dueAt}`);

    // A completed task cannot be re-completed, added to, or removed from.
    const doubleComplete = await pageH2.evaluate(async (id) => {
      try { await api('POST', `/api/tasks/${id}/assignees/ridoy/complete`, { note: 'again' }); return { ok: true }; }
      catch (e) { return { ok: false, status: e.status }; }
    }, multiTask.id);
    log('Cannot complete an already-completed assignee row again (409)', !doubleComplete.ok && doubleComplete.status === 409);

    // ==========================================================
    // 9. Dashboard counts the task exactly once.
    // ==========================================================
    const adminList = await pageA.evaluate(async () => (await api('GET', '/api/tasks')).tasks);
    const occurrences = adminList.filter(t => t.id === multiTask.id).length;
    log('dashboard counts task once: the multi-staff task appears exactly once in the task list (not duplicated per employee)', occurrences === 1, occurrences);

    // ==========================================================
    // 10. Historical/legacy single-assignee task (created in step 1) still
    // completes correctly end-to-end through the ORIGINAL /complete route.
    // ==========================================================
    const legacyCompleted = await pageH1.evaluate(async (id) => (await api('POST', `/api/tasks/${id}/complete`, { note: 'Extra towels delivered and room tidied.' })).task, legacyTask.id);
    log('historical single-assignee tasks still work: legacy task completes via the original /complete endpoint', legacyCompleted.status === 'COMPLETED', legacyCompleted.status);
    log('Legacy completed task has no assignees rows (never touched task_assignees)', legacyCompleted.assignees.length === 0);

    // The legacy /complete route must now refuse a multi-staff task outright
    // (directing the caller to the per-assignee endpoint instead).
    const legacyCompleteOnMulti = await pageA.evaluate(async () => {
      const t = await api('POST', '/api/tasks', { room: 209, type: 'Room Cleaning', dept: 'Housekeeping', priority: 'Normal', assignedIds: ['abdulhalim','ridoy'] });
      try { await api('POST', `/api/tasks/${t.task.id}/complete`, { note: 'x' }); return { ok: true }; }
      catch (e) { return { ok: false, status: e.status, taskId: t.task.id }; }
    });
    log('The legacy /complete endpoint refuses a multi-staff task (409, directs to per-assignee complete)', !legacyCompleteOnMulti.ok && legacyCompleteOnMulti.status === 409, JSON.stringify(legacyCompleteOnMulti));

    // ==========================================================
    // 13. New Task form's checkbox multi-select — real UI, not just the API.
    // ==========================================================
    await pageA.click('[data-tab="home"]');
    await pageA.waitForTimeout(300);
    await pageA.click('#fabNewTask');
    await pageA.waitForTimeout(300);
    // Room 110 is on the First Floor tab, which is selected by default.
    await pageA.click('.room-btn:has-text("110")');
    await pageA.click('button.chip:has-text("HOUSEKEEPING")');
    await pageA.waitForTimeout(200);
    await pageA.click('button.type-btn:has-text("Room Cleaning")');
    await pageA.waitForTimeout(200);
    const checkboxesVisible = await pageA.locator('.emp-pick-checkbox').count();
    log('New Task form shows checkbox indicators for Housekeeping employee selection', checkboxesVisible > 0, checkboxesVisible);
    const empRows = pageA.locator('.emp-pick-row');
    await empRows.nth(0).click();
    await pageA.waitForTimeout(150);
    await empRows.nth(1).click();
    await pageA.waitForTimeout(150);
    const checkedCount = await pageA.locator('.emp-pick-checkbox.checked').count();
    log('Clicking two employee rows checks both checkboxes (real multi-select, not toggle-single)', checkedCount === 2, checkedCount);
    await pageA.click('button:has-text("CREATE TASK")');
    await pageA.waitForTimeout(500);
    const modalHtml = await pageA.innerHTML('#modalBodyInner').catch(()=> '');
    log('Task detail after UI creation shows "Assigned Staff (2)"', /Assigned Staff \(2\)/.test(modalHtml), modalHtml.slice(0,300));
    const assignedPillCount = (modalHtml.match(/ASSIGNED/g) || []).length;
    log('Task detail shows an ASSIGNED status pill for each of the 2 employees', assignedPillCount >= 2, assignedPillCount);
    await pageA.click('.modal-close');

    // Regression: a NON-Housekeeping category must still be pure single-select.
    await pageA.click('#fabNewTask');
    await pageA.waitForTimeout(300);
    await pageA.click('.room-btn:has-text("111")');
    await pageA.click('button.chip:has-text("MAINTENANCE")');
    await pageA.waitForTimeout(200);
    const noCheckboxes = await pageA.locator('.emp-pick-checkbox').count();
    log('A non-multi-staff department (Maintenance) shows NO checkboxes (unchanged single-select UI)', noCheckboxes === 0, noCheckboxes);
    await pageA.click('.modal-close');

    // ==========================================================
    // 14. Leave Management regression — still works after this deploy.
    // ==========================================================
    const leaveResult = await pageH3.evaluate(async () => {
      const res = await api('POST', '/api/leave/requests', { leaveType: 'Annual Leave', fromDate: '2026-11-10', toDate: '2026-11-12', reason: 'Family function' });
      const mine = await api('GET', '/api/leave/requests/mine');
      return { created: res.leaveRequest, mine: mine.leaveRequests };
    });
    log('Leave Management regression: a leave request can still be submitted after this deploy', leaveResult.created && leaveResult.created.status === 'PENDING', JSON.stringify(leaveResult.created));
    log('Leave Management regression: it shows up correctly in My Requests', leaveResult.mine.some(r => r.id === leaveResult.created.id));

    // Existing Admin/Tasks screens still render fine (broad regression net).
    await pageA.click('[data-tab="tasks"]');
    await pageA.waitForTimeout(500);
    const tasksHtml = await pageA.innerHTML('#mainArea').catch(()=>'');
    log('Existing Tasks screen still renders fine after this deploy', tasksHtml.length > 0 && /task-card|empty-state/.test(tasksHtml));

  } catch (e) {
    log('UNEXPECTED ERROR', false, e.stack || e.message);
  } finally {
    const failed = summarize();
    await browser.close();
    process.exit(failed ? 1 : 0);
  }
})();
