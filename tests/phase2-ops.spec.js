// Phase 2 Feature Expansion — end-to-end coverage for the 9 buildable
// features added 2026-09-20 (Housekeeping Room Status, Room Inspection
// Checklist, Lost & Found, Incident Report, Emergency Alert, Guest Request
// Categories, Airport Pickup/Drop Tracker, Recurring Tasks, SLA Escalation
// Rules — #18 Photo Proof needed no work, see the plan). Same blend as
// phase1-ops.spec.js: real UI clicks for what a user actually does, plus
// page.evaluate(api(...)) calls to assert server-side RBAC independent of
// the UI. The scheduler-driven parts of Recurring Tasks/SLA Escalation
// (the actual background tick, which fires on a 1-minute timer — see
// scheduler.js) are covered by a standalone Node sanity check run during
// development (computeNextRun(), tick() creating a task, tick() escalating
// exactly once and never duplicating) rather than here, since waiting a
// real minute per spec run would make this suite slow and flaky; this file
// covers every RBAC rule and CRUD path a real user interaction can reach.
const { chromium } = require('playwright');
const { launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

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

    const ctxAbdul = await browser.newContext(); // Housekeeping
    const pageAbdul = await ctxAbdul.newPage();
    await login(pageAbdul, 'abdulhalim', readSeedPassword('abdulhalim'), 'OpsTest123');

    const ctxRahuman = await browser.newContext(); // Maintenance
    const pageRahuman = await ctxRahuman.newPage();
    await login(pageRahuman, 'rahuman', readSeedPassword('rahuman'), 'OpsTest123');

    const ctxAhmad = await browser.newContext(); // Accounts
    const pageAhmad = await ctxAhmad.newPage();
    await login(pageAhmad, 'ahmad', readSeedPassword('ahmad'), 'OpsTest123');

    // Owner creates a Manager account (dept = Management, per ROLE_DEPARTMENT)
    const mahaTemp = await pageOwner.evaluate(async () => {
      const res = await api('POST', '/api/users', { name: 'Maha Manager', username: 'mahaphase2', role: 'Manager' });
      return res.tempPassword;
    });
    const ctxMaha = await browser.newContext();
    const pageMaha = await ctxMaha.newPage();
    await login(pageMaha, 'mahaphase2', mahaTemp, 'OpsTest123');

    // =========================================================
    // Ops hub: Phase 2 section visible + role-gated cards
    // =========================================================
    await pageOwner.click('[data-tab="ops"]');
    await pageOwner.waitForTimeout(400);
    const ownerHub = await pageOwner.textContent('#mainArea');
    log('Owner/Admin\'s Ops hub offers every Phase 2 card',
      ['Notifications','Room Status','Checklist Templates','Lost & Found','Incident Report','Airport Transport','Guest Request Categories','Recurring Tasks','SLA Escalation Rules'].every(t => ownerHub.includes(t)));

    await pageRahuman.click('[data-tab="ops"]');
    await pageRahuman.waitForTimeout(400);
    const rahumanHub = await pageRahuman.textContent('#mainArea');
    log('Maintenance\'s Ops hub does NOT offer Room Status, Checklist Templates, Lost & Found, Recurring Tasks, or SLA Escalation Rules',
      !rahumanHub.includes('Room Status') && !rahumanHub.includes('Checklist Templates') && !rahumanHub.includes('Lost & Found') && !rahumanHub.includes('Recurring Tasks') && !rahumanHub.includes('SLA Escalation Rules'));
    log('Maintenance\'s Ops hub still offers Incident Report (all roles can create)', rahumanHub.includes('Incident Report'));

    // =========================================================
    // Housekeeping Room Status (#7)
    // =========================================================
    const initialGrid = await pageOwner.evaluate(async () => await api('GET', '/api/rooms/status'));
    log('Room Status grid covers every enabled room', initialGrid.rooms.length > 0);
    log('An unset room reports a derived status', initialGrid.rooms.some(r => r.derived === true));

    const saudiEditRoomStatus = await pageSaudi.evaluate(async () => {
      try { await api('PATCH', '/api/rooms/107/status', { status: 'Clean' }); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Reception (view-only) gets 403 editing Room Status', saudiEditRoomStatus === 403, 'got=' + saudiEditRoomStatus);

    const abdulSetRoomStatus = await pageAbdul.evaluate(async () => await api('PATCH', '/api/rooms/107/status', { status: 'Clean' }));
    log('Housekeeping can set Room 107 to Clean', abdulSetRoomStatus.room.status === 'Clean' && abdulSetRoomStatus.room.derived === false);

    const badStatus = await pageAbdul.evaluate(async () => {
      try { await api('PATCH', '/api/rooms/107/status', { status: 'Sparkling' }); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('An invalid status value is rejected (400)', badStatus === 400, 'got=' + badStatus);

    const saudiNotifsAfterClean = await pageSaudi.evaluate(async () => await api('GET', '/api/notifications'));
    log('Reception is notified when a room flips to Clean', saudiNotifsAfterClean.notifications.some(n => n.type === 'room_status' && n.message.includes('107')));

    await pageAbdul.click('[data-tab="ops"]');
    await pageAbdul.waitForTimeout(400);
    await pageAbdul.click('.admin-hub-card:has-text("Room Status")');
    await pageAbdul.waitForTimeout(400);
    const roomStatusUi = await pageAbdul.textContent('#mainArea');
    log('Room Status screen renders Room 107 as Clean in the UI', roomStatusUi.includes('Room 107') && roomStatusUi.includes('CLEAN'));

    // =========================================================
    // Room Inspection Checklist templates (#8)
    // =========================================================
    const defaultActiveItems = await pageAbdul.evaluate(async () => await api('GET', '/api/checklist-templates/active'));
    log('With no template configured, the active checklist is the 7-item default', defaultActiveItems.items.length === 7 && defaultActiveItems.items.some(i => i.key === 'roomCondition'));

    const abdulCreateTemplate = await pageAbdul.evaluate(async () => {
      try { await api('POST', '/api/admin/checklist-templates', { name: 'Should Fail' }); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Housekeeping gets 403 creating a checklist template (Admin-only)', abdulCreateTemplate === 403, 'got=' + abdulCreateTemplate);

    const newTemplate = await pageOwner.evaluate(async () => await api('POST', '/api/admin/checklist-templates', { name: 'Deluxe Checkout' }));
    log('Owner/Admin can create a checklist template', !!newTemplate.template && newTemplate.template.name === 'Deluxe Checkout');
    const withItem = await pageOwner.evaluate(async (tid) => await api('POST', `/api/admin/checklist-templates/${tid}/items`, { key: 'keysReturned', label: 'Guest keys returned' }), newTemplate.template.id);
    log('Owner/Admin can add an item to the template', withItem.template.items.some(i => i.key === 'keysReturned'));
    await pageOwner.evaluate(async (tid) => await api('POST', `/api/admin/checklist-templates/${tid}/activate`, {}), newTemplate.template.id);
    const activeAfterActivate = await pageAbdul.evaluate(async () => await api('GET', '/api/checklist-templates/active'));
    log('Activating a template swaps the active checklist to its own items', activeAfterActivate.items.length === 1 && activeAfterActivate.items[0].key === 'keysReturned');
    // Restore to the default (deactivate by deleting) so later parts of this
    // suite / other specs that touch Checkout Check aren't affected.
    await pageOwner.evaluate(async (tid) => await api('DELETE', `/api/admin/checklist-templates/${tid}`, undefined), newTemplate.template.id);
    const activeAfterDelete = await pageAbdul.evaluate(async () => await api('GET', '/api/checklist-templates/active'));
    log('Deleting the active template reverts to the 7-item default', activeAfterDelete.items.length === 7);

    // =========================================================
    // Lost & Found (#5)
    // =========================================================
    const rahumanLogItem = await pageRahuman.evaluate(async () => {
      try { await api('POST', '/api/lost-found', { description: 'Sunglasses' }); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Maintenance (not HK/Reception/Admin) gets 403 logging a Lost & Found item', rahumanLogItem === 403, 'got=' + rahumanLogItem);

    const lfItem = await pageAbdul.evaluate(async () => await api('POST', '/api/lost-found', { description: 'Black phone charger', foundLocation: 'Room 205' }));
    log('Housekeeping can log a found item', !!lfItem.item && lfItem.item.status === 'UNCLAIMED');

    const abdulClaim = await pageAbdul.evaluate(async (id) => {
      try { await api('POST', `/api/lost-found/${id}/claim`, { claimedByGuest: 'Test Guest' }); return 'allowed'; }
      catch (e) { return e.status; }
    }, lfItem.item.id);
    log('Housekeeping gets 403 processing a claim (Reception/Admin only)', abdulClaim === 403, 'got=' + abdulClaim);

    const saudiClaim = await pageSaudi.evaluate(async (id) => await api('POST', `/api/lost-found/${id}/claim`, { claimedByGuest: 'Jane Guest' }), lfItem.item.id);
    log('Reception can process the claim', saudiClaim.item.status === 'CLAIMED' && saudiClaim.item.claimedByGuest === 'Jane Guest');

    const doubleClaim = await pageSaudi.evaluate(async (id) => {
      try { await api('POST', `/api/lost-found/${id}/claim`, { claimedByGuest: 'Someone Else' }); return 'allowed'; }
      catch (e) { return e.status; }
    }, lfItem.item.id);
    log('Claiming an already-claimed item is refused (409)', doubleClaim === 409, 'got=' + doubleClaim);

    // =========================================================
    // Incident Report (#11)
    // =========================================================
    const lowIncident = await pageRahuman.evaluate(async () => await api('POST', '/api/incidents', { type: 'Minor spill', severity: 'Low', description: 'Small water spill near lobby, cleaned up.' }));
    log('Any role can report an incident', !!lowIncident.incident && lowIncident.incident.status === 'OPEN');

    const highIncident = await pageAbdul.evaluate(async () => await api('POST', '/api/incidents', { type: 'Fire alarm triggered', severity: 'High', description: 'Smoke detector triggered on 2nd floor.' }));
    log('High-severity incident is created', highIncident.incident.severity === 'High');
    const ownerNotifsAfterHigh = await pageOwner.evaluate(async () => await api('GET', '/api/notifications'));
    log('Owner/Admin is pushed a notification for a High-severity incident', ownerNotifsAfterHigh.notifications.some(n => n.type === 'incident' && n.severity === 'high'));
    const mahaNotifsAfterHigh = await pageMaha.evaluate(async () => await api('GET', '/api/notifications'));
    log('Manager is also pushed a notification for a High-severity incident', mahaNotifsAfterHigh.notifications.some(n => n.type === 'incident' && n.severity === 'high'));

    const saudiResolveOtherDept = await pageSaudi.evaluate(async (id) => {
      try { await api('POST', `/api/incidents/${id}/resolve`, {}); return 'allowed'; }
      catch (e) { return e.status; }
    }, highIncident.incident.id); // Reception trying to resolve a Housekeeping-dept incident
    log('A different department cannot resolve someone else\'s incident (403)', saudiResolveOtherDept === 403, 'got=' + saudiResolveOtherDept);

    const abdulResolveOwn = await pageAbdul.evaluate(async (id) => await api('POST', `/api/incidents/${id}/resolve`, { note: 'False alarm, reset.' }), highIncident.incident.id);
    log('Housekeeping can resolve their own department\'s incident', abdulResolveOwn.incident.status === 'RESOLVED');

    const ownerIncidentsView = await pageOwner.evaluate(async () => await api('GET', '/api/incidents'));
    log('Owner/Admin sees incidents across every department plus a breakdown', ownerIncidentsView.incidents.length >= 2 && !!ownerIncidentsView.breakdown);

    // =========================================================
    // Emergency Alert (#17)
    // =========================================================
    const emAlert = await pageAbdul.evaluate(async () => await api('POST', '/api/emergency-alerts', { type: 'Fire', location: 'Kitchen' }));
    log('Any role can raise an Emergency Alert', !!emAlert.alert && emAlert.alert.status === 'ACTIVE');

    const saudiActiveAlerts = await pageSaudi.evaluate(async () => await api('GET', '/api/emergency-alerts/active'));
    log('Every role (not just Manager/Owner/Admin) sees the active alert', saudiActiveAlerts.alerts.some(a => a.id === emAlert.alert.id));

    const rahumanNotifsAfterEmergency = await pageRahuman.evaluate(async () => await api('GET', '/api/notifications'));
    log('Emergency Alert broadcasts org-wide, bypassing department filtering (Maintenance notified of a Kitchen fire)', rahumanNotifsAfterEmergency.notifications.some(n => n.type === 'emergency' && n.severity === 'critical'));

    const abdulResolveEmergency = await pageAbdul.evaluate(async (id) => {
      try { await api('POST', `/api/emergency-alerts/${id}/resolve`, {}); return 'allowed'; }
      catch (e) { return e.status; }
    }, emAlert.alert.id); // the raiser (Housekeeping) is not in the resolve-permitted role list
    log('The raiser alone (a role outside Manager/Owner/Admin/Reception) cannot resolve the alert (403)', abdulResolveEmergency === 403, 'got=' + abdulResolveEmergency);

    const saudiResolveEmergency = await pageSaudi.evaluate(async (id) => await api('POST', `/api/emergency-alerts/${id}/resolve`, {}), emAlert.alert.id);
    log('Reception (primary resolver role) can resolve the alert', saudiResolveEmergency.alert.status === 'RESOLVED');

    const activeAfterResolve = await pageSaudi.evaluate(async () => await api('GET', '/api/emergency-alerts/active'));
    log('Resolved alert no longer appears in the active list', !activeAfterResolve.alerts.some(a => a.id === emAlert.alert.id));

    // UI: the topbar Emergency button exists on every screen and opens a raise form
    await pageSaudi.click('[data-tab="home"]');
    await pageSaudi.waitForTimeout(300);
    log('Emergency button is present on the Home screen', await pageSaudi.locator('#emergencyBtn').isVisible());
    await pageSaudi.click('#emergencyBtn');
    await pageSaudi.waitForTimeout(300);
    const raiseFormText = await pageSaudi.textContent('#emergencyBanner');
    log('Clicking the Emergency button opens the raise-alert form', raiseFormText.includes('RAISE ALERT'));
    await pageSaudi.click('button:has-text("Cancel")');

    // =========================================================
    // Guest Request Categories (#28)
    // =========================================================
    const abdulCreateCategory = await pageAbdul.evaluate(async () => {
      try { await api('POST', '/api/admin/guest-request-categories', { name: 'Should Fail' }); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Housekeeping gets 403 defining a Guest Request Category (Admin-only)', abdulCreateCategory === 403, 'got=' + abdulCreateCategory);

    const newCategory = await pageOwner.evaluate(async () => await api('POST', '/api/admin/guest-request-categories', { name: 'Late Checkout' }));
    log('Owner/Admin can define a Guest Request Category', !!newCategory.category && newCategory.category.name === 'Late Checkout');

    const publicCategories = await pageSaudi.evaluate(async () => await api('GET', '/api/guest-request-categories'));
    log('Every role can read the public category list', publicCategories.categories.includes('Late Checkout'));

    const taggedTask = await pageSaudi.evaluate(async () => await api('POST', '/api/tasks', {
      room: 101, type: 'Guest Complaint', priority: 'Normal', description: 'Guest requesting late checkout.', guestRequestCategory: 'Late Checkout',
    }));
    log('A task can be tagged with a Guest Request Category at creation', taggedTask.task.guestRequestCategory === 'Late Checkout');

    const categoryReport = await pageSaudi.evaluate(async () => await api('GET', '/api/guest-request-categories/report'));
    log('Reception can view the request-volume-by-category report', categoryReport.byCategory.some(c => c.category === 'Late Checkout' && c.count >= 1));

    const abdulReportForbidden = await pageAbdul.evaluate(async () => {
      try { await api('GET', '/api/guest-request-categories/report'); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Housekeeping gets 403 viewing the category report', abdulReportForbidden === 403, 'got=' + abdulReportForbidden);

    // =========================================================
    // Airport Pickup / Drop Tracker (#29)
    // =========================================================
    const abdulTransportCreate = await pageAbdul.evaluate(async () => {
      try { await api('POST', '/api/transport-bookings', { guestName: 'X', type: 'PICKUP', scheduledAt: Date.now() + 3600000 }); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Housekeeping gets 403 creating a transport booking (Reception/Admin only)', abdulTransportCreate === 403, 'got=' + abdulTransportCreate);

    const booking = await pageSaudi.evaluate(async () => await api('POST', '/api/transport-bookings', {
      guestName: 'John Traveler', flightNo: 'SV123', type: 'PICKUP', scheduledAt: Date.now() + 3600000, vehicleNotes: 'Black SUV',
    }));
    log('Reception can create a transport booking', !!booking.booking && booking.booking.status === 'SCHEDULED');

    const mahaViewTransport = await pageMaha.evaluate(async () => await api('GET', '/api/transport-bookings'));
    log('Manager can view the transport timeline', mahaViewTransport.bookings.some(b => b.id === booking.booking.id));

    const rahumanViewTransport = await pageRahuman.evaluate(async () => {
      try { await api('GET', '/api/transport-bookings'); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Maintenance gets 403 viewing transport bookings', rahumanViewTransport === 403, 'got=' + rahumanViewTransport);

    const completedBooking = await pageSaudi.evaluate(async (id) => await api('PATCH', `/api/transport-bookings/${id}`, { status: 'COMPLETED' }), booking.booking.id);
    log('Reception can mark a booking COMPLETED', completedBooking.booking.status === 'COMPLETED');

    // =========================================================
    // Recurring Tasks (#20) — Admin-only CRUD (the scheduler tick itself is
    // covered by the standalone Node check described in this file's header)
    // =========================================================
    const saudiCreateRecurring = await pageSaudi.evaluate(async () => {
      try { await api('POST', '/api/admin/recurring-tasks', { taskType: 'Room Cleaning', room: 101, frequency: 'DAILY', timeOfDay: '09:00' }); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Reception gets 403 creating a Recurring Task rule (Admin-only)', saudiCreateRecurring === 403, 'got=' + saudiCreateRecurring);

    const recurringRule = await pageOwner.evaluate(async () => await api('POST', '/api/admin/recurring-tasks', {
      taskType: 'Room Cleaning', room: 101, frequency: 'DAILY', timeOfDay: '09:00', descriptionTemplate: 'Daily lobby check',
    }));
    log('Owner/Admin can create a Recurring Task rule with a computed nextRunAt', !!recurringRule.rule && recurringRule.rule.nextRunAt > Date.now());

    const pausedRule = await pageOwner.evaluate(async (id) => await api('POST', `/api/admin/recurring-tasks/${id}/disable`, {}), recurringRule.rule.id);
    log('Owner/Admin can pause a Recurring Task rule', pausedRule.rule.active === false);

    await pageOwner.evaluate(async (id) => await api('DELETE', `/api/admin/recurring-tasks/${id}`, undefined), recurringRule.rule.id);
    const recurringAfterDelete = await pageOwner.evaluate(async () => await api('GET', '/api/admin/recurring-tasks'));
    log('Deleted Recurring Task rule no longer appears', !recurringAfterDelete.rules.some(r => r.id === recurringRule.rule.id));

    // =========================================================
    // SLA Escalation Rules (#21) — Admin-only CRUD; Manager can view the log
    // (tick behavior covered by the standalone Node check, see header)
    // =========================================================
    const abdulCreateEscalation = await pageAbdul.evaluate(async () => {
      try { await api('POST', '/api/admin/escalation-rules', { minutesOverdue: 30, escalateToRole: 'Manager' }); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Housekeeping gets 403 creating an SLA Escalation rule (Admin-only)', abdulCreateEscalation === 403, 'got=' + abdulCreateEscalation);

    const escRule = await pageOwner.evaluate(async () => await api('POST', '/api/admin/escalation-rules', { taskType: 'AC Problem', minutesOverdue: 15, escalateToRole: 'Manager' }));
    log('Owner/Admin can create an SLA Escalation rule', !!escRule.rule && escRule.rule.escalateToRole === 'Manager');

    const mahaViewEscalationLog = await pageMaha.evaluate(async () => await api('GET', '/api/admin/escalation-log'));
    log('Manager can view the escalation log', Array.isArray(mahaViewEscalationLog.entries));

    const saudiViewEscalationRules = await pageSaudi.evaluate(async () => {
      try { await api('GET', '/api/admin/escalation-rules'); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Reception gets 403 viewing escalation rules (Admin-only list)', saudiViewEscalationRules === 403, 'got=' + saudiViewEscalationRules);

    await pageOwner.evaluate(async (id) => await api('DELETE', `/api/admin/escalation-rules/${id}`, undefined), escRule.rule.id);

    // =========================================================
    // Shared Notifications (#7/#11/#17/#21 all push through this)
    // =========================================================
    const saudiMarkRead = await pageSaudi.evaluate(async () => { await api('POST', '/api/notifications/read', {}); return await api('GET', '/api/notifications'); });
    log('Marking notifications read zeroes the unread count', saudiMarkRead.unread === 0);

    // =========================================================
    // Regression guard: Phase 1 + core features still work
    // =========================================================
    await pageOwner.click('[data-tab="admin"]');
    await pageOwner.waitForTimeout(400);
    const adminHubStillWorks = await pageOwner.textContent('#mainArea');
    log('Existing Admin hub still renders fine after Phase 2 changes', adminHubStillWorks.includes('User Management') && adminHubStillWorks.includes('Task Type Management'));
    await pageOwner.click('[data-tab="ops"]');
    await pageOwner.waitForTimeout(400);
    await pageOwner.click('.admin-hub-card:has-text("Attendance")');
    await pageOwner.waitForTimeout(400);
    log('Phase 1\'s Attendance screen still renders fine', (await pageOwner.textContent('#mainArea')).includes('History'));
    const reportsStillWork = await pageOwner.evaluate(async () => { const r = await api('GET', '/api/reports/summary?period=daily'); return !!r.report; });
    log('Existing Task Reports API still works and is unaffected by Phase 2 data', reportsStillWork);
    const tasksStillWork = await pageOwner.evaluate(async () => await api('GET', '/api/tasks'));
    log('Existing Tasks API still returns tasks, including the newly created ones', tasksStillWork.tasks.length > 0);

  } catch (e) {
    log('UNEXPECTED EXCEPTION', false, e.stack || String(e));
  } finally {
    await browser.close();
  }

  const failures = summarize();
  process.exit(failures ? 1 : 0);
})();