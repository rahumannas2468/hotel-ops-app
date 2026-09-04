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

const DEPARTMENTS = ['Reception','Housekeeping','Maintenance','Coffee Shop','Accounts','Management'];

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
];
const DELIVERY_TYPES = ['Food Delivery','Outside Food Delivery','Room Service Delivery'];

// The 4 main task categories shown on the New Task screen, in display
// order. Each is exactly one department, so selecting a category also
// sets the task's department (see TASK_TYPES above).
const TASK_CATEGORIES = ['Reception','Housekeeping','Maintenance','Coffee Shop'];

const DAY_NAMES = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const DAY_NAMES_FULL = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

const ROLES = ['Owner / Admin','Reception','Housekeeping','Maintenance','Coffee Shop','Accounts'];
const SLA_MIN = { Urgent: 15, Normal: 30 };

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
  'Accounts': 'Accounts',
};
function departmentForRole(role){
  return ROLE_DEPARTMENT[role] || 'Reception';
}

module.exports = {
  FLOORS, ALL_ROOMS, DEPARTMENTS, TASK_TYPES, DELIVERY_TYPES, TASK_CATEGORIES,
  DAY_NAMES, DAY_NAMES_FULL, ROLES, SLA_MIN, getFloor, taskTypeDept,
  ROLE_DEPARTMENT, departmentForRole,
};
