// Shared reference data used by both the server (for validation) and the
// client (served via GET /api/constants). Single source of truth.
'use strict';

const FLOORS = [
  { id: 'F1', name: 'First Floor', rooms: [101,102,103,104,105,106,107,108,109,110,111,112,113] },
  { id: 'F2', name: 'Second Floor', rooms: [201,202,203,204,205,206,207,208,209,210,211,212,213] },
  { id: 'F3', name: 'Third Floor', rooms: [301,302,303,304,305,306,307,308,309,310,311,312,313] },
  { id: 'F4', name: 'Fourth Floor', rooms: [401,402,403,404,405,406] },
];
const ALL_ROOMS = FLOORS.flatMap(f => f.rooms);

const DEPARTMENTS = ['Reception','Housekeeping','Maintenance','Coffee Shop','Laundry','Accounts','Management'];

// Task types are grouped into 4 top-level categories shown in the New
// Task screen (Reception, Housekeeping, Maintenance, Coffee Shop) — the
// category a task type belongs to IS its department (dept), so picking a
// category on the client both narrows the type list AND fixes the task's
// department in one step; no separate manual department picker is needed.
// No task type below has ever been deleted — Food Delivery / Outside Food
// Delivery / Room Service Delivery moved from Housekeeping to the new
// Coffee Shop category (2026-09-04) since they are food/beverage/room
// delivery tasks, not cleaning tasks; every other type kept its original
// department.
const TASK_TYPES = [
  { name:'AC Problem', dept:'Maintenance' },
  { name:'Electrical Problem', dept:'Maintenance' },
  { name:'Plumbing Problem', dept:'Maintenance' },
  { name:'Water Problem', dept:'Maintenance' },
  { name:'TV Problem', dept:'Maintenance' },
  { name:'Internet / Wi-Fi Problem', dept:'Maintenance' },
  { name:'Housekeeping', dept:'Housekeeping' },
  { name:'Room Cleaning', dept:'Housekeeping' },
  { name:'Extra Towels', dept:'Housekeeping' },
  { name:'Extra Linen', dept:'Housekeeping' },
  { name:'Extra Pillow', dept:'Housekeeping' },
  { name:'Guest Complaint', dept:'Reception' },
  { name:'Food Delivery', dept:'Coffee Shop' },
  { name:'Outside Food Delivery', dept:'Coffee Shop' },
  { name:'Room Service Delivery', dept:'Coffee Shop' },
  { name:'Room Check', dept:'Housekeeping' },
  { name:'Checkout Check', dept:'Housekeeping' },
  { name:'Lost & Found', dept:'Housekeeping' },
  { name:'Maintenance', dept:'Maintenance' },
  { name:'Other', dept:'Reception' },
  // Laundry (2026-10): guest laundry orders from the Guest QR app and laundry pickups.
  { name:'Laundry Service', dept:'Laundry' },
];
const DELIVERY_TYPES = ['Food Delivery','Outside Food Delivery','Room Service Delivery'];

// The 4 main task categories shown on the New Task screen, in display
// order. Each is exactly one department, so selecting a category also
// sets the task's department (see TASK_TYPES above).
const TASK_CATEGORIES = ['Reception','Housekeeping','Maintenance','Coffee Shop','Laundry'];

const DAY_NAMES = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const DAY_NAMES_FULL = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

// 'Manager' added 2026-09 (Leave Management feature) as the 2nd of 3
// required Leave approval stages (Accounts -> Manager -> Owner/Admin).
// Like Owner/Admin it has no task work-queue of its own (see
// ROLE_DEPARTMENT below) — it is an administrative/approval role only.
const ROLES = ['Owner / Admin','Reception','Housekeeping','Maintenance','Coffee Shop','Laundry','Accounts','Manager'];
const SLA_MIN = { Urgent: 15, Normal: 30 };

// Leave Management (2026-09). Only these 5 operational roles can submit a
// Leave Request from the app — Accounts/Manager/Owner-Admin are the
// approval chain, not requesters, so self-approval can never arise for
// the two later stages. (An Accounts employee can still request leave;
// see leave.js for how that single-approver edge case is handled.)
const LEAVE_REQUESTER_ROLES = ['Reception','Housekeeping','Maintenance','Coffee Shop','Laundry','Accounts'];
// Initial Leave Types — seeded once into the leave_types table (see
// leave.js) and Admin-editable from there afterwards (add / rename /
// enable-disable), exactly like Task Types in config.js. This array is
// only ever read for that one-time seed, never as a runtime allow-list —
// so adding a 6th type later never requires touching this file or a
// redeploy.
const LEAVE_TYPES_DEFAULT = ['Annual Leave','Sick Leave','Emergency Leave','Unpaid Leave','Other'];
// The 3 required approval stages, in order. Fixed by design (the feature
// spec requires exactly Accounts -> Manager -> Owner/Admin) — not
// admin-configurable, unlike Leave Types.
const LEAVE_APPROVAL_STAGES = ['accounts','manager','owner'];
const LEAVE_STAGE_ROLE = { accounts:'Accounts', manager:'Manager', owner:'Owner / Admin' };

// Housekeeping Multi-Staff Task Assignment (2026-09). Departments listed
// here can have a task assigned to 2+ employees at once (see POST
// /api/tasks in server.js), each tracked with their own
// Assigned/Accepted/Completed status in the task_assignees table. Shipped
// for Housekeeping first per the feature spec; adding another department
// (e.g. Maintenance) later is exactly one line here plus its own tests —
// nothing about the schema, endpoints, or single-assignee path needs to
// change.
const MULTI_STAFF_DEPTS = ['Housekeeping'];

function getFloor(room){
  const f = Math.floor(Number(room)/100);
  return {1:'First Floor',2:'Second Floor',3:'Third Floor',4:'Fourth Floor'}[f] || 'Unknown';
}
function taskTypeDept(typeName){
  const t = TASK_TYPES.find(t => t.name === typeName);
  return t ? t.dept : 'Reception';
}

// A role always belongs to exactly one department — this is the single
// source of truth the server uses (POST /api/users, PATCH
// /api/users/:id/role) so a client can never write a mismatched
// role/department pair (e.g. a Housekeeping role filed under Accounts).
const ROLE_DEPARTMENT = {
  'Owner / Admin': 'Management',
  'Reception': 'Reception',
  'Housekeeping': 'Housekeeping',
  'Maintenance': 'Maintenance',
  'Coffee Shop': 'Coffee Shop',
  'Laundry': 'Laundry',
  'Accounts': 'Accounts',
  'Manager': 'Management',
};
// Custom roles (2026-11, permissions.js) live in the database, not here —
// permissions.js registers a resolver at boot so departmentForRole() and
// isValidRole() also answer for active custom roles (department comes from
// the roles table). Built-in roles always answer from the fixed map above.
let customRoles = null;
function registerCustomRoles(resolver){ customRoles = resolver; }
function departmentForRole(role){
  if(ROLE_DEPARTMENT[role]) return ROLE_DEPARTMENT[role];
  const d = customRoles && customRoles.department(role);
  return d || 'Reception';
}
function isValidRole(role){
  return ROLES.includes(role) || !!(customRoles && customRoles.isValid(role));
}

module.exports = {
  FLOORS, ALL_ROOMS, DEPARTMENTS, TASK_TYPES, DELIVERY_TYPES, TASK_CATEGORIES,
  DAY_NAMES, DAY_NAMES_FULL, ROLES, SLA_MIN, getFloor, taskTypeDept,
  ROLE_DEPARTMENT, departmentForRole, isValidRole, registerCustomRoles,
  LEAVE_REQUESTER_ROLES, LEAVE_TYPES_DEFAULT, LEAVE_APPROVAL_STAGES, LEAVE_STAGE_ROLE,
  MULTI_STAFF_DEPTS,
};
