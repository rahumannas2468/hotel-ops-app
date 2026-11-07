// Leave / absence types on the schedule (2026-11). Tapping a day now offers
// 16 leave / absence types with icons (Annual Vacation, Sick, Medical, Hajj,
// Maternity, Absent …) next to the shift buttons, for one day or a From–To
// range. They go through the normal schedule change: the Owner's change applies
// at once, the Manager's waits for the Owner. The type is stored on the day
// (roster_assignments.leave_category), in the change items and in history.
// Leave from a leave request stays locked. Colleagues only see "Away".
// Leave balances are never touched. run-all.js sets ROSTER_V2_ALLOWED=1.
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');
const { BASE_URL, launchOpts, makeLog } = require('./helpers/login');

const DAY = 86400000;
const add = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);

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
  const cell = (u, d) => db.prepare('SELECT * FROM roster_assignments WHERE user_id=? AND work_date=?').get(u, d);
  const ledgerCount = () => db.prepare(`SELECT COUNT(*) n FROM sqlite_master WHERE name='leave_ledger'`).get().n ? db.prepare('SELECT COUNT(*) n FROM leave_ledger').get().n : 0;
  const direct = async (items, token, reason = 'leave test') => {
    const c = await call('POST', '/api/roster/changes', { reason, items }, token);
    if (c.status !== 201) return c;
    return call('POST', `/api/roster/changes/${c.data.change.id}/submit`, {}, token);
  };
  const jsErrors = [];

  try {
    const OWNER = sessionOf('nasser');
    const sw = await call('POST', '/api/roster/admin/switch', { on: true }, OWNER);
    log('Setup: Owner switches Schedule & Leave on', sw.status === 200 && sw.data.enabled === true);
    const mk = await call('POST', '/api/users', { name: 'Leave Manager', username: 'lvmgr', role: 'Manager' }, OWNER);
    const MGR = sessionOf('lvmgr'), TURKEY = sessionOf('turkey'), SAUDI = sessionOf('saudi');
    const st = (await call('GET', '/api/roster/status', null, OWNER)).data;
    const T = st.today;
    log('Status lists 16 leave / absence types with icons', mk.status === 201 && Array.isArray(st.leaveTypes) && st.leaveTypes.length === 16
      && ['ANNUAL', 'SICK', 'MEDICAL', 'HAJJ', 'MATERNITY', 'ABSENT', 'HOLIDAY'].every(c => st.leaveTypes.some(t => t.code === c && t.icon && t.name)), JSON.stringify(st.leaveTypes).slice(0, 200));
    const ledger0 = ledgerCount();

    // ================================================== 1. Owner marks a 3-day Annual Vacation
    const A = add(T, 5);
    const r1 = await direct([0, 1, 2].map(i => ({ userId: 'saudi', date: add(A, i), kind: 'LEAVE', category: 'ANNUAL' })), OWNER, 'Annual vacation');
    log('Owner marks 3 days Annual Vacation (applied at once)', r1.status === 200 && r1.data.change.status === 'APPROVED', JSON.stringify(r1.data).slice(0, 300));
    log('Days are LEAVE with type "Annual Vacation"', [0, 1, 2].every(i => { const c = cell('saudi', add(A, i)); return c.kind === 'LEAVE' && c.leave_category === 'Annual Vacation' && !c.start && !c.leave_app_id; }));
    log('Change items and history keep the type', !!db.prepare(`SELECT 1 FROM roster_change_items WHERE change_id=? AND new_category='Annual Vacation'`).get(r1.data.change.id)
      && db.prepare(`SELECT COUNT(*) n FROM roster_history WHERE change_id=? AND new_kind='LEAVE' AND new_category='Annual Vacation'`).get(r1.data.change.id).n === 3);
    log('The change record shows the type', r1.data.change.items.every(i => i.new.kind === 'LEAVE' && i.new.category === 'Annual Vacation'));
    const note = db.prepare(`SELECT message FROM notifications WHERE user_id='saudi' AND type='roster_updated' ORDER BY id DESC`).get();
    log('The employee is told the leave type', note && /Annual Vacation/.test(note.message), note && note.message.slice(0, 160));
    log('Leave balances are not touched', ledgerCount() === ledger0);

    // ================================================== 2. API shows the type to managers, "Away" to colleagues
    const ro = await call('GET', `/api/roster?from=${A}&to=${A}`, null, OWNER);
    log('Owner sees the type and that it is not locked', ro.data.cells.saudi[A].kind === 'LEAVE' && ro.data.cells.saudi[A].label === 'Annual Vacation' && ro.data.cells.saudi[A].locked === false);
    const rt = await call('GET', `/api/roster?from=${A}&to=${A}`, null, TURKEY);
    log('A colleague only sees "Away"', rt.status === 200 && rt.data.cells.saudi[A].label === 'Away');
    const rs = await call('GET', `/api/roster/me?from=${A}&to=${A}`, null, SAUDI);
    log('The employee sees their own leave type', rs.status === 200 && JSON.stringify(rs.data).includes('Annual Vacation'));

    // ================================================== 3. validation
    const v1 = await call('POST', '/api/roster/validate', { items: [{ userId: 'saudi', date: add(T, 9), kind: 'LEAVE', category: 'HOLIDAYZ' }] }, OWNER);
    log('Unknown leave type refused', v1.status === 200 && v1.data.errors.some(e => /valid leave type/.test(e.message)));
    const v2 = await call('POST', '/api/roster/validate', { items: [{ userId: 'saudi', date: A, kind: 'LEAVE', category: 'ANNUAL' }] }, OWNER);
    log('Same leave again = "No change"', v2.data.errors.some(e => /No change/.test(e.message)));
    const v3 = await call('POST', '/api/roster/validate', { items: [{ userId: 'saudi', date: A, kind: 'LEAVE', category: 'SICK' }] }, OWNER);
    log('Changing the type of schedule leave is allowed', v3.data.errors.length === 0, JSON.stringify(v3.data.errors));
    const v4 = await call('POST', '/api/roster/validate', { items: [{ userId: 'saudi', date: add(T, -1), kind: 'LEAVE', category: 'SICK' }] }, OWNER);
    log('Past dates stay locked', v4.data.errors.some(e => /Past dates/.test(e.message)));

    // ================================================== 4. back to a shift; leave from a leave request stays locked
    const r2 = await direct([{ userId: 'saudi', date: add(A, 2), kind: 'SHIFT', start: '15:00', end: '23:00' }], OWNER, 'Back early');
    const c2 = cell('saudi', add(A, 2));
    log('A schedule-leave day can be turned back into a shift', r2.status === 200 && c2.kind === 'SHIFT' && c2.start === '15:00' && c2.leave_category === null);
    const H = add(T, 12);
    db.prepare(`UPDATE roster_assignments SET kind='LEAVE', start=NULL, end=NULL, leave_app_id=999, leave_category='Annual Vacation' WHERE user_id='saudi' AND work_date=?`).run(H);
    const v5 = await call('POST', '/api/roster/validate', { items: [{ userId: 'saudi', date: H, kind: 'SHIFT', start: '15:00', end: '23:00' }] }, OWNER);
    log('Leave from a leave request cannot be changed on the schedule', v5.data.errors.some(e => /from a leave request/.test(e.message)));
    log('…and is reported as locked', (await call('GET', `/api/roster?from=${H}&to=${H}`, null, OWNER)).data.cells.saudi[H].locked === true);

    // ================================================== 5. Manager proposes Sick Leave → Owner approves
    const S = add(T, 15);
    const pc = await call('POST', '/api/roster/changes', { reason: 'Sick', items: [{ userId: 'turkey', date: S, kind: 'LEAVE', category: 'SICK' }] }, MGR);
    const ps = await call('POST', `/api/roster/changes/${pc.data.change.id}/submit`, {}, MGR);
    log('Manager proposal with Sick Leave waits for the Owner', ps.status === 200 && ps.data.change.status === 'PENDING_OWNER' && cell('turkey', S).kind !== 'LEAVE');
    const pend = await call('GET', `/api/roster?from=${S}&to=${S}`, null, OWNER);
    log('Pending marker carries the type', pend.data.pending.turkey[S].kind === 'LEAVE' && pend.data.pending.turkey[S].category === 'Sick Leave');
    const ap = await call('POST', `/api/roster/changes/${pc.data.change.id}/approve`, { revision: ps.data.change.revision }, OWNER);
    log('Owner approves: the day becomes Sick Leave', ap.status === 200 && cell('turkey', S).kind === 'LEAVE' && cell('turkey', S).leave_category === 'Sick Leave', JSON.stringify(ap.data).slice(0, 200));

    // ================================================== 6. weekly schedule keeps schedule leave
    const wk = await call('POST', '/api/roster/weekly', { userId: 'saudi', days: [0, 1, 2, 3, 4, 5, 6].map(() => ({ kind: 'SHIFT', start: '15:00', end: '23:00' })) }, OWNER);
    log('Saving a weekly schedule does not overwrite leave days', wk.status === 200 && cell('saudi', A).kind === 'LEAVE' && cell('saudi', add(A, 1)).leave_category === 'Annual Vacation');
    log('Coverage overview still loads', (await call('GET', `/api/roster/coverage?from=${T}&to=${add(T, 20)}`, null, OWNER)).status === 200);

    // ================================================== 7. UI: Owner marks Medical Leave for 3 days from the month view
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const page = await ctx.newPage();
      page.on('pageerror', e => jsErrors.push(e.message));
      page.on('dialog', d => d.accept());
      await page.addInitScript(t => localStorage.setItem('hotelops_token', t), OWNER);
      await page.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
      await page.waitForSelector('#appShell:visible', { timeout: 10000 });
      await page.click('[data-tab="shifts"]');
      await page.waitForSelector('button.filter-chip:has-text("Month")', { timeout: 10000 });
      await page.click('button.filter-chip:has-text("Month")');
      await page.waitForSelector('table.rs-month', { timeout: 10000 });
      // A day in the visible month (today..end of month); fall back to today.
      const monthEnd = await page.evaluate(() => { const d = new Date(RosterState.monthStart + 'T00:00:00Z'); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10); });
      let U = add(T, 1); if (U > monthEnd) U = T;
      while (cell('amnah', U) && cell('amnah', U).kind === 'LEAVE') U = add(U, 1);
      const lastDay = add(U, 2) <= monthEnd ? add(U, 2) : U;
      const want = []; for (let d = U; d <= lastDay; d = add(d, 1)) want.push(d);
      await page.click(`table.rs-month td.rs-tap[onclick*="'amnah','${U}'"]`);
      await page.waitForSelector('.rs-sheet .rs-lopt', { timeout: 5000 });
      const btns = await page.$$eval('.rs-sheet .rs-lopt', els => els.map(e => e.textContent));
      log('UI: the day sheet shows 16 leave / absence buttons with icons', btns.length === 16 && btns.some(t => /✈️/.test(t) && /Annual Vacation/.test(t)) && btns.some(t => /Absent/.test(t)), btns.join(' | ').slice(0, 300));
      log('UI: shift buttons and OFF are still there', (await page.locator('.rs-sheet .rs-opt').count()) >= 2 && (await page.locator('.rs-sheet .rs-opt:has-text("OFF")').count()) === 1);
      await page.click('.rs-sheet .rs-lopt[data-leave="MEDICAL"]');
      await page.waitForSelector('#rsLto', { timeout: 5000 });
      await page.fill('#rsLto', lastDay);
      await page.dispatchEvent('#rsLto', 'change');
      await page.click('#rsLset');
      await page.waitForSelector('.rs-editbar', { timeout: 5000 });
      log('UI: one tap marks every day of the range', (await page.evaluate(() => Object.values(RosterState.edits).filter(e => e.kind === 'LEAVE' && e.category === 'Medical Leave').length)) === want.length);
      await page.click('.rs-editbar button:has-text("Review")');
      await page.waitForFunction(() => RosterState.reviewChecks, null, { timeout: 10000 });
      await page.waitForTimeout(300);
      const revTxt = await page.textContent('.rs-sheet');
      log('UI: the review lists the leave with its icon', /⚕️ Medical Leave/.test(revTxt), revTxt.slice(0, 200));
      await page.click('#rsSend');
      await page.waitForFunction(() => !RosterState.review && !RosterState.sending, null, { timeout: 10000 });
      await page.waitForFunction(() => RosterState.data && RosterState.dataKey, null, { timeout: 10000 });
      await page.waitForTimeout(800);
      log('UI: saved — the days are Medical Leave in the database', want.every(d => cell('amnah', d).kind === 'LEAVE' && cell('amnah', d).leave_category === 'Medical Leave'));
      const mc = await page.$eval(`table.rs-month td.rs-tap[onclick*="'amnah','${U}'"] .rs-mc`, e => ({ code: e.dataset.code, leave: e.dataset.leave, text: e.textContent }));
      log('UI: the month cell shows the icon and short name', mc.code === 'LEAVE' && mc.leave === 'MEDICAL' && /⚕️/.test(mc.text) && /Medical/.test(mc.text), JSON.stringify(mc));
      await page.click(`table.rs-month th.rs-dh[data-day="${U}"]`);
      await page.waitForSelector('#rsDayPanel', { timeout: 5000 });
      log('UI: "Who works" panel groups people by leave type', /Medical Leave/.test(await page.textContent('#rsDayPanel')));
      await page.evaluate(() => App.rDayPanel(null));
      // A leave-request day is locked in the sheet.
      if (H <= monthEnd) {
        await page.click(`table.rs-month td.rs-tap[onclick*="'saudi','${H}'"]`);
        await page.waitForSelector('.rs-sheet', { timeout: 5000 });
        log('UI: leave from a leave request is locked', /from a leave request/.test(await page.textContent('.rs-sheet')) && (await page.locator('.rs-sheet .rs-lopt').count()) === 0);
      } else log('UI: leave from a leave request is locked (checked via API above)', true);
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
