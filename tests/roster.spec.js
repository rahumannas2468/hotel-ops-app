// 3-Month Staff Roster — Phase 1 (2026-10). End-to-end on a fresh TEST
// database with the seeded mock staff. run-all.js starts this spec's server
// with ROSTER_V2_ALLOWED=1; every other spec runs without it, proving the
// feature is inert by default. Covers: feature flag + rollback, baseline
// import, read-only employee access, Manager-only proposals, validation
// (past dates, overlap, rest, 9h, approved leave, staffing warnings),
// Manager -> Owner approval (no Accounts step), self-approval blocks, revisions, stale
// detection, history, audit and notifications.
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');
const { launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

const DAY = 86400000;
const todayR = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
const add = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const dow = (s) => new Date(s + 'T00:00:00Z').getUTCDay();

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const cellDb = (u, d) => db.prepare('SELECT kind, start, end FROM roster_assignments WHERE user_id=? AND work_date=?').get(u, d);

  // Dates: D is a Sun–Wed at least 3 days ahead, so SaUdi (15:00–23:00, Fri off) works D-1, D and D+1.
  const T = todayR();
  let D = add(T, 3); while (![0, 1, 2, 3].includes(dow(D))) D = add(D, 1);
  const E = add(D, 7), F = add(D, 14), G1 = add(D, 21), G2 = add(D, 22), H = add(D, 28);

  try {
    const pages = {};
    async function as(user, pw = 'RosterTest123') {
      const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
      const page = await ctx.newPage();
      await login(page, user, pw === 'seed' ? readSeedPassword(user) : pw, 'RosterTest123');
      pages[user] = page; return page;
    }
    for (const u of ['nasser', 'saudi', 'turkey', 'ahmad', 'abdulhalim']) await as(u, 'seed');
    const call = (user, method, path, body) => pages[user].evaluate(async ([m, p, b]) => {
      try { return { ok: true, data: await api(m, p, b) }; } catch (e) { return { ok: false, status: e.status, error: e.message }; }
    }, [method, path, body]);

    // Manager account exists only in this TEST database (decision A: Manager proposes).
    const mk = await call('nasser', 'POST', '/api/users', { name: 'Maha Manager', username: 'maha', role: 'Manager' });
    await as('maha', mk.data.tempPassword);

    // ================================================== flag OFF = existing behaviour
    const st0 = await call('saudi', 'GET', '/api/roster/status');
    log('Feature flag is OFF by default', st0.ok && st0.data.enabled === false);
    const off = await call('nasser', 'GET', '/api/roster');
    log('Roster API refuses while the flag is off (409)', !off.ok && off.status === 409);
    await pages.saudi.click('[data-tab="shifts"]'); await pages.saudi.waitForTimeout(600);
    log('Flag off: the legacy weekly Shifts screen renders unchanged', (await pages.saudi.textContent('#mainArea')).includes('Weekly Schedule'));
    const staff0 = await call('nasser', 'GET', '/api/staff');
    const saudiSched = staff0.data.staff.find(s => s.id === 'saudi').schedule;
    const legacy1 = await call('nasser', 'PUT', '/api/shifts/saudi', { schedule: saudiSched });
    log('Flag off: legacy Owner shift edit still works', legacy1.ok);

    // An approved leave (existing 3-step leave flow) BEFORE baseline, to prove leave days import as LEAVE.
    const lv = await call('saudi', 'POST', '/api/leave/requests', { leaveType: 'Annual Leave', fromDate: G1, toDate: G2, reason: 'Roster spec leave' });
    for (const u of ['ahmad', 'maha', 'nasser']) await call(u, 'POST', '/api/leave/requests/' + lv.data.leaveRequest.id + '/approve', {});

    // ================================================== admin gates
    const enR = await call('saudi', 'POST', '/api/roster/admin/enable', { enabled: true });
    log('Reception cannot switch the roster on (403)', !enR.ok && enR.status === 403);
    const enA = await call('ahmad', 'POST', '/api/roster/admin/enable', { enabled: true });
    log('Accounts cannot switch the roster on (403)', !enA.ok && enA.status === 403);
    const blR = await call('maha', 'POST', '/api/roster/admin/baseline');
    log('Manager cannot run the baseline import (403)', !blR.ok && blR.status === 403);
    const bl = await call('nasser', 'POST', '/api/roster/admin/baseline');
    log('Owner baseline import creates dated rows for ~3 months', bl.ok && bl.data.inserted > 500, 'inserted=' + (bl.data && bl.data.inserted));
    const bl2 = await call('nasser', 'POST', '/api/roster/admin/baseline');
    log('Baseline import is idempotent (second run inserts 0)', bl2.ok && bl2.data.inserted === 0);
    log('Weekly pattern copied: SaUdi works 15:00–23:00 on ' + D, JSON.stringify(cellDb('saudi', D)) === '{"kind":"SHIFT","start":"15:00","end":"23:00"}');
    let fri = add(T, 1); while (dow(fri) !== 5) fri = add(fri, 1);
    log('Weekly OFF copied: SaUdi is OFF on Friday ' + fri, cellDb('saudi', fri).kind === 'OFF');
    log('Approved leave imported as LEAVE on the roster', cellDb('saudi', G1).kind === 'LEAVE' && cellDb('saudi', G2).kind === 'LEAVE');
    log('Legacy shifts table untouched by the import', db.prepare('SELECT COUNT(*) n FROM shifts').get().n === db.prepare('SELECT COUNT(*) n FROM users').get().n * 7);
    const en = await call('nasser', 'POST', '/api/roster/admin/enable', { enabled: true });
    log('Owner switches the roster on (dev server allows it)', en.ok && en.data.enabled === true);
    const legacy2 = await call('nasser', 'PUT', '/api/shifts/saudi', { schedule: saudiSched });
    log('Flag on: legacy direct shift edit is blocked (403)', !legacy2.ok && legacy2.status === 403);

    // Owner = final approver (decision A). Only an Owner / Admin user can hold it.
    const g1 = await call('nasser', 'PUT', '/api/roster/admin/permissions', { userId: 'nasser', perm: 'roster.final_approve', grant: true });
    const g2 = await call('nasser', 'PUT', '/api/roster/admin/permissions', { userId: 'maha', perm: 'roster.final_approve', grant: true });
    log('Owner gets roster.final_approve; a Manager cannot be given it', g1.ok && !g2.ok && g2.status === 400);
    const g3 = await call('maha', 'PUT', '/api/roster/admin/permissions', { userId: 'maha', perm: 'roster.final_approve', grant: true });
    log('Manager cannot change roster permissions (403)', !g3.ok && g3.status === 403);

    // ================================================== read-only employee access
    const rS = await call('saudi', 'GET', `/api/roster?from=${D}&to=${add(D, 30)}`);
    log('Employee sees only their own department', rS.ok && rS.data.staff.length > 0 && rS.data.staff.every(s => s.department === 'Reception'));
    log('Employee never receives pending proposals', rS.ok && rS.data.pending === undefined);
    log('Employee sees their own leave as "Leave"', rS.data.cells.saudi[G1] && rS.data.cells.saudi[G1].label === 'Leave');
    const rT = await call('turkey', 'GET', `/api/roster?from=${G1}&to=${G1}`);
    log('A colleague sees that leave only as "Away" (privacy)', rT.data.cells.saudi[G1].label === 'Away');
    const rH = await call('abdulhalim', 'GET', `/api/roster?from=${D}&to=${D}`);
    log('Housekeeping employee cannot see Reception staff', !rH.data.staff.some(s => s.id === 'saudi'));
    const meS = await call('saudi', 'GET', `/api/roster/me?from=${T}&to=${add(T, 13)}`);
    log('My schedule returns 14 days for the employee', meS.ok && meS.data.days.length === 14);
    const rO = await call('nasser', 'GET', `/api/roster?from=${D}&to=${D}`);
    log('Owner sees all four departments', ['Reception', 'Housekeeping', 'Maintenance'].every(d => rO.data.staff.some(s => s.department === d)));
    for (const [u, what] of [['saudi', 'Reception'], ['abdulhalim', 'Housekeeping'], ['ahmad', 'Accounts']]) {
      const r = await call(u, 'POST', '/api/roster/changes', { reason: 'try', items: [{ userId: u === 'ahmad' ? 'saudi' : u, date: D, kind: 'OFF' }] });
      log(`${what} cannot propose shift changes (403)`, !r.ok && r.status === 403);
    }
    const ownSelf = await call('saudi', 'POST', '/api/roster/changes', { reason: 'my own', items: [{ userId: 'saudi', date: E, kind: 'OFF' }] });
    log('Employee cannot change their own shift (403)', !ownSelf.ok && ownSelf.status === 403);
    const chS = await call('saudi', 'GET', '/api/roster/changes');
    log('Employee cannot list proposals (403)', !chS.ok && chS.status === 403);
    const nProp = await call('nasser', 'POST', '/api/roster/changes', { reason: 'x', items: [{ userId: 'saudi', date: D, kind: 'OFF' }] });
    // Changed 2026-11 (Owner direct change): an Owner WITH roster.final_approve may now edit directly; this only creates
    // the Owner's private draft (nothing applies until the Owner submits it). Removed again so later steps are unaffected.
    log('Owner with final approval may start a direct change (draft only, roster unchanged)', nProp.ok && nProp.data.change.status === 'DRAFT' && cellDb('saudi', D).kind === 'SHIFT', JSON.stringify(nProp.error || ''));
    if (nProp.ok) { db.prepare('DELETE FROM roster_change_items WHERE change_id=?').run(nProp.data.change.id); db.prepare('DELETE FROM roster_changes WHERE id=?').run(nProp.data.change.id); }

    // ================================================== validation
    const v = (items) => call('maha', 'POST', '/api/roster/validate', { items });
    const past = await v([{ userId: 'saudi', date: add(T, -1), kind: 'OFF' }]);
    log('Past dates are locked', past.data.errors.some(e => /Past dates/.test(e.message)));
    const far = await v([{ userId: 'saudi', date: add(T, 120), kind: 'OFF' }]);
    log('Dates beyond the 3-month window are refused', far.data.errors.some(e => /outside/.test(e.message)));
    const rest = await v([{ userId: 'saudi', date: D, kind: 'SHIFT', start: '06:00', end: '14:00' }]);
    log('06:00 start after a 23:00 finish the night before fails the 8h rest rule', rest.data.errors.some(e => /rest/.test(e.message)));
    const rest2 = await v([{ userId: 'saudi', date: D, kind: 'SHIFT', start: '23:00', end: '08:00' }]);
    log('Overnight shift ending 08:00 before a 15:00 start next day fails the 8h rest rule', rest2.data.errors.some(e => /rest before the next/.test(e.message)));
    const ovl = await v([{ userId: 'saudi', date: add(D, 1), kind: 'SHIFT', start: '07:00', end: '15:00' }, { userId: 'saudi', date: D, kind: 'SHIFT', start: '23:00', end: '08:00' }]);
    log('Overnight shift overlapping the next morning is blocked (checked against the proposal itself)', ovl.data.errors.some(e => /Overlaps the next/.test(e.message)));
    const nine = await v([{ userId: 'abdulhalim', date: D, kind: 'SHIFT', start: '07:00', end: '17:00' }]);
    log('Existing 9-hour rule still applies to Housekeeping', nine.data.errors.some(e => /9 hours/.test(e.message)));
    const onLeave = await v([{ userId: 'saudi', date: G1, kind: 'SHIFT', start: '15:00', end: '23:00' }]);
    log('No duty can be assigned on an approved leave day', onLeave.data.errors.some(e => /approved leave/.test(e.message)));
    const noop = await v([{ userId: 'saudi', date: D, kind: 'SHIFT', start: '15:00', end: '23:00' }]);
    log('A "change" to the same approved value is refused', noop.data.errors.some(e => /No change/.test(e.message)));
    const night = await v([{ userId: 'saudi', date: E, kind: 'SHIFT', start: '23:00', end: '07:00' }, { userId: 'saudi', date: add(E, -1), kind: 'OFF' }]);
    log('A valid overnight shift (with the day before set OFF) passes', night.data.errors.length === 0, JSON.stringify(night.data.errors));
    db.prepare(`INSERT INTO roster_staffing_rules (dept, band, min_staff, status, created_at) VALUES ('Reception','E',99,'PROPOSED',?)`).run(Date.now());
    const warnOnly = await v([{ userId: 'saudi', date: E, kind: 'OFF' }]);
    log('Unapproved staffing minimum gives a warning only (decision E)', warnOnly.data.errors.length === 0 && warnOnly.data.warnings.some(w => /not yet approved/.test(w.message)));
    db.prepare(`UPDATE roster_staffing_rules SET status='APPROVED' WHERE dept='Reception'`).run();
    const blocked = await v([{ userId: 'saudi', date: E, kind: 'OFF' }]);
    log('Owner-approved staffing minimum blocks (decision F)', blocked.data.errors.some(e => /approved minimum/.test(e.message)));
    db.prepare(`DELETE FROM roster_staffing_rules`).run();

    // ================================================== happy path: Manager -> Owner (Accounts is not involved)
    const c1 = await call('maha', 'POST', '/api/roster/changes', { reason: 'SaUdi needs the evening off', items: [{ userId: 'saudi', date: D, kind: 'OFF' }] });
    log('Manager creates a draft proposal with a CHG reference', c1.ok && /^CHG-\d{4}$/.test(c1.data.change.ref) && c1.data.change.status === 'DRAFT');
    const id1 = c1.data.change.id;
    const noReason = await call('maha', 'POST', '/api/roster/changes', { reason: '', items: [{ userId: 'saudi', date: D, kind: 'OFF' }] });
    log('A reason is required', !noReason.ok && noReason.status === 400);
    const ownList0 = await call('nasser', 'GET', '/api/roster/changes');
    log('Drafts are private to the Manager (the Owner does not see them)', !ownList0.data.changes.some(c => c.id === id1));
    const appDraft = await call('nasser', 'POST', `/api/roster/changes/${id1}/approve`, { revision: 1 });
    log('A draft cannot be approved', !appDraft.ok && appDraft.status === 409);
    const sub = await call('maha', 'POST', `/api/roster/changes/${id1}/submit`);
    log('Manager submits: goes straight to the Owner (PENDING_OWNER)', sub.ok && sub.data.change.status === 'PENDING_OWNER');
    log('Pending: the live roster is unchanged (previous approved value stays active)', cellDb('saudi', D).kind === 'SHIFT');
    const rPend = await call('nasser', 'GET', `/api/roster?from=${D}&to=${D}`);
    log('Owner sees the pending change marked on the roster', rPend.data.pending.saudi && rPend.data.pending.saudi[D].kind === 'OFF');
    const rPendS = await call('saudi', 'GET', `/api/roster/me?from=${D}&to=${D}`);
    log('Employee still sees the approved shift, not the pending one', rPendS.data.days[0].kind === 'SHIFT');
    const accTry = await call('ahmad', 'POST', `/api/roster/changes/${id1}/approve`, { revision: 1 });
    log('Accounts cannot approve shift changes (403)', !accTry.ok && accTry.status === 403);
    const accRej = await call('ahmad', 'POST', `/api/roster/changes/${id1}/reject`, { revision: 1, note: 'x' });
    log('Accounts cannot reject shift changes (403)', !accRej.ok && accRej.status === 403);
    const mgrSelf = await call('maha', 'POST', `/api/roster/changes/${id1}/approve`, { revision: 1 });
    log('Manager cannot approve (403)', !mgrSelf.ok && mgrSelf.status === 403);
    const empAppr = await call('saudi', 'POST', `/api/roster/changes/${id1}/approve`, { revision: 1 });
    log('Employee cannot approve a change to their own shift (403)', !empAppr.ok && empAppr.status === 403);
    const wrongRev = await call('nasser', 'POST', `/api/roster/changes/${id1}/approve`, { revision: 7 });
    log('Approval with an outdated revision is refused (409)', !wrongRev.ok && wrongRev.status === 409);
    log('Owner was notified when it was submitted', !!db.prepare(`SELECT 1 FROM notifications WHERE user_id='nasser' AND type='roster_change'`).get());
    log('Accounts is not notified about shift changes', !db.prepare(`SELECT 1 FROM notifications WHERE user_id='ahmad' AND type='roster_change'`).get());
    const own = await call('nasser', 'POST', `/api/roster/changes/${id1}/approve`, { revision: 1, note: 'OK' });
    log('Owner approves (single step): status APPROVED', own.ok && own.data.change.status === 'APPROVED');
    log('Only now the live roster changes (SaUdi OFF on ' + D + ')', cellDb('saudi', D).kind === 'OFF');
    log('One approval row recorded (owner)', JSON.stringify(own.data.change.approvals.map(a => a.stage + ':' + a.decision + ':' + a.actor.id)) === '["owner:APPROVED:nasser"]');
    const hist = db.prepare(`SELECT * FROM roster_history WHERE change_id=? AND source='change'`).all(id1);
    log('History row written with old and new values', hist.length === 1 && hist[0].old_kind === 'SHIFT' && hist[0].new_kind === 'OFF');
    const aud = db.prepare(`SELECT action FROM audit_log WHERE entity_type='roster_change' AND entity_id=? ORDER BY id`).all(String(id1)).map(r => r.action);
    log('Audit log: create → submit → approve_owner', JSON.stringify(aud) === '["roster_change.create","roster_change.submit","roster_change.approve_owner"]', JSON.stringify(aud));
    log('Audit log records the flag and baseline actions', db.prepare(`SELECT COUNT(*) n FROM audit_log WHERE action IN ('roster.enable','roster.baseline','roster.perm_grant')`).get().n >= 3);
    log('Affected employee is notified of the approved change', !!db.prepare(`SELECT 1 FROM notifications WHERE user_id='saudi' AND type='roster_updated'`).get());
    const afterEdit = await call('maha', 'PUT', `/api/roster/changes/${id1}`, { reason: 'late edit' });
    log('An APPROVED proposal cannot be edited', !afterEdit.ok && afterEdit.status === 409);

    // ================================================== reject -> revise -> fresh approval
    const c2 = await call('maha', 'POST', '/api/roster/changes', { reason: 'Swap', items: [{ userId: 'saudi', date: E, kind: 'SHIFT', start: '14:00', end: '22:00' }] });
    const id2 = c2.data.change.id;
    await call('maha', 'POST', `/api/roster/changes/${id2}/submit`);
    const rejNo = await call('nasser', 'POST', `/api/roster/changes/${id2}/reject`, { revision: 1 });
    log('Rejecting needs a reason', !rejNo.ok && rejNo.status === 400);
    const rej = await call('nasser', 'POST', `/api/roster/changes/${id2}/reject`, { revision: 1, note: 'Overtime not approved' });
    log('Owner rejects: status REJECTED, roster unchanged', rej.ok && rej.data.change.status === 'REJECTED' && cellDb('saudi', E).start === '15:00');
    log('Manager is notified of the rejection with the reason', !!db.prepare(`SELECT 1 FROM notifications WHERE user_id='maha' AND message LIKE '%Overtime not approved%'`).get());
    const rev = await call('maha', 'PUT', `/api/roster/changes/${id2}`, { reason: 'Swap (revised)', items: [{ userId: 'saudi', date: E, kind: 'SHIFT', start: '15:00', end: '22:00' }] });
    log('Revising a rejected proposal creates revision 2 as a DRAFT', rev.ok && rev.data.change.revision === 2 && rev.data.change.status === 'DRAFT');
    await call('maha', 'POST', `/api/roster/changes/${id2}/submit`);
    const oldRev = await call('nasser', 'POST', `/api/roster/changes/${id2}/approve`, { revision: 1 });
    log('Approving the old revision is refused (fresh approval needed)', !oldRev.ok && oldRev.status === 409);
    const ownRej = await call('nasser', 'POST', `/api/roster/changes/${id2}/reject`, { revision: 2, note: 'Not now' });
    log('Owner can reject revision 2; roster stays unchanged', ownRej.ok && ownRej.data.change.status === 'REJECTED' && cellDb('saudi', E).end === '23:00');

    // ================================================== edit while pending returns it to draft
    const c3 = await call('maha', 'POST', '/api/roster/changes', { reason: 'Early', items: [{ userId: 'abdulhalim', date: E, kind: 'SHIFT', start: '06:00', end: '15:00' }] });
    const id3 = c3.data.change.id;
    await call('maha', 'POST', `/api/roster/changes/${id3}/submit`);
    const ed3 = await call('maha', 'PUT', `/api/roster/changes/${id3}`, { reason: 'Early (edited)' });
    log('Editing while pending resets to DRAFT (revision 2)', ed3.ok && ed3.data.change.status === 'DRAFT' && ed3.data.change.revision === 2);
    const own3 = await call('nasser', 'POST', `/api/roster/changes/${id3}/approve`, { revision: 2 });
    log('Owner cannot approve the edited proposal until it is submitted again', !own3.ok && own3.status === 409);
    const wd = await call('maha', 'POST', `/api/roster/changes/${id3}/withdraw`);
    log('Manager can withdraw a proposal', wd.ok && wd.data.change.status === 'WITHDRAWN');

    // ================================================== stale detection
    const c4 = await call('maha', 'POST', '/api/roster/changes', { reason: 'A', items: [{ userId: 'saudi', date: F, kind: 'OFF' }] });
    const c5 = await call('maha', 'POST', '/api/roster/changes', { reason: 'B', items: [{ userId: 'saudi', date: F, kind: 'SHIFT', start: '16:00', end: '23:00' }] });
    for (const c of [c4, c5]) { await call('maha', 'POST', `/api/roster/changes/${c.data.change.id}/submit`); }
    const det5 = await call('nasser', 'GET', `/api/roster/changes/${c5.data.change.id}`);
    log('Competing proposals for the same day get a warning', det5.data.change.checks.warnings.some(w => /also changes this day/.test(w.message)));
    await call('nasser', 'POST', `/api/roster/changes/${c4.data.change.id}/approve`, { revision: 1 });
    const st5 = await call('nasser', 'POST', `/api/roster/changes/${c5.data.change.id}/approve`, { revision: 1 });
    log('Second proposal on a changed day cannot activate (409 STALE)', !st5.ok && st5.status === 409 && /STALE/.test(st5.error));
    log('Stale proposal is marked STALE and the roster keeps the first approval', db.prepare('SELECT status FROM roster_changes WHERE id=?').get(c5.data.change.id).status === 'STALE' && cellDb('saudi', F).kind === 'OFF');

    // ================================================== separation of duties (proposer ≠ Accounts ≠ Owner)
    const gA = await call('nasser', 'PUT', '/api/roster/admin/permissions', { userId: 'ahmad', perm: 'roster.propose', grant: true });
    log('SoD: the Accountant cannot be given roster.propose (400)', !gA.ok && gA.status === 400 && /Separation of duties/.test(gA.error));
    const gO = await call('nasser', 'PUT', '/api/roster/admin/permissions', { userId: 'nasser', perm: 'roster.propose', grant: true });
    log('SoD: the Owner cannot be given roster.propose (400, decision A)', !gO.ok && gO.status === 400);
    // Even a grant written straight into the table is ignored for Accounts / Owner.
    db.prepare(`INSERT OR IGNORE INTO roster_permissions (user_id, perm, granted_by, granted_at) VALUES ('ahmad','roster.propose','test',0),('nasser','roster.propose','test',0)`).run();
    const pA = await call('ahmad', 'POST', '/api/roster/changes', { reason: 'SoD', items: [{ userId: 'abdulhalim', date: H, kind: 'OFF' }] });
    const pO = await call('nasser', 'POST', '/api/roster/changes', { reason: 'SoD', items: [{ userId: 'abdulhalim', date: H, kind: 'OFF' }] });
    log('SoD: a stray propose grant still does not let the Accountant propose (403)', !pA.ok && pA.status === 403);
    // Changed 2026-11 (Owner direct change): this Owner holds roster.final_approve, so the call is accepted as an Owner
    // direct change; the stray roster.propose grant is still ignored (perms.propose stays false).
    const meO = await call('nasser', 'GET', '/api/roster/status');
    log('SoD: a stray propose grant still does not make the Owner a proposer (Owner edits only as a direct change)', pO.ok && meO.data.perms.propose === false && meO.data.perms.ownerDirect === true, JSON.stringify(pO.error || meO.data.perms));
    if (pO.ok) { db.prepare('DELETE FROM roster_change_items WHERE change_id=?').run(pO.data.change.id); db.prepare('DELETE FROM roster_changes WHERE id=?').run(pO.data.change.id); }
    const meA = await call('ahmad', 'GET', '/api/roster/status');
    log('SoD: the Accountant\'s UI permissions show propose = false', meA.ok && meA.data.perms && meA.data.perms.propose === false, JSON.stringify(meA.data && meA.data.perms));
    db.prepare(`DELETE FROM roster_permissions WHERE perm='roster.propose' AND granted_by='test'`).run();
    // Role change after proposing (e.g. a Manager later made Owner / Admin) still cannot approve their own proposal.
    const c6 = await call('maha', 'POST', '/api/roster/changes', { reason: 'SoD role change', items: [{ userId: 'abdulhalim', date: H, kind: 'OFF' }] });
    await call('maha', 'POST', `/api/roster/changes/${c6.data.change.id}/submit`);
    db.prepare(`UPDATE users SET role='Owner / Admin' WHERE id='maha'`).run();
    db.prepare(`INSERT OR IGNORE INTO roster_permissions (user_id, perm, granted_by, granted_at) VALUES ('maha','roster.final_approve','test',0)`).run();
    const self6 = await call('maha', 'POST', `/api/roster/changes/${c6.data.change.id}/approve`, { revision: 1 });
    log('SoD: a proposer who later becomes Owner cannot approve their own proposal (403)', !self6.ok && self6.status === 403 && /own proposal/.test(self6.error));
    db.prepare(`DELETE FROM roster_permissions WHERE user_id='maha' AND perm='roster.final_approve'`).run();
    db.prepare(`UPDATE users SET role='Manager' WHERE id='maha'`).run();
    const rej6 = await call('nasser', 'POST', `/api/roster/changes/${c6.data.change.id}/reject`, { revision: 1, note: 'SoD test cleanup' });
    log('SoD: two different people are required: Manager proposes, Owner decides', rej6.ok);
    log('Audit log never stores an employee password or token', !db.prepare(`SELECT 1 FROM audit_log WHERE detail LIKE '%RosterTest123%'`).get());

    // ================================================== PHASE 2
    const flow = async (items, reason, opts = {}) => {
      const c = await call('maha', 'POST', '/api/roster/changes', Object.assign({ reason, items }, opts.urgent ? { urgent: true } : {}));
      if (!c.ok) return { create: c };
      const id = c.data.change.id;
      const sub = await call('maha', 'POST', `/api/roster/changes/${id}/submit`);
      if (opts.stopAfterSubmit) return { id, sub };
      const own = await call('nasser', 'POST', `/api/roster/changes/${id}/approve`, Object.assign({ revision: 1 }, opts.owner || {}));
      return { id, sub, own };
    };
    const toggle = (u, d) => cellDb(u, d).kind === 'SHIFT' ? { userId: u, date: d, kind: 'OFF' } : { userId: u, date: d, kind: 'SHIFT', start: '07:00', end: '16:00' };
    // ---- today bridge: Home / availability use the dated roster when enabled
    const todayCell = cellDb('saudi', T);
    const newToday = todayCell.kind === 'SHIFT' ? { userId: 'saudi', date: T, kind: 'OFF' } : { userId: 'saudi', date: T, kind: 'SHIFT', start: '15:00', end: '23:00' };
    const fb = await flow([newToday], 'Today change for the bridge test');
    log('P2: a change for today can be approved (Manager → Owner)', fb.own && fb.own.ok, JSON.stringify(fb.own || fb.create));
    const stf = await call('saudi', 'GET', '/api/staff');
    const todayIdx = dow(T); const sch = stf.data.staff.find(x => x.id === 'saudi').schedule[todayIdx];
    log('P2: Home / availability data now follows the approved roster for today', newToday.kind === 'OFF' ? sch === null : (sch && sch.start === '15:00'));
    log('P2: the weekly pattern itself is not changed by the bridge', db.prepare('SELECT start FROM shifts WHERE user_id=? AND day_index=?').get('saudi', todayIdx).start === (todayCell.kind === 'SHIFT' ? todayCell.start : null));

    // ---- shift types
    const stp = await call('saudi', 'GET', '/api/roster/shift-types');
    log('P2: shift-type presets are derived from the existing weekly patterns', stp.ok && stp.data.shiftTypes.some(t => t.dept === 'Reception' && t.start === '15:00' && t.end === '23:00'));
    const stM = await call('maha', 'PUT', '/api/roster/admin/shift-types', { dept: 'Housekeeping', types: [{ code: 'D', start: '07:00', end: '16:00' }] });
    log('P2: Manager cannot change shift types (403)', !stM.ok && stM.status === 403);
    const st9 = await call('nasser', 'PUT', '/api/roster/admin/shift-types', { dept: 'Housekeeping', types: [{ code: 'D', start: '07:00', end: '17:00' }] });
    log('P2: shift types keep the 9-hour rule', !st9.ok && st9.status === 400);
    const stOk = await call('nasser', 'PUT', '/api/roster/admin/shift-types', { dept: 'Housekeeping', types: [{ code: 'D', start: '07:00', end: '16:00' }, { code: 'D2', start: '08:00', end: '17:00' }] });
    log('P2: Owner updates Housekeeping shift types (audited)', stOk.ok && stOk.data.shiftTypes.filter(t => t.dept === 'Housekeeping').length === 2 && !!db.prepare(`SELECT 1 FROM audit_log WHERE action='roster.shift_types'`).get());

    // ---- reminders (24h, urgent 2h), deduplicated
    const r1 = await flow([toggle('abdulhalim', add(D, 35))], 'Reminder test', { stopAfterSubmit: true });
    const r2 = await flow([toggle('abdulhalim', add(D, 36))], 'Urgent reminder test', { stopAfterSubmit: true, urgent: true });
    const r3 = await flow([toggle('abdulhalim', add(D, 37))], 'Fresh, no reminder', { stopAfterSubmit: true });
    db.prepare('UPDATE roster_changes SET submitted_at=? WHERE id=?').run(Date.now() - 25 * 3600000, r1.id);
    db.prepare('UPDATE roster_changes SET submitted_at=? WHERE id=?').run(Date.now() - 3 * 3600000, r2.id);
    db.prepare('UPDATE roster_changes SET submitted_at=? WHERE id=?').run(Date.now() - 3 * 3600000, r3.id);
    const remM = await call('maha', 'POST', '/api/roster/admin/run-reminders');
    log('P2: only Owner / Admin can trigger the reminder sweep', !remM.ok && remM.status === 403);
    const rem = await call('nasser', 'POST', '/api/roster/admin/run-reminders');
    log('P2: reminders sent for >24h (normal) and >2h (urgent), not for a fresh normal one', rem.ok && rem.data.sent === 2, 'sent=' + (rem.data && rem.data.sent));
    log('P2: the Owner receives the reminder notification', db.prepare(`SELECT COUNT(*) n FROM notifications WHERE user_id='nasser' AND type='roster_reminder'`).get().n === 2);
    log('P2: Accounts gets no shift-change reminders', !db.prepare(`SELECT 1 FROM notifications WHERE user_id='ahmad' AND type='roster_reminder'`).get());
    const rem2 = await call('nasser', 'POST', '/api/roster/admin/run-reminders');
    log('P2: reminders are not repeated for the same stage', rem2.ok && rem2.data.sent === 0);
    const lst = await call('nasser', 'GET', '/api/roster/changes');
    log('P2: urgent proposals are listed first', lst.data.changes[0].id === r2.id && lst.data.changes[0].urgent === true);
    for (const r of [r1, r2, r3]) await call('maha', 'POST', `/api/roster/changes/${r.id}/withdraw`);

    // ---- staffing minimums: Manager proposes, Owner approves (decision E)
    for (const [u, who] of [['saudi', 'Reception'], ['ahmad', 'Accounts']]) {
      const x = await call(u, 'POST', '/api/roster/staffing', { rules: [{ dept: 'Reception', band: 'E', min: 1 }] });
      log(`P2: ${who} cannot propose staffing minimums (403)`, !x.ok && x.status === 403);
    }
    const bad = await call('maha', 'POST', '/api/roster/staffing', { rules: [{ dept: 'Reception', band: 'X', min: 1 }] });
    log('P2: invalid band is refused', !bad.ok && bad.status === 400);
    const pr = await call('maha', 'POST', '/api/roster/staffing', { rules: [{ dept: 'Reception', band: 'E', min: 1 }, { dept: 'Housekeeping', band: 'ANY', min: 4 }], note: 'TEST values' });
    const ruleE = pr.data.rules.find(r => r.dept === 'Reception' && r.status === 'PROPOSED'), ruleH = pr.data.rules.find(r => r.dept === 'Housekeeping' && r.status === 'PROPOSED');
    log('P2: Manager proposes minimums → PROPOSED (warning only)', pr.ok && !!ruleE && !!ruleH);
    log('P2: Owner is notified about proposed minimums', !!db.prepare(`SELECT 1 FROM notifications WHERE user_id='nasser' AND type='roster_staffing'`).get());
    const mApp = await call('maha', 'POST', `/api/roster/staffing/${ruleE.id}/approve`);
    log('P2: Manager cannot approve minimums (403)', !mApp.ok && mApp.status === 403);
    const aApp = await call('ahmad', 'POST', `/api/roster/staffing/${ruleE.id}/approve`);
    log('P2: Accounts cannot approve minimums (403)', !aApp.ok && aApp.status === 403);
    const covW = await call('nasser', 'GET', `/api/roster/coverage?from=${T}&to=${add(T, 60)}`);
    log('P2: coverage endpoint works and counts proposed rules (warnings only)', covW.ok && covW.data.kpis.rulesProposed === 2 && covW.data.kpis.rulesApproved === 0 && covW.data.kpis.shortDays === 0);
    const covS = await call('saudi', 'GET', '/api/roster/coverage');
    log('P2: employees cannot read the coverage dashboard (403)', !covS.ok && covS.status === 403);
    const hRej0 = await call('nasser', 'POST', `/api/roster/staffing/${ruleH.id}/reject`, {});
    log('P2: rejecting a minimum needs a reason', !hRej0.ok && hRej0.status === 400);
    const hRej = await call('nasser', 'POST', `/api/roster/staffing/${ruleH.id}/reject`, { note: 'Not yet' });
    log('P2: Owner rejects one minimum (retired, never enforced)', hRej.ok && hRej.data.rules.find(r => r.id === ruleH.id).status === 'RETIRED');
    const eApp = await call('nasser', 'POST', `/api/roster/staffing/${ruleE.id}/approve`);
    log('P2: Owner approves Reception evening ≥ 1 → APPROVED (enforced)', eApp.ok && eApp.data.rules.find(r => r.id === ruleE.id).status === 'APPROVED');
    log('P2: staffing decisions are in the audit log', db.prepare(`SELECT COUNT(*) n FROM audit_log WHERE action IN ('roster_staffing.propose','roster_staffing.approve','roster_staffing.reject')`).get().n === 3);

    // ---- Owner override (decision F): find a day where SaUdi is the only Reception evening shift
    const covE = await call('nasser', 'GET', `/api/roster/coverage?from=${add(T, 2)}&to=${add(T, 60)}`);
    const used = new Set([D, E, F, G1, G2, H, add(D, 1), add(E, -1), add(E, 1), add(D, 35), add(D, 36), add(D, 37)]);
    const X = Object.keys(covE.data.depts.Reception).find(d => !used.has(d) && covE.data.depts.Reception[d].counts.E === 1 && cellDb('saudi', d) && cellDb('saudi', d).kind === 'SHIFT' && cellDb('saudi', d).start === '15:00');
    log('P2: found a day where SaUdi is the only Reception evening shift', !!X, X);
    const vX = await call('maha', 'POST', '/api/roster/validate', { items: [{ userId: 'saudi', date: X, kind: 'OFF' }] });
    log('P2: below an approved minimum → blocking staffing error that needs an Owner override', vX.data.errors.some(e => e.type === 'staffing') && vX.data.needsOverride === true);
    const fo = await flow([{ userId: 'saudi', date: X, kind: 'OFF' }], 'Below-minimum test', { stopAfterSubmit: true });
    log('P2: the proposal can still be submitted to the Owner', fo.sub.ok && fo.sub.data.change.status === 'PENDING_OWNER');
    const o1 = await call('nasser', 'POST', `/api/roster/changes/${fo.id}/approve`, { revision: 1 });
    log('P2: Owner cannot approve without an override (409)', !o1.ok && o1.status === 409 && /override/.test(o1.error));
    const o2 = await call('nasser', 'POST', `/api/roster/changes/${fo.id}/approve`, { revision: 1, override: true, overrideReason: '   ' });
    log('P2: an override needs a real reason', !o2.ok && o2.status === 409);
    log('P2: roster still unchanged before the override', cellDb('saudi', X).kind === 'SHIFT');
    const o3 = await call('nasser', 'POST', `/api/roster/changes/${fo.id}/approve`, { revision: 1, override: true, overrideReason: 'Agency cover booked for the evening' });
    log('P2: Owner approves with a staffing override → APPROVED, roster changes', o3.ok && o3.data.change.status === 'APPROVED' && cellDb('saudi', X).kind === 'OFF');
    log('P2: override recorded with reason and details', o3.data.change.overrides.length === 1 && o3.data.change.overrides[0].reason === 'Agency cover booked for the evening' && o3.data.change.overrides[0].details.length > 0);
    log('P2: override written to the audit log', !!db.prepare(`SELECT 1 FROM audit_log WHERE action='roster_change.staffing_override' AND entity_id=?`).get(String(fo.id)));
    const covX = await call('nasser', 'GET', `/api/roster/coverage?from=${X}&to=${X}`);
    log('P2: coverage shows that day as short (below approved minimum)', covX.data.depts.Reception[X].status === 'short' && covX.data.kpis.shortDays >= 1);
    const hS = await call('nasser', 'GET', '/api/roster/history?userId=saudi');
    log('P2: per-employee history lists approved changes with their CHG reference', hS.ok && hS.data.history.some(r => r.work_date === X && /^CHG-/.test(r.ref)));
    const hE = await call('saudi', 'GET', '/api/roster/history?userId=saudi');
    log('P2: employees cannot open the history screen (403)', !hE.ok && hE.status === 403);
    db.prepare(`UPDATE roster_staffing_rules SET status='RETIRED'`).run();

    // ================================================== UI (flag on)
    await pages.maha.reload({ waitUntil: 'networkidle' }); await pages.maha.waitForTimeout(800);
    await pages.maha.click('[data-tab="shifts"]'); await pages.maha.waitForTimeout(1500);
    const mText = await pages.maha.textContent('#mainArea');
    log('UI: Manager opens on a simple Overview (Propose button, approvals card, today on duty)', mText.includes('Schedule · 3 months') && mText.includes('Edit schedule') && mText.includes('Overview') && mText.includes('Today on duty') && mText.includes('More'), mText.slice(0, 300));
    log('UI: the detailed staffing calendar is hidden until asked for', !(await pages.maha.isVisible('.rs-cal')));
    await pages.maha.click('button:has-text("Show staffing calendar")'); await pages.maha.waitForTimeout(500);
    log('UI: "Show staffing calendar" opens it', await pages.maha.isVisible('.rs-cal'));
    await pages.maha.click('button.filter-chip:has-text("More")'); await pages.maha.waitForTimeout(400);
    const mMore = await pages.maha.textContent('#mainArea');
    log('UI: "More" reveals Week, Staffing and History', mMore.includes('Week') && mMore.includes('Staffing') && mMore.includes('History'));
    await pages.maha.click('button.filter-chip:has-text("Month")'); await pages.maha.waitForTimeout(1200);
    log('UI: Manager Month view lists Reception staff', (await pages.maha.textContent('#mainArea')).includes('SaUdi'));
    await pages.saudi.reload({ waitUntil: 'networkidle' }); await pages.saudi.waitForTimeout(800);
    await pages.saudi.click('[data-tab="shifts"]'); await pages.saudi.waitForTimeout(1500);
    const sText = await pages.saudi.textContent('#mainArea');
    log('UI: Employee sees the roster read-only (no Propose, Proposals, Dashboard or Staffing)', sText.includes('read only') && !sText.includes('Propose change') && !sText.includes('Proposals') && !sText.includes('Dashboard') && !sText.includes('Staffing'));
    await pages.saudi.click('button.filter-chip:has-text("My schedule")'); await pages.saudi.waitForTimeout(1200);
    log('UI: My schedule shows the approved OFF day and a read-only notice', (await pages.saudi.textContent('#mainArea')).includes('Read only'));

    // ================================================== Manager edit mode: tap cells, send all to the Owner
    {
      let ws = add(T, 56); while (dow(ws) !== 0) ws = add(ws, 1);
      const wk = [0, 1, 2, 3, 4, 5, 6].map(i => add(ws, i));
      const targets = wk.filter(d => { const c = cellDb('abdulhalim', d); return c && c.kind === 'SHIFT'; }).slice(0, 2);
      const tSaudi = wk.find(d => { const c = cellDb('saudi', d); return c && c.kind === 'SHIFT'; });
      const pm = pages.maha;
      await pm.click('[data-tab="shifts"]'); await pm.waitForTimeout(800);
      await pm.click('button.filter-chip:has-text("Overview")'); await pm.waitForTimeout(800);
      await pm.click('button:has-text("Edit schedule")'); await pm.waitForTimeout(1200);
      log('Edit: "Edit schedule" opens the week with a tap-to-change hint', (await pm.textContent('#mainArea')).includes('Tap any day to change a shift'));
      await pm.evaluate((w) => { RosterState.weekStart = w; renderRosterScreen(true); }, ws); await pm.waitForTimeout(1500);
      for (const d of targets) {
        await pm.click(`td.rs-tap[onclick*="'abdulhalim','${d}'"]`); await pm.waitForTimeout(300);
        await pm.click('.rs-opt:has-text("OFF")'); await pm.waitForTimeout(300);
      }
      await pm.click(`td.rs-tap[onclick*="'saudi','${tSaudi}'"]`); await pm.waitForTimeout(300);
      await pm.fill('#rsCS', '16:00'); await pm.fill('#rsCE', '23:00'); await pm.click('.rs-sheet button:has-text("Set")'); await pm.waitForTimeout(300);
      const barTxt = await pm.textContent('.rs-editbar');
      log('Edit: three taps → bar shows "3 changes not sent yet"', /3\s*changes not sent yet/.test(barTxt), barTxt);
      log('Edit: nothing is saved to the roster before sending', cellDb('abdulhalim', targets[0]).kind === 'SHIFT');
      await pm.click('button:has-text("Review & send")'); await pm.waitForTimeout(1500);
      log('Edit: review lists all 3 changes (two people) and passes the checks', (await pm.locator('.rs-sheet .rs-diff').count()) === 3 && await pm.isEnabled('#rsSend'));
      const nBefore = db.prepare('SELECT COUNT(*) n FROM roster_changes').get().n;
      await pm.click('#rsSend'); await pm.waitForTimeout(1500);
      const ch = db.prepare('SELECT * FROM roster_changes ORDER BY id DESC LIMIT 1').get();
      const nItems = db.prepare('SELECT COUNT(*) n FROM roster_change_items WHERE change_id=?').get(ch.id).n;
      log('Edit: one proposal with all 3 changes goes straight to the Owner (PENDING_OWNER)', db.prepare('SELECT COUNT(*) n FROM roster_changes').get().n === nBefore + 1 && ch.status === 'PENDING_OWNER' && nItems === 3 && ch.proposer_id === 'maha');
      log('Edit: the bar is cleared after sending', !(await pm.isVisible('.rs-editbar')));
      log('Edit: the Owner is notified', !!db.prepare(`SELECT 1 FROM notifications WHERE user_id='nasser' AND type='roster_change' AND message LIKE ?`).get('%' + ch.ref + '%'));
      const okE = await call('nasser', 'POST', `/api/roster/changes/${ch.id}/approve`, { revision: 1 });
      log('Edit: after Owner approval all 3 days change at once', okE.ok && cellDb('abdulhalim', targets[0]).kind === 'OFF' && cellDb('abdulhalim', targets[1]).kind === 'OFF' && cellDb('saudi', tSaudi).start === '16:00');
      const se = await pages.saudi.evaluate(() => RosterState.status && RosterState.status.perms.propose);
      log('Edit: employees cannot edit (no propose right)', se === false);
    }

    // ================================================== rollback
    const dis = await call('nasser', 'POST', '/api/roster/admin/enable', { enabled: false });
    log('Rollback: Owner switches the roster off', dis.ok && dis.data.enabled === false);
    const legacy3 = await call('nasser', 'PUT', '/api/shifts/saudi', { schedule: saudiSched });
    log('Rollback: legacy Shifts editing works again', legacy3.ok);
    log('Rollback keeps all roster data (nothing deleted)', db.prepare('SELECT COUNT(*) n FROM roster_changes').get().n >= 6 && db.prepare('SELECT COUNT(*) n FROM roster_history').get().n > 500);
    await pages.turkey.reload({ waitUntil: 'networkidle' }); await pages.turkey.waitForTimeout(800);
    await pages.turkey.click('[data-tab="shifts"]'); await pages.turkey.waitForTimeout(800);
    log('Rollback: legacy weekly Shifts screen is back', (await pages.turkey.textContent('#mainArea')).includes('Weekly Schedule'));

    // ================================================== Admin Settings: Schedule & Leave on/off switch
    const swM = await call('maha', 'POST', '/api/roster/admin/switch', { on: true });
    log('Switch: Manager cannot use the Schedule & Leave switch (403)', !swM.ok && swM.status === 403);
    const swA = await call('ahmad', 'POST', '/api/roster/admin/switch', { on: true });
    log('Switch: Accounts cannot use the Schedule & Leave switch (403)', !swA.ok && swA.status === 403);
    db.prepare(`DELETE FROM roster_permissions WHERE user_id='nasser' AND perm='roster.final_approve'`).run();
    db.prepare(`DELETE FROM roster_settings WHERE key='leave_v2'`).run();
    const nAud0 = db.prepare(`SELECT COUNT(*) n FROM audit_log WHERE action='roster.switch_on'`).get().n;
    await pages.saudi.reload({ waitUntil: 'networkidle' }); await pages.saudi.waitForTimeout(600);
    await pages.saudi.click('[data-tab="leave"]'); await pages.saudi.waitForTimeout(1000);
    const pg = pages.nasser;
    await pg.reload({ waitUntil: 'networkidle' }); await pg.waitForTimeout(800);
    await pg.click('[data-tab="admin"]'); await pg.waitForTimeout(800);
    log('Switch UI: Admin hub shows the "Schedule & Leave" card', (await pg.textContent('#mainArea')).includes('Schedule & Leave'));
    await pg.click('.admin-hub-list >> text=Schedule & Leave'); await pg.waitForTimeout(1200);
    log('Switch UI: status shows OFF with a "Switch on" button', (await pg.textContent('#slStatus')) === 'OFF' && await pg.isVisible('#slOn'));
    await pg.click('#slOn'); await pg.waitForTimeout(1500);
    log('Switch UI: one click turns it ON', (await pg.textContent('#slStatus')) === 'ON' && (await pg.textContent('#mainArea')).includes('Leave: ON'));
    const stOn = await call('nasser', 'GET', '/api/roster/status');
    log('Switch: Schedule and Leave are both on; Owner now holds final approval', stOn.data.enabled === true && stOn.data.leaveEnabled === true && stOn.data.perms.finalApprove === true);
    const l2On = await call('saudi', 'GET', '/api/leave2/status');
    log('Switch: employees now see the new Leave system', l2On.ok && l2On.data.enabled === true);
    // A phone that was already open (status cached as OFF) picks the switch up without a reload.
    await pages.saudi.evaluate(() => { L2.checkedAt = Date.now() - 30000; RosterState.checkedAt = Date.now() - 30000; });
    await pages.saudi.click('[data-tab="home"]'); await pages.saudi.waitForTimeout(400);
    await pages.saudi.click('[data-tab="leave"]'); await pages.saudi.waitForTimeout(1500);
    log('Switch: an already-open employee screen moves to the new Leave screen without reload', await pages.saudi.evaluate(() => L2.status && L2.status.enabled === true) && !(await pages.saudi.textContent('#mainArea')).includes('Please use the new leave application'));
    log('Switch: the action is in the audit log', db.prepare(`SELECT COUNT(*) n FROM audit_log WHERE action='roster.switch_on'`).get().n === nAud0 + 1);
    log('Switch: existing roster data kept (re-import adds nothing twice)', db.prepare('SELECT COUNT(*) n FROM roster_history').get().n > 500);
    await pg.click('[data-tab="shifts"]'); await pg.waitForTimeout(1500);
    log('Switch UI: Shifts tab now opens the 3-month Schedule', (await pg.textContent('#mainArea')).includes('Schedule · 3 months'));
    const swOff = await call('nasser', 'POST', '/api/roster/admin/switch', { on: false });
    const l2Off = await call('saudi', 'GET', '/api/leave2/status');
    log('Switch: Owner can switch both off again (rollback)', swOff.ok && swOff.data.enabled === false && l2Off.data.enabled === false);
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    await browser.close();
    const failed = summarize();
    process.exit(failed ? 1 : 0);
  }
})();
