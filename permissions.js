'use strict';
// Role x Permission matrix (2026-11). Every authorization rule that used to be
// a hard-coded role check (`role === 'Reception'`, `canViewRoomStatus(role)`,
// `MENU_EDIT_ROLES.includes(u.role)`, LEAVE_REQUESTER_ROLES, ...) is now a
// named permission here, toggled per ROLE (every user of a role shares them)
// from the Admin > Permissions screen.
//
// What is deliberately NOT in this catalog (stays requireAdmin / Owner-Admin
// only, no toggle, so nobody can be handed a way to grant themselves more):
// user/login management, the Permissions screen and roles, and every system /
// configuration setting that was requireAdmin before (dashboard cards, floors &
// rooms, dashboard image, email, WhatsApp settings, Guest QR admin, room QR,
// recurring tasks, escalation rules, checklist template editing, guest request
// categories, leave types / leave admin, shifts and roster admin ...). The leave
// approval chain (Accounts -> Manager -> Owner) and the roster
// propose/approve flow keep their own role/stage identity on purpose, and
// department-based behaviour (task queues, 9-hour rule, multi-staff, Guest QR
// routing) stays department-based.
//
// Schema is additive only (CREATE TABLE IF NOT EXISTS) and seeded with
// INSERT OR IGNORE from each catalog entry's defaults, which reproduce
// exactly what the code did before this feature — so the first boot changes
// nobody's access, and a catalog entry added later gets its default without
// ever overwriting a toggle an Admin already changed.
const { db } = require('./db');
const SHARED = require('./shared-data');
const AUDIT = require('./audit');

const ADMIN_ROLE = 'Owner / Admin';
const BUILTIN_ROLES = SHARED.ROLES.filter(r => r !== ADMIN_ROLE);
// Departments a custom role may belong to (operational departments only —
// 'Management' is the Owner / Admin + Manager home and is not offered).
const CUSTOM_ROLE_DEPARTMENTS = SHARED.DEPARTMENTS.filter(d => d !== 'Management');
// Unknown permission keys are a programming error (a typo would silently deny
// or allow) — throw everywhere except production, where we fail closed.
const STRICT = process.env.NODE_ENV !== 'production';

const on = (...roles) => Object.fromEntries(BUILTIN_ROLES.map(r => [r, roles.includes(r)]));
const ALL = BUILTIN_ROLES;

const GROUPS = ['Tasks', 'Staff', 'Room Status', 'Lost & Found', 'Guest Requests / Complaints', 'Guest QR & Menus', 'Transport',
  'Incidents, Emergency & Escalations', 'Announcements', 'Attendance & Handover', 'Documents', 'Reports & Logs', 'Task Types',
  'WhatsApp Guest Services', 'Leave', 'Checklists', 'Payments', 'Management Dashboard', 'Plans Calendar', 'Online Booking'];

const CATALOG = [
  // ---- Tasks
  { key: 'tasks.create', group: 'Tasks', label: 'Create tasks', description: 'Create a new task from the + button.', defaults: on(...ALL) },
  { key: 'tasks.supervise', group: 'Tasks', label: 'Supervise all tasks', description: 'See every department’s tasks, act on any task, accept/complete on someone’s behalf, reset task timers and change multi-staff teams.', defaults: on() },
  // ---- Staff
  { key: 'staff.oncall_manage', group: 'Staff', label: 'Set other staff on-call', description: 'Switch on-call on/off for any on-call-eligible employee (everyone can always switch their own).', defaults: on() },
  // ---- Room Status
  { key: 'room_status.view', group: 'Room Status', label: 'View room status', description: 'Open the live Dirty / Clean / Inspected room grid.', defaults: on('Reception', 'Housekeeping', 'Manager') },
  { key: 'room_status.edit', group: 'Room Status', label: 'Change room status', description: 'Mark rooms Dirty / Clean / Inspected / Out of order.', defaults: on('Housekeeping') },
  // ---- Lost & Found
  { key: 'lost_found.log', group: 'Lost & Found', label: 'View register & log items', description: 'Open the Lost & Found register and log found items.', defaults: on('Reception', 'Housekeeping') },
  { key: 'lost_found.claim', group: 'Lost & Found', label: 'Process claims', description: 'Hand a found item back to a guest (claim).', defaults: on('Reception') },
  // ---- Guest Requests / Complaints
  { key: 'complaints.view', group: 'Guest Requests / Complaints', label: 'View guest complaint log', description: 'Every Guest Complaint task, grouped by category.', defaults: on('Reception', 'Manager') },
  { key: 'guest_requests.report', group: 'Guest Requests / Complaints', label: 'Guest request categories report', description: 'Open Guest Request Categories and its volume report (editing categories stays Admin-only).', defaults: on('Reception', 'Manager') },
  // ---- Guest QR & Menus
  { key: 'menu.coffee.availability', group: 'Guest QR & Menus', label: 'Coffee Shop menu: open & mark sold out', description: 'Open the Coffee Shop menu manager and mark items available / sold out.', defaults: on('Coffee Shop', 'Manager') },
  { key: 'menu.coffee.edit', group: 'Guest QR & Menus', label: 'Coffee Shop menu: edit items & prices', description: 'Add items, edit names, prices and photos.', defaults: on() },
  { key: 'menu.coffee.publish', group: 'Guest QR & Menus', label: 'Coffee Shop menu: publish', description: 'Publish / unpublish the menu for guests.', defaults: on() },
  { key: 'menu.laundry.availability', group: 'Guest QR & Menus', label: 'Laundry price list: open & mark unavailable', description: 'Open the Laundry price list and mark items available / unavailable.', defaults: on('Laundry', 'Manager') },
  { key: 'menu.laundry.edit', group: 'Guest QR & Menus', label: 'Laundry price list: edit items & prices', description: 'Add items, edit names, prices and photos.', defaults: on() },
  { key: 'menu.laundry.publish', group: 'Guest QR & Menus', label: 'Laundry price list: publish', description: 'Publish / unpublish the price list for guests.', defaults: on() },
  { key: 'guest_feedback.view', group: 'Guest QR & Menus', label: 'View guest feedback', description: 'Guest star ratings and reviews, and follow up on low ratings.', defaults: on('Manager') },
  { key: 'guest_qr.task_photos_all', group: 'Guest QR & Menus', label: 'See guest photos on any task', description: 'Open the photo a guest attached to any task (department staff always see their own tasks’ photos).', defaults: on('Manager') },
  // ---- Transport
  { key: 'transport.view', group: 'Transport', label: 'View airport transport', description: 'Pickup / drop bookings timeline.', defaults: on('Reception', 'Manager') },
  { key: 'transport.edit', group: 'Transport', label: 'Create & edit transport bookings', description: 'Add bookings and update their status.', defaults: on('Reception') },
  // ---- Incidents, Emergency & Escalations
  { key: 'incidents.view_all', group: 'Incidents, Emergency & Escalations', label: 'All departments’ incidents', description: 'See and resolve incidents of every department (otherwise own department only).', defaults: on('Manager') },
  { key: 'emergency.resolve', group: 'Incidents, Emergency & Escalations', label: 'Resolve emergency alerts', description: 'Mark an active emergency alert as resolved.', defaults: on('Reception', 'Manager') },
  { key: 'emergency.log', group: 'Incidents, Emergency & Escalations', label: 'View emergency alert log', description: 'History of every emergency alert.', defaults: on('Manager') },
  { key: 'escalation.log', group: 'Incidents, Emergency & Escalations', label: 'View SLA escalation log', description: 'Which overdue tasks were escalated (editing the rules stays Admin-only).', defaults: on('Manager') },
  // ---- Announcements
  { key: 'announcements.publish', group: 'Announcements', label: 'Publish announcements', description: 'Post to the notice board for your own department and delete your own posts.', defaults: on('Manager') },
  { key: 'announcements.org_wide', group: 'Announcements', label: 'Org-wide announcements', description: 'See every department’s announcements, post to all / any department and delete any post.', defaults: on() },
  // ---- Attendance & Handover
  { key: 'attendance.view_all', group: 'Attendance & Handover', label: 'View everyone’s attendance', description: 'Check-in / check-out records of all staff.', defaults: on('Manager') },
  { key: 'attendance.correct', group: 'Attendance & Handover', label: 'Correct attendance records', description: 'Edit check-in / check-out times.', defaults: on() },
  { key: 'handover.view_all', group: 'Attendance & Handover', label: 'All departments’ shift handovers', description: 'Read handover notes of every department (otherwise own department only).', defaults: on() },
  { key: 'availability.view_all', group: 'Attendance & Handover', label: 'Property-wide staff availability', description: 'Who is on leave across all departments (otherwise own department only).', defaults: on('Manager') },
  // ---- Documents
  { key: 'documents.view', group: 'Documents', label: 'View tracked documents', description: 'Document Expiry Reminder: IDs, contracts, licenses, warranties.', defaults: on('Accounts', 'Manager') },
  { key: 'documents.manage', group: 'Documents', label: 'Add / edit / delete tracked documents', description: 'Maintain the Document Expiry Reminder list.', defaults: on() },
  { key: 'attachments.delete_any', group: 'Documents', label: 'Delete any attachment', description: 'Delete files other people attached (everyone can delete their own).', defaults: on() },
  // ---- Reports & Logs
  { key: 'reports.view', group: 'Reports & Logs', label: 'Operations reports', description: 'Daily / Weekly / Monthly / Yearly / Custom task reports (Reports tab).', defaults: on() },
  { key: 'audit_log.view', group: 'Reports & Logs', label: 'View audit log', description: 'Who did what across the Ops features.', defaults: on('Manager') },
  // ---- Task Types
  { key: 'task_types.manage', group: 'Task Types', label: 'Manage task types', description: 'Add, edit, enable / disable and reorder task types (Admin tab > Task Type Management).', defaults: on('Housekeeping') },
  // ---- WhatsApp Guest Services
  { key: 'whatsapp.view', group: 'WhatsApp Guest Services', label: 'View WhatsApp guest services', description: 'Verifications, linked numbers, inbox and conversations.', defaults: on('Reception', 'Manager') },
  { key: 'whatsapp.act', group: 'WhatsApp Guest Services', label: 'Act on WhatsApp guest services', description: 'Approve / reject verifications, link and revoke numbers, reply to guests, check out rooms.', defaults: on('Reception') },
  { key: 'whatsapp.log', group: 'WhatsApp Guest Services', label: 'View WhatsApp message log', description: 'Technical log of sent / received messages (settings stay Admin-only).', defaults: on('Manager') },
  // ---- Leave
  // adminValue:false — the one exception to "Owner / Admin has everything":
  // the Owner is the final stage of the leave approval chain and must never
  // be a requester (no self-approval), exactly as before this feature.
  { key: 'leave.request', group: 'Leave', label: 'Submit leave requests', description: 'Request leave in the classic Leave tab (approvals keep their fixed Accounts → Manager → Owner chain; the Owner is never a requester).', defaults: on('Reception', 'Housekeeping', 'Maintenance', 'Coffee Shop', 'Laundry', 'Accounts'), adminValue: false },
  // ---- Checklists
  { key: 'checklist.templates_view', group: 'Checklists', label: 'View checklist templates', description: 'See the checkout inspection checklists (editing stays Admin-only).', defaults: on('Manager') },
  // ---- Payments (Lite payment links, 2026-11)
  { key: 'payments.view', group: 'Payments', label: 'View payments', description: 'Open the Payments tab: payment links, who paid, today’s totals, and the “payment received” alert.', defaults: on('Reception', 'Accounts', 'Manager') },
  { key: 'payments.create', group: 'Payments', label: 'Create & send payment links', description: 'Create a Lite payment link for a guest, share it on WhatsApp, disable a waiting link.', defaults: on('Reception', 'Accounts') },
  { key: 'payments.refund', group: 'Payments', label: 'Refund payments', description: 'Refund a paid link in full or in part (Owner by default).', defaults: on() },
  { key: 'payments.collect', group: 'Payments', label: 'Coffee orders: mark paid on delivery', description: 'Mark a guest’s Coffee Shop order as paid in cash or by card at the door.', defaults: on('Coffee Shop', 'Reception', 'Accounts', 'Manager') },
  { key: 'payments.room_charge', group: 'Payments', label: 'Coffee orders: post room charges', description: 'See Coffee Shop orders the guest charged to the room and confirm each one is posted in Jaras.', defaults: on('Reception', 'Accounts') },
  // ---- Management Dashboard (2026-12): a separate page (/management) for management only.
  { key: 'mgmt.view', group: 'Management Dashboard', label: 'Open the Management Dashboard', description: 'Open the Management Dashboard window: overview, tasks, competitor rates and integrations status.', defaults: on('Manager') },
  { key: 'mgmt.revenue', group: 'Management Dashboard', label: 'See and enter hotel revenue', description: 'See revenue, occupancy, ADR and RevPAR, and enter the Night Audit figures by hand until Jaras is connected.', defaults: on('Manager') },
  { key: 'mgmt.competitors', group: 'Management Dashboard', label: 'Manage competitor rates', description: 'Add or remove competitor hotels and enter the rates seen for them and for NAS Hotel.', defaults: on('Manager') },
  { key: 'mgmt.reviews', group: 'Management Dashboard', label: 'Guest reviews: reply, import, create tasks', description: 'Reply to Google / OTA reviews, upload OTA review exports, correct categories and create an OPS task from a review.', defaults: on('Manager') },
  { key: 'mgmt.social', group: 'Management Dashboard', label: 'Social media figures', description: 'Type in follower / reach figures for TikTok, Snapchat, X, YouTube (Instagram and Facebook come from Meta once connected).', defaults: on('Manager') },
  { key: 'payments.reports', group: 'Management Dashboard', label: 'Payment reports', description: 'See daily / monthly online payment collections in the Management Dashboard and download them as CSV.', defaults: on('Manager', 'Accounts') },
  { key: 'integrations.manage', group: 'Management Dashboard', label: 'Manage integrations', description: 'See integration settings (connection status, last sync, errors). Secret keys are never shown.', defaults: on() },
  // ---- Plans calendar (2026-12): shared management calendar at /plans (Owner / Admin; no other role by default).
  { key: 'plans.view', group: 'Plans Calendar', label: 'Use the Plans calendar', description: 'Open the shared Plans calendar: add and edit plans, change their status (Planning, Processing, In progress, Done, On hold) and comment.', defaults: on() },
// ---- Online Booking (2026-12): the hotel's own booking engine for the website (booking.js, /booking-admin/).
{ key: 'music.manage', group: 'Lobby Music', label: 'Control lobby music', description: 'Use the lobby player, control playback and adjust prayer pause duration.', defaults: on() },
  { key: 'booking.view', group: 'Online Booking', label: 'View online bookings', description: 'Open Online Booking: website bookings, availability and prices, and the new-booking alert.', defaults: on('Reception', 'Accounts', 'Manager') },
{ key: 'booking.act', group: 'Online Booking', label: 'Handle online bookings', description: 'Mark a website booking as entered in Jaras, and cancel a booking (refunds stay in Payments).', defaults: on('Reception') },
{ key: 'booking.rates', group: 'Online Booking', label: 'Rooms, prices & booking settings', description: 'Rooms for sale online, prices, date prices, closed dates, taxes, policy, and opening or closing online booking (Owner by default).', defaults: on() },
{ key: 'booking.offers', group: 'Online Booking', label: 'Offers & coupon codes', description: 'Create and switch off website offers and coupon codes (Owner by default).', defaults: on() },
];
const KEYS = new Set(CATALOG.map(p => p.key));
const BY_KEY = new Map(CATALOG.map(p => [p.key, p]));
const adminValue = (perm) => BY_KEY.get(perm).adminValue !== false;
for(const p of CATALOG){ if(!GROUPS.includes(p.group)) throw new Error('permissions: unknown group ' + p.group); }

/* ---------------------------------------------------------------- schema + seed */
db.exec(`
CREATE TABLE IF NOT EXISTS roles (
  name TEXT PRIMARY KEY,
  department TEXT NOT NULL,
  builtin INTEGER NOT NULL,
  created_by TEXT,
  created_at INTEGER,
  status TEXT NOT NULL DEFAULT 'ACTIVE'
);
CREATE TABLE IF NOT EXISTS role_permissions (
  role TEXT NOT NULL,
  perm TEXT NOT NULL,
  allowed INTEGER NOT NULL,
  updated_by TEXT,
  updated_at INTEGER,
  PRIMARY KEY (role, perm)
);
`);

function seed(){
  const now = Date.now();
  const insRole = db.prepare('INSERT OR IGNORE INTO roles (name, department, builtin, created_by, created_at, status) VALUES (?,?,1,NULL,?,\'ACTIVE\')');
  for(const r of BUILTIN_ROLES) insRole.run(r, SHARED.ROLE_DEPARTMENT[r] || 'Reception', now);
  const insPerm = db.prepare('INSERT OR IGNORE INTO role_permissions (role, perm, allowed, updated_by, updated_at) VALUES (?,?,?,NULL,?)');
  const roles = db.prepare('SELECT name, builtin FROM roles').all();
  for(const r of roles){
    for(const p of CATALOG){
      // A custom role gets OFF for a catalog entry added after it was made
      // (least privilege); a built-in role gets the entry's documented default.
      const allowed = r.builtin ? !!p.defaults[r.name] : false;
      insPerm.run(r.name, p.key, allowed ? 1 : 0, now);
    }
  }
}
seed();

/* ---------------------------------------------------------------- cache */
let cache = null; // { roles: Map(name -> {department, builtin}), allowed: Map(role -> Set(perm)) }
function load(){
  if(cache) return cache;
  const roles = new Map();
  for(const r of db.prepare("SELECT name, department, builtin, created_at FROM roles WHERE status='ACTIVE' ORDER BY builtin DESC, created_at, name").all()){
    roles.set(r.name, { department: r.department, builtin: !!r.builtin, createdAt: r.created_at });
  }
  const allowed = new Map();
  for(const r of db.prepare('SELECT role, perm FROM role_permissions WHERE allowed=1').all()){
    if(!allowed.has(r.role)) allowed.set(r.role, new Set());
    allowed.get(r.role).add(r.perm);
  }
  cache = { roles, allowed };
  return cache;
}
function invalidate(){ cache = null; }

/* ---------------------------------------------------------------- checks */
function assertKey(perm){
  if(KEYS.has(perm)) return true;
  if(STRICT) throw new Error('Unknown permission key: ' + perm);
  return false;
}
function isActiveUser(user){ return !!user && (user.status === undefined || user.status === 'ACTIVE'); }
function can(user, perm){
  if(!assertKey(perm)) return false;
  if(!isActiveUser(user)) return false;
  if(user.role === ADMIN_ROLE) return adminValue(perm);
  const set = load().allowed.get(user.role);
  return !!(set && set.has(perm) && load().roles.has(user.role));
}
function permissionsFor(user){
  if(!isActiveUser(user)) return [];
  return CATALOG.map(p => p.key).filter(k => can(user, k));
}

/* ---------------------------------------------------------------- roles */
function customRoles(){ return [...load().roles.entries()].filter(([, r]) => !r.builtin).map(([name]) => name); }
// Built-in roles in their fixed order (Owner / Admin first), then active custom roles.
function allRoles(){ return SHARED.ROLES.concat(customRoles()); }
function isValidRole(name){ return SHARED.ROLES.includes(name) || customRoles().includes(name); }
function customRoleDepartment(name){ const r = load().roles.get(name); return r && !r.builtin ? r.department : null; }
function roleDepartments(){
  const out = Object.assign({}, SHARED.ROLE_DEPARTMENT);
  for(const n of customRoles()) out[n] = customRoleDepartment(n);
  return out;
}
function rolesWith(perm){ return allRoles().filter(r => can({ role: r }, perm)); }
// Hook SHARED.departmentForRole / SHARED.isValidRole up to the roles table so
// every existing caller accepts active custom roles too.
SHARED.registerCustomRoles({ department: customRoleDepartment, isValid: (n) => customRoles().includes(n) });

function userCount(role){ return db.prepare('SELECT COUNT(*) c FROM users WHERE role=?').get(role).c; }

function fail(code, error){ return { code, error }; }

function adminView(){
  const matrix = {};
  const roles = [{ name: ADMIN_ROLE, department: SHARED.ROLE_DEPARTMENT[ADMIN_ROLE], builtin: true, locked: true, userCount: userCount(ADMIN_ROLE) }];
  matrix[ADMIN_ROLE] = Object.fromEntries(CATALOG.map(p => [p.key, adminValue(p.key)]));
  const ordered = BUILTIN_ROLES.filter(n => load().roles.has(n)).concat(customRoles());
  for(const name of ordered){
    const r = load().roles.get(name);
    roles.push({ name, department: r.department, builtin: r.builtin, locked: false, userCount: userCount(name) });
    matrix[name] = Object.fromEntries(CATALOG.map(p => [p.key, can({ role: name }, p.key)]));
  }
  return {
    groups: GROUPS.map(g => ({ name: g, permissions: CATALOG.filter(p => p.group === g).map(p => ({ key: p.key, label: p.label, description: p.description })) })).filter(g => g.permissions.length),
    roles, matrix, departments: CUSTOM_ROLE_DEPARTMENTS,
  };
}

function setPermission(actor, role, perm, allowed){
  role = String(role || ''); perm = String(perm || '');
  if(role === ADMIN_ROLE) return fail(400, 'Owner / Admin permissions are fixed and cannot be changed.');
  if(!load().roles.has(role)) return fail(400, 'Unknown role.');
  if(!KEYS.has(perm)) return fail(400, 'Unknown permission.');
  if(typeof allowed !== 'boolean') return fail(400, 'allowed must be true or false.');
  const old = can({ role }, perm);
  const now = Date.now();
  db.prepare(`INSERT INTO role_permissions (role, perm, allowed, updated_by, updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT(role, perm) DO UPDATE SET allowed=excluded.allowed, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
    .run(role, perm, allowed ? 1 : 0, actor.id, now);
  invalidate();
  if(old !== allowed) AUDIT.logAudit(actor.id, 'permission.set', 'role', role, `${perm}: ${old ? 'on' : 'off'} → ${allowed ? 'on' : 'off'}`);
  return { ok: true, role, perm, allowed };
}

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ()./-]*$/;
function createRole(actor, body){
  body = body || {};
  const name = String(body.name || '').trim().replace(/\s+/g, ' ');
  const department = String(body.department || '');
  const copyFrom = String(body.copyFrom || '');
  if(name.length < 2 || name.length > 40) return fail(400, 'Role name must be 2–40 characters.');
  if(!NAME_RE.test(name)) return fail(400, 'Role name may use letters, numbers, spaces and ( ) . / - only.');
  const lower = name.toLowerCase();
  if(SHARED.ROLES.some(r => r.toLowerCase() === lower)) return fail(409, 'That is a built-in role name.');
  if(db.prepare('SELECT 1 FROM roles WHERE lower(name)=?').get(lower)) return fail(409, 'A role with that name already exists.');
  if(!CUSTOM_ROLE_DEPARTMENTS.includes(department)) return fail(400, 'Choose a department: ' + CUSTOM_ROLE_DEPARTMENTS.join(', ') + '.');
  if(!copyFrom || !(copyFrom === ADMIN_ROLE || load().roles.has(copyFrom))) return fail(400, 'Choose an existing role to copy permissions from.');
  const now = Date.now();
  db.exec('BEGIN');
  try{
    db.prepare("INSERT INTO roles (name, department, builtin, created_by, created_at, status) VALUES (?,?,0,?,?,'ACTIVE')").run(name, department, actor.id, now);
    const ins = db.prepare('INSERT INTO role_permissions (role, perm, allowed, updated_by, updated_at) VALUES (?,?,?,?,?)');
    for(const p of CATALOG) ins.run(name, p.key, can({ role: copyFrom }, p.key) ? 1 : 0, actor.id, now);
    db.exec('COMMIT');
  }catch(e){ db.exec('ROLLBACK'); throw e; }
  invalidate();
  AUDIT.logAudit(actor.id, 'role.create', 'role', name, `department ${department}, copied from ${copyFrom}`);
  return { ok: true, role: { name, department, builtin: false, locked: false, userCount: 0 } };
}

function deleteRole(actor, name){
  name = String(name || '');
  if(name === ADMIN_ROLE || SHARED.ROLES.includes(name)) return fail(400, 'Built-in roles cannot be deleted.');
  if(!load().roles.has(name)) return fail(404, 'Role not found.');
  const n = userCount(name);
  if(n > 0) return fail(409, `This role is used by ${n} user${n === 1 ? '' : 's'} — change their role first.`);
  db.exec('BEGIN');
  try{
    db.prepare('DELETE FROM role_permissions WHERE role=?').run(name);
    db.prepare('DELETE FROM roles WHERE name=? AND builtin=0').run(name);
    db.exec('COMMIT');
  }catch(e){ db.exec('ROLLBACK'); throw e; }
  invalidate();
  AUDIT.logAudit(actor.id, 'role.delete', 'role', name, null);
  return { ok: true };
}

module.exports = {
  ADMIN_ROLE, BUILTIN_ROLES, CUSTOM_ROLE_DEPARTMENTS, CATALOG, GROUPS, KEYS,
  can, permissionsFor, allRoles, isValidRole, roleDepartments, rolesWith, customRoles,
  adminView, setPermission, createRole, deleteRole, invalidate,
};
