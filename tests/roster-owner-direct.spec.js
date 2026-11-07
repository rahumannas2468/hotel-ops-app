// 3-Month Roster — Owner direct change (2026-11). The hotel owner asked that
// HIS OWN schedule changes apply immediately: an Owner / Admin holding
// roster.final_approve edits with the same screens as the Manager, and saving
// applies the change at once through the same checks and the same activation
// path as an Owner approval (APPROVED + 'owner' approval row noted "Owner
// direct change", audit roster_change.owner_direct, employees notified).
// Manager proposals still wait for the Owner. A non-Manager proposer
// (roster.propose grant, e.g. a "Housekeeping Supervisor") may only propose
// for their own department. run-all.js starts this spec's server with
// ROSTER_V2_ALLOWED=1 (like roster.spec.js).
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
  // Test-only staff sessions written straight into the TEST database.
  const sessionOf = (userId) => {
    const t = 'test-' + crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(t, userId, Date.now() + 3600000);
    db.prepare('UPDATE users SET must_change_password=0 WHERE id=?').run(userId);
    return t;
  };
  const idOf = (username) => db.prepare('SELECT id FROM users WHERE username=?').get(username).id;
  const cell = (u, d) => db.prepare('SELECT kind, start, end FROM roster_assignments WHERE user_id=? AND work_date=?').get(u, d);
  const changeDb = (id) => db.prepare('SELECT * FROM roster_changes WHERE id=?').get(id);
  const deptOf = (u) => db.prepare('SELECT department FROM users WHERE id=?').get(u).department;
  const working = (dept, d) => db.prepare(`SELECT a.user_id FROM roster_assignments a JOIN users u ON u.id=a.user_id WHERE u.department=? AND u.status='ACTIVE' AND a.work_date=? AND a.kind='SHIFT' ORDER BY a.user_id`).all(dept, d).map(r => r.user_id);
  const jsErrors = [];
  const pageFor = async (token) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => jsErrors.push(e.message));
    page.on('dialog', d => d.accept());
    await page.addInitScript(t => localStorage.setItem('hotelops_token', t), token);
    await page.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#appShell:visible', { timeout: 10000 });
    return { ctx, page };
  };
  const openMonth = async (page) => {
    await page.click('[data-tab="shifts"]');
    await page.waitForSelector('button.filter-chip:has-text("Month")', { timeout: 10000 });
    await page.click('button.filter-chip:has-text("Month")');
    await page.waitForSelector('table.rs-month', { timeout: 10000 });
    await page.waitForTimeout(400);
  };
  // Month view shows today .. end of this month; move to the month of `d` when needed.
  const showMonthOf = async (page, d) => {
    const want = d.slice(0, 7) + '-01';
    for (let i = 0; i < 4; i++) {
      const ms = await page.evaluate(() => RosterState.monthStart);
      if (ms === want) break;
      await page.evaluate(() => App.rMonth(1));
      await page.waitForFunction(w => RosterState.monthStart === w && RosterState.data && !RosterState.busy, want, { timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(500);
    }
    await page.waitForSelector('table.rs-month');
  };
  // Owner taps a cell, picks OFF, opens the review sheet and waits for the checks.
  const tapOffAndReview = async (page, userId, d) => {
    await page.click(`table.rs-month td.rs-tap[onclick*="'${userId}','${d}'"]`);
    await page.waitForSelector('.rs-sheet', { timeout: 5000 });
    await page.click('.rs-sheet .rs-opt:has-text("OFF")');
    await page.waitForSelector('.rs-editbar', { timeout: 5000 });
    await page.click('.rs-editbar button:has-text("Review")');
    await page.waitForFunction(() => RosterState.reviewChecks, null, { timeout: 10000 });
    await page.waitForTimeout(300);
  };

  try {
    const OWNER = sessionOf('nasser');
    const sw = await call('POST', '/api/roster/admin/switch', { on: true }, OWNER);
    log('Setup: Owner switches Schedule & Leave on (gets roster.final_approve)', sw.status === 200 && sw.data.enabled === true, JSON.stringify(sw.data).slice(0, 200));
    const st = (await call('GET', '/api/roster/status', null, OWNER)).data;
    const T = st.today;
    log('Owner status: may edit directly (edit + ownerDirect), still not a "proposer", all departments', st.perms.edit === true && st.perms.ownerDirect === true && st.perms.propose === false && st.perms.editDepts === null, JSON.stringify(st.perms));

    // Users: a Manager, a second Owner / Admin without final approval, a Housekeeping Supervisor.
    const mk = await call('POST', '/api/users', { name: 'Direct Manager', username: 'dmgr', role: 'Manager' }, OWNER);
    const MGR = sessionOf(idOf('dmgr'));
    const ad = await call('POST', '/api/users', { name: 'Second Admin', username: 'admin2', role: 'Owner / Admin' }, OWNER);
    const ADMIN2 = sessionOf(idOf('admin2'));
    const role = await call('POST', '/api/admin/roles', { name: 'Housekeeping Supervisor', department: 'Housekeeping', copyFrom: 'Housekeeping' }, OWNER);
    const su = await call('POST', '/api/users', { name: 'Abdul Halim', username: 'hksup', role: 'Housekeeping Supervisor' }, OWNER);
    const SUPID = idOf('hksup');
    const gr = await call('PUT', '/api/roster/admin/permissions', { userId: SUPID, perm: 'roster.propose', grant: true }, OWNER);
    const SUP = sessionOf(SUPID);
    log('Setup: Manager, second Owner / Admin, "Housekeeping Supervisor" role + user with roster.propose', mk.status === 201 && ad.status === 201 && role.status === 201 && su.status === 201 && gr.status === 200,
      [mk.status, ad.status, role.status, su.status, gr.status].join(','));
    await call('GET', `/api/roster?from=${T}&to=${T}`, null, OWNER); // rolling fill for the new users

    // Pick dates: D where SaUdi works and has no change yet; later dates for the other cases.
    let D = add(T, 3); while (!(cell('saudi', D) && cell('saudi', D).kind === 'SHIFT')) D = add(D, 1);

    // ================================================== 1. Owner direct change applies immediately
    const notesBefore = db.prepare(`SELECT COUNT(*) n FROM notifications WHERE user_id='saudi' AND type='roster_updated'`).get().n;
    const c1 = await call('POST', '/api/roster/changes', { reason: 'Owner gives SaUdi the evening off', items: [{ userId: 'saudi', date: D, kind: 'OFF' }] }, OWNER);
    log('Owner creates a direct change (draft until saved)', c1.status === 201 && c1.data.change.status === 'DRAFT' && cell('saudi', D).kind === 'SHIFT', JSON.stringify(c1.data).slice(0, 200));
    const s1 = await call('POST', `/api/roster/changes/${c1.data.change.id}/submit`, {}, OWNER);
    const id1 = c1.data.change.id;
    log('Owner submit applies at once: change APPROVED', s1.status === 200 && s1.data.change.status === 'APPROVED' && changeDb(id1).status === 'APPROVED', JSON.stringify(s1.data).slice(0, 300));
    log('Live roster changed immediately (SaUdi OFF on ' + D + ')', cell('saudi', D).kind === 'OFF');
    const ap1 = db.prepare('SELECT * FROM roster_approvals WHERE change_id=?').all(id1);
    log('One owner approval row by the Owner, noted "Owner direct change"', ap1.length === 1 && ap1[0].stage === 'owner' && ap1[0].decision === 'APPROVED' && ap1[0].actor_id === 'nasser' && ap1[0].note === 'Owner direct change', JSON.stringify(ap1));
    log('Change record shows the Owner as proposer and the direct-change approval', s1.data.change.proposer.id === 'nasser' && s1.data.change.approvals.some(a => a.note === 'Owner direct change'));
    log('Audit row roster_change.owner_direct', !!db.prepare(`SELECT 1 FROM audit_log WHERE action='roster_change.owner_direct' AND entity_id=? AND actor_id='nasser'`).get(String(id1)));
    log('Not audited as a normal approval', !db.prepare(`SELECT 1 FROM audit_log WHERE action='roster_change.approve_owner' AND entity_id=?`).get(String(id1)));
    log('History row written for the applied day', !!db.prepare(`SELECT 1 FROM roster_history WHERE change_id=? AND user_id='saudi' AND work_date=? AND new_kind='OFF' AND applied_by='nasser'`).get(id1, D));
    const nS = db.prepare(`SELECT message FROM notifications WHERE user_id='saudi' AND type='roster_updated' ORDER BY id DESC`).all();
    log('The employee is notified like an approved change', nS.length === notesBefore + 1 && /Your schedule changed \(approved\)/.test(nS[0].message) && nS[0].message.includes(D), JSON.stringify(nS[0]));
    log('Nobody is asked to approve it (no "needs your approval" notification)', !db.prepare(`SELECT 1 FROM notifications WHERE type='roster_change' AND message LIKE ?`).get('%' + changeDb(id1).ref + '%needs your approval%'));
    const lst1 = await call('GET', '/api/roster/changes', null, OWNER);
    log('No Owner approval pending (nothing PENDING, no "your turn")', lst1.data.changes.every(c => !['PENDING_OWNER', 'PENDING_ACCOUNTS'].includes(c.status)) && !lst1.data.changes.some(c => c.myTurn));
    const r1 = await call('GET', `/api/roster?from=${D}&to=${D}`, null, OWNER);
    log('Roster API shows the new value with no pending marker', r1.data.cells.saudi[D].kind === 'OFF' && !(r1.data.pending.saudi && r1.data.pending.saudi[D]));
    const again = await call('POST', `/api/roster/changes/${id1}/submit`, {}, OWNER);
    log('An applied change cannot be submitted again (409)', again.status === 409);

    // ================================================== 2. same validation: the 9-hour rule refuses
    let H = add(T, 4); while (!(cell('abdulhalim', H) && cell('abdulhalim', H).kind === 'SHIFT')) H = add(H, 1);
    const before9 = cell('abdulhalim', H);
    const c2 = await call('POST', '/api/roster/changes', { reason: 'Long day', items: [{ userId: 'abdulhalim', date: H, kind: 'SHIFT', start: '07:00', end: '17:00' }] }, OWNER);
    const s2 = c2.status === 201 ? await call('POST', `/api/roster/changes/${c2.data.change.id}/submit`, {}, OWNER) : c2;
    log('Owner direct change over 9 hours (Housekeeping) is refused (400)', s2.status === 400 && /9 hours/.test(s2.data.error), JSON.stringify(s2.data).slice(0, 200));
    log('Refused: live roster unchanged and the change is not approved', JSON.stringify(cell('abdulhalim', H)) === JSON.stringify(before9) && (c2.status !== 201 || changeDb(c2.data.change.id).status === 'DRAFT'));
    if (c2.status === 201) await call('POST', `/api/roster/changes/${c2.data.change.id}/withdraw`, {}, OWNER);
    const pastD = await call('POST', '/api/roster/changes', { reason: 'past', items: [{ userId: 'saudi', date: add(T, -1), kind: 'OFF' }] }, OWNER);
    log('Owner direct change on a past date is refused (400)', pastD.status === 400 && /Past dates/.test(pastD.data.error));

    // ================================================== 3. below an APPROVED minimum needs a reason
    let X = add(T, 5); while (working('Reception', X).length < 1) X = add(X, 1);
    const nX = working('Reception', X).length;
    const pr = await call('POST', '/api/roster/staffing', { rules: [{ dept: 'Reception', band: 'ANY', min: nX }] }, MGR);
    const rule = pr.data && pr.data.rules.find(r => r.dept === 'Reception' && r.status === 'PROPOSED');
    const ra = await call('POST', `/api/roster/staffing/${rule.id}/approve`, {}, OWNER);
    log('Setup: Reception minimum ' + nX + ' approved by the Owner', pr.status === 201 && ra.status === 200);
    const who = working('Reception', X)[0];
    const c3 = await call('POST', '/api/roster/changes', { reason: 'Short day', items: [{ userId: who, date: X, kind: 'OFF' }] }, OWNER);
    const id3 = c3.data.change.id;
    const s3a = await call('POST', `/api/roster/changes/${id3}/submit`, {}, OWNER);
    log('Below minimum without a reason: 409 asking for an override reason', s3a.status === 409 && s3a.data.overrideRequired === true && /reason/.test(s3a.data.error), JSON.stringify(s3a.data).slice(0, 200));
    const s3b = await call('POST', `/api/roster/changes/${id3}/submit`, { override: true, overrideReason: '   ' }, OWNER);
    log('A blank override reason is not enough (409)', s3b.status === 409 && s3b.data.overrideRequired === true);
    log('Still not applied', cell(who, X).kind === 'SHIFT' && changeDb(id3).status === 'DRAFT');
    const s3c = await call('POST', `/api/roster/changes/${id3}/submit`, { override: true, overrideReason: 'Agency cover booked' }, OWNER);
    log('With a reason: applied at once (APPROVED, roster OFF)', s3c.status === 200 && s3c.data.change.status === 'APPROVED' && cell(who, X).kind === 'OFF', JSON.stringify(s3c.data).slice(0, 200));
    log('The staffing override is recorded with the reason (override row + audit)', !!db.prepare(`SELECT 1 FROM roster_overrides WHERE change_id=? AND reason='Agency cover booked' AND actor_id='nasser'`).get(id3)
      && !!db.prepare(`SELECT 1 FROM audit_log WHERE action='roster_change.staffing_override' AND entity_id=?`).get(String(id3)));
    db.prepare(`UPDATE roster_staffing_rules SET status='RETIRED'`).run();

    // ================================================== 4. who still cannot propose
    const a2 = await call('POST', '/api/roster/changes', { reason: 'x', items: [{ userId: 'saudi', date: add(D, 7), kind: 'OFF' }] }, ADMIN2);
    const a2s = (await call('GET', '/api/roster/status', null, ADMIN2)).data;
    log('Owner / Admin WITHOUT roster.final_approve still cannot propose (403, no edit rights)', a2.status === 403 && a2s.perms.edit === false && a2s.perms.ownerDirect === false, JSON.stringify(a2s.perms));
    const acc = await call('POST', '/api/roster/changes', { reason: 'x', items: [{ userId: 'saudi', date: add(D, 7), kind: 'OFF' }] }, sessionOf('ahmad'));
    log('Accounts still cannot propose (403)', acc.status === 403);
    const emp = await call('POST', '/api/roster/changes', { reason: 'x', items: [{ userId: 'saudi', date: add(D, 7), kind: 'OFF' }] }, sessionOf('saudi'));
    log('An employee still cannot propose (403)', emp.status === 403);

    // ================================================== 5. Manager proposals still wait for the Owner
    let M = add(T, 6); while (!(cell('turkey', M) && cell('turkey', M).kind === 'SHIFT' && cell('ridoy', M) && cell('ridoy', M).kind === 'SHIFT')) M = add(M, 1);
    const c5 = await call('POST', '/api/roster/changes', { reason: 'Manager plan', items: [{ userId: 'turkey', date: M, kind: 'OFF' }, { userId: 'ridoy', date: M, kind: 'OFF' }] }, MGR);
    const s5 = await call('POST', `/api/roster/changes/${c5.data.change.id}/submit`, {}, MGR);
    log('Manager (all departments) submit → PENDING_OWNER', c5.status === 201 && s5.status === 200 && s5.data.change.status === 'PENDING_OWNER', JSON.stringify(s5.data).slice(0, 200));
    log('Manager change does not touch the live roster before approval', cell('turkey', M).kind === 'SHIFT' && cell('ridoy', M).kind === 'SHIFT');
    const pend5 = await call('GET', `/api/roster?from=${M}&to=${M}`, null, OWNER);
    log('Owner sees it pending on the roster', !!(pend5.data.pending.turkey && pend5.data.pending.turkey[M]));
    const o5 = await call('POST', `/api/roster/changes/${c5.data.change.id}/approve`, { revision: 1 }, OWNER);
    log('After the Owner approves, it is live (audited as approve_owner, Manager notified)', o5.status === 200 && cell('turkey', M).kind === 'OFF' && cell('ridoy', M).kind === 'OFF'
      && !!db.prepare(`SELECT 1 FROM audit_log WHERE action='roster_change.approve_owner' AND entity_id=?`).get(String(c5.data.change.id))
      && !!db.prepare(`SELECT 1 FROM notifications WHERE user_id=? AND type='roster_change' AND message LIKE '%approved and now active%'`).get(idOf('dmgr')));
    const ms = (await call('GET', '/api/roster/status', null, MGR)).data;
    log('Manager status: edit all departments, not owner-direct', ms.perms.edit === true && ms.perms.propose === true && ms.perms.ownerDirect === false && ms.perms.editDepts === null);

    // ================================================== 6. Housekeeping Supervisor: own department only
    const ss = (await call('GET', '/api/roster/status', null, SUP)).data;
    log('Supervisor status: may propose, Housekeeping only', ss.perms.propose === true && ss.perms.edit === true && ss.perms.ownerDirect === false && JSON.stringify(ss.perms.editDepts) === '["Housekeeping"]', JSON.stringify(ss.perms));
    let S = add(T, 8); while (!(cell('rane', S) && cell('rane', S).kind === 'SHIFT' && cell('saudi', S) && cell('saudi', S).kind === 'SHIFT')) S = add(S, 1);
    const c6 = await call('POST', '/api/roster/changes', { reason: 'HK swap', items: [{ userId: 'rane', date: S, kind: 'OFF' }] }, SUP);
    const s6 = c6.status === 201 ? await call('POST', `/api/roster/changes/${c6.data.change.id}/submit`, {}, SUP) : c6;
    log('Supervisor proposes for Housekeeping staff → PENDING_OWNER', c6.status === 201 && s6.status === 200 && s6.data.change.status === 'PENDING_OWNER', JSON.stringify(s6.data).slice(0, 200));
    log('Supervisor proposal does not change the live roster', cell('rane', S).kind === 'SHIFT');
    const c6r = await call('POST', '/api/roster/changes', { reason: 'Reception', items: [{ userId: 'saudi', date: S, kind: 'OFF' }] }, SUP);
    log('Supervisor gets 400 for a Reception employee, with a clear message', c6r.status === 400 && /Housekeeping/.test(c6r.data.error) && /Reception/.test(c6r.data.error), JSON.stringify(c6r.data));
    const c6m = await call('POST', '/api/roster/changes', { reason: 'mixed', items: [{ userId: 'juwel', date: S, kind: 'OFF' }, { userId: 'saudi', date: S, kind: 'OFF' }] }, SUP);
    log('A mixed proposal (Housekeeping + Reception) is refused too (400)', c6m.status === 400);
    const v6 = await call('POST', '/api/roster/validate', { items: [{ userId: 'saudi', date: S, kind: 'OFF' }] }, SUP);
    log('Supervisor validate for a Reception employee is refused (400)', v6.status === 400);
    const c6d = await call('POST', '/api/roster/changes', { reason: 'draft', items: [{ userId: 'juwel', date: add(S, 1), kind: cell('juwel', add(S, 1)).kind === 'SHIFT' ? 'OFF' : 'SHIFT', start: '07:00', end: '16:00' }] }, SUP);
    const e6 = await call('PUT', `/api/roster/changes/${c6d.data.change.id}`, { items: [{ userId: 'saudi', date: S, kind: 'OFF' }] }, SUP);
    log('Editing a draft to add a Reception employee is refused (400)', c6d.status === 201 && e6.status === 400);
    await call('POST', `/api/roster/changes/${c6d.data.change.id}/withdraw`, {}, SUP);
    const v6r = await call('GET', `/api/roster?from=${S}&to=${S}`, null, SUP);
    log('Supervisor keeps today\'s viewing (all departments + pending markers)', v6r.status === 200 && v6r.data.staff.some(s => s.department === 'Reception') && v6r.data.pending !== undefined);
    const o6 = await call('POST', `/api/roster/changes/${c6.data.change.id}/approve`, { revision: 1 }, OWNER);
    log('Owner approves the supervisor proposal → live', o6.status === 200 && cell('rane', S).kind === 'OFF');

    // ================================================== 7. UI: Owner edits in Month view, applied immediately
    const ow = await pageFor(OWNER);
    await openMonth(ow.page);
    let U = add(T, 1); while (!(cell('amnah', U) && cell('amnah', U).kind === 'SHIFT')) U = add(U, 1);
    await showMonthOf(ow.page, U);
    const taps = await ow.page.$$eval('table.rs-month td.rs-tap', els => els.length);
    const hint = await ow.page.textContent('#rsEditHint').catch(() => '');
    log('UI: Owner sees edit controls in the Month view (tap cells + hint that changes apply immediately)', taps > 0 && /apply immediately/.test(hint), 'taps=' + taps + ' hint=' + hint);
    await tapOffAndReview(ow.page, 'amnah', U);
    const sendTxt = await ow.page.textContent('#rsSend');
    log('UI: the review sheet offers "Apply now" (no approval step)', /Apply now/.test(sendTxt) && !/Send to Owner/.test(sendTxt), sendTxt);
    await ow.page.click('#rsSend');
    await ow.page.waitForFunction(() => !RosterState.review && !RosterState.sending, null, { timeout: 10000 });
    await ow.page.waitForFunction(() => RosterState.data && RosterState.dataKey, null, { timeout: 10000 });
    await ow.page.waitForTimeout(800);
    const uiCh = db.prepare(`SELECT c.* FROM roster_changes c JOIN roster_change_items i ON i.change_id=c.id WHERE i.user_id='amnah' AND i.work_date=? ORDER BY c.id DESC`).get(U);
    log('UI: the Owner change is live at once (DB OFF, change APPROVED by Owner direct change)', cell('amnah', U).kind === 'OFF' && uiCh && uiCh.status === 'APPROVED' && uiCh.proposer_id === 'nasser'
      && !!db.prepare(`SELECT 1 FROM roster_approvals WHERE change_id=? AND note='Owner direct change'`).get(uiCh && uiCh.id));
    const uiCell = await ow.page.evaluate(([u, d]) => { const td = document.querySelector(`table.rs-month td[onclick*="'${u}','${d}'"]`); const ch = td && td.querySelector('.rs-mc'); return ch ? { code: ch.dataset.code, pend: ch.classList.contains('rs-pend') } : null; }, ['amnah', U]);
    log('UI: the grid shows the new value immediately with no pending marker', uiCell && uiCell.code === 'OFF' && uiCell.pend === false, JSON.stringify(uiCell));
    log('UI: no unsent changes left (edit bar cleared)', !(await ow.page.isVisible('.rs-editbar')));

    // Below minimum in the UI: the override-reason box is asked for, then it applies.
    let Z = add(U, 1); while (working('Reception', Z).length < 1 || [D, X, M, S].includes(Z)) Z = add(Z, 1);
    await showMonthOf(ow.page, Z);
    const nZ = working('Reception', Z).length, whoZ = working('Reception', Z)[0];
    const prZ = await call('POST', '/api/roster/staffing', { rules: [{ dept: 'Reception', band: 'ANY', min: nZ }] }, MGR);
    await call('POST', `/api/roster/staffing/${prZ.data.rules.find(r => r.dept === 'Reception' && r.status === 'PROPOSED').id}/approve`, {}, OWNER);
    await tapOffAndReview(ow.page, whoZ, Z);
    log('UI: below an approved minimum the Owner is asked for an override reason', await ow.page.isVisible('#rsOverride') && /staffing override/.test(await ow.page.textContent('#rsSend')));
    await ow.page.click('#rsSend'); await ow.page.waitForTimeout(800);
    log('UI: without a reason nothing is applied', cell(whoZ, Z).kind === 'SHIFT' && await ow.page.isVisible('#rsOverride'));
    await ow.page.fill('#rsOverride', 'Hotel half empty that day');
    await ow.page.click('#rsSend');
    await ow.page.waitForFunction(() => !RosterState.review && !RosterState.sending, null, { timeout: 10000 }).catch(() => {});
    await ow.page.waitForTimeout(800);
    log('UI: with the reason it applies immediately and the override is recorded', cell(whoZ, Z).kind === 'OFF' && !!db.prepare(`SELECT 1 FROM roster_overrides WHERE reason='Hotel half empty that day'`).get());
    db.prepare(`UPDATE roster_staffing_rules SET status='RETIRED'`).run();
    await ow.ctx.close();

    // ================================================== 8. UI: supervisor may edit Housekeeping rows only
    const sp = await pageFor(SUP);
    await openMonth(sp.page);
    const rows = await sp.page.evaluate(() => {
      const staff = RosterState.data.staff; const dept = {}; staff.forEach(s => { dept[s.id] = s.department; });
      const taps = [...document.querySelectorAll('table.rs-month td.rs-tap')].map(td => /App\.rEditCell\('([^']+)'/.exec(td.getAttribute('onclick'))[1]);
      return { tapDepts: [...new Set(taps.map(id => dept[id]))], shownDepts: [...new Set(staff.map(s => s.department))], n: taps.length };
    });
    log('UI: supervisor still sees other departments (viewing unchanged)', rows.shownDepts.includes('Reception') && rows.shownDepts.includes('Housekeeping'), JSON.stringify(rows.shownDepts));
    log('UI: supervisor gets edit controls only on Housekeeping rows', rows.n > 0 && JSON.stringify(rows.tapDepts) === '["Housekeeping"]', JSON.stringify(rows));
    const spHint = await sp.page.textContent('#rsEditHint').catch(() => '');
    log('UI: supervisor hint says Housekeeping only and changes go to the Owner', /Housekeeping staff only/.test(spHint) && /to the Owner/.test(spHint), spHint);
    await sp.ctx.close();

    // ================================================== 9. UI: Manager flow still sends to the Owner
    const mg = await pageFor(MGR);
    await openMonth(mg.page);
    let W = add(T, 1); while (!(cell('omer', W) && cell('omer', W).kind === 'SHIFT')) W = add(W, 1);
    await showMonthOf(mg.page, W);
    await tapOffAndReview(mg.page, 'omer', W);
    log('UI: Manager review still says "Send to Owner for approval"', /Send to Owner for approval/.test(await mg.page.textContent('#rsSend')));
    await mg.page.click('#rsSend');
    await mg.page.waitForFunction(() => !RosterState.review && !RosterState.sending, null, { timeout: 10000 }).catch(() => {});
    await mg.page.waitForTimeout(1000);
    const mCh = db.prepare(`SELECT c.* FROM roster_changes c JOIN roster_change_items i ON i.change_id=c.id WHERE i.user_id='omer' AND i.work_date=? ORDER BY c.id DESC`).get(W);
    log('UI: Manager change is PENDING_OWNER and the live roster is unchanged', mCh && mCh.status === 'PENDING_OWNER' && cell('omer', W).kind === 'SHIFT');
    await mg.ctx.close();

    log('No JavaScript errors on any page', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    await browser.close();
    const failed = summarize();
    process.exit(failed ? 1 : 0);
  }
})();
