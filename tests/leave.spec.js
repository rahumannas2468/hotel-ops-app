// Leave Request / Leave Management — end-to-end.
// Mirrors admin.spec.js's blend of real UI interaction (for the parts a
// user actually clicks/types) and page.evaluate(api(...)) calls (for
// asserting server-side permission enforcement independent of the UI —
// the spec's own requirement that every rule is backend-enforced, never
// just a hidden button).
const { chromium } = require('playwright');
const { launchOpts, readSeedPassword, login, makeLog, BASE_URL } = require('./helpers/login');

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();

  try {
    // ---- Sign in every role the workflow touches ----
    const ctxOwner = await browser.newContext();
    const pageOwner = await ctxOwner.newPage();
    await login(pageOwner, 'nasser', readSeedPassword('nasser'), 'LeaveTest123');

    const ctxSaudi = await browser.newContext(); // Reception — the requester
    const pageSaudi = await ctxSaudi.newPage();
    await login(pageSaudi, 'saudi', readSeedPassword('saudi'), 'LeaveTest123');

    const ctxAhmad = await browser.newContext(); // Accounts — stage 1 approver
    const pageAhmad = await ctxAhmad.newPage();
    await login(pageAhmad, 'ahmad', readSeedPassword('ahmad'), 'LeaveTest123');

    // ---- Owner creates a Manager account (Manager is a new role added for this feature) ----
    const mahaTemp = await pageOwner.evaluate(async () => {
      const res = await api('POST', '/api/users', { name: 'Maha Manager', username: 'maha', role: 'Manager' });
      return res.tempPassword;
    });
    log('Owner can create a Manager-role user (new role for Leave stage 2)', !!mahaTemp);
    const ctxMaha = await browser.newContext();
    const pageMaha = await ctxMaha.newPage();
    await login(pageMaha, 'maha', mahaTemp, 'LeaveTest123');

    // ---- UI: LEAVE nav tab is visible, Reception can open Request Leave ----
    log('Reception sees the LEAVE nav tab', await pageSaudi.locator('#navLeaveBtn').isVisible());
    await pageSaudi.click('[data-tab="leave"]');
    await pageSaudi.waitForTimeout(400);
    const hubTextSaudi = await pageSaudi.textContent('#mainArea');
    log('Reception\'s Leave hub offers Request Leave and My Requests', hubTextSaudi.includes('Request Leave') && hubTextSaudi.includes('My Requests'));
    log('Reception\'s Leave hub does NOT offer Approvals (not an approver role)', !hubTextSaudi.includes('Approvals'));

    await pageSaudi.click('.admin-hub-card:has-text("Request Leave")');
    await pageSaudi.waitForTimeout(300);
    await pageSaudi.click('.chip:has-text("Annual Leave")');
    await pageSaudi.fill('input[type="date"] >> nth=0', '2026-10-10');
    await pageSaudi.fill('input[type="date"] >> nth=1', '2026-10-15');
    await pageSaudi.waitForTimeout(200);
    const formText = await pageSaudi.textContent('#mainArea');
    log('Days is auto-calculated (10 -> 15 Oct inclusive = 6 Days)', formText.includes('6 Days'));

    // ---- Regression guard: the exact bug class fixed earlier this project
    // for Task Type Management's Name field (a full innerHTML rebuild on
    // every keystroke silently closing the mobile keyboard). Must use real
    // per-character keystrokes (pressSequentially), not .fill() — .fill()
    // sets the whole value in one shot and would never have caught that
    // bug. Also waits past one 8s background-poll tick mid-typing to prove
    // refreshData()'s typingInLeaveForm guard holds too. ----
    const reasonInput = pageSaudi.locator('#leaveReasonInput');
    await reasonInput.click();
    // A full rebuild creates a brand new <textarea>, which would NOT carry
    // this expando forward — its survival proves the node itself was
    // never replaced.
    await reasonInput.evaluate(el => { el._focusMarker = 'stable'; });
    await reasonInput.pressSequentially('Family event back home', { delay: 40 });
    await pageSaudi.waitForTimeout(8300); // span a background poll tick mid-typing-session
    await reasonInput.pressSequentially(', need to travel', { delay: 40 });
    const typedReason = await reasonInput.inputValue();
    log('Typing the Reason character-by-character (spanning a background poll tick) produces the full string uninterrupted', typedReason === 'Family event back home, need to travel', 'got=' + JSON.stringify(typedReason));
    const reasonMarkerSurvived = await reasonInput.evaluate(el => el._focusMarker === 'stable').catch(() => false);
    log('The Reason textarea\'s DOM node is never replaced while typing', reasonMarkerSurvived);
    const reasonStillFocused = await pageSaudi.evaluate(() => document.activeElement && document.activeElement.id === 'leaveReasonInput');
    log('The Reason textarea still has keyboard focus after typing', reasonStillFocused);
    const submitBtnEnabledLive = await pageSaudi.evaluate(() => !document.getElementById('leaveSubmitBtn').disabled);
    log('SUBMIT REQUEST becomes enabled live as soon as Reason is non-empty (no re-render needed)', submitBtnEnabledLive);

    await pageSaudi.click('button:has-text("SUBMIT REQUEST")');
    await pageSaudi.waitForTimeout(600);
    const mineText = await pageSaudi.textContent('#mainArea');
    log('After submitting, My Requests shows the new request as PENDING APPROVAL', /Annual Leave/.test(mineText) && /PENDING APPROVAL/.test(mineText));

    // Get its id via API for the rest of the flow
    const leaveId = await pageSaudi.evaluate(async () => {
      const res = await api('GET', '/api/leave/requests/mine');
      return res.leaveRequests[0].id;
    });

    // ---- Permission enforcement (server-level, independent of the UI) ----
    const saudiSelfApprove = await pageSaudi.evaluate(async (id) => {
      try { await api('POST', '/api/leave/requests/' + id + '/approve', {}); return 'allowed'; }
      catch (e) { return e.status; }
    }, leaveId);
    log('Reception (non-approver role) gets 403 calling the approve API directly', saudiSelfApprove === 403, 'got=' + saudiSelfApprove);

    const managerTooEarly = await pageMaha.evaluate(async (id) => {
      try { await api('POST', '/api/leave/requests/' + id + '/approve', {}); return 'allowed'; }
      catch (e) { return e.status; }
    }, leaveId);
    log('Manager cannot approve before Accounts has (409, not their turn)', managerTooEarly === 409, 'got=' + managerTooEarly);

    // ---- Accounts approves stage 1 (via the UI) ----
    await pageAhmad.click('[data-tab="leave"]');
    await pageAhmad.waitForTimeout(400);
    const ahmadHub = await pageAhmad.textContent('#mainArea');
    await pageAhmad.click('.admin-hub-card:has-text("Approvals")');
    await pageAhmad.waitForTimeout(400);
    const approvalsText = await pageAhmad.textContent('#mainArea');
    log('Accounts sees the Reception employee\'s request in the Approvals queue', approvalsText.includes('SaUdi') && approvalsText.includes('Annual Leave'));
    await pageAhmad.click('.leave-card:has-text("SaUdi")');
    await pageAhmad.waitForTimeout(400);
    await pageAhmad.click('button:has-text("APPROVE")');
    await pageAhmad.waitForTimeout(500);
    const afterAccounts = await pageAhmad.evaluate(async (id) => (await api('GET', '/api/leave/requests/' + id)).leaveRequest, leaveId);
    log('After Accounts approves: Accounts=APPROVED, overall=IN_REVIEW', afterAccounts.accounts.status === 'APPROVED' && afterAccounts.status === 'IN_REVIEW');

    const ahmadDoubleApprove = await pageAhmad.evaluate(async (id) => {
      try { await api('POST', '/api/leave/requests/' + id + '/approve', {}); return 'allowed'; }
      catch (e) { return e.status; }
    }, leaveId);
    log('Accounts cannot approve a second time (already resolved their stage)', ahmadDoubleApprove === 409, 'got=' + ahmadDoubleApprove);

    // ---- Manager approves stage 2 (via UI) ----
    await pageMaha.click('[data-tab="leave"]');
    await pageMaha.waitForTimeout(400);
    await pageMaha.click('.admin-hub-card:has-text("Approvals")');
    await pageMaha.waitForTimeout(400);
    await pageMaha.click('.leave-card:has-text("SaUdi")');
    await pageMaha.waitForTimeout(400);
    await pageMaha.click('button:has-text("APPROVE")');
    await pageMaha.waitForTimeout(500);

    // ---- Owner/Admin gives final approval (via UI) ----
    await pageOwner.click('[data-tab="leave"]');
    await pageOwner.waitForTimeout(400);
    const ownerHub = await pageOwner.textContent('#mainArea');
    log('Owner/Admin\'s Leave hub offers All Leave Requests, Leave Types, and Leave Reports', ownerHub.includes('All Leave Requests') && ownerHub.includes('Leave Types') && ownerHub.includes('Leave Reports'));
    log('Accounts\' Leave hub offers both Request Leave and Approvals (Accounts is also a requester role)', ahmadHub.includes('Approvals') && ahmadHub.includes('Request Leave'));
    await pageOwner.click('.admin-hub-card:has-text("Approvals")');
    await pageOwner.waitForTimeout(400);
    await pageOwner.click('.leave-card:has-text("SaUdi")');
    await pageOwner.waitForTimeout(400);
    await pageOwner.click('button:has-text("APPROVE")');
    await pageOwner.waitForTimeout(500);

    const finalState = await pageOwner.evaluate(async (id) => (await api('GET', '/api/leave/requests/' + id)).leaveRequest, leaveId);
    log('Final status is APPROVED only after all 3 stages approved', finalState.status === 'APPROVED' && finalState.accounts.status === 'APPROVED' && finalState.manager.status === 'APPROVED' && finalState.owner.status === 'APPROVED');

    // ---- Employee sees their own final status ----
    // (pageSaudi is still parked on the My Requests screen from earlier in
    // this spec — clicking the LEAVE nav tab again returns to whichever
    // sub-screen was last open, same as the existing Admin/Reports tabs
    // already behave, so re-open My Requests explicitly to force a fresh
    // fetch rather than relying on the nav click alone.)
    await pageSaudi.evaluate(() => App.leaveOpenMine());
    await pageSaudi.waitForTimeout(400);
    const mineFinal = await pageSaudi.textContent('#mainArea');
    log('Reception sees their own request as APPROVED in My Requests', /APPROVED/.test(mineFinal));

    // ---- Rejection flow (reason required, employee sees it) ----
    const leaveId2 = await pageSaudi.evaluate(async () => {
      const res = await api('POST', '/api/leave/requests', { leaveType: 'Sick Leave', fromDate: '2026-11-01', toDate: '2026-11-01', reason: 'Not feeling well' });
      return res.leaveRequest.id;
    });
    const rejectNoReason = await pageAhmad.evaluate(async (id) => {
      try { await api('POST', '/api/leave/requests/' + id + '/reject', {}); return 'allowed'; }
      catch (e) { return e.status; }
    }, leaveId2);
    log('Rejecting without a reason is refused (400)', rejectNoReason === 400, 'got=' + rejectNoReason);
    await pageAhmad.evaluate(async (id) => { await api('POST', '/api/leave/requests/' + id + '/reject', { reason: 'Insufficient notice' }); }, leaveId2);
    const rejected = await pageSaudi.evaluate(async (id) => (await api('GET', '/api/leave/requests/' + id)).leaveRequest, leaveId2);
    log('Employee can see rejection reason + who rejected it', rejected.status === 'REJECTED' && rejected.rejectedReason === 'Insufficient notice' && rejected.rejectedBy === 'ahmad');

    // ---- Cancellation rules ----
    const leaveId3 = await pageSaudi.evaluate(async () => {
      const res = await api('POST', '/api/leave/requests', { leaveType: 'Unpaid Leave', fromDate: '2026-12-01', toDate: '2026-12-02', reason: 'Personal' });
      return res.leaveRequest.id;
    });
    const cancelResult = await pageSaudi.evaluate(async (id) => (await api('POST', '/api/leave/requests/' + id + '/cancel', {})).leaveRequest.status, leaveId3);
    log('Employee can cancel their own still-pending request', cancelResult === 'CANCELLED');
    const cancelAgain = await pageSaudi.evaluate(async (id) => {
      try { await api('POST', '/api/leave/requests/' + id + '/cancel', {}); return 'allowed'; }
      catch (e) { return e.status; }
    }, leaveId3);
    log('Cancelling an already-cancelled request is refused (409)', cancelAgain === 409, 'got=' + cancelAgain);
    const otherCancelsSaudis = await pageAhmad.evaluate(async (id) => {
      try { await api('POST', '/api/leave/requests/' + id + '/cancel', {}); return 'allowed'; }
      catch (e) { return e.status; }
    }, leaveId2);
    log('A different employee cannot cancel someone else\'s request (403)', otherCancelsSaudis === 403, 'got=' + otherCancelsSaudis);

    // ---- Unauthorized access to Admin/Reports/Leave Types (403) ----
    const ahmadAdminView = await pageAhmad.evaluate(async () => { try { await api('GET', '/api/leave/admin'); return 'allowed'; } catch (e) { return e.status; } });
    log('Non-Owner/Admin gets 403 from the full Leave Management admin API', ahmadAdminView === 403, 'got=' + ahmadAdminView);
    const mahaLeaveTypeAdd = await pageMaha.evaluate(async () => { try { await api('POST', '/api/admin/leave-types', { name: 'Hajj Leave' }); return 'allowed'; } catch (e) { return e.status; } });
    log('Non-Owner/Admin gets 403 adding a Leave Type', mahaLeaveTypeAdd === 403, 'got=' + mahaLeaveTypeAdd);

    // ---- Owner/Admin: Leave Types management (UI) ----
    // (pageOwner is parked on the Approvals screen from earlier — same
    // note as pageSaudi above: force back to the hub explicitly.)
    await pageOwner.evaluate(() => App.leaveGoHub());
    await pageOwner.waitForTimeout(300);
    await pageOwner.click('.admin-hub-card:has-text("Leave Types")');
    await pageOwner.waitForTimeout(400);
    await pageOwner.fill('#leaveTypeNameInput', 'Hajj Leave');
    await pageOwner.click('button:has-text("ADD LEAVE TYPE")');
    await pageOwner.waitForTimeout(500);
    const typesText = await pageOwner.textContent('#mainArea');
    log('Owner/Admin can add a new Leave Type from the UI (extensible, not hardcoded)', typesText.includes('Hajj Leave'));
    const constantsAfter = await pageOwner.evaluate(async () => (await (await fetch('/api/constants')).json()).leaveTypes);
    log('The new Leave Type is immediately available to /api/constants (no redeploy needed)', constantsAfter.includes('Hajj Leave'));

    // ---- Owner/Admin: All Leave Requests view + filters ----
    await pageOwner.evaluate(() => App.leaveGoHub());
    await pageOwner.waitForTimeout(300);
    await pageOwner.click('.admin-hub-card:has-text("All Leave Requests")');
    await pageOwner.waitForTimeout(400);
    const adminListText = await pageOwner.textContent('#mainArea');
    log('Owner/Admin\'s All Leave Requests shows requests from multiple employees', /SaUdi/.test(adminListText));
    await pageOwner.click('.chip:has-text("REJECTED")');
    await pageOwner.waitForTimeout(400);
    const filteredText = await pageOwner.textContent('#mainArea');
    log('Filtering by REJECTED status narrows the list to the rejected Sick Leave request', /Sick Leave/.test(filteredText) && !/Unpaid Leave/.test(filteredText));

    // ---- Owner/Admin: Reports (department summary) ----
    await pageOwner.evaluate(() => App.leaveGoHub());
    await pageOwner.waitForTimeout(300);
    await pageOwner.click('.admin-hub-card:has-text("Leave Reports")');
    await pageOwner.waitForTimeout(500);
    const reportsText = await pageOwner.textContent('#mainArea');
    log('Leave Reports (Department view) shows at least one department\'s summary', /requests/.test(reportsText));

    // ---- Notifications: employee has unread entries after approve/reject ----
    const notif = await pageSaudi.evaluate(async () => await api('GET', '/api/leave/notifications'));
    log('Employee has Leave notifications for the approved + rejected requests', notif.notifications.length >= 2);

    // ---- Existing features still work (regression guard) ----
    await pageOwner.click('[data-tab="admin"]');
    await pageOwner.waitForTimeout(400);
    const adminHubStillWorks = await pageOwner.textContent('#mainArea');
    log('Existing Admin hub (Task Types, Floors, Users, etc.) still renders fine', adminHubStillWorks.includes('User Management') && adminHubStillWorks.includes('Task Type Management'));
    await pageOwner.click('[data-tab="tasks"]');
    await pageOwner.waitForTimeout(400);
    log('Existing Tasks tab still renders fine', await pageOwner.locator('#mainArea').isVisible());
    await pageOwner.click('[data-tab="reports"]');
    await pageOwner.waitForTimeout(600);
    const reportsStillWork = await pageOwner.evaluate(async () => { const r = await api('GET', '/api/reports/summary?period=daily'); return !!r.report; });
    log('Existing Task Reports API still works and is unaffected by Leave data', reportsStillWork);

  } catch (e) {
    log('UNEXPECTED EXCEPTION', false, e.stack || String(e));
  } finally {
    await browser.close();
  }

  const failures = summarize();
  process.exit(failures ? 1 : 0);
})();
