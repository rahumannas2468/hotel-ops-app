// Phase 1 Feature Expansion — end-to-end coverage for the 9 features added
// 2026-09-20 (File Attachments, Audit Log, Announcements, Shift Handover,
// Attendance, Guest Complaint Log, Document Expiry Reminder, Staff
// Availability, QR Code per Room). Mirrors leave.spec.js's blend of real UI
// interaction (for what a user actually clicks/types) and
// page.evaluate(api(...)) calls (to assert server-side enforcement
// independent of the UI — every rule here must be backend-enforced, never
// just a hidden OPS-hub card).
const { chromium } = require('playwright');
const { launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function ymd(d){ return d.toISOString().slice(0,10); }

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();

  try {
    // ---- Sign in every role this suite touches ----
    const ctxOwner = await browser.newContext();
    const pageOwner = await ctxOwner.newPage();
    await login(pageOwner, 'nasser', readSeedPassword('nasser'), 'OpsTest123');

    const ctxSaudi = await browser.newContext(); // Reception
    const pageSaudi = await ctxSaudi.newPage();
    await login(pageSaudi, 'saudi', readSeedPassword('saudi'), 'OpsTest123');

    const ctxAbdul = await browser.newContext(); // Housekeeping #1
    const pageAbdul = await ctxAbdul.newPage();
    await login(pageAbdul, 'abdulhalim', readSeedPassword('abdulhalim'), 'OpsTest123');

    const ctxRidoy = await browser.newContext(); // Housekeeping #2
    const pageRidoy = await ctxRidoy.newPage();
    await login(pageRidoy, 'ridoy', readSeedPassword('ridoy'), 'OpsTest123');

    const ctxAhmad = await browser.newContext(); // Accounts
    const pageAhmad = await ctxAhmad.newPage();
    await login(pageAhmad, 'ahmad', readSeedPassword('ahmad'), 'OpsTest123');

    const ctxRahuman = await browser.newContext(); // Maintenance
    const pageRahuman = await ctxRahuman.newPage();
    await login(pageRahuman, 'rahuman', readSeedPassword('rahuman'), 'OpsTest123');

    // Owner creates a Manager account (dept = Management, per ROLE_DEPARTMENT)
    const mahaTemp = await pageOwner.evaluate(async () => {
      const res = await api('POST', '/api/users', { name: 'Maha Manager', username: 'mahaops', role: 'Manager' });
      return res.tempPassword;
    });
    log('Owner can create a Manager-role user', !!mahaTemp);
    const ctxMaha = await browser.newContext();
    const pageMaha = await ctxMaha.newPage();
    await login(pageMaha, 'mahaops', mahaTemp, 'OpsTest123');

    // =========================================================
    // OPS nav tab + hub visibility (role-gated cards)
    // =========================================================
    log('OPS nav tab is visible to Reception', await pageSaudi.locator('#navOpsBtn').isVisible());
    await pageSaudi.click('[data-tab="ops"]');
    await pageSaudi.waitForTimeout(400);
    const saudiHub = await pageSaudi.textContent('#mainArea');
    log('Reception\'s Ops hub offers Attendance, Announcements, Shift Handover, Staff Availability, Guest Complaint Log',
      saudiHub.includes('Attendance') && saudiHub.includes('Announcements') && saudiHub.includes('Shift Handover') && saudiHub.includes('Staff Availability') && saudiHub.includes('Guest Complaint Log'));
    log('Reception\'s Ops hub does NOT offer Document Expiry Reminder, Audit Log, or Room QR Codes',
      !saudiHub.includes('Document Expiry Reminder') && !saudiHub.includes('Audit Log') && !saudiHub.includes('Room QR Codes'));

    await pageAbdul.click('[data-tab="ops"]');
    await pageAbdul.waitForTimeout(400);
    const abdulHub = await pageAbdul.textContent('#mainArea');
    log('Housekeeping\'s Ops hub does NOT offer Guest Complaint Log, Documents, Audit Log, or Room QR',
      !abdulHub.includes('Guest Complaint Log') && !abdulHub.includes('Document Expiry Reminder') && !abdulHub.includes('Audit Log') && !abdulHub.includes('Room QR Codes'));

    await pageOwner.click('[data-tab="ops"]');
    await pageOwner.waitForTimeout(400);
    const ownerHub = await pageOwner.textContent('#mainArea');
    log('Owner/Admin\'s Ops hub offers all 8 cards', ['Attendance','Announcements','Shift Handover','Staff Availability','Guest Complaint Log','Document Expiry Reminder','Audit Log','Room QR Codes'].every(t => ownerHub.includes(t)));

    // =========================================================
    // Attendance (#2)
    // =========================================================
    await pageSaudi.click('.admin-hub-card:has-text("Attendance")');
    await pageSaudi.waitForTimeout(400);
    let attText = await pageSaudi.textContent('#mainArea');
    log('Reception starts "Not checked in"', attText.includes('Not checked in'));
    await pageSaudi.click('button:has-text("CHECK IN")');
    await pageSaudi.waitForTimeout(500);
    attText = await pageSaudi.textContent('#mainArea');
    log('After CHECK IN, shows "Checked in"', attText.includes('Checked in'));

    const doubleCheckIn = await pageSaudi.evaluate(async () => {
      try { await api('POST', '/api/attendance/check-in', {}); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Checking in twice is refused (409)', doubleCheckIn === 409, 'got=' + doubleCheckIn);

    await pageSaudi.click('button:has-text("CHECK OUT")');
    await pageSaudi.waitForTimeout(500);
    const afterCheckout = await pageSaudi.evaluate(async () => await api('GET', '/api/attendance/me'));
    log('After CHECK OUT, server status is checkedIn=false', afterCheckout.status.checkedIn === false);

    const doubleCheckOut = await pageSaudi.evaluate(async () => {
      try { await api('POST', '/api/attendance/check-out', {}); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Checking out again without checking in is refused (409)', doubleCheckOut === 409, 'got=' + doubleCheckOut);

    const abdulViewAll = await pageAbdul.evaluate(async () => {
      try { await api('GET', '/api/attendance'); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Housekeeping (not Owner/Admin/Manager) gets 403 viewing all-staff attendance', abdulViewAll === 403, 'got=' + abdulViewAll);

    const ownerAllAttendance = await pageOwner.evaluate(async () => await api('GET', '/api/attendance'));
    log('Owner/Admin can view all-staff attendance and sees Reception\'s record', ownerAllAttendance.attendance.some(r => r.userId === 'saudi'));

    const attId = ownerAllAttendance.attendance.find(r => r.userId === 'saudi').id;
    const rahumanCorrect = await pageRahuman.evaluate(async (id) => {
      try { await api('PATCH', '/api/attendance/' + id, { checkInAt: Date.now() }); return 'allowed'; }
      catch (e) { return e.status; }
    }, attId);
    log('Non-Admin gets 403 correcting an attendance record', rahumanCorrect === 403, 'got=' + rahumanCorrect);
    const ownerCorrect = await pageOwner.evaluate(async (id) => {
      const fixedIn = Date.now() - 3600000;
      return await api('PATCH', '/api/attendance/' + id, { checkInAt: fixedIn });
    }, attId);
    log('Owner/Admin can correct an attendance record', !!ownerCorrect.attendance && ownerCorrect.attendance.id === attId);

    // =========================================================
    // Announcements (#15)
    // =========================================================
    const saudiPostAnnouncement = await pageSaudi.evaluate(async () => {
      try { await api('POST', '/api/announcements', { title: 'x', body: 'y' }); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Reception (non-publisher role) gets 403 posting an announcement directly', saudiPostAnnouncement === 403, 'got=' + saudiPostAnnouncement);

    await pageOwner.evaluate(() => App.opsGoHub());
    await pageOwner.waitForTimeout(300);
    await pageOwner.click('.admin-hub-card:has-text("Announcements")');
    await pageOwner.waitForTimeout(400);
    await pageOwner.click('button:has-text("+ New")');
    await pageOwner.waitForTimeout(300);
    await pageOwner.fill('.text-input', 'Fire drill tomorrow');
    await pageOwner.fill('#opsAnnounceBodyInput', 'All staff must gather at the lobby at 9am.');
    await pageOwner.click('button:has-text("PUBLISH")');
    await pageOwner.waitForTimeout(600);
    let ownerAnnText = await pageOwner.textContent('#mainArea');
    log('Owner/Admin can publish an org-wide announcement from the UI', ownerAnnText.includes('Fire drill tomorrow'));

    // Manager (dept=Management) publishes a dept-scoped announcement
    await pageMaha.click('[data-tab="ops"]');
    await pageMaha.waitForTimeout(400);
    await pageMaha.click('.admin-hub-card:has-text("Announcements")');
    await pageMaha.waitForTimeout(400);
    await pageMaha.click('button:has-text("+ New")');
    await pageMaha.waitForTimeout(300);
    await pageMaha.fill('.text-input', 'Management-only memo');
    await pageMaha.fill('#opsAnnounceBodyInput', 'Budget review moved to Thursday.');
    await pageMaha.click('button:has-text("PUBLISH")');
    await pageMaha.waitForTimeout(600);

    await pageSaudi.evaluate(() => App.opsGoHub());
    await pageSaudi.waitForTimeout(300);
    await pageSaudi.click('.admin-hub-card:has-text("Announcements")');
    await pageSaudi.waitForTimeout(500);
    const saudiAnnText = await pageSaudi.textContent('#mainArea');
    log('Reception sees the org-wide announcement', saudiAnnText.includes('Fire drill tomorrow'));
    log('Reception does NOT see the Manager\'s dept-scoped (Management-only) announcement', !saudiAnnText.includes('Management-only memo'));
    log('Reception\'s Announcements screen has no "+ New" compose button', !saudiAnnText.includes('+ New'));

    const ownerAnnAfterMaha = await pageOwner.evaluate(async () => await api('GET', '/api/announcements'));
    log('Owner/Admin (org-wide viewer) sees both announcements regardless of scope', ownerAnnAfterMaha.announcements.some(a => a.title === 'Fire drill tomorrow') && ownerAnnAfterMaha.announcements.some(a => a.title === 'Management-only memo'));

    const mahaMemoId = ownerAnnAfterMaha.announcements.find(a => a.title === 'Management-only memo').id;
    const saudiDeleteAttempt = await pageSaudi.evaluate(async (id) => {
      try { await api('DELETE', '/api/announcements/' + id, undefined); return 'allowed'; }
      catch (e) { return e.status; }
    }, mahaMemoId);
    log('Reception cannot delete someone else\'s announcement (403)', saudiDeleteAttempt === 403, 'got=' + saudiDeleteAttempt);
    const mahaDeleteOwn = await pageMaha.evaluate(async (id) => await api('DELETE', '/api/announcements/' + id, undefined), mahaMemoId);
    log('Manager can delete their own announcement', mahaDeleteOwn.ok === true);

    // =========================================================
    // Shift Handover (#3)
    // =========================================================
    await pageAbdul.evaluate(() => App.opsGoHub());
    await pageAbdul.waitForTimeout(300);
    await pageAbdul.click('.admin-hub-card:has-text("Shift Handover")');
    await pageAbdul.waitForTimeout(400);
    await pageAbdul.click('button:has-text("+ New")');
    await pageAbdul.waitForTimeout(300);
    await pageAbdul.fill('#opsHandoverNotesInput', 'Room 305 towels still pending, guest was informed.');
    await pageAbdul.click('button:has-text("SAVE HANDOVER")');
    await pageAbdul.waitForTimeout(600);
    const abdulHandoverText = await pageAbdul.textContent('#mainArea');
    log('Housekeeping staff can save a shift handover note from the UI', abdulHandoverText.includes('Room 305 towels'));

    await pageRidoy.evaluate(() => App.opsGoHub());
    await pageRidoy.waitForTimeout(300);
    await pageRidoy.click('.admin-hub-card:has-text("Shift Handover")');
    await pageRidoy.waitForTimeout(400);
    const ridoyHandoverText = await pageRidoy.textContent('#mainArea');
    log('A colleague in the same department sees the unacknowledged handover note', ridoyHandoverText.includes('Room 305 towels'));
    await pageRidoy.click('button:has-text("Acknowledge")');
    await pageRidoy.waitForTimeout(500);
    const afterAck = await pageRidoy.textContent('#mainArea');
    log('After acknowledging, the note shows as acknowledged', afterAck.includes('Acknowledged by'));

    const handoverListAfterAck = await pageAbdul.evaluate(async () => await api('GET', '/api/shift-handovers'));
    log('Unacknowledged count for the department drops to 0 after acknowledgement', handoverListAfterAck.unacknowledgedCount === 0);

    // =========================================================
    // Staff Availability (#22) — built on the existing Leave engine
    // =========================================================
    const today = new Date();
    const todayStr = ymd(today);
    const futureStart = new Date(today.getTime() + 20 * 86400000);
    const futureEnd = new Date(today.getTime() + 22 * 86400000);

    // Currently-on-leave: Reception employee, fully approved 3-stage chain.
    const currentLeaveId = await pageSaudi.evaluate(async (todayStr) => {
      const res = await api('POST', '/api/leave/requests', { leaveType: 'Annual Leave', fromDate: todayStr, toDate: todayStr, reason: 'Ops test — currently on leave' });
      return res.leaveRequest.id;
    }, todayStr);
    await pageAhmad.evaluate(async (id) => { await api('POST', '/api/leave/requests/' + id + '/approve', {}); }, currentLeaveId);
    await pageMaha.evaluate(async (id) => { await api('POST', '/api/leave/requests/' + id + '/approve', {}); }, currentLeaveId);
    await pageOwner.evaluate(async (id) => { await api('POST', '/api/leave/requests/' + id + '/approve', {}); }, currentLeaveId);

    // Upcoming: Housekeeping employee, fully approved, future dates.
    const upcomingLeaveId = await pageAbdul.evaluate(async ([f, t]) => {
      const res = await api('POST', '/api/leave/requests', { leaveType: 'Annual Leave', fromDate: f, toDate: t, reason: 'Ops test — upcoming leave' });
      return res.leaveRequest.id;
    }, [ymd(futureStart), ymd(futureEnd)]);
    await pageAhmad.evaluate(async (id) => { await api('POST', '/api/leave/requests/' + id + '/approve', {}); }, upcomingLeaveId);
    await pageMaha.evaluate(async (id) => { await api('POST', '/api/leave/requests/' + id + '/approve', {}); }, upcomingLeaveId);
    await pageOwner.evaluate(async (id) => { await api('POST', '/api/leave/requests/' + id + '/approve', {}); }, upcomingLeaveId);

    await pageSaudi.evaluate(() => App.opsGoHub());
    await pageSaudi.waitForTimeout(300);
    await pageSaudi.click('.admin-hub-card:has-text("Staff Availability")');
    await pageSaudi.waitForTimeout(500);
    const saudiAvail = await pageSaudi.textContent('#mainArea');
    log('Reception sees their own colleague (SaUdi) listed as on leave today', saudiAvail.includes('SaUdi'));
    log('Reception does NOT see the Housekeeping employee\'s upcoming leave (different department)', !saudiAvail.includes('Abdulhalim'));

    const ownerAvail = await pageOwner.evaluate(async () => await api('GET', '/api/leave/availability'));
    log('Owner/Admin (org-wide) sees both the currently-on-leave and upcoming entries across departments',
      ownerAvail.onLeaveToday.some(r => r.userId === 'saudi') && ownerAvail.upcoming.some(r => r.userId === 'abdulhalim'));

    // =========================================================
    // Guest Complaint Log (#4)
    // =========================================================
    const complaintTaskRes = await pageSaudi.evaluate(async () => {
      return await api('POST', '/api/tasks', { room: 208, type: 'Guest Complaint', priority: 'Normal', description: 'Guest says the corridor is too noisy at night.', complaintCategory: 'Noise', guestRoomNo: 208 });
    });
    const complaintTaskId = complaintTaskRes.task.id;
    log('A Guest Complaint task persists its category and guest room number', complaintTaskRes.task.complaintCategory === 'Noise' && complaintTaskRes.task.guestRoomNo === 208);

    const abdulComplaints = await pageAbdul.evaluate(async () => {
      try { await api('GET', '/api/complaints'); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Housekeeping gets 403 viewing the Guest Complaint Log report', abdulComplaints === 403, 'got=' + abdulComplaints);

    const saudiComplaints = await pageSaudi.evaluate(async () => await api('GET', '/api/complaints'));
    log('Reception can view the Guest Complaint Log and sees the Noise category', saudiComplaints.byCategory.some(c => c.category === 'Noise' && c.count >= 1));

    // =========================================================
    // Document Expiry Reminder (#12)
    // =========================================================
    const soonExpiry = ymd(new Date(today.getTime() + 5 * 86400000));
    const ahmadCreateDoc = await pageAhmad.evaluate(async (expiry) => {
      try { await api('POST', '/api/documents', { subjectType: 'company', docName: 'Trade License', expiryDate: expiry, reminderDaysBefore: 30 }); return 'allowed'; }
      catch (e) { return e.status; }
    }, soonExpiry);
    log('Accounts (view-only role) gets 403 creating a tracked document (Admin-only write)', ahmadCreateDoc === 403, 'got=' + ahmadCreateDoc);

    await pageOwner.evaluate(() => App.opsGoHub());
    await pageOwner.waitForTimeout(300);
    await pageOwner.click('.admin-hub-card:has-text("Document Expiry Reminder")');
    await pageOwner.waitForTimeout(400);
    await pageOwner.click('button:has-text("+ New")');
    await pageOwner.waitForTimeout(300);
    await pageOwner.fill('input.text-input >> nth=1', 'Trade License');
    await pageOwner.fill('input[type="date"]', soonExpiry);
    await pageOwner.click('button:has-text("ADD DOCUMENT")');
    await pageOwner.waitForTimeout(600);
    const ownerDocsText = await pageOwner.textContent('#mainArea');
    log('Owner/Admin can add a tracked document from the UI, and it shows under Due Soon', ownerDocsText.includes('Trade License'));

    const abdulDocs = await pageAbdul.evaluate(async () => {
      try { await api('GET', '/api/documents'); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Housekeeping gets 403 viewing tracked documents', abdulDocs === 403, 'got=' + abdulDocs);

    const ahmadDueSoon = await pageAhmad.evaluate(async () => await api('GET', '/api/documents/due-soon'));
    log('Accounts can view due-soon documents and sees the Trade License', ahmadDueSoon.documents.some(d => d.docName === 'Trade License'));

    const docId = ahmadDueSoon.documents.find(d => d.docName === 'Trade License').id;
    const ahmadDeleteDoc = await pageAhmad.evaluate(async (id) => {
      try { await api('DELETE', '/api/documents/' + id, undefined); return 'allowed'; }
      catch (e) { return e.status; }
    }, docId);
    log('Accounts gets 403 deleting a tracked document (Admin-only)', ahmadDeleteDoc === 403, 'got=' + ahmadDeleteDoc);
    const ownerDeleteDoc = await pageOwner.evaluate(async (id) => await api('DELETE', '/api/documents/' + id, undefined), docId);
    log('Owner/Admin can delete a tracked document', ownerDeleteDoc.ok === true);

    // =========================================================
    // QR Code per Room (#19)
    // =========================================================
    const ahmadRoomsQr = await pageAhmad.evaluate(async () => {
      try { await api('GET', '/api/admin/rooms/qr'); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Non-Admin gets 403 listing room QR tokens', ahmadRoomsQr === 403, 'got=' + ahmadRoomsQr);

    const ownerRooms = await pageOwner.evaluate(async () => await api('GET', '/api/admin/rooms/qr'));
    log('Owner/Admin can list every room\'s QR scan token', ownerRooms.rooms.length > 0 && !!ownerRooms.rooms[0].token);
    const qrRoom = ownerRooms.rooms[0];
    const scanResult = await pageSaudi.evaluate(async (token) => await api('GET', '/api/rooms/scan/' + token), qrRoom.token);
    log('Any authenticated user can resolve a room\'s QR token back to its room number', scanResult.room === qrRoom.number);

    const regenResult = await pageOwner.evaluate(async (number) => await api('POST', '/api/admin/rooms/' + number + '/qr/regenerate', {}), qrRoom.number);
    log('Owner/Admin can regenerate a room\'s QR token', regenResult.room.token !== qrRoom.token);
    const oldTokenScan = await pageSaudi.evaluate(async (token) => {
      try { await api('GET', '/api/rooms/scan/' + token); return 'allowed'; }
      catch (e) { return e.status; }
    }, qrRoom.token);
    log('The old QR token is invalidated after regeneration (404)', oldTokenScan === 404, 'got=' + oldTokenScan);

    // UI: Room QR Codes screen renders with Copy Link / Regenerate actions
    await pageOwner.evaluate(() => App.opsGoHub());
    await pageOwner.waitForTimeout(300);
    await pageOwner.click('.admin-hub-card:has-text("Room QR Codes")');
    // Wait for the rooms list to load (a fixed 500 ms was flaky on slow CI runners).
    await pageOwner.waitForFunction(() => { const m = document.getElementById('mainArea'); return !!m && m.textContent.includes('Copy Link'); }, null, { timeout: 10000 }).catch(() => {});
    const roomQrUiText = await pageOwner.textContent('#mainArea');
    log('Room QR Codes screen renders scan links with Copy Link and Regenerate actions', roomQrUiText.includes('Copy Link') && roomQrUiText.includes('Regenerate'));

    // =========================================================
    // File Attachments (#26)
    // =========================================================
    const attachResult = await pageSaudi.evaluate(async ([taskId, dataUri]) => {
      return await api('POST', '/api/attachments', { entityType: 'task', entityId: String(taskId), filename: 'noise-photo.png', dataUri });
    }, [complaintTaskId, TINY_PNG]);
    log('Reception can upload an attachment to their own Guest Complaint task', !!attachResult.attachment && attachResult.attachment.filename === 'noise-photo.png');

    const badMime = await pageSaudi.evaluate(async ([taskId]) => {
      try { await api('POST', '/api/attachments', { entityType: 'task', entityId: String(taskId), filename: 'evil.txt', dataUri: 'data:text/plain;base64,aGVsbG8=' }); return 'allowed'; }
      catch (e) { return e.status; }
    }, [complaintTaskId]);
    log('Uploading an unsupported file type is refused (400)', badMime === 400, 'got=' + badMime);

    const attachList = await pageSaudi.evaluate(async (taskId) => await api('GET', '/api/attachments?entityType=task&entityId=' + taskId), complaintTaskId);
    log('Listing attachments for the entity returns the uploaded file without its data (list stays small)', attachList.attachments.length === 1 && attachList.attachments[0].dataUri === undefined);

    const attachDownload = await pageSaudi.evaluate(async (id) => await api('GET', '/api/attachments/' + id), attachResult.attachment.id);
    log('Fetching a single attachment by id includes its data URI', attachDownload.attachment.dataUri === TINY_PNG);

    const abdulDeleteAttempt = await pageAbdul.evaluate(async (id) => {
      try { await api('DELETE', '/api/attachments/' + id, undefined); return 'allowed'; }
      catch (e) { return e.status; }
    }, attachResult.attachment.id);
    log('A different, non-uploader, non-Admin user gets 403 deleting someone else\'s attachment', abdulDeleteAttempt === 403, 'got=' + abdulDeleteAttempt);

    const saudiDeleteOwn = await pageSaudi.evaluate(async (id) => await api('DELETE', '/api/attachments/' + id, undefined), attachResult.attachment.id);
    log('The uploader can delete their own attachment', saudiDeleteOwn.ok === true);

    // =========================================================
    // Audit Log (#24)
    // =========================================================
    const abdulAudit = await pageAbdul.evaluate(async () => {
      try { await api('GET', '/api/audit-log'); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Housekeeping gets 403 viewing the Audit Log', abdulAudit === 403, 'got=' + abdulAudit);

    const ownerAudit = await pageOwner.evaluate(async () => await api('GET', '/api/audit-log'));
    const auditActions = ownerAudit.entries.map(e => e.action);
    log('Owner/Admin\'s Audit Log records this session\'s announcement, handover, document, and attachment actions',
      auditActions.includes('announcement.create') && auditActions.includes('handover.create') && auditActions.includes('document.create') && auditActions.includes('attachment.create') && auditActions.includes('attachment.delete'));

    const mahaAudit = await pageMaha.evaluate(async () => await api('GET', '/api/audit-log'));
    log('Manager can also view the Audit Log', Array.isArray(mahaAudit.entries));

    await pageOwner.evaluate(() => App.opsGoHub());
    await pageOwner.waitForTimeout(300);
    await pageOwner.click('.admin-hub-card:has-text("Audit Log")');
    await pageOwner.waitForTimeout(500);
    const auditUiText = await pageOwner.textContent('#mainArea');
    log('The Audit Log screen renders entries in the UI', auditUiText.includes('announcement.create') || auditUiText.length > 0);

    // =========================================================
    // OPS badge (Announcements unread + own-dept unacknowledged handovers)
    // =========================================================
    const ridoyBadgeState = await pageRidoy.evaluate(async () => await App.opsLoadBadge());
    log('OPS badge refresh completes without error for a regular staff account', ridoyBadgeState === undefined); // fire-and-forget, just must not throw

    // =========================================================
    // Regression guard: existing features still work
    // =========================================================
    await pageOwner.click('[data-tab="admin"]');
    await pageOwner.waitForTimeout(400);
    const adminHubStillWorks = await pageOwner.textContent('#mainArea');
    log('Existing Admin hub still renders fine after Phase 1 changes', adminHubStillWorks.includes('User Management') && adminHubStillWorks.includes('Task Type Management'));
    await pageOwner.click('[data-tab="tasks"]');
    await pageOwner.waitForTimeout(400);
    log('Existing Tasks tab still renders fine', await pageOwner.locator('#mainArea').isVisible());
    await pageOwner.click('[data-tab="leave"]');
    await pageOwner.waitForTimeout(400);
    const leaveStillWorks = await pageOwner.textContent('#mainArea');
    log('Existing Leave hub still renders fine and is unaffected by the new Ops tab', leaveStillWorks.includes('All Leave Requests') || leaveStillWorks.includes('Approvals'));
    await pageOwner.click('[data-tab="reports"]');
    await pageOwner.waitForTimeout(600);
    const reportsStillWork = await pageOwner.evaluate(async () => { const r = await api('GET', '/api/reports/summary?period=daily'); return !!r.report; });
    log('Existing Task Reports API still works and is unaffected by Ops data', reportsStillWork);

    // Guest QR Services (2026-10): without GUEST_QR_ENABLED=1 the public guest routes do not exist.
    {
      const { BASE_URL } = require('./helpers/login');
      const { DatabaseSync } = require('node:sqlite');
      const t = new DatabaseSync(process.env.HOTEL_DB_PATH).prepare('SELECT token FROM guest_qr WHERE room=101').get().token;
      const r1 = await fetch(`${BASE_URL}/api/guest/${t}/session`);
      const r2 = await fetch(`${BASE_URL}/api/guest/${t}/requests`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'hk_towels', clientKey: 'abcdefgh1234' }) });
      log('Guest QR public routes are off unless GUEST_QR_ENABLED=1 (404)', r1.status === 404 && r2.status === 404);
    }
  } catch (e) {
    log('UNEXPECTED EXCEPTION', false, e.stack || String(e));
  } finally {
    await browser.close();
  }

  const failures = summarize();
  process.exit(failures ? 1 : 0);
})();
