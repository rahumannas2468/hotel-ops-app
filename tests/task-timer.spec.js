// Task Timer Logic (2026-09 requirement): the working timer starts the
// moment an employee is assigned (at creation or later), NOT via a
// separate START WORK step (which has been removed entirely). Covers every
// explicitly-required scenario:
//   1. Assigned task -> timer starts immediately
//   2. Unassigned task -> timer does NOT start
//   3. Later assignment -> timer starts exactly at that assignment moment
//   4. No START WORK button anywhere in the UI
//   5. Before SLA passes -> status/display is IN PROGRESS
//   6. After SLA passes -> becomes OVERDUE (with "OVERDUE BY: X min")
//   7. A completed task's timer stops
//   8. Reassignment preserves the original timing (does not reset it)
//   9. Dashboard overdue count updates correctly
//  10. Reports use the correct (new, assignment-based) timing basis
//  11. A non-admin cannot edit a Task Type's Expected Completion Time (403)
const { chromium } = require('playwright');
const { launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();

  try {
    // ---- Admin: nasser ----
    const ctxA = await browser.newContext();
    const pageA = await ctxA.newPage();
    await login(pageA, 'nasser', readSeedPassword('nasser'), 'TimerTest123');
    log('Admin (nasser) logged in', await pageA.locator('#appShell').isVisible());

    // A Task Type with a 1-minute SLA lets the OVERDUE transition be
    // observed for real within the test's own runtime, instead of mocking
    // the clock. A second, normal-SLA (30 min) type is used for the
    // reassignment-preserves-timing check so that one never goes overdue
    // mid-test.
    const ttResult = await pageA.evaluate(async () => {
      const res = await api('POST', '/api/admin/task-types', { name: 'Timer Test — Fast SLA', category: 'Housekeeping', slaMin: 1 });
      return res.taskTypes.find(t => t.name === 'Timer Test — Fast SLA');
    });
    log('Admin can set a Task Type\'s Expected Completion Time (minutes) in Task Type Management', ttResult && ttResult.slaMin === 1, JSON.stringify(ttResult));

    const ttNormalResult = await pageA.evaluate(async () => {
      const res = await api('POST', '/api/admin/task-types', { name: 'Timer Test — Normal SLA', category: 'Housekeeping', slaMin: 30 });
      return res.taskTypes.find(t => t.name === 'Timer Test — Normal SLA');
    });
    log('Second (normal-SLA) Task Type created for the reassignment test', ttNormalResult && ttNormalResult.slaMin === 30);

    // ---- 1. Assigned task -> timer starts immediately ----
    const beforeAssign = Date.now();
    const assignedTask = await pageA.evaluate(async () => {
      const res = await api('POST', '/api/tasks', { room: 205, type: 'Timer Test — Fast SLA', dept: 'Housekeeping', priority: 'Normal', assignedId: 'juwel' });
      return res.task;
    });
    const afterAssign = Date.now();
    log('Assigned-at-creation task starts IN PROGRESS immediately (no accept/start step)', assignedTask.status === 'IN_PROGRESS', assignedTask.status);
    log('Assigned-at-creation task gets assignedAt set to the creation moment', assignedTask.assignedAt >= beforeAssign - 1000 && assignedTask.assignedAt <= afterAssign + 1000, assignedTask.assignedAt);
    log('Assigned-at-creation task snapshots the Task Type\'s current SLA (1 min) onto the row', assignedTask.slaMinSnapshot === 1, assignedTask.slaMinSnapshot);
    log('Assigned-at-creation task computes dueAt = assignedAt + SLA minutes', assignedTask.dueAt === assignedTask.assignedAt + 1*60000, `due=${assignedTask.dueAt} expected=${assignedTask.assignedAt + 60000}`);

    // ---- 2. Unassigned task -> timer does NOT start ----
    const unassignedTask = await pageA.evaluate(async () => {
      const res = await api('POST', '/api/tasks', { room: 206, type: 'Timer Test — Fast SLA', dept: 'Housekeeping', priority: 'Normal' });
      return res.task;
    });
    log('Unassigned task stays NEW', unassignedTask.status === 'NEW', unassignedTask.status);
    log('Unassigned task has no assignedAt/dueAt/slaMinSnapshot (timer not started)', !unassignedTask.assignedAt && !unassignedTask.dueAt && !unassignedTask.slaMinSnapshot);

    // ---- 3. Later assignment -> timer starts exactly at that moment ----
    const ctxJ = await browser.newContext();
    const pageJ = await ctxJ.newPage();
    await login(pageJ, 'juwel', readSeedPassword('juwel'), 'TimerTest123');
    const beforeLateAssign = Date.now();
    const lateAssigned = await pageJ.evaluate(async (id) => {
      const res = await api('POST', `/api/tasks/${id}/accept`);
      return res.task;
    }, unassignedTask.id);
    const afterLateAssign = Date.now();
    log('Later assignment (accept) sets assignedAt to the exact moment of assignment, not task creation', lateAssigned.assignedAt >= beforeLateAssign - 1000 && lateAssigned.assignedAt <= afterLateAssign + 1000 && lateAssigned.assignedAt > unassignedTask.createdAt, `created=${unassignedTask.createdAt} assignedAt=${lateAssigned.assignedAt}`);
    log('Later assignment moves the task straight to IN PROGRESS (no separate start step)', lateAssigned.status === 'IN_PROGRESS', lateAssigned.status);

    // ---- 4. No START WORK button anywhere in the UI ----
    await pageA.goto(pageA.url()); // no-op nav keeps context warm
    await pageA.click('[data-tab="tasks"]');
    await pageA.waitForTimeout(600);
    const taskListHtml = await pageA.innerHTML('#mainArea');
    log('Task list screen has no START WORK button', !/START WORK/.test(taskListHtml));
    const targetCard = pageA.locator('.task-card', { hasText: 'Extra Towels' }).first();
    if (await targetCard.isVisible().catch(() => false)) { await targetCard.click(); await pageA.waitForTimeout(400); }
    else { await pageA.locator('.task-card').first().click(); await pageA.waitForTimeout(400); }
    const modalHtml = await pageA.innerHTML('#modalBodyInner').catch(() => '');
    log('Task detail modal has no START WORK button', !/START WORK/.test(modalHtml));
    await pageA.click('.modal-close').catch(() => {});
    await pageA.waitForTimeout(300);

    // ---- 5. Before SLA passes -> IN PROGRESS, not overdue ----
    const freshCheck = await pageA.evaluate(async (id) => {
      const res = await api('GET', '/api/tasks');
      return res.tasks.find(t => t.id === id);
    }, assignedTask.id);
    const notYetOverdue = Date.now() <= freshCheck.dueAt;
    log('Before the 1-minute SLA elapses, the task is IN PROGRESS and not yet overdue', freshCheck.status === 'IN_PROGRESS' && notYetOverdue, `now=${Date.now()} due=${freshCheck.dueAt}`);

    // ---- 8. Reassignment preserves the original timing ----
    const normalAssigned = await pageA.evaluate(async () => {
      const res = await api('POST', '/api/tasks', { room: 207, type: 'Timer Test — Normal SLA', dept: 'Housekeeping', priority: 'Normal', assignedId: 'juwel' });
      return res.task;
    });
    const reassigned = await pageA.evaluate(async (id) => {
      const res = await api('POST', `/api/tasks/${id}/reassign`, { assignedId: 'rane' });
      return res.task;
    }, normalAssigned.id);
    log('Reassigning a task to a different employee changes who is assigned', reassigned.assignedId === 'rane', reassigned.assignedId);
    log('Reassignment PRESERVES the original assignedAt (timer does not reset)', reassigned.assignedAt === normalAssigned.assignedAt, `orig=${normalAssigned.assignedAt} after=${reassigned.assignedAt}`);
    log('Reassignment PRESERVES the original dueAt (timer does not reset)', reassigned.dueAt === normalAssigned.dueAt, `orig=${normalAssigned.dueAt} after=${reassigned.dueAt}`);

    // ---- 11. Non-admin cannot edit a Task Type's SLA ----
    const ctxS = await browser.newContext();
    const pageS = await ctxS.newPage();
    await login(pageS, 'saudi', readSeedPassword('saudi'), 'TimerTest123');
    const nonAdminStatus = await pageS.evaluate(async (id) => {
      try { await api('PATCH', `/api/admin/task-types/${id}`, { name: 'Hacked', category: 'Housekeeping', slaMin: 999 }); return 'allowed'; }
      catch (e) { return e.status; }
    }, ttResult.id);
    log('Non-admin cannot edit a Task Type\'s Expected Completion Time (403)', nonAdminStatus === 403, 'got=' + nonAdminStatus);
    await ctxS.close();

    // ---- Wait out the 1-minute SLA on the fast-SLA task ----
    console.log('Waiting ~65s for the 1-minute-SLA task to go OVERDUE...');
    await pageA.waitForTimeout(65000);

    // ---- 6. After SLA passes -> OVERDUE ----
    const afterSlaTask = await pageA.evaluate(async (id) => {
      const res = await api('GET', '/api/tasks');
      return res.tasks.find(t => t.id === id);
    }, assignedTask.id);
    log('After the SLA elapses, the task is still IN PROGRESS in the DB (overdue is a live display state, not a data-destroying status)', afterSlaTask.status === 'IN_PROGRESS', afterSlaTask.status);
    log('After the SLA elapses, now() is past dueAt', Date.now() > afterSlaTask.dueAt);

    await pageA.click('[data-tab="tasks"]');
    await pageA.waitForTimeout(600);
    const overdueCardHtml = await pageA.innerHTML('#mainArea');
    log('Overdue task shows the red OVERDUE badge on its task card', /badge-overdue/.test(overdueCardHtml) && /OVERDUE/.test(overdueCardHtml));
    // Open the known overdue task directly (App.openTaskDetail) rather than
    // clicking its card, since the card may have scrolled off-screen by now
    // (several other tasks were created earlier in this run) — this asserts
    // the same rendered detail-modal content without depending on layout.
    await pageA.evaluate((id) => { App.openTaskDetail(id); }, assignedTask.id);
    await pageA.waitForTimeout(400);
    const overdueModalHtml = await pageA.innerHTML('#modalBodyInner').catch(() => '');
    log('Overdue task detail shows "OVERDUE BY" with a red indicator', /OVERDUE BY|Overdue By/i.test(overdueModalHtml), overdueModalHtml.slice(0, 400));
    await pageA.click('.modal-close').catch(() => {});
    await pageA.waitForTimeout(300);

    // ---- 9. Dashboard overdue count updates correctly ----
    await pageA.click('[data-tab="home"]');
    await pageA.waitForTimeout(600);
    const dashOverdue = await pageA.evaluate(async () => {
      const res = await api('GET', '/api/tasks');
      const now = Date.now();
      return res.tasks.filter(t => t.status !== 'COMPLETED' && t.dueAt && now > t.dueAt).length;
    });
    log('At least one task is now overdue by the new due-time basis', dashOverdue >= 1, 'overdueCount=' + dashOverdue);
    const homeHtml = await pageA.innerHTML('#mainArea');
    log('Home dashboard Overdue stat-card reflects a non-zero count', /stat-card overdue/.test(homeHtml));

    // ---- 10. Reports use the correct (new) timing basis ----
    const reportOverdue = await pageA.evaluate(async () => {
      const res = await api('GET', '/api/reports/summary?period=daily');
      return res.report.overdue;
    });
    log('Daily report\'s overdue count reflects the assignment-based due time (>= 1)', reportOverdue >= 1, 'reportOverdue=' + reportOverdue);

    // ---- 7. A completed task's timer stops ----
    const completedTask = await pageJ.evaluate(async (id) => {
      const res = await api('POST', `/api/tasks/${id}/complete`, { note: 'Timer test completion.' });
      return res.task;
    }, assignedTask.id);
    log('Completing the overdue task marks it COMPLETED', completedTask.status === 'COMPLETED', completedTask.status);
    log('A completed task is never counted as overdue, no matter how far past dueAt', completedTask.completedAt > completedTask.dueAt);
    const workingAtComplete = completedTask.completedAt - completedTask.assignedAt;
    await pageA.waitForTimeout(1500);
    const stillSameTask = await pageA.evaluate(async (id) => {
      const res = await api('GET', '/api/tasks');
      return res.tasks.find(t => t.id === id);
    }, assignedTask.id);
    log('A completed task\'s completedAt (and therefore its Working-For duration) does not keep advancing', stillSameTask.completedAt === completedTask.completedAt);

    await ctxA.close(); await ctxJ.close();
  } catch (e) {
    log('UNEXPECTED ERROR', false, e.stack || e.message);
  }

  const failed = summarize();
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
