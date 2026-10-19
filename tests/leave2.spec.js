// Employee Self-Service Leave — Phase 3 (2026-10). Fresh TEST database with
// seeded mock staff; run-all.js starts this spec's server with
// ROSTER_V2_ALLOWED=1. Covers: flag + coexistence with the old leave flow,
// Owner has no apply option (J), Employee -> Accounts -> Owner approvals,
// Manager cannot approve, nobody approves their own leave, the Accountant's
// own leave via a minimal special approver (I), policy gate with HR/legal
// record + Owner approval (N), employment records gate (O), balance
// calculation, notice / overlap / insufficient balance, documents and their
// privacy, roster marking + privacy, staffing exception (K), statutory leave
// never blocked, Owner cancellation restoring the roster, ledger + audit.
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');
const { launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

const DAY = 86400000;
const todayR = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
const add = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const cellDb = (u, d) => db.prepare('SELECT kind, start, end, leave_category FROM roster_assignments WHERE user_id=? AND work_date=?').get(u, d);
  const T = todayR();
  try {
    const pages = {};
    async function as(u, pw) {
      const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } }); const page = await ctx.newPage();
      await login(page, u, pw === 'seed' ? readSeedPassword(u) : pw, 'LeaveTwo123'); pages[u] = page;
    }
    for (const u of ['nasser', 'saudi', 'turkey', 'ahmad', 'rahuman']) await as(u, 'seed');
    const call = (u, m, p, b) => pages[u].evaluate(async ([m, p, b]) => { try { return { ok: true, data: await api(m, p, b) }; } catch (e) { return { ok: false, status: e.status, error: e.message }; } }, [m, p, b]);
    const mk = await call('nasser', 'POST', '/api/users', { name: 'Maha Manager', username: 'maha', role: 'Manager' });
    await as('maha', mk.data.tempPassword);

    // ============================================ flag off + coexistence with the old flow
    const off = await call('saudi', 'GET', '/api/leave2/me');
    log('Self-service leave is OFF by default (409)', !off.ok && off.status === 409);
    const old = await call('saudi', 'POST', '/api/leave/requests', { leaveType: 'Annual Leave', fromDate: add(T, 70), toDate: add(T, 70), reason: 'old flow' });
    log('Flag off: the existing leave request flow still works', old.ok);
    const early = await call('nasser', 'POST', '/api/leave2/admin/enable', { enabled: true });
    log('Cannot enable self-service leave before the 3-month roster', !early.ok && early.status === 409);
    await call('nasser', 'POST', '/api/roster/admin/baseline');
    await call('nasser', 'POST', '/api/roster/admin/enable', { enabled: true });
    await call('nasser', 'PUT', '/api/roster/admin/permissions', { userId: 'nasser', perm: 'roster.final_approve', grant: true });
    const enR = await call('saudi', 'POST', '/api/leave2/admin/enable', { enabled: true });
    log('Employees cannot switch it on (403)', !enR.ok && enR.status === 403);
    const en = await call('nasser', 'POST', '/api/leave2/admin/enable', { enabled: true });
    log('Owner enables self-service leave (dev server)', en.ok && en.data.enabled === true);
    const oldNew = await call('turkey', 'POST', '/api/leave/requests', { leaveType: 'Annual Leave', fromDate: add(T, 71), toDate: add(T, 71), reason: 'old' });
    log('While enabled, NEW requests cannot use the old flow', !oldNew.ok && oldNew.status === 409);
    const oldGo = await call('ahmad', 'POST', '/api/leave/requests/' + old.data.leaveRequest.id + '/approve', {});
    log('An old request already in progress still finishes on the old flow', oldGo.ok);

    // ============================================ Owner has no apply option (J)
    const stO = await call('nasser', 'GET', '/api/leave2/status');
    log('Owner: apply option hidden (perms.apply = false)', stO.data.perms.apply === false && stO.data.perms.finalApprove === true);
    const oApply = await call('nasser', 'POST', '/api/leave2/applications', { categoryCode: 'ANNUAL', startDate: add(T, 10), endDate: add(T, 10), reason: 'x' });
    log('Owner cannot submit a leave application (403)', !oApply.ok && oApply.status === 403);

    // ============================================ basic flow with no policy (manual balance)
    const meS0 = await call('saudi', 'GET', '/api/leave2/me');
    log('Seven leave types are offered', meS0.data.categories.length === 7 && meS0.data.categories.some(c => c.code === 'EMERGENCY_VAC'));
    log('Balance "not yet active" while policy and record are missing', meS0.data.balance.active === false && /policy/.test(meS0.data.balance.reason));
    const A1 = await call('saudi', 'POST', '/api/leave2/applications', { categoryCode: 'ANNUAL', startDate: add(T, 10), endDate: add(T, 12), reason: 'Family visit' });
    log('Employee submits own leave → LV reference, PENDING_ACCOUNTS', A1.ok && /^LV-\d{4}-0001$/.test(A1.data.application.ref) && A1.data.application.status === 'PENDING_ACCOUNTS');
    log('Name / department are taken from the login, days and return date computed', A1.data.application.name === 'SaUdi' && A1.data.application.department === 'Reception' && A1.data.application.calendarDays === 3 && !!A1.data.application.returnDate);
    log('Without an approved policy: balance check is by hand, no deduction', A1.data.application.balanceCheck === 'manual' && A1.data.application.deductDays === null);
    const id1 = A1.data.application.id;
    for (const [u, why] of [['maha', 'Manager'], ['saudi', 'the applicant'], ['nasser', 'the Owner before Accounts'], ['turkey', 'a colleague']]) {
      const r = await call(u, 'POST', `/api/leave2/applications/${id1}/approve`, {});
      log(`Step 1 cannot be approved by ${why} (403)`, !r.ok && r.status === 403);
    }
    const mDet = await call('maha', 'GET', `/api/leave2/applications/${id1}`);
    log('Manager cannot open the application (reason is private)', !mDet.ok && mDet.status === 404);
    const tDet = await call('turkey', 'GET', `/api/leave2/applications/${id1}`);
    log('A colleague cannot open the application', !tDet.ok && tDet.status === 404);
    const team = await call('maha', 'GET', '/api/leave2/team');
    log('Manager sees who is away: dates + type, no reason', team.ok && team.data.applications.some(a => a.id === id1 && a.categoryName === 'Annual Vacation' && a.reason === undefined));
    const tTeam = await call('turkey', 'GET', '/api/leave2/team');
    log('Employees cannot read the team leave list (403)', !tTeam.ok && tTeam.status === 403);
    const acc1 = await call('ahmad', 'POST', `/api/leave2/applications/${id1}/approve`, { note: 'OK' });
    log('Accounts approves → PENDING_OWNER', acc1.ok && acc1.data.application.status === 'PENDING_OWNER');
    log('Pending leave is NOT on the roster', cellDb('saudi', add(T, 10)).kind !== 'LEAVE');
    const accTwice = await call('ahmad', 'POST', `/api/leave2/applications/${id1}/approve`, {});
    log('Accounts cannot also give the final approval', !accTwice.ok && accTwice.status === 403);
    const own1 = await call('nasser', 'POST', `/api/leave2/applications/${id1}/approve`, { note: 'OK' });
    log('Owner final approval → APPROVED', own1.ok && own1.data.application.status === 'APPROVED');
    log('Approved leave is marked on the roster with its type', cellDb('saudi', add(T, 10)).kind === 'LEAVE' && cellDb('saudi', add(T, 12)).leave_category === 'Annual Vacation');
    log('Two independent approval records (Accounts, Owner)', JSON.stringify(own1.data.application.approvals.map(a => a.stage + ':' + a.actor.id)) === '["accounts:ahmad","owner:nasser"]');
    const rT = await call('turkey', 'GET', `/api/roster?from=${add(T, 10)}&to=${add(T, 10)}`);
    const rM = await call('maha', 'GET', `/api/roster?from=${add(T, 10)}&to=${add(T, 10)}`);
    const rS = await call('saudi', 'GET', `/api/roster?from=${add(T, 10)}&to=${add(T, 10)}`);
    log('Roster privacy: colleague sees "Away", Manager and the employee see the type', rT.data.cells.saudi[add(T, 10)].label === 'Away' && rM.data.cells.saudi[add(T, 10)].label === 'Annual Vacation' && rS.data.cells.saudi[add(T, 10)].label === 'Annual Vacation');
    log('Employee is notified of the approval', !!db.prepare(`SELECT 1 FROM notifications WHERE user_id='saudi' AND type='leave2' AND message LIKE '%is approved%'`).get());
    const chg = await call('maha', 'POST', '/api/roster/validate', { items: [{ userId: 'saudi', date: add(T, 10), kind: 'SHIFT', start: '15:00', end: '23:00' }] });
    log('No duty can be assigned on approved leave', chg.data.errors.some(e => /approved leave/.test(e.message)));

    // ============================================ the Accountant's own leave (I)
    const A2 = await call('ahmad', 'POST', '/api/leave2/applications', { categoryCode: 'SICK', startDate: add(T, 15), endDate: add(T, 15), reason: 'Clinic' });
    log("Accountant's own leave goes to the special first approver (PENDING_SPECIAL)", A2.ok && A2.data.application.status === 'PENDING_SPECIAL');
    const id2 = A2.data.application.id;
    const self2 = await call('ahmad', 'POST', `/api/leave2/applications/${id2}/approve`, {});
    log('Accountant cannot approve own leave (403)', !self2.ok && self2.status === 403);
    const own2 = await call('nasser', 'POST', `/api/leave2/applications/${id2}/approve`, {});
    log('Owner cannot skip step 1 (403); request stays pending', !own2.ok && own2.status === 403 && db.prepare('SELECT status FROM leave_applications WHERE id=?').get(id2).status === 'PENDING_SPECIAL');
    log('Owner is told no first approver is appointed', !!db.prepare(`SELECT 1 FROM notifications WHERE user_id='nasser' AND message LIKE '%no first approver is appointed%'`).get());
    const gA = await call('nasser', 'PUT', '/api/roster/admin/permissions', { userId: 'ahmad', perm: 'leave.first_approve_accountant', grant: true });
    const gO = await call('nasser', 'PUT', '/api/roster/admin/permissions', { userId: 'nasser', perm: 'leave.first_approve_accountant', grant: true });
    log('Special approver cannot be an Accountant or the Owner', !gA.ok && gA.status === 400 && !gO.ok && gO.status === 400);
    const gM = await call('maha', 'PUT', '/api/roster/admin/permissions', { userId: 'rahuman', perm: 'leave.first_approve_accountant', grant: true });
    log('Only the Owner / Admin can appoint (403 for Manager)', !gM.ok && gM.status === 403);
    const gR = await call('nasser', 'PUT', '/api/roster/admin/permissions', { userId: 'rahuman', perm: 'leave.first_approve_accountant', grant: true });
    log('Owner appoints a separate first approver (minimal permission)', gR.ok);
    const qR = await call('rahuman', 'GET', '/api/leave2/approvals');
    log("Special approver's queue holds only the Accountant's leave", qR.ok && qR.data.applications.length === 1 && qR.data.applications[0].id === id2);
    const rOther = await call('rahuman', 'GET', `/api/leave2/applications/${id1}`);
    log('Special approver cannot open other employees\' applications', !rOther.ok && rOther.status === 404);
    const rPol = await call('rahuman', 'GET', '/api/leave2/policy');
    log('Special approver has no access to policy or records', !rPol.ok && rPol.status === 403);
    const sp = await call('rahuman', 'POST', `/api/leave2/applications/${id2}/approve`, { note: 'Seen' });
    log('Special approver approves step 1 → PENDING_OWNER', sp.ok && sp.data.application.status === 'PENDING_OWNER');
    const own2b = await call('nasser', 'POST', `/api/leave2/applications/${id2}/approve`, {});
    log("Owner gives final approval for the Accountant's leave", own2b.ok && own2b.data.application.status === 'APPROVED' && own2b.data.application.approvals[0].stage === 'special');

    // ============================================ policy gate (N)
    const rules = { rounding: 0.5, categories: [
      { code: 'ANNUAL', deducts: 'ANNUAL', dayBasis: 'CALENDAR', docAfterDays: null, noticeDays: 3, backdateDays: 0, statutory: false, active: true },
      { code: 'SICK', deducts: 'SICK', dayBasis: 'CALENDAR', docAfterDays: 1, noticeDays: 0, backdateDays: 3, statutory: true, active: true },
      ...['MEDICAL', 'EMERGENCY', 'EMERGENCY_VAC', 'UNPAID', 'OTHER'].map(code => ({ code, deducts: 'NONE', dayBasis: 'CALENDAR', docAfterDays: null, noticeDays: 0, backdateDays: 0, statutory: false, active: true }))] };
    const pS = await call('saudi', 'POST', '/api/leave2/policy', { rules });
    log('Only the Accountant can enter the policy (403 for staff)', !pS.ok && pS.status === 403);
    const pBad = await call('ahmad', 'POST', '/api/leave2/policy', { rules: { rounding: 0.5, categories: [{ code: 'ANNUAL', deducts: 'MAYBE' }] } });
    log('Invalid policy values are refused', !pBad.ok && pBad.status === 400);
    const pol = await call('ahmad', 'POST', '/api/leave2/policy', { rules, note: 'TEST values only' });
    log('Accountant saves a policy draft', pol.ok && pol.data.policy.status === 'DRAFT');
    const pid = pol.data.policy.id;
    const pEarly = await call('nasser', 'POST', `/api/leave2/policy/${pid}/approve`, {});
    log('Owner cannot approve before the HR / legal check is recorded', !pEarly.ok && pEarly.status === 409);
    const hrBad = await call('ahmad', 'POST', `/api/leave2/policy/${pid}/hr-verify`, { verifierName: 'X' });
    log('HR / legal record needs name, date and reference', !hrBad.ok && hrBad.status === 400);
    const hr = await call('ahmad', 'POST', `/api/leave2/policy/${pid}/hr-verify`, { verifierName: 'TEST HR Officer', verifiedOn: T, reference: 'TEST-MEMO-1' });
    log('Accountant records the HR / legal verification', hr.ok && hr.data.policy.status === 'HR_VERIFIED' && hr.data.policy.hr.reference === 'TEST-MEMO-1');
    const pAcc = await call('ahmad', 'POST', `/api/leave2/policy/${pid}/approve`, {});
    log('Accountant cannot approve the policy (403)', !pAcc.ok && pAcc.status === 403);
    const pOk = await call('nasser', 'POST', `/api/leave2/policy/${pid}/approve`, { effectiveFrom: T });
    log('Owner approves the policy → active', pOk.ok && pOk.data.policy.status === 'APPROVED');
    const meS1 = await call('saudi', 'GET', '/api/leave2/me');
    log('Balance still not active without an approved employment record', meS1.data.balance.active === false && /employment record/.test(meS1.data.balance.reason));

    // ============================================ employment records gate (O)
    const recS = await call('saudi', 'POST', '/api/leave2/records', { userId: 'saudi', joiningDate: '2023-01-02', entitlementDays: 99, openingBalance: 99, openingAsOf: T, sourceRef: 'x' });
    log('Employee cannot enter or change their employment record (403)', !recS.ok && recS.status === 403);
    const recM = await call('maha', 'POST', '/api/leave2/records', { userId: 'saudi', joiningDate: '2023-01-02', entitlementDays: 21, openingBalance: 9, openingAsOf: T, sourceRef: 'x' });
    log('Manager cannot enter employment records (403)', !recM.ok && recM.status === 403);
    const recO = await call('ahmad', 'POST', '/api/leave2/records', { userId: 'nasser', joiningDate: '2023-01-02', entitlementDays: 21, openingBalance: 9, openingAsOf: T, sourceRef: 'x' });
    log('No employment record for the Owner (not a leave applicant)', !recO.ok && recO.status === 400);
    const recNoSrc = await call('ahmad', 'POST', '/api/leave2/records', { userId: 'saudi', joiningDate: '2023-01-02', entitlementDays: 21, openingBalance: 9, openingAsOf: add(T, -100), sourceRef: '' });
    log('A source document reference is required', !recNoSrc.ok && recNoSrc.status === 400);
    const rec = await call('ahmad', 'POST', '/api/leave2/records', { userId: 'saudi', employeeNo: 'TEST-0117', joiningDate: '2023-01-02', entitlementDays: 21, openingBalance: 9, openingAsOf: add(T, -100), sourceRef: 'TEST contract ref' });
    log('Accountant enters a record → waiting for the Owner', rec.ok && rec.data.record.status === 'PENDING_OWNER');
    const meS2 = await call('saudi', 'GET', '/api/leave2/me');
    log('Employee sees own record (read only) while it waits; balance not active yet', meS2.data.record.status === 'PENDING_OWNER' && meS2.data.balance.active === false && meS2.data.record.sourceRef === undefined);
    const recApproveA = await call('ahmad', 'POST', `/api/leave2/records/${rec.data.record.id}/approve`, {});
    log('Accountant cannot approve the record (403)', !recApproveA.ok && recApproveA.status === 403);
    const recOk = await call('nasser', 'POST', `/api/leave2/records/${rec.data.record.id}/approve`, {});
    log('Owner approves the record', recOk.ok && recOk.data.record.status === 'APPROVED');
    const b0 = (await call('saudi', 'GET', '/api/leave2/me')).data.balance;
    const expAcc = Math.round((9 + 21 * 100 / 365) * 100) / 100, expAvail = Math.floor((9 + 21 * 100 / 365) / 0.5 + 1e-9) * 0.5;
    log(`Automatic balance: accrued ${expAcc}, available ${expAvail}`, b0.active === true && b0.accrued === expAcc && b0.available === expAvail && b0.used === 0 && b0.pending === 0, JSON.stringify(b0));
    log('Leave approved before the policy did not deduct (it was by hand)', b0.upcoming === 0);

    // ============================================ balance, notice, overlap, insufficient
    const notice = await call('saudi', 'POST', '/api/leave2/applications', { categoryCode: 'ANNUAL', startDate: add(T, 1), endDate: add(T, 1), reason: 'short notice' });
    log('Annual leave without the configured notice is refused', !notice.ok && /notice/.test(notice.error));
    const back = await call('saudi', 'POST', '/api/leave2/preview', { categoryCode: 'ANNUAL', startDate: add(T, -1), endDate: add(T, -1) });
    const backSick = await call('saudi', 'POST', '/api/leave2/preview', { categoryCode: 'SICK', startDate: add(T, -2), endDate: add(T, -2) });
    log('Back-dating follows the policy (Annual no, Sick up to 3 days)', back.data.errors.length > 0 && backSick.data.errors.length === 0);
    const big = await call('saudi', 'POST', '/api/leave2/applications', { categoryCode: 'ANNUAL', startDate: add(T, 30), endDate: add(T, 44), reason: 'long' });
    log('Insufficient annual balance is refused', !big.ok && /Not enough annual balance/.test(big.error));
    const A3 = await call('saudi', 'POST', '/api/leave2/applications', { categoryCode: 'ANNUAL', startDate: add(T, 20), endDate: add(T, 24), reason: 'Trip' });
    log('Annual leave 5 days submitted with automatic deduction', A3.ok && A3.data.application.deductDays === 5 && A3.data.application.balanceCheck === 'auto');
    const b1 = (await call('saudi', 'GET', '/api/leave2/me')).data.balance;
    log('Pending days are reserved from the available balance', b1.pending === 5 && b1.available === expAvail - 5);
    const ovl = await call('saudi', 'POST', '/api/leave2/applications', { categoryCode: 'UNPAID', startDate: add(T, 22), endDate: add(T, 23), reason: 'overlap' });
    log('Overlapping leave is refused', !ovl.ok && /overlap/.test(ovl.error));
    const rej0 = await call('ahmad', 'POST', `/api/leave2/applications/${A3.data.application.id}/reject`, {});
    log('Rejecting needs a reason', !rej0.ok && rej0.status === 400);
    const rej = await call('ahmad', 'POST', `/api/leave2/applications/${A3.data.application.id}/reject`, { note: 'Peak week' });
    const b2 = (await call('saudi', 'GET', '/api/leave2/me')).data.balance;
    log('Rejected leave never becomes active and its days are released', rej.ok && rej.data.application.status === 'REJECTED' && b2.pending === 0 && b2.available === expAvail && cellDb('saudi', add(T, 20)).kind !== 'LEAVE');
    log('Employee is told the reason', !!db.prepare(`SELECT 1 FROM notifications WHERE user_id='saudi' AND message LIKE '%Peak week%'`).get());
    const A4 = await call('saudi', 'POST', '/api/leave2/applications', { categoryCode: 'ANNUAL', startDate: add(T, 20), endDate: add(T, 24), reason: 'Trip, new dates agreed' });
    await call('ahmad', 'POST', `/api/leave2/applications/${A4.data.application.id}/approve`, {});
    await call('nasser', 'POST', `/api/leave2/applications/${A4.data.application.id}/approve`, {});
    const b3 = (await call('saudi', 'GET', '/api/leave2/me')).data.balance;
    log('After full approval: 5 days move to "approved upcoming"', b3.upcoming === 5 && b3.pending === 0 && b3.available === expAvail - 5);
    const led = db.prepare(`SELECT kind FROM leave_ledger WHERE app_id IN (?,?) ORDER BY id`).all(A3.data.application.id, A4.data.application.id).map(r => r.kind).join(',');
    log('Ledger records every movement (reserve, release, reserve, release, deduct)', led === 'RESERVE,RELEASE,RESERVE,RELEASE,DEDUCT', led);

    // ============================================ documents & privacy
    const sickNo = await call('saudi', 'POST', '/api/leave2/applications', { categoryCode: 'SICK', startDate: add(T, 40), endDate: add(T, 41), reason: 'Flu' });
    log('Sick leave over 1 day without a document is refused (policy rule)', !sickNo.ok && /document/.test(sickNo.error));
    const sickBad = await call('saudi', 'POST', '/api/leave2/applications', { categoryCode: 'SICK', startDate: add(T, 40), endDate: add(T, 41), reason: 'Flu', documents: [{ filename: 'x.exe', dataUri: 'data:application/x-msdownload;base64,AAAA' }] });
    log('Only PDF / image documents are accepted', !sickBad.ok && sickBad.status === 400);
    const sick = await call('saudi', 'POST', '/api/leave2/applications', { categoryCode: 'SICK', startDate: add(T, 40), endDate: add(T, 41), reason: 'Flu', documents: [{ filename: 'certificate.png', dataUri: PNG }] });
    log('Sick leave with a medical certificate is submitted', sick.ok && sick.data.application.documents.length === 1);
    const sid = sick.data.application.id, did = sick.data.application.documents[0].id;
    const dS = await call('saudi', 'GET', `/api/leave2/applications/${sid}/documents/${did}`);
    const dA = await call('ahmad', 'GET', `/api/leave2/applications/${sid}/documents/${did}`);
    const dO = await call('nasser', 'GET', `/api/leave2/applications/${sid}/documents/${did}`);
    const dM = await call('maha', 'GET', `/api/leave2/applications/${sid}/documents/${did}`);
    const dT = await call('turkey', 'GET', `/api/leave2/applications/${sid}/documents/${did}`);
    const dR = await call('rahuman', 'GET', `/api/leave2/applications/${sid}/documents/${did}`);
    log('Medical document: applicant, Accounts and Owner can open it', dS.ok && dA.ok && dO.ok && dA.data.document.dataUri === PNG);
    log('Medical document: Manager, colleague and the special approver cannot', !dM.ok && !dT.ok && !dR.ok);
    log('Every document open is in the audit log', db.prepare(`SELECT COUNT(*) n FROM audit_log WHERE action='leave2.document_open'`).get().n === 3);
    const listS = await call('saudi', 'GET', '/api/leave2/me');
    log('Lists never carry document contents', !JSON.stringify(listS.data).includes('base64'));
    const c1 = await call('saudi', 'POST', `/api/leave2/applications/${sid}/cancel`, {});
    log('Employee can cancel own pending request', c1.ok && c1.data.application.status === 'CANCELLED');

    // ============================================ staffing (K): warnings, exception, statutory never blocked
    let Y = add(T, 50); for (let i = 0; i < 30 && !(cellDb('saudi', Y) && cellDb('saudi', Y).kind === 'SHIFT' && cellDb('saudi', add(Y, 1)) && cellDb('saudi', add(Y, 1)).kind === 'SHIFT'); i++) Y = add(Y, 1);
    const working = (d) => db.prepare(`SELECT COUNT(*) n FROM roster_assignments a JOIN users u ON u.id=a.user_id WHERE u.department='Reception' AND a.work_date=? AND a.kind='SHIFT'`).get(d).n;
    db.prepare(`INSERT INTO roster_staffing_rules (dept, band, min_staff, status, approved_by, approved_at, created_at) VALUES ('Reception','ANY',?,'APPROVED','nasser',?,?)`).run(working(Y), Date.now(), Date.now());
    const A5 = await call('saudi', 'POST', '/api/leave2/applications', { categoryCode: 'ANNUAL', startDate: Y, endDate: Y, reason: 'Wedding' });
    log('Leave is never blocked by staffing at submit (warning only)', A5.ok && A5.data.application.staffing.length > 0);
    const accW = await call('ahmad', 'POST', `/api/leave2/applications/${A5.data.application.id}/approve`, {});
    log('Accounts can approve and sees the staffing warning', accW.ok && accW.data.application.staffing.some(s => s.ruleStatus === 'APPROVED'));
    const ex0 = await call('nasser', 'POST', `/api/leave2/applications/${A5.data.application.id}/approve`, {});
    log('Owner: non-statutory leave below an approved minimum needs a staffing exception reason', !ex0.ok && ex0.status === 409 && /staffing exception/.test(ex0.error));
    const ex1 = await call('nasser', 'POST', `/api/leave2/applications/${A5.data.application.id}/approve`, { staffingException: 'Turkey covers; agreed with Manager' });
    log('Owner approves with a recorded operational staffing exception', ex1.ok && ex1.data.application.status === 'APPROVED' && ex1.data.application.approvals.some(a => a.staffingException === 'Turkey covers; agreed with Manager'));
    log('Staffing exception is in the audit log', !!db.prepare(`SELECT 1 FROM audit_log WHERE action='leave2.staffing_exception'`).get());
    log('Manager is warned to arrange cover', !!db.prepare(`SELECT 1 FROM notifications WHERE user_id='maha' AND type='leave2_staffing'`).get());
    db.prepare(`UPDATE roster_staffing_rules SET min_staff=? WHERE dept='Reception'`).run(working(add(Y, 1)));
    const S2 = await call('saudi', 'POST', '/api/leave2/applications', { categoryCode: 'SICK', startDate: add(Y, 1), endDate: add(Y, 1), reason: 'Sick' });
    await call('ahmad', 'POST', `/api/leave2/applications/${S2.data.application.id}/approve`, {});
    const st2 = await call('nasser', 'POST', `/api/leave2/applications/${S2.data.application.id}/approve`, {});
    log('Statutory leave is approved even below minimum, with no exception needed', st2.ok && st2.data.application.status === 'APPROVED');
    db.prepare(`DELETE FROM roster_staffing_rules`).run();

    // ============================================ Owner cancels approved leave → roster restored
    const appr = A4.data.application.id;
    const sc = await call('saudi', 'POST', `/api/leave2/applications/${appr}/cancel`, { reason: 'changed my mind' });
    log('Employee cannot cancel or edit approved leave (403)', !sc.ok && sc.status === 403);
    const oc0 = await call('nasser', 'POST', `/api/leave2/applications/${appr}/cancel`, {});
    log('Owner cancellation needs a reason', !oc0.ok && oc0.status === 400);
    const before = db.prepare(`SELECT old_kind, old_start FROM roster_history WHERE user_id='saudi' AND work_date=? AND source LIKE 'leave:%' ORDER BY id DESC LIMIT 1`).get(add(T, 20));
    const oc = await call('nasser', 'POST', `/api/leave2/applications/${appr}/cancel`, { reason: 'Operational emergency, agreed with employee' });
    log('Owner cancels approved leave', oc.ok && oc.data.application.status === 'CANCELLED');
    log('Roster days restored to their previous values', cellDb('saudi', add(T, 20)).kind === before.old_kind && (cellDb('saudi', add(T, 20)).start || null) === (before.old_start || null));
    const b4 = (await call('saudi', 'GET', '/api/leave2/me')).data.balance;
    log('Balance restored after cancellation (ledger REVERSE); only the 1-day leave on ' + Y + ' remains', b4.upcoming === 1 && b4.available === expAvail - 1 && !!db.prepare(`SELECT 1 FROM leave_ledger WHERE app_id=? AND kind='REVERSE'`).get(appr));
    log('History of the cancelled leave is kept (nothing deleted)', db.prepare('SELECT COUNT(*) n FROM leave_app_approvals WHERE app_id=?').get(appr).n === 2);
    const aud = db.prepare(`SELECT COUNT(*) n FROM audit_log WHERE action LIKE 'leave2.%'`).get().n;
    log('Audit trail for submissions, approvals, policy, records and cancellations', aud >= 25, 'entries=' + aud);
    log('Audit never stores passwords or document data', !db.prepare(`SELECT 1 FROM audit_log WHERE detail LIKE '%LeaveTwo123%' OR detail LIKE '%base64%'`).get());

    // ============================================ UI
    for (const u of ['saudi', 'nasser', 'maha']) { await pages[u].reload({ waitUntil: 'networkidle' }); await pages[u].waitForTimeout(700); await pages[u].click('[data-tab="leave"]'); await pages[u].waitForTimeout(1500); }
    const tS = await pages.saudi.textContent('#mainArea'), tO = await pages.nasser.textContent('#mainArea'), tM = await pages.maha.textContent('#mainArea');
    log('UI: employee sees My Leave with balance cards and Apply', tS.includes('My Leave') && tS.includes('Accrued annual') && tS.includes('+ Apply for leave'));
    log('UI: Owner sees Approvals and Setup, no Apply option', tO.includes('Approvals') && tO.includes('Setup') && !tO.includes('Apply for leave'));
    log('UI: Manager sees Who is away and can apply for own leave, no Approvals', tM.includes('Who is away') && tM.includes('Apply for leave') && !tM.includes('Approvals'));

    // ============================================ rollback
    const dis = await call('nasser', 'POST', '/api/leave2/admin/enable', { enabled: false });
    const oldAgain = await call('turkey', 'POST', '/api/leave/requests', { leaveType: 'Annual Leave', fromDate: add(T, 72), toDate: add(T, 72), reason: 'old again' });
    log('Rollback: flag off → the old leave flow works again', dis.ok && dis.data.enabled === false && oldAgain.ok);
    log('Rollback keeps every application and record', db.prepare('SELECT COUNT(*) n FROM leave_applications').get().n >= 7 && db.prepare('SELECT COUNT(*) n FROM employee_employment').get().n >= 1);
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    await browser.close();
    db.close();
    process.exit(summarize() ? 1 : 0);
  }
})();
