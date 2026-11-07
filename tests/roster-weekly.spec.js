// Owner weekly schedule + Manager department (2026-11).
// 1. The Owner (Owner / Admin with roster.final_approve) sets one employee's
//    Sunday..Saturday pattern. It is saved as the weekly pattern AND applied at
//    once, as an Owner direct change, to every day from tomorrow to the end of
//    the 3-month window that differs. Today and leave days are untouched; days
//    added later by the rolling fill follow the new pattern. Others: 403.
// 2. Owner / Admin may place a Manager in a department so the Manager shows on
//    that department's schedule; no other role can leave its role's department.
// run-all.js starts this spec's server with ROSTER_V2_ALLOWED=1.
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');
const { BASE_URL, launchOpts, makeLog } = require('./helpers/login');

const DAY = 86400000;
const add = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const wd = (s) => new Date(s + 'T00:00:00Z').getUTCDay();

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const call = async (method, path, body, bearer) => {
    const h = { 'Content-Type': 'application/json' }; if (bearer) h.Authorization = 'Bearer ' + bearer;
    const r = await fetch(BASE_URL + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch (e) {}
    return { status: r.status, data };
  };
  // Test-only sessions written straight into the TEST database.
  const sessionOf = (userId) => {
    const t = 'test-' + crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(t, userId, Date.now() + 3600000);
    db.prepare('UPDATE users SET must_change_password=0 WHERE id=?').run(userId);
    return t;
  };
  const cell = (u, d) => db.prepare('SELECT kind, start, end FROM roster_assignments WHERE user_id=? AND work_date=?').get(u, d);
  const pat = (u) => db.prepare('SELECT day_index, start, end FROM shifts WHERE user_id=? ORDER BY day_index').all(u);
  const jsErrors = [];
  const pageFor = async (token) => {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => jsErrors.push(e.message));
    page.on('dialog', d => d.accept());
    await page.addInitScript(t => localStorage.setItem('hotelops_token', t), token);
    await page.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#appShell:visible', { timeout: 10000 });
    return { ctx, page };
  };
  // Week used by the API tests: Coffee Shop style, 7 days, Friday OFF.
  const WEEK = [0, 1, 2, 3, 4, 5, 6].map(i => i === 5 ? { kind: 'OFF' } : { kind: 'SHIFT', start: '06:00', end: '15:00' });

  try {
    const OWNER = sessionOf('nasser');
    const sw = await call('POST', '/api/roster/admin/switch', { on: true }, OWNER);
    log('Setup: Owner switches Schedule & Leave on', sw.status === 200 && sw.data.enabled === true, JSON.stringify(sw.data).slice(0, 200));
    const st = (await call('GET', '/api/roster/status', null, OWNER)).data;
    const T = st.today, END = st.horizonEnd;
    const mk = await call('POST', '/api/users', { name: 'Cafe One', username: 'cafe1', role: 'Coffee Shop' }, OWNER);
    const mg = await call('POST', '/api/users', { name: 'Week Manager', username: 'wkmgr', role: 'Manager' }, OWNER);
    log('Setup: a Coffee Shop employee and a Manager', mk.status === 201 && mg.status === 201);
    const MGR = sessionOf('wkmgr'), RECEP = sessionOf('saudi'), CAFE = sessionOf('cafe1');
    await call('GET', `/api/roster?from=${T}&to=${T}`, null, OWNER); // rolling fill for the new users
    log('A new employee starts with an all-OFF week', pat('cafe1').length === 7 && pat('cafe1').every(r => !r.start) && cell('cafe1', add(T, 1)).kind === 'OFF');

    // ================================================== 1. permissions & validation
    log('No session → 401', (await call('POST', '/api/roster/weekly', { userId: 'cafe1', days: WEEK })).status === 401);
    log('Manager cannot set a weekly schedule (403)', (await call('POST', '/api/roster/weekly', { userId: 'cafe1', days: WEEK }, MGR)).status === 403);
    log('Reception cannot set a weekly schedule (403)', (await call('POST', '/api/roster/weekly', { userId: 'cafe1', days: WEEK }, RECEP)).status === 403);
    log('The employee cannot read the weekly editor (403)', (await call('GET', '/api/roster/weekly/cafe1', null, CAFE)).status === 403);
    const bad = [];
    bad.push((await call('POST', '/api/roster/weekly', { userId: 'cafe1', days: WEEK.slice(0, 6) }, OWNER)).status);
    bad.push((await call('POST', '/api/roster/weekly', { userId: 'cafe1', days: WEEK.map((d, i) => i === 2 ? { kind: 'SHIFT', start: '6am', end: '15:00' } : d) }, OWNER)).status);
    bad.push((await call('POST', '/api/roster/weekly', { userId: 'ghost', days: WEEK }, OWNER)).status);
    bad.push((await call('POST', '/api/roster/weekly', { userId: 'ahmad', days: WEEK }, OWNER)).status); // Accounts: not on the roster
    const long = await call('POST', '/api/roster/weekly', { userId: 'cafe1', days: WEEK.map((d, i) => i === 1 ? { kind: 'SHIFT', start: '06:00', end: '16:00' } : d) }, OWNER);
    bad.push(long.status);
    log('Bad input refused (6 days, bad time, unknown, not on roster, over 9h)', bad.every(s => s === 400) && /9 hours/.test(long.data.error), bad.join(','));
    log('Refused attempts change nothing', pat('cafe1').every(r => !r.start) && cell('cafe1', add(T, 1)).kind === 'OFF');

    // ================================================== 2. Owner sets the week
    const todayBefore = cell('cafe1', T);
    const r1 = await call('POST', '/api/roster/weekly', { userId: 'cafe1', days: WEEK }, OWNER);
    log('Owner saves the week (200)', r1.status === 200 && r1.data.change && r1.data.change.status === 'APPROVED', JSON.stringify(r1.data).slice(0, 300));
    const p1 = pat('cafe1');
    log('Weekly pattern saved (Fri OFF, other days 06:00–15:00)', p1.length === 7 && p1.every(r => r.day_index === 5 ? !r.start : (r.start === '06:00' && r.end === '15:00')), JSON.stringify(p1));
    let okDays = 0, badDays = 0;
    for (let d = add(T, 1); d <= END; d = add(d, 1)) {
      const c = cell('cafe1', d); const want = wd(d) === 5 ? 'OFF' : 'SHIFT';
      (c.kind === want && (want === 'OFF' || (c.start === '06:00' && c.end === '15:00'))) ? okDays++ : badDays++;
    }
    log('Every day from tomorrow to the end of the window follows the week', badDays === 0 && okDays > 80, okDays + ' ok, ' + badDays + ' wrong');
    log('changedDays counts only the days that differed', r1.data.changedDays === okDays - [...Array(okDays)].filter((_, i) => wd(add(T, i + 1)) === 5).length);
    log('Today is not touched', JSON.stringify(cell('cafe1', T)) === JSON.stringify(todayBefore));
    const ap = db.prepare('SELECT * FROM roster_approvals WHERE change_id=?').all(r1.data.change.id);
    log('Applied as an Owner direct change', ap.length === 1 && ap[0].note === 'Owner direct change' && ap[0].actor_id === 'nasser');
    log('Audit row roster.weekly_pattern', !!db.prepare(`SELECT 1 FROM audit_log WHERE action='roster.weekly_pattern' AND entity_id='cafe1' AND actor_id='nasser' AND detail LIKE '%Fri OFF%'`).get());
    log('The employee is notified', !!db.prepare(`SELECT 1 FROM notifications WHERE user_id='cafe1' AND type='roster_updated'`).get());
    const g = await call('GET', '/api/roster/weekly/cafe1', null, OWNER);
    log('GET returns the saved week', g.status === 200 && g.data.pattern[5].kind === 'OFF' && g.data.pattern[0].start === '06:00');
    const r2 = await call('POST', '/api/roster/weekly', { userId: 'cafe1', days: WEEK }, OWNER);
    log('Saving the same week again changes 0 days and makes no change record', r2.status === 200 && r2.data.changedDays === 0 && r2.data.change === null);

    // ================================================== 3. leave days are kept; rolling fill uses the new week
    let L = add(T, 10); while (wd(L) === 5) L = add(L, 1);
    db.prepare(`UPDATE roster_assignments SET kind='LEAVE', start=NULL, end=NULL WHERE user_id='cafe1' AND work_date=?`).run(L);
    const W2 = WEEK.map(d => d.kind === 'SHIFT' ? { kind: 'SHIFT', start: '14:00', end: '23:00' } : d);
    const r3 = await call('POST', '/api/roster/weekly', { userId: 'cafe1', days: W2 }, OWNER);
    let N = add(L, 1); while (wd(N) === 5) N = add(N, 1);
    log('Owner changes the week to 14:00–23:00', r3.status === 200 && cell('cafe1', N).start === '14:00' && cell('cafe1', N).end === '23:00', JSON.stringify(r3.data).slice(0, 200));
    log('A leave day is not overwritten', cell('cafe1', L).kind === 'LEAVE');
    db.prepare(`DELETE FROM roster_assignments WHERE user_id='cafe1' AND work_date=?`).run(END);
    await call('GET', `/api/roster?from=${END}&to=${END}`, null, OWNER);
    const fill = cell('cafe1', END);
    log('A day added by the rolling fill follows the new week', fill && (wd(END) === 5 ? fill.kind === 'OFF' : (fill.kind === 'SHIFT' && fill.start === '14:00')), JSON.stringify(fill));

    // ================================================== 4. Manager department
    const mgrRow = () => db.prepare('SELECT role, department FROM users WHERE id=?').get('wkmgr');
    log('A new Manager starts in Management and is not on the schedule', mgrRow().department === 'Management'
      && !(await call('GET', `/api/roster?from=${T}&to=${T}`, null, OWNER)).data.staff.some(s => s.id === 'wkmgr'));
    log('No session → 401', (await call('PATCH', '/api/users/wkmgr/department', { department: 'Reception' })).status === 401);
    log('Manager cannot change departments (403)', (await call('PATCH', '/api/users/wkmgr/department', { department: 'Reception' }, MGR)).status === 403);
    log('Reception cannot change departments (403)', (await call('PATCH', '/api/users/wkmgr/department', { department: 'Reception' }, RECEP)).status === 403);
    log('Non-Manager roles keep their role\'s department (400)', (await call('PATCH', '/api/users/saudi/department', { department: 'Housekeeping' }, OWNER)).status === 400 && db.prepare("SELECT department FROM users WHERE id='saudi'").get().department === 'Reception');
    log('Unknown department refused (400)', (await call('PATCH', '/api/users/wkmgr/department', { department: 'Accounts' }, OWNER)).status === 400);
    const dp = await call('PATCH', '/api/users/wkmgr/department', { department: 'Reception' }, OWNER);
    log('Owner places the Manager in Reception', dp.status === 200 && mgrRow().department === 'Reception' && mgrRow().role === 'Manager');
    log('Audit row user.department', !!db.prepare(`SELECT 1 FROM audit_log WHERE action='user.department' AND entity_id='wkmgr' AND detail='Management → Reception'`).get());
    const rs = await call('GET', `/api/roster?from=${T}&to=${add(T, 1)}`, null, OWNER);
    log('The Manager now shows on the Reception schedule', rs.data.staff.some(s => s.id === 'wkmgr' && s.department === 'Reception'));
    const ms = (await call('GET', '/api/roster/status', null, MGR)).data;
    log('Manager permissions unchanged (still proposes for all departments)', ms.perms.propose === true && ms.perms.editDepts === null && ms.perms.ownerDirect === false);
    const wm = await call('POST', '/api/roster/weekly', { userId: 'wkmgr', days: [0, 1, 2, 3, 4, 5, 6].map(i => i === 5 ? { kind: 'OFF' } : { kind: 'SHIFT', start: '09:00', end: '18:00' }) }, OWNER);
    log('Owner sets the Manager\'s week (9AM–6PM, Fri OFF)', wm.status === 200 && cell('wkmgr', add(T, 1)) && (wd(add(T, 1)) === 5 ? cell('wkmgr', add(T, 1)).kind === 'OFF' : cell('wkmgr', add(T, 1)).start === '09:00'), JSON.stringify(wm.data).slice(0, 200));
    const back = await call('PATCH', '/api/users/wkmgr/department', { department: 'Management' }, OWNER);
    log('Moving the Manager back to Management is allowed', back.status === 200 && mgrRow().department === 'Management');
    await call('PATCH', '/api/users/wkmgr/department', { department: 'Reception' }, OWNER);

    // ================================================== 5. UI: Owner weekly editor
    {
      const { ctx, page } = await pageFor(OWNER);
      await page.click('[data-tab="shifts"]');
      await page.waitForSelector('button.filter-chip:has-text("More")', { timeout: 10000 });
      await page.click('button.filter-chip:has-text("More")');
      await page.waitForSelector('button.filter-chip:has-text("Weekly schedule")', { timeout: 5000 });
      log('UI: Owner sees "Weekly schedule" under More', true);
      await page.click('button.filter-chip:has-text("Weekly schedule")');
      await page.waitForSelector('#rsWuser option[value="cafe1"]', { state: 'attached', timeout: 10000 });
      await page.selectOption('#rsWuser', 'cafe1');
      await page.waitForSelector('#rsWs0', { timeout: 10000 });
      log('UI: the current week is filled in (Sunday 14:00, Friday OFF)', (await page.inputValue('#rsWs0')) === '14:00' && await page.isChecked('#rsWoff5'));
      await page.uncheck('#rsWoff5');
      await page.waitForSelector('#rsWs5', { timeout: 5000 });
      await page.fill('#rsWs5', '15:00'); await page.dispatchEvent('#rsWs5', 'change');
      await page.fill('#rsWe5', '23:00'); await page.dispatchEvent('#rsWe5', 'change');
      await page.check('#rsWoff3');
      await page.click('#rsWsave');
      await page.waitForSelector('#rsWresult', { timeout: 10000 });
      const p2 = pat('cafe1');
      log('UI: saving stores the new week (Fri 15:00–23:00, Wed OFF)', p2[5].start === '15:00' && p2[5].end === '23:00' && !p2[3].start, JSON.stringify(p2));
      let F = add(T, 1); while (wd(F) !== 5) F = add(F, 1);
      log('UI: future Fridays now 15:00–23:00', cell('cafe1', F).kind === 'SHIFT' && cell('cafe1', F).start === '15:00');
      log('UI: result line shows the number of days updated', /day\(s\) updated from tomorrow/.test(await page.textContent('#rsWresult')));
      await ctx.close();
    }
    {
      const { ctx, page } = await pageFor(MGR);
      await page.click('[data-tab="shifts"]');
      await page.waitForSelector('button.filter-chip:has-text("More")', { timeout: 10000 });
      await page.click('button.filter-chip:has-text("More")');
      await page.waitForTimeout(400);
      log('UI: the Manager does not see "Weekly schedule"', (await page.locator('button.filter-chip:has-text("Weekly schedule")').count()) === 0);
      await ctx.close();
    }

    // ================================================== 6. UI: Department button for Managers
    {
      const { ctx, page } = await pageFor(OWNER);
      await page.evaluate(() => App.switchTab('admin'));
      await page.evaluate(async () => { AdminState.section = 'users'; AdminState.view = 'list'; await App.loadAdminUsers(); renderAdminScreen(); });
      await page.waitForSelector('#adminEditDept-wkmgr', { timeout: 10000 });
      log('UI: a Manager card has a "Department" button and shows the department', (await page.textContent('#adminDept-wkmgr')).includes('Reception'));
      log('UI: non-Manager cards have no Department button', (await page.locator('#adminEditDept-saudi').count()) === 0);
      await page.click('#adminEditDept-wkmgr');
      await page.click('button.chip[data-dept="Housekeeping"]');
      await page.click('#adminDeptSave');
      await page.waitForFunction(() => !document.getElementById('adminDeptSave'), null, { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(400);
      log('UI: saving moves the Manager to Housekeeping', mgrRow().department === 'Housekeeping' && (await page.textContent('#adminDept-wkmgr')).includes('Housekeeping'));
      await ctx.close();
    }
    log('No JavaScript errors', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    await browser.close();
    const failed = summarize();
    process.exit(failed ? 1 : 0);
  }
})();
