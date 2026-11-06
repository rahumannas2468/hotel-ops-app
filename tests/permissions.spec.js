// Role x Permission matrix (2026-11): Admin > Permissions screen, custom roles
// and the can(user, perm) checks that replaced the hard-coded role checks.
// Proves: day-one defaults reproduce the old access, the matrix/role APIs are
// Owner / Admin only, the Owner / Admin column is fixed, a toggle changes both
// the server answer (403) and the UI, custom roles ("Housekeeping Supervisor")
// work end to end, deletes are guarded, every change is audited, and the
// screen renders on desktop and phone without page-level horizontal scroll.
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { chromium, devices } = require('playwright');
const { BASE_URL, launchOpts, makeLog } = require('./helpers/login');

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
  // Test-only staff sessions written straight into the TEST database (the
  // first-login password change is skipped for these test sessions).
  const sessionOf = (userId) => {
    const t = 'test-' + crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(t, userId, Date.now() + 3600000);
    db.prepare('UPDATE users SET must_change_password=0 WHERE id=?').run(userId);
    return t;
  };
  const enc = encodeURIComponent;
  const jsErrors = [];
  const pageFor = async (token, ctxOpts) => {
    const ctx = await browser.newContext(ctxOpts || { viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => jsErrors.push(e.message));
    page.on('dialog', d => d.accept());
    await page.addInitScript(t => localStorage.setItem('hotelops_token', t), token);
    await page.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#appShell:visible', { timeout: 10000 });
    return { ctx, page };
  };
  const navVisible = (page, id) => page.evaluate(i => { const el = document.getElementById(i); return !!el && getComputedStyle(el).display !== 'none'; }, id);
  const perm = (role, key, allowed, who) => call('PUT', '/api/admin/permissions', { role, perm: key, allowed }, who);

  try {
    const OWNER = sessionOf('nasser'), RECEP = sessionOf('saudi'), HK = sessionOf('abdulhalim'), MAINT = sessionOf('rahuman'), ACC = sessionOf('ahmad');
    const mkMgr = await call('POST', '/api/users', { name: 'Perm Manager', username: 'pmgr', role: 'Manager' }, OWNER);
    const mkCafe = await call('POST', '/api/users', { name: 'Perm Cafe', username: 'pcafe', role: 'Coffee Shop' }, OWNER);
    const mkLaundry = await call('POST', '/api/users', { name: 'Perm Laundry', username: 'plaundry', role: 'Laundry' }, OWNER);
    const MGR = sessionOf('pmgr'), CAFE = sessionOf('pcafe'), LAUNDRY = sessionOf('plaundry');
    log('Setup: Manager, Coffee Shop and Laundry logins created', mkMgr.status === 201 && mkCafe.status === 201 && mkLaundry.status === 201);

    // ================================================== migration + defaults
    log('Migration: roles + role_permissions tables exist', !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='roles'").get() && !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='role_permissions'").get());
    log('Built-in roles seeded with their departments (no Owner / Admin row)', db.prepare('SELECT COUNT(*) n FROM roles WHERE builtin=1').get().n === 7
      && db.prepare("SELECT department FROM roles WHERE name='Manager'").get().department === 'Management'
      && db.prepare("SELECT department FROM roles WHERE name='Laundry'").get().department === 'Laundry'
      && !db.prepare("SELECT 1 FROM roles WHERE name='Owner / Admin'").get());
    const view = await call('GET', '/api/admin/permissions', null, OWNER);
    const M = view.data && view.data.matrix;
    const keys = view.data ? view.data.groups.flatMap(g => g.permissions.map(p => p.key)) : [];
    log('Owner / Admin opens the matrix (groups, roles, matrix)', view.status === 200 && keys.length >= 30 && view.data.groups.length >= 12 && Array.isArray(view.data.roles) && !!M);
    log('Every built-in role x permission has a seeded row', db.prepare('SELECT COUNT(*) n FROM role_permissions').get().n === 7 * keys.length);
    log('Roles listed Owner / Admin first (locked), then built-ins in order', view.data.roles.map(r => r.name).join('|') === 'Owner / Admin|Reception|Housekeeping|Maintenance|Coffee Shop|Laundry|Accounts|Manager' && view.data.roles[0].locked === true && view.data.roles.slice(1).every(r => !r.locked));
    log('Owner / Admin column is all ON (except leave.request — the Owner is never a requester)', keys.every(k => M['Owner / Admin'][k] === (k !== 'leave.request')));
    log('Groups include Tasks, Room Status, Lost & Found, Guest QR & Menus, Transport, Announcements, Reports, Task Types, WhatsApp, Leave, Checklists',
      ['Tasks', 'Room Status', 'Lost & Found', 'Guest QR & Menus', 'Transport', 'Announcements', 'Reports & Logs', 'Task Types', 'WhatsApp Guest Services', 'Leave', 'Checklists'].every(g => view.data.groups.some(x => x.name === g)));
    // Expected defaults = exactly what the hard-coded checks allowed before.
    const expect = {
      'room_status.view': ['Reception', 'Housekeeping', 'Manager'], 'room_status.edit': ['Housekeeping'],
      'lost_found.log': ['Reception', 'Housekeeping'], 'lost_found.claim': ['Reception'],
      'transport.view': ['Reception', 'Manager'], 'transport.edit': ['Reception'],
      'documents.view': ['Accounts', 'Manager'], 'audit_log.view': ['Manager'], 'task_types.manage': ['Housekeeping'],
      'menu.coffee.availability': ['Coffee Shop', 'Manager'], 'menu.laundry.availability': ['Laundry', 'Manager'], 'menu.coffee.edit': [], 'menu.laundry.publish': [],
      'guest_feedback.view': ['Manager'], 'whatsapp.view': ['Reception', 'Manager'], 'whatsapp.act': ['Reception'],
      'emergency.resolve': ['Reception', 'Manager'], 'complaints.view': ['Reception', 'Manager'], 'reports.view': [], 'tasks.supervise': [],
      'leave.request': ['Reception', 'Housekeeping', 'Maintenance', 'Coffee Shop', 'Laundry', 'Accounts'], 'announcements.publish': ['Manager'],
      'tasks.create': ['Reception', 'Housekeeping', 'Maintenance', 'Coffee Shop', 'Laundry', 'Accounts', 'Manager'],
    };
    const BUILTIN = ['Reception', 'Housekeeping', 'Maintenance', 'Coffee Shop', 'Laundry', 'Accounts', 'Manager'];
    const bad = [];
    for (const [k, roles] of Object.entries(expect)) for (const r of BUILTIN) if (!!M[r][k] !== roles.includes(r)) bad.push(r + ':' + k);
    log('Defaults reproduce the old role checks for a sample of 23 permissions x 7 roles', bad.length === 0, bad.join(', '));
    const consts = (await call('GET', '/api/constants')).data;
    log('/api/constants: leave requester roles unchanged (from leave.request)', consts.leaveRequesterRoles.join('|') === 'Reception|Housekeeping|Maintenance|Coffee Shop|Laundry|Accounts');
    log('/api/constants: roles unchanged + role → department map', consts.roles.join('|') === 'Owner / Admin|Reception|Housekeeping|Maintenance|Coffee Shop|Laundry|Accounts|Manager' && consts.roleDepartments.Manager === 'Management');
    const hkMe = (await call('GET', '/api/me', null, HK)).data.user;
    log('/api/me sends the role\'s permission keys (Housekeeping)', Array.isArray(hkMe.permissions) && ['tasks.create', 'room_status.view', 'room_status.edit', 'lost_found.log', 'task_types.manage', 'leave.request'].every(k => hkMe.permissions.includes(k)) && !hkMe.permissions.includes('reports.view') && hkMe.permissions.length === 6);

    // Today's access, through the real routes
    const st = async (m, p, b, who) => (await call(m, p, b, who)).status;
    log('Housekeeping changes room status (200); Reception cannot (403)', await st('PATCH', '/api/rooms/101/status', { status: 'Clean' }, HK) === 200 && await st('PATCH', '/api/rooms/101/status', { status: 'Dirty' }, RECEP) === 403);
    log('Reception + Manager view room status; Maintenance cannot (403)', await st('GET', '/api/rooms/status', null, RECEP) === 200 && await st('GET', '/api/rooms/status', null, MGR) === 200 && await st('GET', '/api/rooms/status', null, MAINT) === 403);
    log('Lost & Found: Housekeeping logs (200), Maintenance 403, Housekeeping cannot claim (403)', await st('GET', '/api/lost-found', null, HK) === 200 && await st('GET', '/api/lost-found', null, MAINT) === 403 && await st('POST', '/api/lost-found/999/claim', { claimedByGuest: 'x' }, HK) === 403);
    log('Transport: Reception 200, Housekeeping 403, Manager views but cannot create (403)', await st('GET', '/api/transport-bookings', null, RECEP) === 200 && await st('GET', '/api/transport-bookings', null, HK) === 403 && await st('POST', '/api/transport-bookings', { guestName: 'G' }, MGR) === 403);
    log('Documents: Accounts 200, Reception 403, Accounts cannot add (403)', await st('GET', '/api/documents', null, ACC) === 200 && await st('GET', '/api/documents', null, RECEP) === 403 && await st('POST', '/api/documents', { docName: 'X' }, ACC) === 403);
    log('Audit log: Manager 200, Reception 403', await st('GET', '/api/audit-log', null, MGR) === 200 && await st('GET', '/api/audit-log', null, RECEP) === 403);
    log('Task types: Housekeeping 200, Reception 403', await st('GET', '/api/admin/task-types', null, HK) === 200 && await st('GET', '/api/admin/task-types', null, RECEP) === 403);
    log('Reports: Owner 200, Manager 403', await st('GET', '/api/reports/summary', null, OWNER) === 200 && await st('GET', '/api/reports/summary', null, MGR) === 403);
    log('Coffee Shop menu: Coffee Shop + Manager open it, Laundry 403; Coffee Shop cannot edit (canEdit false)', await st('GET', '/api/admin/guest-menu', null, CAFE) === 200 && await st('GET', '/api/admin/guest-menu', null, MGR) === 200 && await st('GET', '/api/admin/guest-menu', null, LAUNDRY) === 403
      && (await call('GET', '/api/admin/guest-menu', null, CAFE)).data.canEdit === false);
    log('Guest feedback: Manager 200, Reception 403', await st('GET', '/api/admin/guest-feedback', null, MGR) === 200 && await st('GET', '/api/admin/guest-feedback', null, RECEP) === 403);
    log('Leave: Owner / Admin and Manager still cannot submit a classic leave request (403)', await st('POST', '/api/leave/requests', { leaveType: 'Annual Leave', fromDate: '2030-01-01', toDate: '2030-01-01', reason: 'x' }, OWNER) === 403
      && await st('POST', '/api/leave/requests', { leaveType: 'Annual Leave', fromDate: '2030-01-01', toDate: '2030-01-01', reason: 'x' }, MGR) === 403);
    log('Admin-only stays admin-only: Manager cannot list users or edit escalation rules (403)', await st('GET', '/api/users', null, MGR) === 403 && await st('GET', '/api/admin/escalation-rules', null, MGR) === 403);

    // ================================================== admin-only APIs
    const nonAdmin = { Reception: RECEP, Housekeeping: HK, Manager: MGR, Accounts: ACC };
    let all403 = true;
    for (const [, who] of Object.entries(nonAdmin)) {
      const r = [await st('GET', '/api/admin/permissions', null, who), await st('PUT', '/api/admin/permissions', { role: 'Reception', perm: 'reports.view', allowed: true }, who),
        await st('POST', '/api/admin/roles', { name: 'Sneaky Role', department: 'Reception', copyFrom: 'Reception' }, who), await st('DELETE', '/api/admin/roles/Reception', null, who)];
      if (r.some(s => s !== 403)) all403 = false;
    }
    log('Non-admins (Reception, Housekeeping, Manager, Accounts) get 403 on every permission/role API', all403);
    log('No session → 401 on the permission APIs', await st('GET', '/api/admin/permissions') === 401 && await st('PUT', '/api/admin/permissions', { role: 'Reception', perm: 'reports.view', allowed: true }) === 401 && await st('POST', '/api/admin/roles', {}) === 401);
    log('No role was created / changed by those attempts', !db.prepare("SELECT 1 FROM roles WHERE name='Sneaky Role'").get() && db.prepare("SELECT allowed FROM role_permissions WHERE role='Reception' AND perm='reports.view'").get().allowed === 0);

    // ================================================== Owner / Admin column locked + validation
    const lockR = await perm('Owner / Admin', 'reports.view', false, OWNER);
    log('Owner / Admin column cannot be changed (400)', lockR.status === 400 && (await call('GET', '/api/reports/summary', null, OWNER)).status === 200);
    log('Unknown role / unknown permission / non-boolean value → 400', (await perm('Night Owl', 'reports.view', true, OWNER)).status === 400 && (await perm('Reception', 'reports.bogus', true, OWNER)).status === 400 && (await perm('Reception', 'reports.view', 'yes', OWNER)).status === 400);

    // ================================================== toggle OFF / ON (server + UI)
    const hkUi = await pageFor(HK);
    log('UI: Housekeeping sees the ADMIN tab (Task Type Management) by default', await navVisible(hkUi.page, 'navAdminBtn'));
    const offR = await perm('Housekeeping', 'task_types.manage', false, OWNER);
    log('Owner turns task_types.manage OFF for Housekeeping', offR.status === 200 && offR.data.allowed === false);
    log('Server: Housekeeping now gets 403 on Task Type Management', await st('GET', '/api/admin/task-types', null, HK) === 403 && await st('POST', '/api/admin/task-types', { name: 'X', category: 'Housekeeping', slaMin: 10 }, HK) === 403);
    log('/api/me no longer lists task_types.manage', !(await call('GET', '/api/me', null, HK)).data.user.permissions.includes('task_types.manage'));
    await hkUi.page.evaluate(() => refreshData());
    log('UI: on the next data refresh the ADMIN tab disappears for Housekeeping', !(await navVisible(hkUi.page, 'navAdminBtn')));
    await hkUi.page.reload({ waitUntil: 'networkidle' }); await hkUi.page.waitForSelector('#appShell:visible');
    log('UI: still hidden after a page reload', !(await navVisible(hkUi.page, 'navAdminBtn')));
    await perm('Housekeeping', 'task_types.manage', true, OWNER);
    log('Turned back ON: Housekeeping gets 200 again', await st('GET', '/api/admin/task-types', null, HK) === 200);
    await hkUi.page.reload({ waitUntil: 'networkidle' }); await hkUi.page.waitForSelector('#appShell:visible');
    log('UI: ADMIN tab is back for Housekeeping', await navVisible(hkUi.page, 'navAdminBtn'));
    await perm('Housekeeping', 'room_status.edit', false, OWNER);
    const rsOff = await st('PATCH', '/api/rooms/102/status', { status: 'Clean' }, HK);
    await perm('Housekeeping', 'room_status.edit', true, OWNER);
    log('room_status.edit OFF → Housekeeping 403; back ON → 200', rsOff === 403 && await st('PATCH', '/api/rooms/102/status', { status: 'Clean' }, HK) === 200);
    // Reception: Ops hub hides Lost & Found when lost_found.log is off
    const rcUi = await pageFor(RECEP);
    await rcUi.page.evaluate(() => App.switchTab('ops'));
    const lfBefore = await rcUi.page.locator('.admin-hub-card:has-text("Lost & Found")').count();
    await perm('Reception', 'lost_found.log', false, OWNER);
    await rcUi.page.evaluate(() => refreshData());
    const lfAfter = await rcUi.page.locator('.admin-hub-card:has-text("Lost & Found")').count();
    const lfApi = await st('GET', '/api/lost-found', null, RECEP);
    await perm('Reception', 'lost_found.log', true, OWNER);
    await rcUi.page.evaluate(() => refreshData());
    log('UI + server: Lost & Found card hidden and 403 while OFF for Reception, back when ON', lfBefore === 1 && lfAfter === 0 && lfApi === 403 && await rcUi.page.locator('.admin-hub-card:has-text("Lost & Found")').count() === 1 && await st('GET', '/api/lost-found', null, RECEP) === 200);
    await rcUi.ctx.close(); await hkUi.ctx.close();
    log('Reports for Reception: OFF by default (403), granted → 200, revoked → 403', await st('GET', '/api/reports/summary', null, RECEP) === 403
      && (await perm('Reception', 'reports.view', true, OWNER)).status === 200 && await st('GET', '/api/reports/summary', null, RECEP) === 200
      && (await perm('Reception', 'reports.view', false, OWNER)).status === 200 && await st('GET', '/api/reports/summary', null, RECEP) === 403);

    // ================================================== custom role: Housekeeping Supervisor
    const cr = await call('POST', '/api/admin/roles', { name: 'Housekeeping Supervisor', department: 'Housekeeping', copyFrom: 'Housekeeping' }, OWNER);
    log('Owner creates "Housekeeping Supervisor" (Housekeeping, copied from Housekeeping)', cr.status === 201 && cr.data.role.name === 'Housekeeping Supervisor' && cr.data.role.department === 'Housekeeping' && cr.data.role.builtin === false);
    const c2 = (await call('GET', '/api/constants')).data;
    log('/api/constants lists the custom role with its department', c2.roles.includes('Housekeeping Supervisor') && c2.roleDepartments['Housekeeping Supervisor'] === 'Housekeeping');
    const v2 = (await call('GET', '/api/admin/permissions', null, OWNER)).data;
    log('Its column is an exact copy of Housekeeping', keys.every(k => v2.matrix['Housekeeping Supervisor'][k] === v2.matrix.Housekeeping[k]) && v2.roles[v2.roles.length - 1].name === 'Housekeeping Supervisor');
    const mkSup = await call('POST', '/api/users', { name: 'HK Supervisor', username: 'hksup', role: 'Housekeeping Supervisor' }, OWNER);
    log('Owner creates a login with the custom role (department follows the role)', mkSup.status === 201 && mkSup.data.user.role === 'Housekeeping Supervisor' && mkSup.data.user.dept === 'Housekeeping');
    const SUP = sessionOf('hksup');
    const supMe = (await call('GET', '/api/me', null, SUP)).data.user;
    log('The supervisor gets exactly the copied permissions', supMe.permissions.slice().sort().join() === hkMe.permissions.slice().sort().join());
    const tk = await call('POST', '/api/tasks', { room: 105, type: 'Room Cleaning', priority: 'Normal', description: 'perm spec' }, OWNER);
    const mt = await call('POST', '/api/tasks', { room: 106, type: 'AC Problem', priority: 'Normal', description: 'perm spec' }, OWNER);
    const supTasks = (await call('GET', '/api/tasks', null, SUP)).data.tasks;
    log('The supervisor sees Housekeeping tasks (department queue) and no Maintenance task', tk.status === 201 && supTasks.some(t => t.id === tk.data.task.id) && !supTasks.some(t => t.id === mt.data.task.id) && supTasks.every(t => t.dept === 'Housekeeping'));
    log('The supervisor can accept a Housekeeping task (department rule)', await st('POST', `/api/tasks/${tk.data.task.id}/accept`, null, SUP) === 200);
    log('The supervisor manages task types and room status (copied), no reports yet (403)', await st('GET', '/api/admin/task-types', null, SUP) === 200 && await st('PATCH', '/api/rooms/103/status', { status: 'Inspected' }, SUP) === 200 && await st('GET', '/api/reports/summary', null, SUP) === 403);
    await perm('Housekeeping Supervisor', 'reports.view', true, OWNER);
    await perm('Housekeeping Supervisor', 'transport.view', true, OWNER);
    log('Granting reports.view + transport.view to the custom role works (200), plain Housekeeping still 403', await st('GET', '/api/reports/summary', null, SUP) === 200 && await st('GET', '/api/transport-bookings', null, SUP) === 200
      && await st('GET', '/api/reports/summary', null, HK) === 403 && await st('GET', '/api/transport-bookings', null, HK) === 403);
    const supUi = await pageFor(SUP);
    log('UI: the supervisor sees REPORTS and ADMIN (task types) tabs, staff home', await navVisible(supUi.page, 'navReports') && await navVisible(supUi.page, 'navAdminBtn'));
    await supUi.ctx.close();
    const mkTemp = await call('POST', '/api/users', { name: 'Role Changer', username: 'rolechg', role: 'Reception' }, OWNER);
    const chg = await call('PATCH', '/api/users/rolechg/role', { role: 'Housekeeping Supervisor' }, OWNER);
    log('Changing an existing user to the custom role moves them to Housekeeping', mkTemp.status === 201 && chg.status === 200 && chg.data.user.role === 'Housekeeping Supervisor' && chg.data.user.dept === 'Housekeeping');
    log('An unknown role is still refused on user create / role change (400)', await st('POST', '/api/users', { name: 'X', username: 'xrole', role: 'Night Owl' }, OWNER) === 400 && await st('PATCH', '/api/users/rolechg/role', { role: 'Night Owl' }, OWNER) === 400);

    // ================================================== names + delete rules
    const bads = [
      { name: '', department: 'Reception', copyFrom: 'Reception' }, { name: 'A', department: 'Reception', copyFrom: 'Reception' },
      { name: 'x'.repeat(41), department: 'Reception', copyFrom: 'Reception' }, { name: 'housekeeping', department: 'Housekeeping', copyFrom: 'Housekeeping' },
      { name: 'owner / admin', department: 'Reception', copyFrom: 'Reception' }, { name: 'HOUSEKEEPING SUPERVISOR', department: 'Housekeeping', copyFrom: 'Housekeeping' },
      { name: 'Bad<script>', department: 'Reception', copyFrom: 'Reception' }, { name: "Night's Auditor", department: 'Reception', copyFrom: 'Reception' },
      { name: 'Night Auditor', department: 'Management', copyFrom: 'Reception' }, { name: 'Night Auditor', department: 'Reception', copyFrom: '' },
      { name: 'Night Auditor', department: 'Reception', copyFrom: 'Ghost Role' },
    ];
    const badSt = []; for (const b of bads) badSt.push(await st('POST', '/api/admin/roles', b, OWNER));
    log('Invalid role names / departments / copy-from are rejected (400/409)', badSt.every(s => s === 400 || s === 409), badSt.join(','));
    log('Duplicate (case-insensitive) and built-in names are 409', badSt[3] === 409 && badSt[4] === 409 && badSt[5] === 409);
    log('A role in use cannot be deleted (409)', await st('DELETE', '/api/admin/roles/' + enc('Housekeeping Supervisor'), null, OWNER) === 409 && !!db.prepare("SELECT 1 FROM roles WHERE name='Housekeeping Supervisor'").get());
    log('Built-in roles cannot be deleted (400); unknown → 404', await st('DELETE', '/api/admin/roles/Housekeeping', null, OWNER) === 400 && await st('DELETE', '/api/admin/roles/' + enc('Owner / Admin'), null, OWNER) === 400 && await st('DELETE', '/api/admin/roles/' + enc('Ghost Role'), null, OWNER) === 404);
    const na = await call('POST', '/api/admin/roles', { name: 'Night Auditor', department: 'Reception', copyFrom: 'Reception' }, OWNER);
    const del = await call('DELETE', '/api/admin/roles/' + enc('Night Auditor'), null, OWNER);
    log('An unused custom role can be deleted (rows removed, gone from /api/constants)', na.status === 201 && del.status === 200 && !db.prepare("SELECT 1 FROM roles WHERE name='Night Auditor'").get()
      && db.prepare("SELECT COUNT(*) n FROM role_permissions WHERE role='Night Auditor'").get().n === 0 && !(await call('GET', '/api/constants')).data.roles.includes('Night Auditor'));

    // ================================================== audit
    const aud = (action, entity, like) => db.prepare(`SELECT * FROM audit_log WHERE action=? AND entity_type='role' AND entity_id=? AND detail LIKE ? AND actor_id='nasser'`).get(action, entity, like);
    log('Audit: permission changes record who, role, perm and old → new', !!aud('permission.set', 'Housekeeping', 'task_types.manage: on → off') && !!aud('permission.set', 'Housekeeping', 'task_types.manage: off → on') && !!aud('permission.set', 'Housekeeping Supervisor', 'reports.view: off → on'));
    log('Audit: role create (with copy-from) and role delete are recorded', !!aud('role.create', 'Housekeeping Supervisor', '%copied from Housekeeping%') && !!db.prepare("SELECT 1 FROM audit_log WHERE action='role.delete' AND entity_id='Night Auditor' AND actor_id='nasser'").get());
    log('Audit: refused changes write nothing (no Owner / Admin permission rows)', !db.prepare("SELECT 1 FROM audit_log WHERE action='permission.set' AND entity_id='Owner / Admin'").get());

    // ================================================== UI: the Permissions screen
    await call('POST', '/api/admin/roles', { name: 'Temp Role', department: 'Laundry', copyFrom: 'Laundry' }, OWNER);
    const own = await pageFor(OWNER);
    const p = own.page;
    await p.evaluate(() => App.switchTab('admin'));
    log('UI: Admin hub has a Permissions card', await p.locator('.admin-hub-card:has-text("Permissions")').count() === 1);
    await p.click('.admin-hub-card:has-text("Permissions")');
    await p.waitForSelector('#permTable');
    log('UI: title "Permissions", search box and "Add New Role" button', (await p.textContent('#permTitle')).includes('Permissions') && await p.locator('#permSearch').count() === 1 && await p.locator('#permAddRoleBtn').count() === 1);
    const cols = await p.$$eval('#permTable thead th.perm-role', ths => ths.map(t => t.dataset.role));
    log('UI: one column per role, Owner / Admin first, custom roles last', cols[0] === 'Owner / Admin' && cols.includes('Housekeeping Supervisor') && cols[cols.length - 1] === 'Temp Role' && cols.length === 10);
    log('UI: one row per permission + a header row per group', await p.locator('#permTable tr.perm-row').count() === keys.length && await p.locator('#permTable tr.perm-group').count() === view.data.groups.length);
    const adminBoxes = await p.$$eval('#permTable input[data-role="Owner / Admin"]', els => els.map(e => ({ d: e.disabled, c: e.checked, k: e.dataset.perm })));
    log('UI: Owner / Admin column is locked (all disabled) and ON', adminBoxes.length === keys.length && adminBoxes.every(b => b.d && b.c === (b.k !== 'leave.request')));
    log('UI: × delete only on unused custom roles', await p.locator('.perm-del[data-role="Temp Role"]').count() === 1 && await p.locator('.perm-del[data-role="Housekeeping Supervisor"]').count() === 0 && await p.locator('.perm-del[data-role="Housekeeping"]').count() === 0);
    await p.fill('#permSearch', 'lost');
    const vis = await p.$$eval('#permTable tr.perm-row', trs => trs.filter(t => t.style.display !== 'none').map(t => t.dataset.perm));
    const visG = await p.$$eval('#permTable tr.perm-group', trs => trs.filter(t => t.style.display !== 'none').map(t => t.dataset.group));
    log('UI: search filters rows (and their section headers)', vis.length === 2 && vis.includes('lost_found.log') && vis.includes('lost_found.claim') && visG.join() === 'Lost & Found', vis.join());
    await p.fill('#permSearch', 'zzzz-nothing');
    log('UI: no-match message', await p.isVisible('#permNoMatch'));
    await p.fill('#permSearch', '');
    log('UI: clearing the search shows every row again', (await p.$$eval('#permTable tr.perm-row', trs => trs.filter(t => t.style.display !== 'none').length)) === keys.length);
    // Toggle a cell from the UI: saves immediately
    const cell = 'input[data-role="Reception"][data-perm="reports.view"]';
    await p.click(`#permTable label:has(${cell})`);
    await p.waitForFunction(() => !document.querySelector('input[data-role="Reception"][data-perm="reports.view"]').disabled);
    await p.waitForTimeout(200);
    log('UI: clicking a toggle saves it on the server', db.prepare("SELECT allowed FROM role_permissions WHERE role='Reception' AND perm='reports.view'").get().allowed === 1 && await p.isChecked(cell));
    await p.click(`#permTable label:has(${cell})`);
    await p.waitForTimeout(400);
    log('UI: clicking again turns it back off', db.prepare("SELECT allowed FROM role_permissions WHERE role='Reception' AND perm='reports.view'").get().allowed === 0 && !(await p.isChecked(cell)));
    // Failed save reverts (the role was deleted behind the screen's back)
    await call('DELETE', '/api/admin/roles/' + enc('Temp Role'), null, OWNER);
    const tcell = 'input[data-role="Temp Role"][data-perm="reports.view"]';
    await p.click(`#permTable label:has(${tcell})`);
    await p.waitForTimeout(600);
    log('UI: a failed save reverts the toggle and shows a toast', !(await p.isChecked(tcell)) && /Unknown role/i.test(await p.textContent('#toast')));
    // Add New Role from the screen, then delete it with ×
    await p.click('#permAddRoleBtn');
    await p.fill('#permRoleName', 'Night Auditor');
    await p.selectOption('#permRoleDept', 'Reception');
    await p.selectOption('#permRoleCopy', 'Reception');
    await p.click('#permRoleCreate');
    await p.waitForSelector('#permTable th[data-role="Night Auditor"]', { timeout: 5000 }).catch(() => {});
    log('UI: "Add New Role" creates a new column (copied from Reception)', await p.locator('#permTable th[data-role="Night Auditor"]').count() === 1
      && await p.isChecked('input[data-role="Night Auditor"][data-perm="lost_found.claim"]') && !(await p.isChecked('input[data-role="Night Auditor"][data-perm="room_status.edit"]')));
    log('UI: Temp Role column is gone after reload of the matrix', await p.locator('#permTable th[data-role="Temp Role"]').count() === 0);
    await p.click('.perm-del[data-role="Night Auditor"]');
    await p.waitForFunction(() => !document.querySelector('#permTable th[data-role="Night Auditor"]'), null, { timeout: 5000 }).catch(() => {});
    log('UI: × deletes the unused custom role', await p.locator('#permTable th[data-role="Night Auditor"]').count() === 0 && !db.prepare("SELECT 1 FROM roles WHERE name='Night Auditor'").get());
    // User Management role chips include the custom role
    await p.evaluate(() => { AdminState.section = 'users'; AdminState.view = 'add'; AdminState.form = { name: '', username: '', role: '', department: '' }; renderAdminScreen(); });
    log('UI: User Management offers the custom role', await p.locator('.chip:has-text("Housekeeping Supervisor")').count() === 1);
    await p.evaluate(() => App.adminSetForm('role', 'Housekeeping Supervisor'));
    log('UI: and shows its department (Housekeeping)', (await p.textContent('#mainArea')).includes('Department will be set to Housekeeping'));
    await own.ctx.close();

    // Phone: no page-level horizontal scroll, the table scrolls inside its box
    const ph = await pageFor(OWNER, { ...devices['iPhone 13'] });
    await ph.page.evaluate(() => App.switchTab('admin'));
    await ph.page.click('.admin-hub-card:has-text("Permissions")');
    await ph.page.waitForSelector('#permTable');
    const dims = await ph.page.evaluate(() => { const s = document.getElementById('permScroll'); return { doc: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth, body: document.body.scrollWidth, inner: s.scrollWidth, box: s.clientWidth }; });
    log('Phone: no page-level horizontal scroll; the matrix scrolls inside its own box', dims.doc <= dims.vw && dims.body <= dims.vw && dims.inner > dims.box, JSON.stringify(dims));
    const stickyOk = await ph.page.evaluate(() => { const s = document.getElementById('permScroll'); s.scrollLeft = 400; const c = document.querySelector('#permTable tr.perm-row td.perm-sticky'); return getComputedStyle(c).position === 'sticky' && Math.abs(c.getBoundingClientRect().left - s.getBoundingClientRect().left) < 3; });
    log('Phone: the permission column stays put (sticky) while scrolling sideways', stickyOk);
    await ph.ctx.close();

    // Non-admin cannot open the screen from the UI either
    const hk2 = await pageFor(HK);
    await hk2.page.evaluate(() => { App.switchTab('admin'); });
    log('UI: Housekeeping\'s ADMIN tab shows only Task Type Management (no Permissions card)', await hk2.page.locator('.admin-hub-card:has-text("Permissions")').count() === 0 && (await hk2.page.textContent('#mainArea')).includes('Task Type'));
    await hk2.ctx.close();

    log('No JavaScript errors on any page', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    await browser.close();
    const failed = summarize();
    process.exit(failed ? 1 : 0);
  }
})();
