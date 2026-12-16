'use strict';

/* =========================================================
   API LAYER
========================================================= */
let AUTH_TOKEN = localStorage.getItem('hotelops_token') || null;
let ResetTokenValue = null; // raw token from a password-reset link's ?token= param
let PendingRoomScanToken = null; // raw token from a Room QR link's ?room_scan= param, resolved once logged in

async function api(method, path, body){
  const headers = {'Content-Type':'application/json'};
  if(AUTH_TOKEN) headers['Authorization'] = 'Bearer ' + AUTH_TOKEN;
  let res;
  try{
    res = await fetch(path, {method, headers, body: body!==undefined ? JSON.stringify(body) : undefined});
  }catch(netErr){
    const err = new Error('Cannot reach the server. Check your connection.');
    err.status = 0;
    throw err;
  }
  let data = null;
  try{ data = await res.json(); }catch(e){ data = null; }
  if(!res.ok){
    const err = new Error((data && data.error) || ('Request failed (' + res.status + ')'));
    err.status = res.status;
    throw err;
  }
  return data;
}

/* =========================================================
   REFERENCE DATA (fetched from /api/constants once)
========================================================= */
let FLOORS = [], DEPARTMENTS = [], TASK_TYPES = [], DELIVERY_TYPES = [], TASK_CATEGORIES = [];
let DAY_NAMES = [], DAY_NAMES_FULL = [], ROLES = [], SLA_MIN = { Urgent:15, Normal:30 };
let DASHBOARD_CARDS = [];
let LEAVE_TYPES = [], LEAVE_REQUESTER_ROLES = [];
let MULTI_STAFF_DEPTS = [];
let ROLE_DEPARTMENTS = {}; // role -> department, incl. Admin-created custom roles (permissions.js)

async function loadConstants(){
  const c = await api('GET', '/api/constants');
  FLOORS = c.floors; DEPARTMENTS = c.departments; TASK_TYPES = c.taskTypes; DELIVERY_TYPES = c.deliveryTypes;
  TASK_CATEGORIES = c.taskCategories || ['Reception','Housekeeping','Maintenance','Coffee Shop','Laundry'];
  DAY_NAMES = c.dayNames; DAY_NAMES_FULL = c.dayNamesFull; ROLES = c.roles; SLA_MIN = c.slaMin;
  DASHBOARD_CARDS = c.dashboardCards || [];
  LEAVE_TYPES = c.leaveTypes || []; LEAVE_REQUESTER_ROLES = c.leaveRequesterRoles || [];
  MULTI_STAFF_DEPTS = c.multiStaffDepts || [];
  ROLE_DEPARTMENTS = c.roleDepartments || {};
}

/* =========================================================
   APP STATE
========================================================= */
const State = {
  me: null,
  tasks: [],
  staff: [],
  dashboardImage: null,
  activeTab: 'home',
  taskFilter: 'ALL', taskFloorFilter: 'ALL', taskDeptFilter: 'ALL', taskEmpFilter: 'ALL',
  shiftDeptFilter: 'ALL',
  now: Date.now(),
  loginState: 'login', // 'login' | 'forgot' | 'forceChange'
  loginError: '', loginInfo: '',
};

function isAdmin(){ return !!(State.me && State.me.role === 'Owner / Admin'); }
// Role x Permission matrix (permissions.js): the server sends the keys this
// user's role has with /api/me and /api/login (State.me.permissions); every
// UI gate below mirrors the server's own can(user, key) check with it. The
// server stays authoritative — hiding something here is never the only guard.
function can(key){ return !!(State.me && Array.isArray(State.me.permissions) && State.me.permissions.includes(key)); }
function canSuperviseTasks(){ return can('tasks.supervise'); }
function isReception(){ return !!(State.me && State.me.dept === 'Reception'); }
function isOpsStaff(){ return !!(State.me && (State.me.dept === 'Housekeeping' || State.me.dept === 'Maintenance' || State.me.dept === 'Coffee Shop' || State.me.dept === 'Laundry')); }
function isHousekeeping(){ return !!(State.me && State.me.dept === 'Housekeeping'); }
// A role with task_types.manage (Housekeeping by default) gets exactly one
// Admin-tab capability — Task Type Management — and nothing else in the
// Admin hub (see renderAdminScreen()). Owner/Admin keeps everything.
function canManageTaskTypes(){ return isAdmin() || can('task_types.manage'); }
function canCreateTasks(){ return can('tasks.create'); } // ON for every role by default

// ---- Leave Management (2026-09) ----
// Who can submit a Leave Request — the 5 operational roles the feature
// spec lists (server.js independently enforces the same list; this is
// purely for what the UI shows).
function isLeaveRequester(){ return can('leave.request'); }
// Who can act on at least one of the 3 approval stages.
function isLeaveApprover(){ return !!(State.me && (State.me.role==='Accounts' || State.me.role==='Manager' || State.me.role==='Owner / Admin')); }
// Which single stage THIS user's role approves, or null.
function myApprovalStage(){
  if(!State.me) return null;
  if(State.me.role==='Accounts') return 'accounts';
  if(State.me.role==='Manager') return 'manager';
  if(State.me.role==='Owner / Admin') return 'owner';
  return null;
}
function staffById(id){ return State.staff.find(e => e.id === id); }
function displayName(id){ if(!id) return null; if(id === 'whatsapp') return 'WhatsApp guest'; const e = staffById(id); return escapeHtml(e ? e.name : id); }
function canViewEmployeeDetail(targetId){ return isAdmin() || (State.me && State.me.id === targetId); }

/* =========================================================
   TIME / FORMAT HELPERS
========================================================= */
/* Escape any value before it's concatenated into an innerHTML string.
   Applied to every field a user can type (task descriptions, completion
   notes, employee names) so a malicious task/note/name can't inject HTML
   or script into another logged-in user's session (stored XSS). */
function escapeHtml(s){
  if(s===null || s===undefined) return '';
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function pad(n){ return n<10 ? '0'+n : ''+n; }
// Fixed-offset Saudi Arabia / Riyadh time (UTC+3, no DST) — same trick
// reports.js uses server-side (RIYADH_OFFSET_MS), so the Home screen
// greeting always reflects the HOTEL's local time, not the viewing
// device's timezone (a staff member checking in from abroad still sees
// Riyadh time here).
const RIYADH_OFFSET_MS_CLIENT = 3 * 60 * 60 * 1000;
const MONTHS_SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function riyadhNowClient(){ return new Date(Date.now() + RIYADH_OFFSET_MS_CLIENT); }
function greetingWordFor(hour){
  if(hour < 12) return 'Good Morning';
  if(hour < 17) return 'Good Afternoon';
  return 'Good Evening';
}
function riyadhGreetingParts(){
  const s = riyadhNowClient();
  const dayName = (DAY_NAMES_FULL && DAY_NAMES_FULL.length) ? DAY_NAMES_FULL[s.getUTCDay()] : '';
  const dateStr = (dayName?dayName+', ':'') + s.getUTCDate()+' '+MONTHS_SHORT[s.getUTCMonth()]+' '+s.getUTCFullYear();
  let h = s.getUTCHours(), m = s.getUTCMinutes();
  const ap = h>=12?'PM':'AM';
  let h12 = h%12; if(h12===0) h12=12;
  return { greeting: greetingWordFor(s.getUTCHours()), dateStr, timeStr: h12+':'+pad(m)+' '+ap };
}
function fmtClock(d){
  let h=d.getHours(), m=d.getMinutes();
  const ap = h>=12?'PM':'AM';
  h = h%12; if(h===0) h=12;
  return h+':'+pad(m)+' '+ap;
}
function shiftLabel(shift){ return shift ? shift.start+'–'+shift.end : 'OFF'; }
function minutesOfDay(d){ return d.getHours()*60+d.getMinutes(); }
function toMinutes(t){ const [h,m]=t.split(':').map(Number); return h*60+m; }
function shiftDurationHours(start,end){
  let s = toMinutes(start), e = toMinutes(end);
  if(e<=s) e += 24*60;
  return (e-s)/60;
}
function getFloor(room){
  const f = FLOORS.find(fl => fl.rooms.includes(Number(room)));
  return f ? f.name : 'Unknown';
}
function elapsedMin(from, to){ return Math.max(0, Math.round(((to||State.now) - from)/60000)); }
function fmtDuration(mins){
  if(mins < 60) return mins+' min';
  const h = Math.floor(mins/60), m = mins%60;
  return h+'h '+(m? m+'m':'').trim();
}
function isTodayMs(ms){
  const d = new Date(ms), n = new Date(State.now);
  return d.getFullYear()===n.getFullYear() && d.getMonth()===n.getMonth() && d.getDate()===n.getDate();
}
function taskTypeDept(typeName){
  const t = TASK_TYPES.find(t=>t.name===typeName);
  return t ? t.dept : 'Reception';
}

/* =========================================================
   SHIFT / DUTY HELPERS
========================================================= */
function isShiftActiveToday(shift, nowMin){
  if(!shift) return false;
  const s = toMinutes(shift.start), e = toMinutes(shift.end);
  if(e<=s){ return nowMin>=s; }
  return nowMin>=s && nowMin<e;
}
function isShiftCarryFromYesterday(shift, nowMin){
  if(!shift) return false;
  const s = toMinutes(shift.start), e = toMinutes(shift.end);
  if(e<=s){ return nowMin<e; }
  return false;
}
function dutyStatus(employee, now){
  now = now || new Date(State.now);
  const day = now.getDay();
  const yday = (day+6)%7;
  const nowMin = minutesOfDay(now);
  const todayShift = employee.schedule[day];
  const ydayShift = employee.schedule[yday];
  const onDuty = isShiftActiveToday(todayShift, nowMin) || isShiftCarryFromYesterday(ydayShift, nowMin);
  if(onDuty) return {status:'ON DUTY', shift: isShiftActiveToday(todayShift,nowMin)?todayShift:ydayShift};
  if(employee.onCallEligible && employee.onCall) return {status:'ON CALL', shift:null};
  return {status:'OFF DUTY', shift:null};
}
function activeShiftTodayLabel(employee, now){
  now = now || new Date(State.now);
  return shiftLabel(employee.schedule[now.getDay()]);
}
// Housekeeping Multi-Staff Task Assignment (2026-09) helpers. A multi-staff
// task (t.assignees.length>0) has t.assignedId===null, so every place that
// used to read t.assignedId alone now also checks t.assignees — see each
// call site below for why. None of this changes a single-assignee task's
// behavior at all.
function myAssigneeRow(t, empId){
  return (t.assignees||[]).find(a=>a.userId===empId) || null;
}
function taskAssigneeNames(t){
  return (t.assignees||[]).map(a=>displayName(a.userId)).join(', ');
}
// "Busy" for a multi-staff task means this employee has personally
// ACCEPTED their part and not yet completed it — matching the legacy rule
// that assignment-that-has-been-accepted is what makes someone busy.
function activeTaskFor(empId){
  return State.tasks.find(t => {
    if(t.assignedId===empId && t.status==='IN_PROGRESS') return true;
    const a = myAssigneeRow(t, empId);
    return !!(a && a.status==='ACCEPTED');
  }) || null;
}
function employeeAvailability(e){
  const activeTask = activeTaskFor(e.id);
  if(activeTask) return {state:'BUSY', room:activeTask.room, task:activeTask};
  if(e.status === 'DISABLED') return {state:'DISABLED'};
  const duty = dutyStatus(e);
  if(duty.status==='ON DUTY') return {state:'AVAILABLE'};
  if(duty.status==='ON CALL') return {state:'ON CALL'};
  return {state:'OFF DUTY'};
}
function availabilityBadge(av){
  if(av.state==='BUSY') return '<span class="badge badge-busy">BUSY — Room '+av.room+'</span>';
  if(av.state==='AVAILABLE') return '<span class="badge badge-available">AVAILABLE</span>';
  if(av.state==='ON CALL') return '<span class="badge badge-oncall">ON CALL</span>';
  if(av.state==='DISABLED') return '<span class="badge badge-disabled">DISABLED</span>';
  return '<span class="badge badge-offduty">OFF DUTY</span>';
}
function activeNowList(){
  return State.tasks.filter(t => (t.status==='IN_PROGRESS' || t.status==='ACCEPTED') && (t.assignedId || (t.assignees&&t.assignees.length)))
    .slice().sort((a,b)=>(a.assignedAt||a.startedAt||0)-(b.assignedAt||b.startedAt||0));
}

/* =========================================================
   TASK HELPERS
========================================================= */
// Task Timer Logic (2026-09): the working timer starts the moment an
// employee is assigned (t.assignedAt), and a task is OVERDUE once "now"
// passes t.dueAt (assignedAt + that Task Type's Expected Completion Time,
// snapshotted at assignment time — see server.js). Historical tasks from
// before this feature have no assignedAt/dueAt and fall back to the old
// creation-time + priority SLA_MIN calculation so they still display
// sensibly instead of silently becoming "never overdue".
function isTaskOverdue(t){
  if(t.status==='COMPLETED') return false;
  if(t.dueAt) return State.now > t.dueAt;
  const sla = SLA_MIN[t.priority] || SLA_MIN.Normal;
  return elapsedMin(t.createdAt) > sla;
}
// Returns the live timer figures used across the dashboard/task cards/task
// detail modal: how long it's been worked on, and either minutes remaining
// or minutes overdue (never both).
function taskTimerInfo(t){
  const assignedAt = t.assignedAt || t.startedAt || null; // legacy fallback
  const dueAt = t.dueAt || null;
  const endPoint = t.completedAt || State.now;
  const workingMin = assignedAt ? elapsedMin(assignedAt, endPoint) : null;
  let remainingMin = null, overdueByMin = null;
  if(dueAt && t.status!=='COMPLETED'){
    // Classify by the raw ms difference (not a rounded minute count) so a
    // task that is overdue by only a few seconds is never mis-rounded into
    // "0 min remaining" — it must always agree with isTaskOverdue(), which
    // flips the instant now() passes dueAt. Once overdue, floor to whole
    // minutes but never show less than 1 (matches isTaskOverdue()'s stated
    // example: overdue by any amount reads as "OVERDUE BY 1 min" at minimum).
    const diffMs = dueAt - State.now;
    if(diffMs > 0) remainingMin = Math.ceil(diffMs/60000);
    else overdueByMin = Math.max(1, Math.round(Math.abs(diffMs)/60000));
  }
  return { assignedAt, dueAt, workingMin, remainingMin, overdueByMin };
}
function taskWaitingMin(t){
  if(t.status==='COMPLETED') return elapsedMin(t.createdAt, t.completedAt);
  return elapsedMin(t.createdAt);
}
function responseTimeMin(t){ return t.acceptedAt ? elapsedMin(t.createdAt, t.acceptedAt) : null; }
function resolutionTimeMin(t){ return t.completedAt ? elapsedMin(t.createdAt, t.completedAt) : null; }
// No more START WORK step — assignment itself starts the timer, so there
// is only an ACCEPT (assign-to-me) action and a COMPLETE action now.
function friendlyActionLabels(t){
  if(DELIVERY_TYPES.includes(t.type)) return {accept:'ACCEPT', complete:'DELIVERED'};
  return {accept:'ACCEPT TASK', complete:'COMPLETE TASK'};
}
function todayTasks(){ return State.tasks.filter(t => isTodayMs(t.createdAt)); }
function computeDashStats(){
  const list = todayTasks();
  return {
    total:list.length,
    completed:list.filter(t=>t.status==='COMPLETED').length,
    pending:list.filter(t=>t.status==='NEW').length,
    inprogress:list.filter(t=>t.status==='IN_PROGRESS'||t.status==='ACCEPTED').length,
    overdue:list.filter(t=>isTaskOverdue(t)).length,
    urgent:list.filter(t=>t.priority==='Urgent' && t.status!=='COMPLETED').length,
  };
}
// Drives the header bell's badge count — every currently-overdue task
// visible to this account (the same /api/tasks scoping the server already
// applies: Admin/Reception see all, ops staff see their own + their dept's
// unassigned queue). Purely a read of existing data; no separate
// notifications table/feature.
function notificationCount(){
  return State.tasks.filter(t => t.status!=='COMPLETED' && isTaskOverdue(t)).length;
}
// Housekeeping Multi-Staff Task Assignment (2026-09): a multi-staff task's
// overall status (t.status) reflects the WHOLE team — it can still say
// IN_PROGRESS while THIS employee has already personally completed their
// part, or vice versa. Every per-employee stat below must reflect this
// employee's own task_assignees row, not the shared overall status, or one
// teammate's work would misreport as another's.
function personalStatusFor(t, empId){
  if(t.assignedId===empId) return t.status;
  const a = myAssigneeRow(t, empId);
  if(!a) return t.status;
  return a.status==='COMPLETED' ? 'COMPLETED' : (a.status==='ACCEPTED' ? 'IN_PROGRESS' : 'NEW');
}
function personalAcceptedAt(t, empId){
  if(t.assignedId===empId) return t.acceptedAt;
  const a = myAssigneeRow(t, empId);
  return a ? a.acceptedAt : null;
}
function personalCompletedAt(t, empId){
  if(t.assignedId===empId) return t.completedAt;
  const a = myAssigneeRow(t, empId);
  return a ? a.completedAt : null;
}
function empTasksInRange(empId, range){
  return State.tasks.filter(t=>{
    if(t.assignedId!==empId && !myAssigneeRow(t, empId)) return false;
    if(range==='today') return isTodayMs(t.createdAt);
    if(range==='week') return (State.now - t.createdAt) <= 7*24*60*60*1000;
    if(range==='month') return (State.now - t.createdAt) <= 31*24*60*60*1000;
    return true;
  });
}
function empActiveTaskCount(empId){
  return State.tasks.filter(t=>(t.assignedId===empId || myAssigneeRow(t, empId)) && personalStatusFor(t,empId)!=='COMPLETED').length;
}
function computeEmpStats(empId, range){
  const list = empTasksInRange(empId, range||'today');
  const completed = list.filter(t=>personalStatusFor(t,empId)==='COMPLETED');
  const pending = list.filter(t=>personalStatusFor(t,empId)==='NEW');
  const inprog = list.filter(t=>personalStatusFor(t,empId)==='IN_PROGRESS');
  const overdue = list.filter(t=>isTaskOverdue(t) && personalStatusFor(t,empId)!=='COMPLETED');
  const respTimes = list.filter(t=>personalAcceptedAt(t,empId)).map(t=>elapsedMin(t.createdAt, personalAcceptedAt(t,empId)));
  const resTimes = completed.filter(t=>personalCompletedAt(t,empId)).map(t=>elapsedMin(t.createdAt, personalCompletedAt(t,empId)));
  const avgResp = respTimes.length? Math.round(respTimes.reduce((a,b)=>a+b,0)/respTimes.length) : null;
  const avgRes = resTimes.length? Math.round(resTimes.reduce((a,b)=>a+b,0)/resTimes.length) : null;
  const rate = list.length ? Math.round((completed.length/list.length)*100) : 0;
  return { assigned:list.length, completed:completed.length, pending:pending.length, inprogress:inprog.length, overdue:overdue.length, rate, avgResp, avgRes, list };
}
// Renders the 6 dashboard cards using the Admin-configured display name,
// visibility and order (DASHBOARD_CARDS, loaded from /api/constants) while
// the number shown for each card always comes straight from `stats`
// (computeDashStats() — always real, live task data). Admin can rename,
// hide, and reorder cards but can never change what a card counts.
// Icon glyph shown in each stat card's colored icon square. Purely
// decorative labeling of the existing fixed keys — does not affect what a
// card counts (that's still driven entirely by `stats`, computed from live
// task data in computeDashStats()).
const STAT_CARD_ICONS = {
  total:'📋', completed:'✅', pending:'⏳', inprogress:'🔄', overdue:'⚠️', urgent:'🔥',
};
function renderDashCardGrid(stats){
  const order = (DASHBOARD_CARDS && DASHBOARD_CARDS.length) ? DASHBOARD_CARDS : [
    {key:'total',displayName:'Total'},{key:'completed',displayName:'Completed'},
    {key:'pending',displayName:'Pending'},{key:'inprogress',displayName:'In Progress'},
    {key:'overdue',displayName:'Overdue'},{key:'urgent',displayName:'Urgent'},
  ];
  let html = '<div class="stat-grid">';
  order.forEach(c=>{
    if(!(c.key in stats)) return;
    html += '<div class="stat-card '+c.key+'">'
      +'<div class="stat-card-ico">'+(STAT_CARD_ICONS[c.key]||'📌')+'</div>'
      +'<div class="num">'+stats[c.key]+'</div><div class="lbl">'+escapeHtml(c.displayName)+'</div></div>';
  });
  html += '</div>';
  return html;
}
function statusBadge(t){
  if(t.status!=='COMPLETED' && isTaskOverdue(t)) return '<span class="badge badge-overdue">OVERDUE</span>';
  const map = {NEW:'badge-new', ACCEPTED:'badge-accepted', IN_PROGRESS:'badge-inprogress', COMPLETED:'badge-completed'};
  const txt = {NEW:'PENDING', ACCEPTED:'ACCEPTED', IN_PROGRESS:'IN PROGRESS', COMPLETED:'COMPLETED'};
  return '<span class="badge '+map[t.status]+'">'+txt[t.status]+'</span>';
}

/* =========================================================
   SHARED CARD / ROW RENDERERS
========================================================= */
// Colored initial-letter avatar circle used on Active Now cards and staff
// rows. Color is derived deterministically from the name (a small fixed
// palette, cycled by a simple hash) purely for visual variety/scannability
// — it carries no meaning and never affects any business logic.
const AVATAR_PALETTE = ['#002E6D','#DBA5AB','#2F8F6E','#B8863B','#5B5FC7','#C0567A','#3A8DBF','#8A6D3B'];
function avatarColorFor(name){
  const s = String(name||'?');
  let h = 0;
  for(let i=0;i<s.length;i++) h = (h*31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length];
}
function avatarCircleHtml(name){
  const initial = name ? String(name).trim().charAt(0).toUpperCase() : '?';
  return '<div class="avatar-circle" style="background:'+avatarColorFor(name)+';">'+escapeHtml(initial)+'</div>';
}
function taskCardHtml(t){
  const overdue = isTaskOverdue(t);
  const wait = taskWaitingMin(t);
  const info = taskTimerInfo(t);
  const aName = t.assignedId ? displayName(t.assignedId) : (t.assignees&&t.assignees.length ? taskAssigneeNames(t) : null);
  const cls = ['task-card'];
  if(t.priority==='Urgent') cls.push('urgent');
  if(overdue) cls.push('overdue');
  const rightBlock = (overdue && info.overdueByMin!==null)
    ? '<div class="task-wait overdue-txt">OVERDUE BY<br><span class="mins">'+info.overdueByMin+' min</span></div>'
    : '<div class="task-wait">'+(t.status==='COMPLETED'?'Took':'Waiting')+'<br><span class="mins">'+fmtDuration(wait)+'</span></div>';
  return '<div class="'+cls.join(' ')+'" onclick="App.openTaskDetail('+t.id+')">'
    +'<div class="task-card-top">'
      +'<div><div class="task-room-lbl">ROOM</div><div class="task-room">'+t.room+'</div></div>'
      +'<div class="badge-row">'
        +(t.priority==='Urgent' && t.status!=='COMPLETED' ? '<span class="badge badge-urgent">URGENT</span>' : '')
        +(t.createdBy==='whatsapp' ? '<span class="badge badge-wa">WHATSAPP</span>' : '') // WhatsApp Guest Services (2026-10)
        +statusBadge(t)
      +'</div>'
    +'</div>'
    +'<div class="task-type">'+t.type+'</div>'
    +'<div class="task-meta-row"><span class="task-dept">'+t.dept+'</span><span class="task-dept">'+getFloor(t.room)+'</span></div>'
    +'<div class="task-bottom">'
      +'<div class="task-assigned">'+(aName? 'Assigned: <b>'+aName+'</b>' : '<i>Unassigned</i>')+'</div>'
      +rightBlock
    +'</div>'
  +'</div>';
}
function sortTasksForList(list){
  return list.slice().sort((a,b)=>{
    const ao = isTaskOverdue(a)?1:0, bo = isTaskOverdue(b)?1:0;
    if(ao!==bo) return bo-ao;
    const au = a.priority==='Urgent'?1:0, bu = b.priority==='Urgent'?1:0;
    if(au!==bu) return bu-au;
    return b.createdAt - a.createdAt;
  });
}
function empRowHtml(e){
  const av = employeeAvailability(e);
  const stats = computeEmpStats(e.id,'today');
  const clickable = canViewEmployeeDetail(e.id);
  return '<div class="emp-row"'+(clickable?' onclick="App.openEmployeeDetail(\''+e.id+'\')"':' style="cursor:default;"')+'>'
    +avatarCircleHtml(e.name)
    +'<div class="emp-left">'
      +'<div class="emp-name">'+escapeHtml(e.name)+(e.title?(' <span style="color:var(--text-faint);font-weight:500;font-size:11px;">— '+escapeHtml(e.title)+'</span>'):'')+'</div>'
      +'<div class="emp-work">Completed: <b>'+stats.completed+'</b> &nbsp; Pending: <b>'+stats.pending+'</b> &nbsp; In Progress: <b>'+stats.inprogress+'</b></div>'
    +'</div>'
    +'<div class="emp-right">'+availabilityBadge(av)+(e.onCallEligible?'<span style="font-size:10px;color:var(--text-faint);">'+(e.onCall?'On-call: ON':'')+'</span>':'')+'</div>'
  +'</div>';
}
function activeNowCardHtml(t){
  const isMulti = t.assignees && t.assignees.length;
  const aName = isMulti ? taskAssigneeNames(t) : displayName(t.assignedId);
  const aDept = isMulti ? t.dept : ((staffById(t.assignedId)||{}).dept || t.dept);
  const info = taskTimerInfo(t);
  const overdue = info.overdueByMin!==null;
  return '<div class="active-card'+(overdue?' overdue':'')+'" onclick="App.openTaskDetail('+t.id+')">'
    +'<div class="active-card-top">'
      +'<div class="active-card-id">'+avatarCircleHtml(aName)+'<div><div class="active-card-name">'+aName+'</div><div class="active-card-dept">'+aDept+'</div></div></div>'
      +(overdue ? '<span class="badge badge-overdue">OVERDUE</span>' : '<span class="badge badge-inprogress">IN PROGRESS</span>')
    +'</div>'
    +'<div class="active-card-job"><span class="room-tag">Room '+t.room+'</span> — '+t.type+'</div>'
    +'<div class="active-card-bottom">'
      +'<div class="active-card-started">Assigned: '+(info.assignedAt?fmtClock(new Date(info.assignedAt)):'—')+'</div>'
      +'<div class="active-card-duration"><div class="lbl">Working For</div><div class="val">'+fmtDuration(info.workingMin||0)+'</div></div>'
    +'</div>'
    +(overdue
      ? '<div class="active-card-bottom overdue-row"><div class="active-card-started overdue-txt">OVERDUE BY: '+info.overdueByMin+' min</div></div>'
      : (info.remainingMin!==null ? '<div class="active-card-bottom overdue-row"><div class="active-card-started">Time Remaining: '+info.remainingMin+' min</div></div>' : ''))
  +'</div>';
}
function renderActiveNowSection(){
  const list = activeNowList();
  let html = '<div class="section-title active-now-title">🟢 Active Now <span class="count-pill">'+list.length+'</span></div>';
  if(!list.length){
    html += '<div class="empty-state" style="padding:20px 10px;">No one is currently working on a task.</div>';
  } else {
    list.forEach(t=> html += activeNowCardHtml(t));
  }
  return html;
}

/* =========================================================
   MODAL PLUMBING
========================================================= */
function showModal(titleHtml, bodyHtml, opts){
  opts = opts || {};
  const sheet = document.getElementById('modalSheet');
  sheet.innerHTML = '<div class="modal-head"><div class="modal-title">'+titleHtml+'</div><button class="modal-close" onclick="App.closeModal()">✕</button></div>'
    + '<div class="modal-body'+(opts.pad0?' pad0':'')+'" id="modalBodyInner">'+bodyHtml+'</div>';
  document.getElementById('modalBackdrop').classList.remove('hidden');
}
function refreshModalBody(bodyHtml){
  const el = document.getElementById('modalBodyInner');
  if(el) el.innerHTML = bodyHtml;
}
function hideModal(){
  document.getElementById('modalBackdrop').classList.add('hidden');
  document.getElementById('modalSheet').innerHTML='';
}
let toastTimer=null;
function showToast(msg){
  const t = document.getElementById('toast');
  if(!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(()=>t.classList.remove('show'), 2400);
}

/* =========================================================
   NEW TASK MODAL
========================================================= */
let NewTaskDraft = null;
// assignedIds is the one underlying array for employee selection now — for
// every department except Housekeeping it only ever holds 0 or 1 id and
// behaves exactly like the old single-select assignedId field (see
// selectDraftEmployee below); only Housekeeping's checkbox multi-select
// (toggleDraftEmployee) lets it grow past 1. submitNewTask() below is what
// decides, from that length + dept, which wire field to send.
function freshDraft(){ return {floorTab:(FLOORS[0]||{}).id, room:null, category:null, type:null, dept:null, priority:'Normal', description:'', assignedIds:[]}; }

function renderNewTaskBody(){
  const d = NewTaskDraft;
  let html = '';
  html += '<div class="field-label">1. Select Room</div>';
  html += '<div class="floor-tabs">';
  FLOORS.forEach(f=>{
    html += '<button class="floor-tab'+(d.floorTab===f.id?' active':'')+'" onclick="App.setDraftFloorTab(\''+f.id+'\')">'+f.name+' <span style="opacity:.6">('+f.rooms[0]+'–'+f.rooms[f.rooms.length-1]+')</span></button>';
  });
  html += '</div>';
  const floor = FLOORS.find(f=>f.id===d.floorTab) || FLOORS[0];
  html += '<div class="room-grid">';
  floor.rooms.forEach(r=>{
    html += '<button class="room-btn'+(d.room===r?' selected':'')+'" onclick="App.selectDraftRoom('+r+')">'+r+'</button>';
  });
  html += '</div>';
  if(d.room){ html += '<div class="chosen-room">Room '+d.room+' <span class="fl">— '+getFloor(d.room)+'</span></div>'; }

  // Step 2: pick one of the 4 main categories first — this fixes the
  // task's department in the same click, so there is no separate manual
  // Department step anymore. Step 3 (Task Type) only lists types that
  // belong to whichever category was picked here.
  html += '<div class="field-label">2. Type of Task</div>';
  html += '<div class="chip-row">';
  TASK_CATEGORIES.forEach(cat=>{
    html += '<button class="chip'+(d.category===cat?' selected':'')+'" onclick="App.selectDraftCategory(\''+cat+'\')">'+cat.toUpperCase()+'</button>';
  });
  html += '</div>';

  html += '<div class="field-label">3. Task Type</div>';
  if(!d.category){
    html += '<div style="font-size:12px;color:var(--text-faint);">Select a category above to see its task types.</div>';
  } else {
    html += '<div class="type-grid">';
    TASK_TYPES.filter(tt=>tt.dept===d.category).forEach(tt=>{
      html += '<button class="type-btn'+(d.type===tt.name?' selected':'')+'" onclick="App.selectDraftType(\''+tt.name.replace(/'/g,"\\'")+'\')">'+tt.name+'</button>';
    });
    html += '</div>';
  }

  html += '<div class="field-label">4. Priority</div>';
  html += '<div class="chip-row">';
  html += '<button class="chip'+(d.priority==='Normal'?' selected':'')+'" onclick="App.selectDraftPriority(\'Normal\')">NORMAL</button>';
  html += '<button class="chip urgent-chip'+(d.priority==='Urgent'?' selected':'')+'" onclick="App.selectDraftPriority(\'Urgent\')">URGENT</button>';
  html += '</div>';

  html += '<div class="field-label">5. Short Description <span style="opacity:.6;font-weight:600;">(optional)</span></div>';
  html += '<textarea placeholder="e.g. Guest says AC is not cooling" oninput="App.setDraftDesc(this.value)">'+escapeHtml(d.description||'')+'</textarea>';

  // Housekeeping Multi-Staff Task Assignment (2026-09): only a department
  // listed in MULTI_STAFF_DEPTS gets the checkbox multi-select below — every
  // other department renders the exact same single-select row it always
  // has (App.selectDraftEmployee), so nothing changes for them at all.
  const isMultiDept = MULTI_STAFF_DEPTS.includes(d.dept);
  html += '<div class="field-label">6. Assign Employee'+(isMultiDept?'s':'')+' <span style="opacity:.6;font-weight:600;">(optional'+(isMultiDept?' — select one or more':'')+')</span></div>';
  if(!d.dept){
    html += '<div style="font-size:12px;color:var(--text-faint);">Select a category to see available staff.</div>';
  } else {
    const list = State.staff.filter(e=>e.dept===d.dept && e.status==='ACTIVE').slice().sort((a,b)=>{
      const ao = dutyStatus(a).status==='ON DUTY'?0:1, bo = dutyStatus(b).status==='ON DUTY'?0:1;
      return ao-bo;
    });
    list.forEach(e=>{
      const wc = empActiveTaskCount(e.id);
      const picked = d.assignedIds.includes(e.id);
      const checkbox = isMultiDept ? '<span class="emp-pick-checkbox'+(picked?' checked':'')+'">'+(picked?'✓':'')+'</span>' : '';
      const onclick = isMultiDept ? "App.toggleDraftEmployee('"+e.id+"')" : "App.selectDraftEmployee('"+e.id+"')";
      html += '<div class="emp-pick-row'+(picked?' selected':'')+'" onclick="'+onclick+'">'
        +'<div class="emp-pick-main">'
          +checkbox
          +'<div class="emp-pick-left"><div class="emp-pick-name">'+escapeHtml(e.name)+'</div><div class="emp-pick-meta">'+wc+' active task'+(wc===1?'':'s')+'</div></div>'
        +'</div>'
        +availabilityBadge(employeeAvailability(e))
      +'</div>';
    });
    if(d.assignedIds.length){
      html += '<button class="btn-outline btn btn-sm" style="width:100%;margin-top:2px;" onclick="App.clearDraftEmployees()">Clear assignment (leave unassigned)</button>';
    }
  }

  const canCreate = d.room && d.type && d.dept;
  html += '<button class="btn btn-primary" '+(canCreate?'':'disabled')+' onclick="App.submitNewTask()">CREATE TASK</button>';
  return html;
}

/* =========================================================
   TASK DETAIL MODAL
========================================================= */
let CompleteDraft = null;
let ChecklistDraft = null;

function auditItem(label, value, empty){
  return '<div class="audit-item"><div class="k">'+label+'</div><div class="v'+(empty?' empty':'')+'">'+value+'</div></div>';
}

// Housekeeping Multi-Staff Task Assignment (2026-09): one row per assigned
// employee, each with their OWN Assigned/Accepted/Completed pill and,
// visible only to that employee (or Owner/Admin — same override pattern
// used everywhere else in this app), their own Accept/Complete button.
function assigneeStatusPill(status){
  const map = {ASSIGNED:'badge-new', ACCEPTED:'badge-accepted', COMPLETED:'badge-completed'};
  const txt = {ASSIGNED:'ASSIGNED', ACCEPTED:'ACCEPTED', COMPLETED:'COMPLETED'};
  return '<span class="badge '+map[status]+'">'+txt[status]+'</span>';
}
function renderAssigneeRows(t){
  let html = '';
  (t.assignees||[]).forEach(a=>{
    const emp = staffById(a.userId);
    const mine = State.me && State.me.id===a.userId;
    html += '<div class="assignee-row">'
      +'<div class="assignee-row-top"><div class="emp-pick-name">'+displayName(a.userId)+'</div>'+assigneeStatusPill(a.status)+'</div>'
      +'<div class="assignee-row-meta">'
        +(a.status!=='ASSIGNED' && a.acceptedAt ? 'Accepted '+fmtClock(new Date(a.acceptedAt)) : '')
        +(a.status==='COMPLETED' && a.completedAt ? (a.acceptedAt?' &middot; ':'')+'Completed '+fmtClock(new Date(a.completedAt)) : '')
      +'</div>';
    if(a.status==='COMPLETED' && a.completionNote){
      html += '<div class="note-box" style="margin-top:6px;"><div class="k">'+displayName(a.userId)+'\'s note</div>'+escapeHtml(a.completionNote)+'</div>';
    }
    if((mine || canSuperviseTasks()) && t.status!=='COMPLETED'){
      if(a.status==='ASSIGNED'){
        html += '<button class="btn btn-accept btn-sm" style="margin-top:8px;" onclick="App.acceptAssignee('+t.id+',\''+a.userId+'\')">ACCEPT</button>';
      } else if(a.status==='ACCEPTED'){
        html += '<button class="btn btn-complete btn-sm" style="margin-top:8px;" onclick="App.openAssigneeCompleteForm('+t.id+',\''+a.userId+'\')">COMPLETE MY PART</button>';
      }
    }
    if(canSuperviseTasks() && a.status!=='COMPLETED' && t.assignees.length>1){
      html += '<button class="btn-outline btn btn-sm" style="margin-top:8px;" onclick="App.removeAssignee('+t.id+',\''+a.userId+'\')">Remove from task</button>';
    }
    html += '</div>';
  });
  return html;
}
function renderTaskDetailBody(id){
  const t = State.tasks.find(x=>x.id===id);
  if(!t) return '<div class="empty-state">Task not found, or you no longer have access to it.</div>';
  const isMulti = t.assignees && t.assignees.length>0;
  const aName = t.assignedId ? displayName(t.assignedId) : null;
  const aEmp = t.assignedId ? staffById(t.assignedId) : null;
  const creatorName = displayName(t.createdBy);
  const labels = friendlyActionLabels(t);
  const overdue = isTaskOverdue(t);
  let html = '';

  html += '<div style="display:flex;align-items:center;justify-content:space-between;">';
  html += '<div><div style="font-size:11px;color:var(--text-faint);font-weight:700;">TASK #'+t.id+'</div>'
    +'<div style="font-size:20px;font-weight:800;color:var(--accent);cursor:pointer;" onclick="App.openRoomActivity('+t.room+')">ROOM '+t.room+' <span style="font-size:11px;color:var(--text-faint);font-weight:600;">('+getFloor(t.room)+')</span></div></div>';
  html += '<div class="badge-row" style="flex-direction:column;align-items:flex-end;gap:5px;">'
    +(t.priority==='Urgent'?'<span class="badge badge-urgent">URGENT</span>':'')
    +(overdue && t.status!=='COMPLETED' ? '<span class="badge badge-overdue">OVERDUE</span>' : statusBadge(t))
  +'</div></div>';

  // Task Timer Logic: while a task is assigned and not yet completed, show
  // the live Working For / Time Remaining (or red OVERDUE BY) banner. One
  // shared task-level timer either way — a multi-staff task's timer started
  // at creation/staffing time same as single-assignee, so it's gated the
  // same way, just also checking t.assignees since assignedId is null then.
  if(t.status!=='COMPLETED' && (t.assignedId || isMulti)){
    const info = taskTimerInfo(t);
    const isOverdue = info.overdueByMin!==null;
    html += '<div class="timer-banner'+(isOverdue?' overdue':'')+'">';
    html += '<div class="timer-item"><div class="lbl">Assigned At</div><div class="val">'+(info.assignedAt?fmtClock(new Date(info.assignedAt)):'—')+'</div></div>';
    html += '<div class="timer-item"><div class="lbl">Due At</div><div class="val">'+(info.dueAt?fmtClock(new Date(info.dueAt)):'—')+'</div></div>';
    html += '<div class="timer-item"><div class="lbl">Working For</div><div class="val">'+(info.workingMin!==null?fmtDuration(info.workingMin):'—')+'</div></div>';
    html += isOverdue
      ? '<div class="timer-item"><div class="lbl">Overdue By</div><div class="val overdue-val">'+info.overdueByMin+' min</div></div>'
      : '<div class="timer-item"><div class="lbl">Time Remaining</div><div class="val">'+(info.remainingMin!==null?info.remainingMin+' min':'—')+'</div></div>';
    html += '</div>';
  }

  html += '<div style="font-size:16px;font-weight:800;margin-top:12px;">'+t.type+'</div>';
  html += '<div class="task-meta-row"><span class="task-dept">'+t.dept+'</span></div>';

  if(t.description){ html += '<div class="note-box"><div class="k">Description</div>'+escapeHtml(t.description)+'</div>'; }
  // Guest QR Coffee Shop order: how it is paid + "Paid – cash / card" (guestpay-ui.js)
  if(typeof gpayBlock === 'function') html += gpayBlock(t);

  if(isMulti){
    html += '<div class="field-label">Assigned Staff ('+t.assignees.length+')</div>';
    html += renderAssigneeRows(t);
    if(canSuperviseTasks() && t.status!=='COMPLETED'){
      const addable = State.staff.filter(e=>e.dept===t.dept && e.status==='ACTIVE' && !myAssigneeRow(t,e.id));
      if(addable.length){
        html += '<div class="field-label">Add Staff</div>';
        addable.forEach(e=>{
          html += '<div class="emp-pick-row" onclick="App.addAssignee('+t.id+',\''+e.id+'\')"><div class="emp-pick-left"><div class="emp-pick-name">'+escapeHtml(e.name)+'</div></div><span style="font-size:11px;color:var(--nas-blue);font-weight:700;">+ ADD</span></div>';
        });
      }
    }
  } else {
    html += '<div class="field-label">Assigned Employee</div>';
    if(aName){
      html += '<div class="emp-pick-row"><div class="emp-pick-left"><div class="emp-pick-name">'+aName+'</div><div class="emp-pick-meta">'+(aEmp?aEmp.dept:t.dept)+'</div></div>'+(aEmp?availabilityBadge(employeeAvailability(aEmp)):'')+'</div>';
    } else {
      html += '<div style="font-size:12.5px;color:var(--text-faint);">Not yet assigned — will be assigned when accepted.</div>';
    }
  }

  html += '<div class="field-label">Audit Trail</div>';
  html += '<div class="audit-grid">';
  html += auditItem('Created', fmtClock(new Date(t.createdAt)));
  html += auditItem('Created By', creatorName || t.createdBy);
  html += auditItem('Assigned At', t.assignedAt? fmtClock(new Date(t.assignedAt)) : (t.assignedId?'Legacy task (no timestamp)':'Not yet assigned'), !t.assignedAt);
  html += auditItem('Expected Completion Time', t.slaMinSnapshot? (t.slaMinSnapshot+' min') : '—', !t.slaMinSnapshot);
  html += auditItem('Due At', t.dueAt? fmtClock(new Date(t.dueAt)) : '—', !t.dueAt);
  html += auditItem('Completed', t.completedAt? fmtClock(new Date(t.completedAt)) : 'Pending', !t.completedAt);
  html += auditItem('Completed By', t.completedBy? displayName(t.completedBy) : '—', !t.completedBy);
  html += auditItem('Waiting / Took', fmtDuration(taskWaitingMin(t)));
  html += '</div>';

  const rt = responseTimeMin(t), rs = resolutionTimeMin(t);
  html += '<div class="audit-grid" style="margin-top:10px;">';
  html += auditItem('Response Time', rt!==null? rt+' min':'—', rt===null);
  html += auditItem('Resolution Time', rs!==null? rs+' min':'—', rs===null);
  html += '</div>';

  if(t.status==='COMPLETED'){
    if(t.checklistResult){
      html += '<div class="note-box" style="border-color:'+(t.checklistResult==='CLEAR'?'var(--completed)':'var(--overdue)')+';"><div class="k">Checkout Result</div>'
        + (t.checklistResult==='CLEAR' ? '✅ CLEAR FOR CHECKOUT' : '⚠ ISSUE REPORTED') + '</div>';
    }
    if(t.completionNote){ html += '<div class="note-box"><div class="k">Completion Note</div>'+escapeHtml(t.completionNote)+'</div>'; }
    if(t.photo){ html += '<img class="photo-preview" src="'+t.photo+'">'; }
  }

  // Task Timer Logic: no more separate START WORK step — accepting an
  // unassigned (NEW) task assigns it AND starts its timer in one action,
  // going straight to IN_PROGRESS. ACCEPTED is only ever seen on legacy
  // rows created before this change, and is treated the same as
  // IN_PROGRESS for completing here.
  // Multi-staff tasks are never NEW (the team's timer already started at
  // staffing time) and are completed/accepted per-employee via the buttons
  // inside renderAssigneeRows() above, not here.
  const canAct = canSuperviseTasks() || (State.me && State.me.dept === t.dept);
  if(!isMulti && canAct && t.status==='NEW'){
    html += '<button class="btn btn-accept" onclick="App.acceptTask('+t.id+')">'+labels.accept+'</button>';
  } else if(!isMulti && canAct && (t.status==='IN_PROGRESS' || t.status==='ACCEPTED') && (t.assignedId===State.me.id || canSuperviseTasks())){
    if(t.type==='Checkout Check'){
      html += '<button class="btn btn-complete" onclick="App.openChecklist('+t.id+')">RUN CHECKOUT CHECKLIST</button>';
    } else {
      html += '<button class="btn btn-complete" onclick="App.openCompleteForm('+t.id+')">'+labels.complete+'</button>';
    }
  }
  html += '<div id="taskActionError"></div>';
  return html;
}

function renderCompleteFormBody(id){
  const t = State.tasks.find(x=>x.id===id);
  const labels = friendlyActionLabels(t);
  let html = '';
  html += '<div style="font-size:13px;color:var(--text-dim);margin-bottom:4px;">ROOM '+t.room+' &middot; '+t.type+'</div>';
  html += '<div class="field-label">Action Taken / Completion Note</div>';
  html += '<textarea id="completeNoteInput" placeholder="e.g. AC filter cleaned and tested. AC working normally." oninput="App.setCompleteNote(this.value)">'+escapeHtml(CompleteDraft.note||'')+'</textarea>';
  html += '<div class="field-label">Photo <span style="opacity:.6;font-weight:600;">(optional)</span></div>';
  html += '<input type="file" accept="image/*" onchange="App.setCompletePhoto(this)">';
  if(CompleteDraft.photo){ html += '<img class="photo-preview" src="'+CompleteDraft.photo+'">'; }
  const ready = CompleteDraft.note && CompleteDraft.note.trim().length>0;
  html += '<button class="btn btn-complete" '+(ready?'':'disabled')+' onclick="App.submitComplete('+t.id+')">'+labels.complete+'</button>';
  html += '<button class="btn btn-outline" onclick="App.openTaskDetail('+t.id+')">Back</button>';
  return html;
}

// Housekeeping Multi-Staff Task Assignment (2026-09): one employee
// completing their OWN part of a multi-staff task — same note-required
// shape as the legacy single-assignee complete form, but posts to
// /api/tasks/:id/assignees/:userId/complete and never touches task.status
// directly (the server recomputes that once every assignee is done).
let AssigneeCompleteDraft = null;
function renderAssigneeCompleteFormBody(taskId, userId){
  const t = State.tasks.find(x=>x.id===taskId);
  let html = '';
  html += '<div style="font-size:13px;color:var(--text-dim);margin-bottom:4px;">ROOM '+t.room+' &middot; '+t.type+' &middot; '+displayName(userId)+'</div>';
  html += '<div class="field-label">Action Taken / Completion Note</div>';
  html += '<textarea id="assigneeCompleteNoteInput" placeholder="e.g. Room cleaned and inspected." oninput="App.setAssigneeCompleteNote(this.value)">'+escapeHtml(AssigneeCompleteDraft.note||'')+'</textarea>';
  const ready = AssigneeCompleteDraft.note && AssigneeCompleteDraft.note.trim().length>0;
  html += '<button class="btn btn-complete" '+(ready?'':'disabled')+' onclick="App.submitAssigneeComplete()">COMPLETE MY PART</button>';
  html += '<button class="btn btn-outline" onclick="App.openTaskDetail('+taskId+')">Back</button>';
  return html;
}

// Room Inspection Checklist (Phase 2 #8): this is only the zero-configuration
// DEFAULT, kept byte-identical to the original hardcoded list so nothing
// changes until an Admin configures a template. App.openChecklist() below
// fetches whatever template is actually active from the server and
// overwrites this array before rendering — see checklist-templates.js.
let CHECKLIST_ITEMS = [
  {key:'roomCondition', label:'Room Condition'}, {key:'minibar', label:'Minibar Checked'},
  {key:'towels', label:'Towels Checked'}, {key:'linen', label:'Linen Checked'},
  {key:'damage', label:'Damage Checked'}, {key:'lostFound', label:'Lost & Found Checked'},
  {key:'bathroom', label:'Bathroom Checked'},
];
function renderChecklistBody(id){
  const t = State.tasks.find(x=>x.id===id);
  let html = '';
  html += '<div style="font-size:13px;color:var(--text-dim);margin-bottom:6px;">ROOM '+t.room+' &middot; Checkout Check</div>';
  CHECKLIST_ITEMS.forEach(ci=>{
    const on = !!ChecklistDraft.items[ci.key];
    html += '<div class="checklist-item"><span>'+ci.label+'</span><div class="toggle'+(on?' on':'')+'" onclick="App.toggleChecklistItem(\''+ci.key+'\')"><div class="knob"></div></div></div>';
  });
  html += '<button class="btn btn-complete" onclick="App.submitChecklist('+t.id+',\'CLEAR\')">ROOM CLEAR</button>';
  html += '<button class="btn btn-danger" onclick="App.submitChecklist('+t.id+',\'ISSUE\')">REPORT ISSUE</button>';
  html += '<button class="btn btn-outline" onclick="App.openTaskDetail('+t.id+')">Back</button>';
  return html;
}

/* =========================================================
   EMPLOYEE DETAIL MODAL
========================================================= */
let EmpDetailRange = 'today';
function renderEmployeeDetailBody(empId){
  const e = staffById(empId);
  if(!e) return '<div class="empty-state">Employee not found.</div>';
  const av = employeeAvailability(e);
  const stats = computeEmpStats(empId, EmpDetailRange);
  let html = '';
  html += '<div style="display:flex;align-items:center;justify-content:space-between;">'
    +'<div><div style="font-size:18px;font-weight:800;">'+escapeHtml(e.name)+'</div><div style="font-size:12px;color:var(--text-faint);">'+e.dept.toUpperCase()+(e.title?' — '+escapeHtml(e.title):'')+'</div></div>'
    +availabilityBadge(av)
  +'</div>';
  html += '<div style="font-size:12px;color:var(--text-dim);margin-top:4px;">Today\'s Shift: '+activeShiftTodayLabel(e)+'</div>';

  html += '<div class="filter-scroll" style="margin-top:14px;">';
  ['today','week','month'].forEach(r=>{
    html += '<button class="filter-chip'+(EmpDetailRange===r?' active':'')+'" onclick="App.setEmpRange(\''+r+'\')">'+(r==='today'?'TODAY':r==='week'?'THIS WEEK':'THIS MONTH')+'</button>';
  });
  html += '</div>';

  html += '<div class="perf-grid">';
  html += '<div class="perf-tile"><div class="n">'+stats.assigned+'</div><div class="l">Assigned</div></div>';
  html += '<div class="perf-tile"><div class="n" style="color:var(--completed)">'+stats.completed+'</div><div class="l">Completed</div></div>';
  html += '<div class="perf-tile"><div class="n" style="color:var(--new)">'+stats.pending+'</div><div class="l">Pending</div></div>';
  html += '<div class="perf-tile"><div class="n" style="color:var(--inprogress)">'+stats.inprogress+'</div><div class="l">In Progress</div></div>';
  html += '<div class="perf-tile"><div class="n" style="color:var(--overdue)">'+stats.overdue+'</div><div class="l">Overdue</div></div>';
  html += '<div class="perf-tile"><div class="n">'+stats.rate+'%</div><div class="l">Completion Rate</div></div>';
  html += '<div class="perf-tile"><div class="n">'+(stats.avgResp!==null?stats.avgResp+'m':'—')+'</div><div class="l">Avg Response</div></div>';
  html += '<div class="perf-tile"><div class="n">'+(stats.avgRes!==null?stats.avgRes+'m':'—')+'</div><div class="l">Avg Resolution</div></div>';
  html += '</div>';
  html += '<div class="assumption-note" style="margin-top:10px;">Note: completion count alone isn\'t a fair performance measure — use response/resolution time and task mix together.</div>';

  html += '<div class="field-label">Task History</div>';
  const list = stats.list.slice().sort((a,b)=>b.createdAt-a.createdAt);
  if(!list.length){
    html += '<div class="empty-state">No tasks in this period.</div>';
  } else {
    list.forEach(t=>{
      const overdue = isTaskOverdue(t);
      html += '<div class="task-card" style="margin-bottom:8px;" onclick="App.openTaskDetail('+t.id+')">'
        +'<div class="task-card-top"><div class="task-room">ROOM '+t.room+'</div>'+(overdue&&t.status!=='COMPLETED'?'<span class="badge badge-overdue">OVERDUE</span>':statusBadge(t))+'</div>'
        +'<div class="task-type">'+t.type+'</div>'
        +'<div class="task-wait" style="text-align:left;margin-top:6px;">'+(t.status==='COMPLETED'?'Completed in <span class="mins">'+fmtDuration(resolutionTimeMin(t))+'</span>':'Waiting <span class="mins">'+fmtDuration(taskWaitingMin(t))+'</span>')+'</div>'
      +'</div>';
    });
  }
  return html;
}

/* =========================================================
   ROOM ACTIVITY MODAL
========================================================= */
function renderRoomActivityBody(room){
  const list = State.tasks.filter(t=>Number(t.room)===Number(room)).sort((a,b)=>b.createdAt-a.createdAt);
  let html = '';
  html += '<div style="font-size:12px;color:var(--text-faint);font-weight:700;">'+getFloor(room).toUpperCase()+'</div>';

  const todays = list.filter(t=>isTodayMs(t.createdAt));
  let events = [];
  todays.forEach(t=>{
    events.push({time:t.createdAt, text:t.type+' created'});
    if(t.acceptedAt) events.push({time:t.acceptedAt, text:(t.acceptedBy?displayName(t.acceptedBy):'Staff')+' accepted'});
    if(t.startedAt) events.push({time:t.startedAt, text:'Work started'});
    if(t.completedAt) events.push({time:t.completedAt, text:'Completed'+(t.completedBy?' by '+displayName(t.completedBy):'')});
  });
  events.sort((a,b)=>a.time-b.time);

  html += '<div class="field-label">Today</div>';
  if(!events.length){
    html += '<div class="empty-state">No activity today for this room'+(list.length?' visible to you':'')+'.</div>';
  } else {
    html += '<div class="timeline">';
    events.forEach(ev=>{
      html += '<div class="timeline-item"><div class="timeline-dot"></div><div class="timeline-time">'+fmtClock(new Date(ev.time))+'</div><div class="timeline-text">'+ev.text+'</div></div>';
    });
    html += '</div>';
  }

  html += '<div class="field-label">Recent Tasks — Room '+room+'</div>';
  if(!list.length){
    html += '<div class="empty-state">No tasks visible to you for this room.</div>';
  } else {
    list.slice(0,10).forEach(t=> html += taskCardHtml(t));
  }
  return html;
}

/* =========================================================
   STAFF / TASKS / SHIFTS SCREENS
========================================================= */
function renderStaffScreen(){
  let html = '<div class="section-title" style="margin-top:4px;">Staff Directory</div>';
  const order = ['Reception','Housekeeping','Maintenance','Coffee Shop','Laundry','Accounts','Management'];
  order.forEach(dept=>{
    const list = State.staff.filter(e=>e.dept===dept);
    if(!list.length) return;
    html += '<div class="dept-header"><div class="duty-dept-name" style="margin:0;">'+dept.toUpperCase()+'</div></div>';
    list.forEach(e=> html += empRowHtml(e));
  });
  document.getElementById('mainArea').innerHTML = html;
}

function renderTasksScreen(){
  let html = '';
  html += '<div class="section-title" style="margin-top:4px;">Tasks</div>';
  html += '<div class="filter-scroll">';
  ['ALL','PENDING','IN PROGRESS','COMPLETED','OVERDUE','URGENT'].forEach(f=>{
    html += '<button class="filter-chip'+(State.taskFilter===f?' active':'')+'" onclick="App.setTaskFilter(\''+f+'\')">'+f+'</button>';
  });
  html += '</div>';

  html += '<div class="filter-scroll">';
  html += '<button class="filter-chip'+(State.taskFloorFilter==='ALL'?' active':'')+'" onclick="App.setTaskFloorFilter(\'ALL\')">All Floors</button>';
  FLOORS.forEach(f=>{
    html += '<button class="filter-chip'+(State.taskFloorFilter===f.id?' active':'')+'" onclick="App.setTaskFloorFilter(\''+f.id+'\')">'+f.name+'</button>';
  });
  html += '</div>';

  if(canSuperviseTasks() || isReception()){
    html += '<div class="filter-scroll">';
    html += '<button class="filter-chip'+(State.taskDeptFilter==='ALL'?' active':'')+'" onclick="App.setTaskDeptFilter(\'ALL\')">All Depts</button>';
    DEPARTMENTS.forEach(d=>{
      html += '<button class="filter-chip'+(State.taskDeptFilter===d?' active':'')+'" onclick="App.setTaskDeptFilter(\''+d+'\')">'+d+'</button>';
    });
    html += '</div>';

    html += '<div class="filter-scroll">';
    html += '<button class="filter-chip'+(State.taskEmpFilter==='ALL'?' active':'')+'" onclick="App.setTaskEmpFilter(\'ALL\')">All Staff</button>';
    State.staff.filter(e=>e.dept!=='Management'&&e.dept!=='Accounts').forEach(e=>{
      html += '<button class="filter-chip'+(State.taskEmpFilter===e.id?' active':'')+'" onclick="App.setTaskEmpFilter(\''+e.id+'\')">'+escapeHtml(e.name)+'</button>';
    });
    html += '</div>';
  }

  let list = State.tasks.slice();
  if(State.taskFilter==='PENDING') list = list.filter(t=>t.status==='NEW');
  else if(State.taskFilter==='IN PROGRESS') list = list.filter(t=>t.status==='IN_PROGRESS'||t.status==='ACCEPTED');
  else if(State.taskFilter==='COMPLETED') list = list.filter(t=>t.status==='COMPLETED');
  else if(State.taskFilter==='OVERDUE') list = list.filter(isTaskOverdue);
  else if(State.taskFilter==='URGENT') list = list.filter(t=>t.priority==='Urgent');

  if(State.taskFloorFilter!=='ALL'){
    const f = FLOORS.find(f=>f.id===State.taskFloorFilter);
    list = list.filter(t=> f.rooms.includes(Number(t.room)));
  }
  if(State.taskDeptFilter!=='ALL') list = list.filter(t=>t.dept===State.taskDeptFilter);
  if(State.taskEmpFilter!=='ALL') list = list.filter(t=>t.assignedId===State.taskEmpFilter || !!myAssigneeRow(t, State.taskEmpFilter));

  list = sortTasksForList(list);

  html += '<div class="section-title">Results <span class="count-pill">'+list.length+'</span></div>';
  if(!list.length){
    html += '<div class="empty-state"><div class="big">🔍</div>No tasks match this filter.</div>';
  } else {
    list.forEach(t=> html += taskCardHtml(t));
  }
  document.getElementById('mainArea').innerHTML = html;
}

function renderShiftsScreen(){
  // 3-Month Roster (Phase 1): takes over only when the server says it is enabled; otherwise unchanged.
  if(typeof rosterTakesOver === 'function' && rosterTakesOver()) return renderRosterScreen();
  let html = '<div class="section-title" style="margin-top:4px;">Shifts</div>';
  html += '<div class="filter-scroll">';
  ['ALL','Reception','Housekeeping','Maintenance','Coffee Shop','Laundry'].forEach(d=>{
    html += '<button class="filter-chip'+(State.shiftDeptFilter===d?' active':'')+'" onclick="App.setShiftDeptFilter(\''+d+'\')">'+(d==='ALL'?'All':d)+'</button>';
  });
  html += '</div>';

  const now = new Date(State.now);
  html += '<div class="section-title">Today — '+DAY_NAMES_FULL[now.getDay()]+', '+fmtClock(now)+'</div>';
  let depts = State.shiftDeptFilter==='ALL' ? ['Reception','Housekeeping','Maintenance','Coffee Shop','Laundry'] : [State.shiftDeptFilter];
  depts.forEach(dept=>{
    const list = State.staff.filter(e=>e.dept===dept);
    if(!list.length) return;
    html += '<div class="duty-dept-name" style="margin-top:14px;">'+dept.toUpperCase()+'</div>';
    list.forEach(e=>{
      const todayShift = e.schedule[now.getDay()];
      const canEditThis = isAdmin();
      const canToggleOnCall = can('staff.oncall_manage') || (State.me && State.me.id===e.id);
      html += '<div class="duty-row">'
        +'<div><div class="name">'+escapeHtml(e.name)+'</div><div class="time">'+shiftLabel(todayShift)+(todayShift?' &middot; '+shiftDurationHours(todayShift.start,todayShift.end)+'h':'')+'</div></div>'
        +'<div class="duty-row-right">'+availabilityBadge(employeeAvailability(e))
          +(e.onCallEligible && canToggleOnCall ? '<button class="small-btn" onclick="event.stopPropagation();App.toggleOnCall(\''+e.id+'\')">'+(e.onCall?'On-Call: ON':'Set On-Call')+'</button>' : '')
          +(canEditThis ? '<button class="small-btn" onclick="event.stopPropagation();App.openEditShift(\''+e.id+'\')">Edit</button>' : '')
        +'</div>'
      +'</div>';
    });
  });

  html += '<div class="section-title">Weekly Schedule</div>';
  depts.forEach(dept=>{
    const list = State.staff.filter(e=>e.dept===dept);
    if(!list.length) return;
    html += '<div class="duty-dept-name" style="margin-top:14px;">'+dept.toUpperCase()+'</div>';
    html += '<table class="week-table"><thead><tr><th style="text-align:left;">Staff</th>';
    DAY_NAMES.forEach((d,i)=> html += '<th'+(i===now.getDay()?' style="color:var(--accent)"':'')+'>'+d+'</th>');
    html += '</tr></thead><tbody>';
    list.forEach(e=>{
      html += '<tr><td class="emp-col">'+escapeHtml(e.name)+'</td>';
      e.schedule.forEach((sft,i)=>{
        const cls = 'shift-cell'+(!sft?' off':'')+(i===now.getDay()?' today':'');
        html += '<td><span class="'+cls+'">'+(sft? sft.start+'-'+sft.end : 'OFF')+'</span></td>';
      });
      html += '</tr>';
    });
    html += '</tbody></table>';
  });

  if(!isAdmin()){
    html += '<div class="assumption-note">Only Admin can edit shifts. Contact Nasser Ahmad for schedule changes.</div>';
  }
  document.getElementById('mainArea').innerHTML = html;
}

/* =========================================================
   REPORTS SCREEN (Owner/Admin only)
   Period-based report (Daily/Weekly/Monthly/Yearly/Custom) fetched from
   GET /api/reports/summary?period=...&... . Auto-regenerates whenever the
   period or the date/month/year/range input changes — no separate
   "Generate" button needed. VIEW is this screen; DOWNLOAD builds a clean
   printable HTML document client-side and opens the browser print dialog
   (no server-side PDF library, keeping the app's zero-dependency design).
========================================================= */
let ReportState = {
  period: 'daily',
  date: null, month: null, year: null, rangeStart: null, rangeEnd: null,
  data: null, loading: false, error: null, showDetail: false,
};

// Default value for the date/month/year pickers before the server's first
// response comes back. Uses the device's local date — purely a UI default;
// the actual report period boundaries are always computed server-side in
// Saudi Arabia time (see reports.js), so this never affects report data.
function todayRiyadhDateStrClient(){
  const d = new Date();
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}
function reportPeriodParamsFor(state){
  const p = { period: state.period };
  if(state.period==='daily' || state.period==='weekly') p.date = state.date;
  else if(state.period==='monthly') p.month = state.month;
  else if(state.period==='yearly') p.year = state.year;
  else if(state.period==='custom'){ p.start = state.rangeStart; p.end = state.rangeEnd; }
  return p;
}

function renderReportsScreen(){
  if(!can('reports.view')){
    document.getElementById('mainArea').innerHTML = '<div class="empty-state" style="padding:40px 16px;"><div class="big">🔒</div>Reports access is limited to Owner/Admin.</div>';
    return;
  }
  if(ReportState.data===null && !ReportState.loading && !ReportState.error){ App.loadReport(); }

  let html = '<div class="section-title" style="margin-top:4px;">Reports</div>';

  const periods = [['daily','Daily'],['weekly','Weekly'],['monthly','Monthly'],['yearly','Yearly'],['custom','Custom Range']];
  html += '<div class="filter-scroll">';
  periods.forEach(([key,label])=>{
    html += '<div class="filter-chip'+(ReportState.period===key?' active':'')+'" onclick="App.setReportPeriod(\''+key+'\')">'+label+'</div>';
  });
  html += '</div>';

  if(ReportState.period==='daily' || ReportState.period==='weekly'){
    html += '<input type="date" class="text-input" style="margin-top:8px;" value="'+(ReportState.date||'')+'" onchange="App.setReportField(\'date\', this.value)">';
  } else if(ReportState.period==='monthly'){
    html += '<input type="month" class="text-input" style="margin-top:8px;" value="'+(ReportState.month||'')+'" onchange="App.setReportField(\'month\', this.value)">';
  } else if(ReportState.period==='yearly'){
    html += '<input type="number" class="text-input" style="margin-top:8px;" min="2000" max="2100" value="'+(ReportState.year||'')+'" onchange="App.setReportField(\'year\', this.value)">';
  } else if(ReportState.period==='custom'){
    html += '<div class="field-label">Start Date</div>';
    html += '<input type="date" class="text-input" style="margin-top:0;" value="'+(ReportState.rangeStart||'')+'" onchange="App.setReportField(\'rangeStart\', this.value)">';
    html += '<div class="field-label">End Date</div>';
    html += '<input type="date" class="text-input" style="margin-top:0;" value="'+(ReportState.rangeEnd||'')+'" onchange="App.setReportField(\'rangeEnd\', this.value)">';
  }

  if(ReportState.error){ html += '<div class="banner-error">'+escapeHtml(ReportState.error)+'</div>'; }

  const r = ReportState.data;
  if(!r){
    if(ReportState.loading){ html += '<div class="empty-state">Loading report…</div>'; }
    document.getElementById('mainArea').innerHTML = html;
    return;
  }

  html += '<div style="font-size:12px;color:var(--text-faint);margin:10px 2px 0;">'+escapeHtml(r.label)+' &middot; Saudi Arabia time'+(ReportState.loading?' &middot; refreshing…':'')+'</div>';

  html += '<div class="stat-grid" style="margin-top:8px;">'
    +'<div class="stat-card total"><div class="num">'+r.total+'</div><div class="lbl">Total Tasks</div></div>'
    +'<div class="stat-card completed"><div class="num">'+r.completed+'</div><div class="lbl">Completed</div></div>'
    +'<div class="stat-card pending"><div class="num">'+r.pending+'</div><div class="lbl">Pending</div></div>'
    +'<div class="stat-card inprogress"><div class="num">'+r.inprogress+'</div><div class="lbl">In Progress</div></div>'
    +'<div class="stat-card overdue"><div class="num">'+r.overdue+'</div><div class="lbl">Overdue</div></div>'
    +'<div class="stat-card urgent"><div class="num">'+r.urgent+'</div><div class="lbl">Urgent</div></div>'
  +'</div>';
  html += '<div style="text-align:center;margin-top:6px;font-size:12px;color:var(--text-faint);">Completion rate: <b style="color:var(--accent);">'+r.completionRate+'%</b></div>';

  html += '<div style="display:flex;gap:8px;margin-top:14px;">'
    +'<button class="btn btn-primary btn-sm" style="flex:1;" onclick="App.viewReport()">VIEW REPORT</button>'
    +'<button class="btn btn-outline btn-sm" style="flex:1;" onclick="App.downloadReport()">DOWNLOAD REPORT</button>'
  +'</div>';

  if(ReportState.showDetail){
    html += '<div class="section-title">Department-wise</div>';
    if(!r.departmentWise.length){ html += '<div class="empty-state">No tasks in this period.</div>'; }
    else r.departmentWise.forEach(d=>{
      html += '<div class="duty-row"><div><div class="name">'+escapeHtml(d.dept)+'</div>'
        +'<div class="time">'+d.completed+' Completed &middot; '+d.pending+' Pending &middot; '+d.inProgress+' In Progress &middot; '+d.overdue+' Overdue</div></div>'
        +'<div class="duty-row-right"><span style="background:var(--surface3);color:var(--text);border-radius:10px;padding:2px 9px;font-size:11px;font-weight:700;">'+d.total+' Total</span></div></div>';
    });

    html += '<div class="section-title">Task Type-wise</div>';
    if(!r.taskTypeWise.length){ html += '<div class="empty-state">No tasks in this period.</div>'; }
    else r.taskTypeWise.forEach(t=>{
      html += '<div class="duty-row"><div><div class="name">'+escapeHtml(t.type)+'</div><div class="time">'+escapeHtml(t.dept)+' &middot; '+t.completed+' Completed</div></div>'
        +'<div class="duty-row-right"><span style="background:var(--surface3);color:var(--text);border-radius:10px;padding:2px 9px;font-size:11px;font-weight:700;">'+t.total+' Total</span></div></div>';
    });

    html += '<div class="section-title">Employee Performance</div>';
    if(!r.employeePerformance.length){ html += '<div class="empty-state">No staff on record.</div>'; }
    else {
      let curDept = null;
      r.employeePerformance.forEach(s=>{
        if(s.dept!==curDept){ curDept=s.dept; html += '<div class="duty-dept-name" style="margin-top:10px;">'+escapeHtml(curDept.toUpperCase())+'</div>'; }
        html += '<div class="duty-row">'
          +'<div><div class="name">'+escapeHtml(s.name)+'</div><div class="time">'+s.completed+' Completed &middot; '+s.pending+' Pending &middot; '+s.inProgress+' In Progress &middot; '+s.overdue+' Overdue</div></div>'
          +'<div class="duty-row-right"><span style="background:var(--surface3);color:var(--text);border-radius:10px;padding:2px 9px;font-size:11px;font-weight:700;white-space:nowrap;">Assigned '+s.assigned+'</span></div>'
        +'</div>';
      });
    }
  }

  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Client-side printable report (DOWNLOAD REPORT) ----
   Builds a clean, self-contained printable HTML document from the
   already-loaded report data and opens it in a new window, then triggers
   the browser's Print dialog (the user can "Save as PDF" from there).
   No server route, no PDF library — keeps the zero-npm-dependency design. */
function buildPrintableReportHtml(r){
  const esc = escapeHtml;
  let rows = '';
  r.departmentWise.forEach(d=>{
    rows += '<tr><td>'+esc(d.dept)+'</td><td>'+d.total+'</td><td>'+d.completed+'</td><td>'+d.pending+'</td><td>'+d.inProgress+'</td><td>'+d.overdue+'</td></tr>';
  });
  let typeRows = '';
  r.taskTypeWise.forEach(t=>{
    typeRows += '<tr><td>'+esc(t.type)+'</td><td>'+esc(t.dept)+'</td><td>'+t.total+'</td><td>'+t.completed+'</td></tr>';
  });
  let empRows = '';
  r.employeePerformance.forEach(s=>{
    empRows += '<tr><td>'+esc(s.name)+'</td><td>'+esc(s.dept)+'</td><td>'+s.assigned+'</td><td>'+s.completed+'</td><td>'+s.pending+'</td><td>'+s.inProgress+'</td><td>'+s.overdue+'</td></tr>';
  });
  return '<!doctype html><html><head><meta charset="utf-8"><title>NAS Hotel Ops — '+esc(r.label)+' Report</title>'
    +'<style>'
    +'body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:24px;}'
    +'h1{font-size:20px;margin:0 0 2px;} .sub{color:#555;font-size:12px;margin-bottom:18px;}'
    +'.cards{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:22px;}'
    +'.card{border:1px solid #ccc;border-radius:8px;padding:10px 14px;min-width:100px;}'
    +'.card .n{font-size:20px;font-weight:700;} .card .l{font-size:11px;color:#555;text-transform:uppercase;}'
    +'h2{font-size:14px;margin:20px 0 6px;border-bottom:2px solid #002E6D;padding-bottom:4px;}'
    +'table{width:100%;border-collapse:collapse;font-size:12px;} th,td{border:1px solid #ddd;padding:5px 8px;text-align:left;}'
    +'th{background:#f2f2f2;} @media print{ body{margin:8mm;} }'
    +'</style></head><body>'
    +'<h1>NAS Hotel Ops — Operations Report</h1>'
    +'<div class="sub">Period: '+esc(r.label)+' &middot; Generated '+esc(r.generatedAtLabel)+' (Saudi Arabia time)</div>'
    +'<div class="cards">'
      +'<div class="card"><div class="n">'+r.total+'</div><div class="l">Total Tasks</div></div>'
      +'<div class="card"><div class="n">'+r.completed+'</div><div class="l">Completed</div></div>'
      +'<div class="card"><div class="n">'+r.pending+'</div><div class="l">Pending</div></div>'
      +'<div class="card"><div class="n">'+r.inprogress+'</div><div class="l">In Progress</div></div>'
      +'<div class="card"><div class="n">'+r.overdue+'</div><div class="l">Overdue</div></div>'
      +'<div class="card"><div class="n">'+r.urgent+'</div><div class="l">Urgent</div></div>'
      +'<div class="card"><div class="n">'+r.completionRate+'%</div><div class="l">Completion Rate</div></div>'
    +'</div>'
    +'<h2>Department-wise</h2><table><tr><th>Department</th><th>Total</th><th>Completed</th><th>Pending</th><th>In Progress</th><th>Overdue</th></tr>'+(rows||'<tr><td colspan="6">No data</td></tr>')+'</table>'
    +'<h2>Task Type-wise</h2><table><tr><th>Task Type</th><th>Department</th><th>Total</th><th>Completed</th></tr>'+(typeRows||'<tr><td colspan="4">No data</td></tr>')+'</table>'
    +'<h2>Employee Performance</h2><table><tr><th>Name</th><th>Department</th><th>Assigned</th><th>Completed</th><th>Pending</th><th>In Progress</th><th>Overdue</th></tr>'+(empRows||'<tr><td colspan="7">No data</td></tr>')+'</table>'
    +'</body></html>';
}

/* =========================================================
   EDIT SHIFT MODAL (admin only)
========================================================= */
let EditShiftDraft = null;
function renderEditShiftBody(empId){
  const e = staffById(empId);
  const d = EditShiftDraft;
  const restricted = (e.dept==='Housekeeping' || e.dept==='Maintenance' || e.dept==='Coffee Shop' || e.dept==='Laundry');
  let html = '<div style="font-size:13px;color:var(--text-dim);margin-bottom:8px;">'+escapeHtml(e.name)+' — '+e.dept+'</div>';
  html += '<div id="shiftSaveError"></div>';
  DAY_NAMES_FULL.forEach((dn,i)=>{
    const sft = d.schedule[i];
    const off = !sft;
    const dur = sft ? shiftDurationHours(sft.start, sft.end) : 0;
    const over = restricted && dur>9;
    html += '<div style="background:var(--surface2);border:1px solid '+(over?'var(--overdue)':'var(--border)')+';border-radius:10px;padding:10px 12px;margin-bottom:8px;">';
    html += '<div style="display:flex;align-items:center;justify-content:space-between;"><b style="font-size:12.5px;">'+dn+'</b>'
      +'<div class="toggle'+(!off?' on':'')+'" onclick="App.toggleShiftDayOff('+i+')"><div class="knob"></div></div></div>';
    if(!off){
      html += '<div style="display:flex;gap:8px;margin-top:8px;">'
        +'<input type="time" class="text-input" style="margin-top:0;" value="'+sft.start+'" onchange="App.updateShiftDraftTime('+i+',\'start\',this.value)">'
        +'<input type="time" class="text-input" style="margin-top:0;" value="'+sft.end+'" onchange="App.updateShiftDraftTime('+i+',\'end\',this.value)">'
      +'</div>';
      html += '<div style="font-size:11px;color:'+(over?'var(--overdue)':'var(--text-faint)')+';margin-top:6px;font-weight:700;">'+dur.toFixed(1)+' hours'+(over?' — exceeds maximum':'')+'</div>';
      if(over){ html += '<div style="font-size:11px;color:var(--overdue);margin-top:2px;">Maximum scheduled working time is 9 hours per day.</div>'; }
    }
    html += '</div>';
  });
  const anyOver = restricted && d.schedule.some(s=> s && shiftDurationHours(s.start,s.end)>9);
  html += '<button class="btn btn-primary" '+(anyOver?'disabled':'')+' onclick="App.saveShift(\''+empId+'\')">SAVE SHIFT</button>';
  return html;
}

/* =========================================================
   ACCOUNT MODAL
========================================================= */
/* ---------- My Profile (2026-11): photos, own name, birthday ---------- */
let Photos = {};          // userId -> data URL, loaded from /api/photos
let PhotosSig = null;     // which photoAt values Photos was loaded for
let BdayState = { date: null, people: [], at: 0 };
const MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];
function avatarHtml(userId, name, cls){
  const p = userId && Photos[userId];
  if(p) return '<img class="av-img '+(cls||'')+'" src="'+p+'" alt="">';
  return escapeHtml(String(name||'?').charAt(0).toUpperCase());
}
async function syncPhotos(force){
  const list = (State.staff||[]).map(s => s.id+':'+(s.photoAt||0));
  if(State.me) list.push('me:'+State.me.id+':'+(State.me.photoAt||0));
  const sig = list.sort().join('|');
  if(!force && sig === PhotosSig) return false;
  try{ Photos = (await api('GET','/api/photos')).photos || {}; PhotosSig = sig; return true; }catch(e){ return false; }
}
async function syncBirthdays(){
  if(Date.now() - BdayState.at < 30*60000) return;
  try{ const r = await api('GET','/api/birthdays/today'); BdayState = { date: r.date, people: r.people||[], at: Date.now() }; }catch(e){}
}
function birthdayBannerHtml(){
  const ppl = BdayState.people||[]; if(!ppl.length || !State.me) return '';
  const mine = ppl.some(p => p.id === State.me.id);
  const others = ppl.filter(p => p.id !== State.me.id);
  let h = '<div class="bday-banner" id="bdayBanner">';
  if(mine) h += '<div class="bday-me">🎂🎉 Happy Birthday, '+escapeHtml(State.me.name)+'! Wishing you a wonderful year — from all of us at NAS Hotel.</div>';
  if(others.length){
    const names = others.map(p => '<span class="bday-who"><span class="bday-av">'+avatarHtml(p.id, p.name)+'</span><b>'+escapeHtml(p.name)+'</b></span>');
    const list = names.length > 1 ? names.slice(0, -1).join(', ')+' and '+names[names.length-1] : names[0];
    h += '<div class="bday-others">🎂 Today is the birthday of '+list+' — wish them a happy birthday!</div>';
  }
  return h + '</div>';
}
function birthdayText(m, d){ return m && d ? d+' '+MONTH_NAMES[m-1] : 'Not set'; }
function birthdaySelectsHtml(idPrefix, m, d){
  let h = '<div style="display:flex;gap:8px;">';
  h += '<select class="text-input" id="'+idPrefix+'Day" style="flex:1"><option value="">Day</option>';
  for(let i=1;i<=31;i++) h += '<option value="'+i+'"'+(d===i?' selected':'')+'>'+i+'</option>';
  h += '</select><select class="text-input" id="'+idPrefix+'Month" style="flex:2"><option value="">Month</option>';
  MONTH_NAMES.forEach((n,i) => { h += '<option value="'+(i+1)+'"'+(m===i+1?' selected':'')+'>'+n+'</option>'; });
  return h + '</select></div>';
}
// Shrink a chosen picture to a 256 px square JPEG before upload.
function shrinkPhoto(file){
  return new Promise((resolve, reject) => {
    if(!file || !/^image\//.test(file.type)) return reject(new Error('Choose a picture (JPEG or PNG).'));
    const rd = new FileReader();
    rd.onerror = () => reject(new Error('Could not read the picture.'));
    rd.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Could not open the picture.'));
      img.onload = () => {
        const S = 256, side = Math.min(img.width, img.height);
        const c = document.createElement('canvas'); c.width = S; c.height = S;
        c.getContext('2d').drawImage(img, (img.width-side)/2, (img.height-side)/2, side, side, 0, 0, S, S);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.src = rd.result;
    };
    rd.readAsDataURL(file);
  });
}

let AccountView = 'main'; // 'main' | 'changePassword' | 'editName' | 'birthday'
let AccountEmailDraft = null; // kept separate from State.me.email so typing survives re-renders
function renderAccountBody(){
  const me = State.me;
  let html = '';
  html += '<div class="account-header">'
    +'<div class="account-avatar" id="accAvatar">'+avatarHtml(me.id, me.name)+'</div>'
    +'<div class="account-name">'+escapeHtml(me.name)+'</div>'
    +'<div class="account-role">'+me.role+(me.dept && me.dept!==me.role.replace(' / Admin','')? ' — '+me.dept:'')+'</div>'
  +'</div>';

  if(AccountView==='changePassword'){
    html += '<div class="field-label" style="margin-top:0;">Current Password</div>';
    html += '<input class="text-input" type="password" id="accCurPass" placeholder="Your current password" autocomplete="current-password">';
    html += '<div class="field-label">New Password</div>';
    html += '<input class="text-input" type="password" id="accNewPass" placeholder="At least 6 characters" autocomplete="new-password">';
    html += '<div class="field-label">Confirm New Password</div>';
    html += '<input class="text-input" type="password" id="accNewPass2" placeholder="Re-enter new password" autocomplete="new-password">';
    html += '<div id="accPassError"></div>';
    html += '<button class="btn btn-primary" onclick="App.submitAccountPasswordChange()">SAVE NEW PASSWORD</button>';
    html += '<button class="btn btn-outline" onclick="App.setAccountView(\'main\')">Cancel</button>';
    return html;
  }

  if(AccountView==='editName'){
    html += '<div class="field-label" style="margin-top:0;">Your name</div>';
    html += '<input class="text-input" id="accNameInput" maxlength="60" value="'+escapeHtml(me.name)+'">';
    html += '<div class="empty-state" style="text-align:left;padding:6px 0;font-size:12px;">Only how your name is shown changes. Your username and password stay the same.</div>';
    html += '<button class="btn btn-primary" id="accNameSave" onclick="App.saveMyName()">SAVE NAME</button>';
    html += '<button class="btn btn-outline" onclick="App.setAccountView(\'main\')">Cancel</button>';
    return html;
  }
  if(AccountView==='birthday'){
    html += '<div class="field-label" style="margin-top:0;">Your birthday (day and month)</div>';
    html += birthdaySelectsHtml('accBday', me.birthMonth, me.birthDay);
    html += '<div class="empty-state" style="text-align:left;padding:6px 0;font-size:12px;">No year is saved. On your birthday everyone sees a greeting on the Home screen.</div>';
    html += '<button class="btn btn-primary" id="accBdaySave" onclick="App.saveMyBirthday()">SAVE BIRTHDAY</button>';
    if(me.birthMonth) html += '<button class="btn btn-outline" onclick="App.saveMyBirthday(true)">Remove birthday</button>';
    html += '<button class="btn btn-outline" onclick="App.setAccountView(\'main\')">Cancel</button>';
    return html;
  }

  html += '<div class="section-title" style="margin-top:4px;">My Profile</div>';
  html += '<input type="file" id="accPhotoFile" accept="image/*" style="display:none" onchange="App.uploadMyPhoto(this.files[0])">';
  html += '<button class="btn btn-secondary" id="accPhotoBtn" onclick="document.getElementById(\'accPhotoFile\').click()">📷 '+(Photos[me.id]?'Change Photo':'Add Photo')+'</button>';
  if(Photos[me.id]) html += '<button class="btn btn-outline" id="accPhotoRemove" onclick="App.removeMyPhoto()">Remove Photo</button>';
  html += '<button class="btn btn-secondary" id="accEditName" onclick="App.setAccountView(\'editName\')">✎ Edit My Name</button>';
  html += '<button class="btn btn-secondary" id="accBirthday" onclick="App.setAccountView(\'birthday\')">🎂 Birthday: '+birthdayText(me.birthMonth, me.birthDay)+'</button>';
  html += '<button class="btn btn-secondary" id="accTestSound" onclick="App.testSound()">🔔 Test notification sound</button>';
  html += pushButtonHtml();
  html += '<div class="section-title">Security</div>';
  html += '<button class="btn btn-secondary" onclick="App.setAccountView(\'changePassword\')">Change Password</button>';

  if(isAdmin()){
    if(AccountEmailDraft===null) AccountEmailDraft = me.email || '';
    html += '<div class="field-label">Recovery Email <span style="opacity:.6;font-weight:600;text-transform:none;letter-spacing:0;">(used for password reset links)</span></div>';
    html += '<input class="text-input" type="email" id="accEmailInput" placeholder="you@example.com" value="'+escapeHtml(AccountEmailDraft)+'" oninput="App.setAccountEmailDraft(this.value)">';
    html += '<div id="accEmailMsg"></div>';
    html += '<button class="btn btn-secondary" onclick="App.saveAccountEmail()">SAVE EMAIL</button>';
  }
  html += '<button class="btn btn-danger" onclick="App.logout()">LOG OUT</button>';
  return html;
}

/* =========================================================
   USER MANAGEMENT MODAL (admin only)
========================================================= */
let UM = { view:'list', users:[], form:{name:'',username:'',role:'',department:''}, resultTemp:null, resultUser:null };

function renderUMBody(){
  if(UM.view==='add') return renderUMAddBody();
  if(UM.view==='result') return renderUMResultBody();

  let html = '<button class="btn btn-primary" onclick="App.umStartAdd()">+ ADD EMPLOYEE LOGIN</button>';
  const order = ['Management','Reception','Housekeeping','Maintenance','Coffee Shop','Laundry','Accounts'];
  order.forEach(dept=>{
    const list = UM.users.filter(u=>u.dept===dept);
    if(!list.length) return;
    html += '<div class="duty-dept-name" style="margin-top:16px;">'+dept.toUpperCase()+'</div>';
    list.forEach(u=>{
      html += '<div class="um-row">'
        +'<div class="um-left">'
          +'<div class="um-name">'+escapeHtml(u.name)+' <span style="color:var(--text-faint);font-weight:600;">@'+escapeHtml(u.username)+'</span></div>'
          +'<div class="um-meta">'+u.role+(u.resetRequested?' &middot; <span class="um-badge-reset">RESET REQUESTED</span>':'')+'</div>'
        +'</div>'
        +'<div class="um-actions">'
          +(u.status==='ACTIVE' ? '<span class="badge badge-available" style="margin-bottom:4px;">ACTIVE</span>' : '<span class="badge badge-disabled" style="margin-bottom:4px;">DISABLED</span>')
          +'<button class="small-btn" onclick="App.umResetPassword(\''+u.id+'\')">Reset Password</button>'
          +(u.status==='ACTIVE'
            ? (u.id!==State.me.id ? '<button class="small-btn" onclick="App.umDisable(\''+u.id+'\')">Disable</button>' : '')
            : '<button class="small-btn" onclick="App.umEnable(\''+u.id+'\')">Enable</button>')
          +'<button class="small-btn" onclick="App.umStartRoleChange(\''+u.id+'\')">Change Role</button>'
        +'</div>'
      +'</div>';
      if(UM.roleEditId===u.id){
        html += '<div style="background:var(--surface2);border:1px solid var(--border);border-radius:10px;padding:10px;margin:-4px 0 10px;">'
          +'<div class="chip-row">'+ROLES.map(r=>'<button class="chip'+(UM.roleDraft===r?' selected':'')+'" onclick="App.umPickRole(\''+r+'\')">'+r+'</button>').join('')+'</div>'
          +'<button class="btn btn-primary btn-sm" style="margin-top:8px;" onclick="App.umSaveRole(\''+u.id+'\')">Save Role</button> '
          +'<button class="btn btn-outline btn-sm" style="margin-top:8px;" onclick="App.umCancelRoleChange()">Cancel</button>'
        +'</div>';
      }
    });
  });
  return html;
}

function roleToDept(role){
  if(ROLE_DEPARTMENTS[role]) return ROLE_DEPARTMENTS[role]; // incl. custom roles (server decides anyway)
  if(role==='Owner / Admin') return 'Management';
  return role; // Reception/Housekeeping/Maintenance/Accounts map 1:1
}

function renderUMAddBody(){
  const f = UM.form;
  let html = '<div id="umAddError"></div>';
  html += '<div class="field-label">Full Name</div>';
  html += '<input class="text-input" id="umFormName" value="'+(f.name||'')+'" placeholder="e.g. Fatima Noor" oninput="App.umSetForm(\'name\',this.value)">';
  html += '<div class="field-label">Username</div>';
  html += '<input class="text-input" id="umFormUsername" value="'+(f.username||'')+'" placeholder="lowercase, no spaces" oninput="App.umSetForm(\'username\',this.value)">';
  html += '<div class="field-label">Role</div>';
  html += '<div class="chip-row">'+ROLES.map(r=>'<button class="chip'+(f.role===r?' selected':'')+'" onclick="App.umSetForm(\'role\',\''+r+'\')">'+r+'</button>').join('')+'</div>';
  const ready = f.name && f.name.trim() && f.username && f.username.trim() && f.role;
  html += '<button class="btn btn-primary" '+(ready?'':'disabled')+' onclick="App.umSubmitAdd()">CREATE LOGIN</button>';
  html += '<button class="btn btn-outline" onclick="App.umCancelAdd()">Cancel</button>';
  return html;
}

function renderUMResultBody(){
  let html = '<div style="font-size:13.5px;color:var(--text-dim);">Share this temporary password with <b>'+escapeHtml(UM.resultUser.name)+'</b> (@'+escapeHtml(UM.resultUser.username)+') directly — it will not be shown again. They must set a new password on first login.</div>';
  html += '<div class="temp-pass-box"><div class="k">Temporary Password</div><div class="v">'+UM.resultTemp+'</div><div class="hint">Valid for first login only</div></div>';
  html += '<button class="btn btn-primary" onclick="App.umBackToList()">DONE</button>';
  return html;
}

/* =========================================================
   ADMIN MANAGEMENT (dedicated Owner/Admin tab)
   Uses the same GET/POST/PATCH /api/users* endpoints as the older
   Account > User Management modal above (kept in place, just no longer
   linked to from Account) — this is a full-tab, card-based presentation
   of the identical, already-hardened server-side logic (the server
   derives department from role itself; whatever department a client
   sends here is ignored).
========================================================= */
let AdminState = { section:'hub', view:'list', users:null, loading:false, error:null,
  form:{name:'',username:'',role:'',department:''}, resultTemp:null, resultUser:null,
  roleEditId:null, roleDraft:null };
// Cache for the newer Admin-config sections (Dashboard Management, Task
// Type Management, Floor & Room Management) — each loaded lazily on first
// visit, from the DB-backed /api/admin/* endpoints in config.js, so admin
// changes reach every device instantly with no app-store release.
let AdminConfigState = { taskTypes:null, taskTypeCategories:null, floors:null, dashboardCards:null,
  ttForm:null, ttEditId:null, floorAddName:'', roomAddNumber:'', roomAddFloor:null, error:null,
  dashboardImage:undefined, dashboardImagePreview:null, savingImg:false };

function adminRoleEditHtml(u){
  return '<div class="um-role-edit">'
    +'<div class="chip-row">'+ROLES.map(r=>'<button class="chip'+(AdminState.roleDraft===r?' selected':'')+'" onclick="App.adminPickRole(\''+r+'\')">'+r+'</button>').join('')+'</div>'
    +(AdminState.roleDraft ? '<div style="font-size:11px;color:var(--text-faint);margin-top:8px;">Department will be set to <b>'+roleToDept(AdminState.roleDraft)+'</b> automatically.</div>' : '')
    +'<button class="btn btn-primary btn-sm" style="margin-top:8px;" onclick="App.adminSaveRole(\''+u.id+'\')">Save Role</button> '
    +'<button class="btn btn-outline btn-sm" style="margin-top:8px;" onclick="App.adminCancelRoleChange()">Cancel</button>'
  +'</div>';
}
const MANAGER_DEPTS = ['Management', 'Reception', 'Housekeeping', 'Maintenance', 'Coffee Shop', 'Laundry'];
function adminCardHtml(u){
  let html = '<div class="um-card'+(u.resetRequested?' flagged':'')+'">';
  html += '<div class="um-top">'
    +'<div style="display:flex;gap:10px;align-items:center;"><div class="um-av" id="adminAv-'+u.id+'">'+avatarHtml(u.id, u.name)+'</div><div><div class="um-name">'+escapeHtml(u.name)+'</div><div class="um-user">@'+escapeHtml(u.username)+'</div></div></div>'
    +'<div class="um-status '+(u.status==='ACTIVE'?'active':'disabled')+'">'+(u.status==='ACTIVE'?'ACTIVE':'DISABLED')+'</div>'
  +'</div>';
  html += '<div class="um-meta">'+u.role+'<span class="sep">&middot;</span>'+(u.lastLogin ? 'Last login '+escapeHtml(new Date(u.lastLogin).toLocaleString()) : 'Never logged in')+'</div>';
  if(u.resetRequested) html += '<div class="um-reset-badge">Reset Requested</div>';
  html += '<div class="um-actions">'
    +'<button class="um-actionbtn safe" onclick="App.adminResetPassword(\''+u.id+'\')">Reset Password</button>'
    +(u.status==='ACTIVE'
        ? (u.id!==State.me.id ? '<button class="um-actionbtn danger" onclick="App.adminDisable(\''+u.id+'\')">Disable</button>' : '')
        : '<button class="um-actionbtn safe" onclick="App.adminEnable(\''+u.id+'\')">Enable</button>')
    +'<button class="um-actionbtn" onclick="App.adminStartRoleChange(\''+u.id+'\')">Change Role</button>'
    +'<button class="um-actionbtn" id="adminEditName-'+u.id+'" onclick="App.adminStartNameEdit(\''+u.id+'\')">Edit Name</button>'
    +'<button class="um-actionbtn" id="adminBday-'+u.id+'" onclick="App.adminStartBdayEdit(\''+u.id+'\')">🎂 '+(u.birthMonth?birthdayText(u.birthMonth,u.birthDay):'Birthday')+'</button>'
    +(u.role==='Manager' ? '<button class="um-actionbtn" id="adminEditDept-'+u.id+'" onclick="App.adminStartDeptEdit(\''+u.id+'\')">Department</button>' : '')
  +'</div>';
  if(u.role==='Manager') html += '<div class="um-meta" id="adminDept-'+u.id+'">Department: <b>'+escapeHtml(u.dept||'Management')+'</b></div>';
  if(AdminState.roleEditId===u.id) html += adminRoleEditHtml(u);
  if(AdminState.bdayEditId===u.id){
    html += '<div class="um-card" style="margin-top:8px;"><div class="field-label">Birthday (day and month)</div>'+birthdaySelectsHtml('adminBday', u.birthMonth, u.birthDay)
      +'<button class="btn btn-primary" id="adminBdaySave" onclick="App.adminSaveBday(\''+u.id+'\')">SAVE BIRTHDAY</button>'
      +(u.birthMonth?'<button class="btn btn-outline" onclick="App.adminSaveBday(\''+u.id+'\',true)">Remove</button>':'')
      +'<button class="btn btn-outline" onclick="App.adminCancelBdayEdit()">Cancel</button></div>';
  }
  if(AdminState.deptEditId===u.id){
    html += '<div class="um-card" style="margin-top:8px;"><div class="field-label">Manager\'s department</div>'
      +'<div class="chip-row">'+MANAGER_DEPTS.map(d=>'<button class="chip'+(AdminState.deptDraft===d?' selected':'')+'" data-dept="'+d+'" onclick="App.adminPickDept(\''+d+'\')">'+d+'</button>').join('')+'</div>'
      +'<div class="empty-state" style="text-align:left;padding:6px 0;font-size:12px;">The Manager then shows on that department\'s schedule. Manager permissions stay the same.</div>'
      +'<button class="btn btn-primary" id="adminDeptSave" onclick="App.adminSaveDept(\''+u.id+'\')">SAVE DEPARTMENT</button>'
      +'<button class="btn btn-outline" onclick="App.adminCancelDeptEdit()">Cancel</button></div>';
  }
  if(AdminState.nameEditId===u.id){
    html += '<div class="um-card" style="margin-top:8px;"><div class="field-label">Correct name</div>'
      +'<input class="text-input" id="adminNameInput" maxlength="60" value="'+escapeHtml(AdminState.nameDraft||'')+'" oninput="AdminState.nameDraft=this.value">'
      +'<div class="empty-state" style="text-align:left;padding:6px 0;font-size:12px;">Only the display name changes — the username, password, role and history stay the same.</div>'
      +'<button class="btn btn-primary" id="adminNameSave" onclick="App.adminSaveName(\''+u.id+'\')">SAVE NAME</button>'
      +'<button class="btn btn-outline" onclick="App.adminCancelNameEdit()">Cancel</button></div>';
  }
  html += '</div>';
  return html;
}
function renderAdminAddBody(){
  const f = AdminState.form;
  let html = '<div class="section-title" style="margin-top:4px;">Add Employee Login</div>';
  html += '<div id="adminAddError"></div>';
  html += '<div class="field-label" style="margin-top:0;">Full Name</div>';
  html += '<input class="text-input" id="adminFormName" value="'+escapeHtml(f.name||'')+'" placeholder="e.g. Fatima Noor" oninput="App.adminSetForm(\'name\',this.value)">';
  html += '<div class="field-label">Username</div>';
  html += '<input class="text-input" id="adminFormUsername" value="'+escapeHtml(f.username||'')+'" placeholder="lowercase, no spaces" oninput="App.adminSetForm(\'username\',this.value)">';
  html += '<div class="field-label">Role</div>';
  html += '<div class="chip-row">'+ROLES.map(r=>'<button class="chip'+(f.role===r?' selected':'')+'" onclick="App.adminSetForm(\'role\',\''+r+'\')">'+r+'</button>').join('')+'</div>';
  if(f.role){ html += '<div style="font-size:11px;color:var(--text-faint);margin-top:8px;">Department will be set to <b>'+roleToDept(f.role)+'</b> automatically.</div>'; }
  const ready = f.name && f.name.trim() && f.username && f.username.trim() && f.role;
  html += '<button class="btn btn-primary" '+(ready?'':'disabled')+' onclick="App.adminSubmitAdd()">CREATE LOGIN</button>';
  html += '<button class="btn btn-outline" onclick="App.adminCancelAdd()">Cancel</button>';
  return html;
}
function renderAdminResultBody(){
  let html = '<div class="section-title" style="margin-top:4px;">Login Created</div>';
  html += '<div style="font-size:13.5px;color:var(--text-dim);">Share this temporary password with <b>'+escapeHtml(AdminState.resultUser.name)+'</b> (@'+escapeHtml(AdminState.resultUser.username)+') directly — it will not be shown again. They must set a new password on first login.</div>';
  html += '<div class="temp-pass-box"><div class="k">Temporary Password</div><div class="v">'+escapeHtml(AdminState.resultTemp)+'</div><div class="hint">Valid for first login only</div></div>';
  html += '<button class="btn btn-primary" onclick="App.adminBackToList()">DONE</button>';
  return html;
}
function adminHubCardHtml(icon, title, sub, onclick, badge){
  return '<div class="admin-hub-card" onclick="'+onclick+'">'
    +'<div class="admin-hub-ico">'+icon+'</div>'
    +'<div class="admin-hub-txt"><div class="admin-hub-title">'+title+(badge?' <span class="count-pill">'+badge+'</span>':'')+'</div><div class="admin-hub-sub">'+sub+'</div></div>'
    +'<div class="admin-hub-arrow">›</div>'
  +'</div>';
}
function adminBackBtn(label){
  return '<div class="admin-back-row" onclick="App.adminGoHub()">‹ '+(label||'Admin')+'</div>';
}
function renderAdminScreen(){
  if(!canManageTaskTypes()){
    document.getElementById('mainArea').innerHTML = '<div class="empty-state" style="padding:40px 16px;"><div class="big">🔒</div>Admin Management is limited to Owner/Admin.</div>';
    return;
  }
  // Housekeeping has exactly one Admin capability — Task Type Management —
  // so it always renders that section directly, ignoring AdminState.section
  // entirely (no hub, no path to any other admin section) and with no
  // "back to hub" link, since there is no hub for this role to return to.
  if(!isAdmin()) return renderAdminTaskTypesSection(true);
  if(AdminState.section==='users') return renderAdminUsersSection();
  if(AdminState.section==='resets') return renderAdminResetsSection();
  if(AdminState.section==='dashboard') return renderAdminDashboardSection();
  if(AdminState.section==='taskTypes') return renderAdminTaskTypesSection();
  if(AdminState.section==='floors') return renderAdminFloorsSection();
  if(AdminState.section==='dashboardImage') return renderAdminDashboardImageSection();
  if(AdminState.section==='scheduleLeave' && typeof renderAdminScheduleLeaveSection==='function') return renderAdminScheduleLeaveSection();
  if(AdminState.section==='permissions' && typeof renderPermissionsScreen==='function') return renderPermissionsScreen();

  // ---- Hub ----
  if(AdminState.users===null && !AdminState.loading){ App.loadAdminUsers(); }
  const resetCount = AdminState.users ? AdminState.users.filter(u=>u.resetRequested).length : 0;

  let html = '<div class="section-title" style="margin-top:4px;">Admin</div>';
  html += '<div class="admin-hub-list">';
  if(can('mgmt.view')) html += adminHubCardHtml('📈','Management Dashboard','Revenue, payments, competitor rates · opens in a new window','App.openMgmt()');
    if(can('music.manage')) html += adminHubCardHtml('🎵','Lobby Music','Local player, remote controls and prayer pauses','App.openLobbyMusic()');
    if(can('booking.view')) html += adminHubCardHtml('🛏️','Online Booking','Website bookings, prices, availability, offers & coupons · opens in a new window','App.openBooking()');
  if(can('plans.view')) html += adminHubCardHtml('📅','Plans calendar','Shared plans for Owner / Admin · opens in a new window','App.openPlans()');
  html += adminHubCardHtml('👤','User Management','Add, disable, reset password, change role','App.adminGoSection(\'users\')');
  html += adminHubCardHtml('🔑','Password Reset Requests','Review pending staff reset requests','App.adminGoSection(\'resets\')', resetCount||null);
  html += adminHubCardHtml('📊','Reports','Daily / Weekly / Monthly / Yearly / Custom','App.switchTab(\'reports\')');
  html += adminHubCardHtml('🧩','Dashboard Management','Rename, show/hide, reorder home cards','App.adminGoSection(\'dashboard\')');
  html += adminHubCardHtml('🏷️','Task Type Management','Add, edit, enable/disable task types','App.adminGoSection(\'taskTypes\')');
  html += adminHubCardHtml('🏢','Floor & Room Management','Add, edit, enable/disable floors & rooms','App.adminGoSection(\'floors\')');
  html += adminHubCardHtml('🖼️','Dashboard Image','Change the Home screen hotel photo','App.adminGoSection(\'dashboardImage\')');
  if(typeof renderAdminScheduleLeaveSection==='function') html += adminHubCardHtml('📅','Schedule & Leave','Switch the 3-month Schedule and Leave system on or off','App.adminGoSection(\'scheduleLeave\')');
  if(typeof renderPermissionsScreen==='function') html += adminHubCardHtml('🛡️','Permissions','What each role can see and do · add custom roles','App.adminGoSection(\'permissions\')');
  html += '</div>';

  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Dashboard Image Management ---- */
function renderAdminDashboardImageSection(){
  if(AdminConfigState.dashboardImage===undefined && !AdminConfigState.loadingImg){ App.loadDashboardImageAdmin(); }
  let html = adminBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Dashboard Image</div>';
  html += '<div class="assumption-note">This photo appears on the Home screen for every staff member. Only Owner/Admin can change it. JPG or PNG, up to about 4MB.</div>';
  if(AdminConfigState.error){ html += '<div class="banner-error">'+escapeHtml(AdminConfigState.error)+'</div>'; }

  const current = AdminConfigState.dashboardImage;
  const preview = AdminConfigState.dashboardImagePreview;
  html += '<div class="field-label" style="margin-top:0;">'+(preview?'New Photo (Preview)':'Current Photo')+'</div>';
  html += '<div class="dash-img-preview-wrap">';
  if(preview){
    html += '<img class="dash-img-preview" src="'+preview+'" alt="Preview">';
  } else if(current && current.dataUri){
    html += '<img class="dash-img-preview" src="'+current.dataUri+'" alt="Current dashboard image">';
  } else {
    html += '<img class="dash-img-preview" src="/hotel-bg.jpg" alt="Default dashboard image">';
    html += '<div class="dash-img-default-note">Using the default hotel photo — no custom image uploaded yet.</div>';
  }
  html += '</div>';

  html += '<input type="file" id="dashImgFileInput" accept="image/jpeg,image/jpg,image/png" style="display:none;" onchange="App.onDashboardImageFileSelected(this)">';
  html += '<button class="btn btn-outline" onclick="document.getElementById(\'dashImgFileInput\').click()">CHOOSE PHOTO</button>';
  if(preview){
    html += '<button class="btn btn-primary" '+(AdminConfigState.savingImg?'disabled':'')+' onclick="App.saveDashboardImage()">'+(AdminConfigState.savingImg?'SAVING…':'SAVE & PUBLISH TO ALL STAFF')+'</button>';
    html += '<button class="btn btn-outline" onclick="App.cancelDashboardImagePreview()">Cancel</button>';
  }
  if(current && current.updatedAt){
    html += '<div class="dash-img-meta">Last changed '+escapeHtml(new Date(current.updatedAt).toLocaleString())+(current.updatedBy?' by '+escapeHtml(current.updatedBy):'')+'</div>';
  }
  document.getElementById('mainArea').innerHTML = html;
}

function renderAdminUsersSection(){
  if(AdminState.view==='add'){ document.getElementById('mainArea').innerHTML = adminBackBtn()+renderAdminAddBody(); return; }
  if(AdminState.view==='result'){ document.getElementById('mainArea').innerHTML = adminBackBtn()+renderAdminResultBody(); return; }

  if(AdminState.users===null && !AdminState.loading){ App.loadAdminUsers(); }

  let html = adminBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">User Management</div>';
  if(AdminState.error){ html += '<div class="banner-error">'+escapeHtml(AdminState.error)+'</div>'; }
  if(AdminState.users===null){
    if(AdminState.loading) html += '<div class="empty-state">Loading staff…</div>';
    document.getElementById('mainArea').innerHTML = html;
    return;
  }

  const resetCount = AdminState.users.filter(u=>u.resetRequested).length;
  if(resetCount){
    html += '<div class="admin-alert"><div class="ico">🔑</div><div class="txt"><b>'+resetCount+' password reset request'+(resetCount===1?'':'s')+'</b> pending below.</div></div>';
  }
  html += '<button class="admin-add-btn" onclick="App.adminStartAdd()">+ ADD EMPLOYEE LOGIN</button>';

  const order = ['Management','Reception','Housekeeping','Maintenance','Coffee Shop','Laundry','Accounts'];
  order.forEach(dept=>{
    const list = AdminState.users.filter(u=>u.dept===dept);
    if(!list.length) return;
    html += '<div class="duty-dept-name" style="margin-top:16px;">'+dept.toUpperCase()+'</div>';
    list.forEach(u=> html += adminCardHtml(u));
  });

  document.getElementById('mainArea').innerHTML = html;
}

function renderAdminResetsSection(){
  if(AdminState.users===null && !AdminState.loading){ App.loadAdminUsers(); }
  let html = adminBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Password Reset Requests</div>';
  if(AdminState.users===null){
    if(AdminState.loading) html += '<div class="empty-state">Loading…</div>';
    document.getElementById('mainArea').innerHTML = html;
    return;
  }
  const list = AdminState.users.filter(u=>u.resetRequested);
  if(!list.length){
    html += '<div class="empty-state"><div class="big">✅</div>No pending password reset requests.</div>';
  } else {
    list.forEach(u=> html += adminCardHtml(u));
  }
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Dashboard Management ---- */
function renderAdminDashboardSection(){
  if(AdminConfigState.dashboardCards===null && !AdminConfigState.loadingDash){ App.loadDashboardCardsAdmin(); }
  let html = adminBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Dashboard Management</div>';
  html += '<div class="assumption-note">Rename, show/hide, or reorder the Home dashboard cards. What each card counts is fixed and always calculated from live task data — Admin cannot type in a custom number here.</div>';
  if(AdminConfigState.error){ html += '<div class="banner-error">'+escapeHtml(AdminConfigState.error)+'</div>'; }
  const cards = AdminConfigState.dashboardCards;
  if(!cards){
    html += '<div class="empty-state">Loading…</div>';
    document.getElementById('mainArea').innerHTML = html;
    return;
  }
  cards.forEach((c,i)=>{
    html += '<div class="cfg-row">'
      +'<div class="cfg-reorder">'
        +'<button class="cfg-arrow" '+(i===0?'disabled':'')+' onclick="App.dashCardMove('+i+',-1)">▲</button>'
        +'<button class="cfg-arrow" '+(i===cards.length-1?'disabled':'')+' onclick="App.dashCardMove('+i+',1)">▼</button>'
      +'</div>'
      +'<input class="text-input cfg-name-input" style="margin:0;" value="'+escapeHtml(c.displayName)+'" oninput="App.dashCardRename('+i+',this.value)">'
      +'<div class="toggle'+(c.visible?' on':'')+'" onclick="App.dashCardToggle('+i+')"><div class="knob"></div></div>'
    +'</div>';
  });
  html += '<button class="btn btn-primary" style="margin-top:14px;" onclick="App.saveDashboardCards()">SAVE CHANGES</button>';
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Task Type Management ---- */
function renderAdminTaskTypesSection(restricted){
  if(AdminConfigState.taskTypes===null && !AdminConfigState.loadingTT){ App.loadTaskTypesAdmin(); }
  let html = restricted ? '' : adminBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Task Type Management</div>';
  if(AdminConfigState.error){ html += '<div class="banner-error">'+escapeHtml(AdminConfigState.error)+'</div>'; }

  const f = AdminConfigState.ttForm;
  html += '<div style="background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:14px 16px;">';
  html += '<div class="field-label" style="margin-top:0;">'+(AdminConfigState.ttEditId?'Edit Task Type':'Add Task Type')+'</div>';
  html += '<input class="text-input" id="ttNameInput" placeholder="e.g. Extra Towels" value="'+escapeHtml((f&&f.name)||'')+'" oninput="App.ttSetForm(\'name\',this.value)">';
  html += '<div class="field-label">Category</div>';
  html += '<div class="chip-row">'+TASK_CATEGORIES.map(c=>'<button class="chip'+((f&&f.category===c)?' selected':'')+'" onclick="App.ttSetForm(\'category\',\''+c+'\')">'+c+'</button>').join('')+'</div>';
  html += '<div class="field-label">Expected Completion Time (minutes)</div>';
  html += '<input class="text-input" id="ttSlaMinInput" type="number" min="1" step="1" placeholder="e.g. 20" value="'+escapeHtml((f&&f.slaMin!=null)?String(f.slaMin):'')+'" oninput="App.ttSetForm(\'slaMin\',this.value)">';
  html += '<button class="btn btn-primary btn-sm" style="margin-top:10px;" onclick="App.ttSubmit()">'+(AdminConfigState.ttEditId?'SAVE CHANGES':'+ ADD TASK TYPE')+'</button>';
  if(AdminConfigState.ttEditId){ html += ' <button class="btn btn-outline btn-sm" style="margin-top:10px;" onclick="App.ttCancelEdit()">Cancel</button>'; }
  html += '</div>';

  const types = AdminConfigState.taskTypes;
  if(!types){
    html += '<div class="empty-state">Loading…</div>';
    document.getElementById('mainArea').innerHTML = html;
    return;
  }
  TASK_CATEGORIES.forEach(cat=>{
    const list = types.filter(t=>t.category===cat);
    if(!list.length) return;
    html += '<div class="duty-dept-name" style="margin-top:16px;">'+cat.toUpperCase()+'</div>';
    list.forEach((t,idx)=>{
      const globalIdx = types.indexOf(t);
      html += '<div class="cfg-row" data-tt-id="'+t.id+'">'
        +'<div class="cfg-reorder">'
          +'<button class="cfg-arrow" '+(idx===0?'disabled':'')+' onclick="App.ttMove('+globalIdx+',-1)">▲</button>'
          +'<button class="cfg-arrow" '+(idx===list.length-1?'disabled':'')+' onclick="App.ttMove('+globalIdx+',1)">▼</button>'
        +'</div>'
        +'<div class="cfg-name'+(t.enabled?'':' disabled')+'">'+escapeHtml(t.name)+' <span class="cfg-sla">— '+t.slaMin+' min</span></div>'
        +'<button class="um-actionbtn" onclick="App.ttStartEdit('+t.id+')">Edit</button>'
        +(t.enabled
          ? '<button class="um-actionbtn danger" onclick="App.ttSetEnabled('+t.id+',false)">Disable</button>'
          : '<button class="um-actionbtn safe" onclick="App.ttSetEnabled('+t.id+',true)">Enable</button>')
      +'</div>';
    });
  });
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Floor & Room Management ---- */
function renderAdminFloorsSection(){
  if(AdminConfigState.floors===null && !AdminConfigState.loadingFloors){ App.loadFloorsAdmin(); }
  let html = adminBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Floor & Room Management</div>';
  if(AdminConfigState.error){ html += '<div class="banner-error">'+escapeHtml(AdminConfigState.error)+'</div>'; }

  html += '<div style="background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:14px 16px;">';
  html += '<div class="field-label" style="margin-top:0;">Add Floor</div>';
  html += '<input class="text-input" id="floorAddNameInput" placeholder="e.g. Fifth Floor" value="'+escapeHtml(AdminConfigState.floorAddName||'')+'" oninput="App.setFloorAddName(this.value)">';
  html += '<button class="btn btn-primary btn-sm" style="margin-top:8px;" onclick="App.addFloor()">+ ADD FLOOR</button>';
  html += '</div>';

  const floors = AdminConfigState.floors;
  if(!floors){
    html += '<div class="empty-state">Loading…</div>';
    document.getElementById('mainArea').innerHTML = html;
    return;
  }
  floors.forEach((f,i)=>{
    html += '<div class="cfg-floor-block" style="margin-top:14px;">';
    html += '<div class="cfg-row">'
      +'<div class="cfg-reorder">'
        +'<button class="cfg-arrow" '+(i===0?'disabled':'')+' onclick="App.floorMove('+i+',-1)">▲</button>'
        +'<button class="cfg-arrow" '+(i===floors.length-1?'disabled':'')+' onclick="App.floorMove('+i+',1)">▼</button>'
      +'</div>';
    if(AdminConfigState.floorEditId===f.id){
      html += '<input class="text-input cfg-name-input" style="margin:0;" value="'+escapeHtml(f.name)+'" oninput="App.setFloorEditName(this.value)">'
        +'<button class="um-actionbtn safe" onclick="App.saveFloorName(\''+f.id+'\')">Save</button>';
    } else {
      html += '<div class="cfg-name'+(f.enabled?'':' disabled')+'">'+escapeHtml(f.name)+'</div>'
        +'<button class="um-actionbtn" onclick="App.startFloorEdit(\''+f.id+'\')">Edit</button>';
    }
    html += (f.enabled
        ? '<button class="um-actionbtn danger" onclick="App.floorSetEnabled(\''+f.id+'\',false)">Disable</button>'
        : '<button class="um-actionbtn safe" onclick="App.floorSetEnabled(\''+f.id+'\',true)">Enable</button>')
    +'</div>';

    html += '<div class="cfg-rooms">';
    f.rooms.forEach(r=>{
      html += '<span class="cfg-room-chip'+(r.enabled?'':' disabled')+'">'+r.number
        +'<a onclick="App.roomSetEnabled('+r.number+','+(!r.enabled)+')">'+(r.enabled?'✕':'↺')+'</a></span>';
    });
    html += '</div>';
    html += '<div class="cfg-add-room">'
      +'<input class="text-input" style="margin:6px 0 0;" type="number" placeholder="Room number" onchange="App.setRoomAddNumber(this.value, \''+f.id+'\')">'
      +'<button class="btn btn-outline btn-sm" style="margin-top:6px;" onclick="App.addRoom(\''+f.id+'\')">+ ADD ROOM</button>'
    +'</div>';
    html += '</div>'; // .cfg-floor-block
  });
  document.getElementById('mainArea').innerHTML = html;
}

/* =========================================================
   ROLE-BASED HOME SCREENS
========================================================= */
function renderHome(){
  if(isAdmin()) renderHomeAdmin();
  else if(isReception()) renderHomeReception();
  else if(isOpsStaff()) renderHomeStaff();
  else renderHomeAccounts();
  const b = birthdayBannerHtml(), main = document.getElementById('mainArea');
  if(b && main) main.insertAdjacentHTML('afterbegin', b);
}

function renderHomeAdmin(){
  const s = computeDashStats();
  const list = todayTasks();
  const pending = sortTasksForList(list.filter(t=>t.status!=='COMPLETED'));
  const overdueList = pending.filter(isTaskOverdue);

  let html = '<div class="role-tag">OWNER / ADMIN</div>';
  html += renderDashCardGrid(s);

  html += renderActiveNowSection();

  if(overdueList.length){
    html += '<div class="section-title">⚠ Overdue Tasks <span class="count-pill">'+overdueList.length+'</span></div>';
    overdueList.forEach(t=> html += taskCardHtml(t));
  }

  html += '<div class="section-title">On Duty Now</div>';
  DEPARTMENTS.filter(d=>d!=='Accounts').forEach(dept=>{
    const list2 = State.staff.filter(e=>e.dept===dept);
    if(!list2.length) return;
    const onList = list2.filter(e=>dutyStatus(e).status!=='OFF DUTY');
    html += '<div class="duty-dept"><div class="duty-dept-name">'+dept.toUpperCase()+'</div>';
    if(!onList.length){
      html += '<div class="duty-row"><span style="color:var(--text-faint);font-size:12.5px;">No one currently on duty</span></div>';
    } else {
      onList.forEach(e=>{
        html += '<div class="duty-row"'+(canViewEmployeeDetail(e.id)?' onclick="App.openEmployeeDetail(\''+e.id+'\')"':'')+'>'
          +'<div><div class="name">'+escapeHtml(e.name)+'</div><div class="time">'+activeShiftTodayLabel(e)+'</div></div>'
          +'<div class="duty-row-right">'+availabilityBadge(employeeAvailability(e))+'</div>'
        +'</div>';
      });
    }
    html += '</div>';
  });

  html += '<div class="section-title">Current Pending Tasks <span class="count-pill">'+pending.length+'</span></div>';
  if(!pending.length){
    html += '<div class="empty-state"><div class="big">✅</div>All caught up — no pending tasks.</div>';
  } else {
    pending.forEach(t=> html += taskCardHtml(t));
  }

  html += '<div class="section-title">Staff Workload Today</div>';
  ['Housekeeping','Maintenance','Coffee Shop','Laundry','Reception'].forEach(dept=>{
    html += '<div class="duty-dept-name" style="margin-top:10px;">'+dept.toUpperCase()+'</div>';
    State.staff.filter(e=>e.dept===dept).forEach(e=>{
      const st = computeEmpStats(e.id,'today');
      html += '<div class="duty-row"'+(canViewEmployeeDetail(e.id)?' onclick="App.openEmployeeDetail(\''+e.id+'\')"':'')+'>'
        +'<div><div class="name">'+escapeHtml(e.name)+'</div><div class="time">'+st.completed+' Completed &middot; '+st.pending+' Pending &middot; '+st.inprogress+' In Progress</div></div>'
        +'<div class="duty-row-right">'+availabilityBadge(employeeAvailability(e))+'</div>'
      +'</div>';
    });
  });

  html += '<div class="assumption-note">SLA: Urgent tasks flagged OVERDUE after '+SLA_MIN.Urgent+' min unresolved, Normal tasks after '+SLA_MIN.Normal+' min.</div>';
  document.getElementById('mainArea').innerHTML = html;
}

function renderHomeReception(){
  const s = computeDashStats();
  const list = todayTasks();
  const pendingReq = sortTasksForList(list.filter(t=>t.status==='NEW'));
  const completedReq = list.filter(t=>t.status==='COMPLETED').sort((a,b)=>b.completedAt-a.completedAt);

  let html = '<div class="role-tag">RECEPTION</div>';
  html += renderDashCardGrid(s);

  html += '<div class="section-title">Pending Requests <span class="count-pill">'+pendingReq.length+'</span></div>';
  if(!pendingReq.length) html += '<div class="empty-state">No pending requests.</div>';
  else pendingReq.forEach(t=> html += taskCardHtml(t));

  html += renderActiveNowSection();

  html += '<div class="section-title">Room Status</div>';
  const openByRoom = {};
  list.filter(t=>t.status!=='COMPLETED').forEach(t=>{ if(!openByRoom[t.room] || t.createdAt>openByRoom[t.room].createdAt) openByRoom[t.room]=t; });
  const rooms = Object.keys(openByRoom).map(Number).sort((a,b)=>a-b);
  if(!rooms.length){
    html += '<div class="empty-state">No rooms with open activity right now.</div>';
  } else {
    rooms.forEach(r=>{
      const t = openByRoom[r];
      html += '<div class="room-status-row" onclick="App.openRoomActivity('+r+')">'
        +'<div><b>Room '+r+'</b> <span style="color:var(--text-faint);font-size:11.5px;">— '+t.type+'</span></div>'
        + statusBadge(t)
      +'</div>';
    });
  }

  html += '<div class="section-title">Completed Requests Today <span class="count-pill">'+completedReq.length+'</span></div>';
  if(!completedReq.length) html += '<div class="empty-state">Nothing completed yet today.</div>';
  else completedReq.slice(0,8).forEach(t=> html += taskCardHtml(t));

  document.getElementById('mainArea').innerHTML = html;
}

function renderHomeStaff(){
  const me = State.me;
  const myActive = activeTaskFor(me.id);
  const stats = computeEmpStats(me.id, 'today');
  const myVisible = State.tasks; // already scoped server-side to assigned-to-me + dept queue
  const myPending = sortTasksForList(myVisible.filter(t=>t.status!=='COMPLETED' && t.id !== (myActive?myActive.id:null)));
  const myCompletedToday = myVisible.filter(t=>t.status==='COMPLETED' && t.completedBy===me.id && isTodayMs(t.completedAt)).sort((a,b)=>b.completedAt-a.completedAt);

  const meStaffRow = staffById(me.id) || {};
  const av = employeeAvailability(meStaffRow);

  let html = '<div class="role-tag">'+me.role.toUpperCase()+'</div>';
  html += '<div class="section-title" style="margin-top:10px;">My Tasks</div>';
  html += '<div class="mytasks-grid">'
    +'<div class="stat-card pending"><div class="num">'+myPending.length+'</div><div class="lbl">Pending</div></div>'
    +'<div class="stat-card inprogress"><div class="num">'+(myActive?1:0)+'</div><div class="lbl">Active</div></div>'
    +'<div class="stat-card completed"><div class="num">'+myCompletedToday.length+'</div><div class="lbl">Completed Today</div></div>'
  +'</div>';

  if(myActive){
    const info = taskTimerInfo(myActive);
    const overdue = info.overdueByMin!==null;
    const labels = friendlyActionLabels(myActive);
    html += '<div class="active-hero'+(overdue?' overdue':'')+'" onclick="App.openTaskDetail('+myActive.id+')">'
      +'<div class="lbl"><span class="live-dot"></span>'+(overdue?'OVERDUE':'ACTIVE NOW')+'</div>'
      +'<div class="room">Room '+myActive.room+'</div>'
      +'<div class="job">'+myActive.type+'</div>'
      +'<div class="meta-row"><div class="started">Assigned: '+(info.assignedAt?fmtClock(new Date(info.assignedAt)):'—')+'</div>'
      +'<div class="working"><div class="lbl2">Working For</div><div class="val">'+fmtDuration(info.workingMin||0)+'</div></div></div>'
      +(overdue
        ? '<div class="meta-row"><div class="started overdue-txt">OVERDUE BY: '+info.overdueByMin+' min</div></div>'
        : (info.remainingMin!==null ? '<div class="meta-row"><div class="started">Time Remaining: '+info.remainingMin+' min</div></div>' : ''))
    +'</div>';
    if(myActive.type==='Checkout Check'){
      html += '<button class="btn btn-complete" onclick="event.stopPropagation();App.openChecklist('+myActive.id+')">RUN CHECKOUT CHECKLIST</button>';
    } else {
      html += '<button class="btn btn-complete" onclick="event.stopPropagation();App.openCompleteForm('+myActive.id+')">'+labels.complete+'</button>';
    }
  }

  html += '<div class="section-title">'+(me.dept==='Maintenance'?'On Duty / On Call Status':'Shift Status')+'</div>';
  html += '<div class="duty-row">'
    +'<div><div class="name">'+escapeHtml(me.name)+'</div><div class="time">'+activeShiftTodayLabel(meStaffRow)+'</div></div>'
    +'<div class="duty-row-right">'+availabilityBadge(av)
      +(meStaffRow.onCallEligible ? '<button class="small-btn" onclick="App.toggleOnCall(\''+me.id+'\')">'+(meStaffRow.onCall?'On-Call: ON':'Set On-Call')+'</button>' : '')
    +'</div>'
  +'</div>';

  html += '<div class="section-title">Pending Tasks <span class="count-pill">'+myPending.length+'</span></div>';
  if(!myPending.length) html += '<div class="empty-state"><div class="big">✅</div>Nothing waiting for you right now.</div>';
  else myPending.forEach(t=> html += taskCardHtml(t));

  html += '<div class="section-title">Completed Today <span class="count-pill">'+myCompletedToday.length+'</span></div>';
  if(!myCompletedToday.length) html += '<div class="empty-state">Nothing completed yet today.</div>';
  else myCompletedToday.forEach(t=> html += taskCardHtml(t));

  document.getElementById('mainArea').innerHTML = html;
}

function renderHomeAccounts(){
  let html = '<div class="role-tag">ACCOUNTS</div>';
  html += '<div class="empty-state" style="padding:40px 16px;">'
    + '<div class="big">🔒</div>Accounts access is limited to your profile.<br>Contact your Admin if you need reporting access.</div>';
  document.getElementById('mainArea').innerHTML = html;
}

/* =========================================================
   LOGIN SCREEN
========================================================= */
function renderLogin(){
  const el = document.getElementById('loginCard');
  let html = '';
  if(State.loginState === 'forgot'){
    html += '<div class="field-label" style="margin-top:0;">Employee ID / Username</div>';
    html += '<div class="login-field"><input id="forgotUsername" type="text" placeholder="e.g. rahuman" autocomplete="username"></div>';
    if(State.loginInfo) html += '<div class="login-info">'+State.loginInfo+'</div>';
    if(State.loginError) html += '<div class="login-error">'+State.loginError+'</div>';
    html += '<button class="btn btn-primary" onclick="App.submitForgotPassword()">SEND REQUEST</button>';
    html += '<div class="login-back"><a onclick="App.setLoginState(\'login\')">Back to Login</a></div>';
  } else if(State.loginState === 'resetPassword'){
    html += '<div style="font-size:13px;color:var(--text-dim);margin-bottom:14px;">Enter a new password for your account.</div>';
    html += '<div class="login-field"><label>New Password</label><input id="rpPass1" type="password" placeholder="At least 6 characters"></div>';
    html += '<div class="login-field"><label>Confirm New Password</label><input id="rpPass2" type="password" placeholder="Re-enter new password"></div>';
    if(State.loginInfo) html += '<div class="login-info">'+State.loginInfo+'</div>';
    if(State.loginError) html += '<div class="login-error">'+State.loginError+'</div>';
    html += '<button class="btn btn-primary" onclick="App.submitResetPassword()">SET NEW PASSWORD</button>';
    html += '<div class="login-back"><a onclick="App.setLoginState(\'login\')">Back to Login</a></div>';
  } else if(State.loginState === 'forceChange'){
    html += '<div style="font-size:13px;color:var(--text-dim);margin-bottom:14px;">Welcome, <b style="color:var(--text);">'+(State.me?escapeHtml(State.me.name):'')+'</b>. For security, set a new password before continuing.</div>';
    html += '<div class="login-field"><label>New Password</label><input id="fcPass1" type="password" placeholder="At least 6 characters"></div>';
    html += '<div class="login-field"><label>Confirm New Password</label><input id="fcPass2" type="password" placeholder="Re-enter new password"></div>';
    if(State.loginError) html += '<div class="login-error">'+State.loginError+'</div>';
    html += '<button class="btn btn-primary" onclick="App.submitForceChange()">SET PASSWORD &amp; CONTINUE</button>';
  } else {
    html += '<div class="login-field"><label>Employee ID / Username</label><input id="loginUsername" type="text" placeholder="e.g. rahuman" autocomplete="username"></div>';
    html += '<div class="login-field"><label>Password</label><input id="loginPassword" type="password" placeholder="Password" autocomplete="current-password"></div>';
    if(State.loginError) html += '<div class="login-error">'+State.loginError+'</div>';
    html += '<button class="btn btn-primary" onclick="App.submitLogin()">LOGIN</button>';
    html += '<div class="login-forgot"><a onclick="App.setLoginState(\'forgot\')">Forgot Password</a></div>';
  }
  el.innerHTML = html;

  // Enter-to-submit
  el.querySelectorAll('input').forEach(inp=>{
    inp.addEventListener('keydown', e=>{
      if(e.key==='Enter'){
        if(State.loginState==='forgot') App.submitForgotPassword();
        else if(State.loginState==='resetPassword') App.submitResetPassword();
        else if(State.loginState==='forceChange') App.submitForceChange();
        else App.submitLogin();
      }
    });
  });
  const first = el.querySelector('input');
  if(first) first.focus();
}

/* =========================================================
   MAIN RENDER DISPATCH
========================================================= */
function renderMain(){
  const empName = State.me ? State.me.name : '';
  const g = riyadhGreetingParts();
  document.getElementById('greetingLeft').textContent = g.greeting + (empName ? ', '+empName : '');
  document.getElementById('greetingRight').textContent = g.dateStr+' • '+g.timeStr;
  document.getElementById('userChipText').textContent = empName || '—';
  const avatarEl = document.getElementById('userChipAvatar');
  if(avatarEl){ if(State.me && Photos[State.me.id]) avatarEl.innerHTML = avatarHtml(State.me.id, empName); else avatarEl.textContent = empName ? empName.charAt(0).toUpperCase() : '—'; }
  const notifCount = notificationCount();
  const badgeEl = document.getElementById('bellBadge');
  if(badgeEl){ badgeEl.textContent = notifCount>99?'99+':String(notifCount); badgeEl.classList.toggle('hidden', notifCount===0); }
  document.querySelectorAll('.nav-btn').forEach(b=> b.classList.toggle('active', b.dataset.tab===State.activeTab));
  // The hotel photo + greeting hero is Home-only (per the NAS redesign
  // reference) — every other tab gets the full screen for its own content
  // instead of repeating a large photo on Tasks/Staff/Shifts/Reports/Admin.
  const heroEl = document.getElementById('homeHero');
  if(heroEl) heroEl.style.display = (State.activeTab==='home') ? '' : 'none';
  document.getElementById('fabNewTask').style.display = canCreateTasks() ? 'flex' : 'none';
  document.getElementById('navReports').style.display = can('reports.view') ? 'flex' : 'none';
  const navPay = document.getElementById('navPayBtn'); if(navPay) navPay.style.display = can('payments.view') ? 'flex' : 'none';
  // Housekeeping also gets the ADMIN tab — but only to reach Task Type
  // Management (see canManageTaskTypes() / renderAdminScreen()). Reports
  // stays Owner/Admin only.
  document.getElementById('navAdminBtn').style.display = canManageTaskTypes() ? 'flex' : 'none';
  // LEAVE tab: visible to every logged-in user — requester roles submit
  // requests from it, approver roles (Accounts/Manager/Owner-Admin) see
  // their approval queue in it, and Owner/Admin additionally gets the
  // full Leave Management + Reports view inside it. Nobody is excluded
  // outright the way Reports/Admin are, so no display-toggle is needed.
  const leaveBadgeEl = document.getElementById('leaveBadge');
  if(leaveBadgeEl){
    const n = LeaveState.unread || 0;
    leaveBadgeEl.textContent = n>99?'99+':String(n);
    leaveBadgeEl.classList.toggle('hidden', n===0);
  }
  // OPS tab (Feature Expansion Plan, Phase 1): visible to every logged-in
  // user, same as LEAVE — the badge sums Announcements-unread +
  // own-department unacknowledged Shift Handovers.
  const opsBadgeEl = document.getElementById('opsBadge');
  if(opsBadgeEl){
    const n = OpsState.unread || 0;
    opsBadgeEl.textContent = n>99?'99+':String(n);
    opsBadgeEl.classList.toggle('hidden', n===0);
  }
  if(State.activeTab==='home') renderHome();
  else if(State.activeTab==='tasks') renderTasksScreen();
  else if(State.activeTab==='staff') renderStaffScreen();
  else if(State.activeTab==='shifts') renderShiftsScreen();
  else if(State.activeTab==='reports') renderReportsScreen();
  else if(State.activeTab==='admin') renderAdminScreen();
  else if(State.activeTab==='leave') renderLeaveScreen();
  else if(State.activeTab==='ops') renderOpsScreen();
  else if(State.activeTab==='payments' && typeof renderPaymentsScreen === 'function') renderPaymentsScreen();
}

/* =========================================================
   NEW TASK ALERT (chime + banner for the assigned staff member)
========================================================= */
let audioCtx = null;
function getAudioCtx(){
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if(!Ctx) return null;
  if(!audioCtx) audioCtx = new Ctx();
  if(audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
// Autoplay policies require a user gesture before sound can play; this
// primes the AudioContext on the first tap/click anywhere in the app.
// 2026-11: phones suspend audio again when the app goes to the background,
// so every tap re-primes it (not just the first one); a silent buffer makes
// iPhone Safari actually unlock it.
let audioPrimed = false;
function primeAudio(){
  const ctx = getAudioCtx(); if(!ctx) return;
  if(!audioPrimed){ try{ const b = ctx.createBuffer(1, 1, 22050); const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start(0); audioPrimed = true; }catch(e){} }
}
['click','touchstart','touchend','keydown'].forEach(ev => document.addEventListener(ev, primeAudio, { passive:true }));
// Coming back to the app: resume audio, pick up new tasks and the latest Home photo at once.
document.addEventListener('visibilitychange', () => {
  if(document.visibilityState !== 'visible' || !AUTH_TOKEN || !State.me) return;
  getAudioCtx();
  refreshData();
  App.loadDashboardImagePublic();
  checkAppVersion(true);
});
/* ---------- App version: reload by itself after a deploy (2026-11) ---------- */
let AppVersion = null, AppVersionCheckedAt = 0;
async function checkAppVersion(force){
  if(!force && Date.now() - AppVersionCheckedAt < 60000) return;
  AppVersionCheckedAt = Date.now();
  try{
    const r = await fetch('/api/version', { cache: 'no-store' }); if(!r.ok) return;
    const v = (await r.json()).version; if(!v) return;
    if(AppVersion === null){ AppVersion = v; return; }
    if(v !== AppVersion){
      const ae = document.activeElement;
      const typing = ae && /INPUT|TEXTAREA|SELECT/.test(ae.tagName) && ae.type !== 'file';
      if(typing){ AppVersionCheckedAt = 0; return; } // try again on the next check
      AppVersion = v;
      try{ showToast('Updating to the latest version…'); }catch(e){}
      setTimeout(() => location.reload(), 600);
    }
  }catch(e){}
}

/* ---------- Lock-screen alerts (Web Push, 2026-11) ---------- */
let PushState = { supported: ('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window), enabled: false, on: false, msg: '' };
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
function b64ToBytes(s){ const p = '='.repeat((4 - s.length % 4) % 4); const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, c => c.charCodeAt(0)); }
async function swReg(){ if(!('serviceWorker' in navigator)) return null; try{ return await navigator.serviceWorker.register('/sw.js'); }catch(e){ return null; } }
async function refreshPushState(){
  if(!PushState.supported) return;
  try{
    const k = await api('GET', '/api/push/key'); PushState.enabled = !!k.enabled;
    const reg = await swReg(); const sub = reg && await reg.pushManager.getSubscription();
    PushState.on = !!(sub && Notification.permission === 'granted' && k.enabled);
    if(sub && PushState.on) api('POST', '/api/push/subscribe', { subscription: sub.toJSON() }).catch(() => {}); // keep the server copy fresh
  }catch(e){}
}
function pushButtonHtml(){
  if(!PushState.supported){
    if(isIOS() && !isStandalone()) return '<div class="empty-state" id="accPushHelp" style="text-align:left;padding:8px 0;font-size:12.5px;">🔔 <b>Lock-screen alerts on iPhone:</b> tap Share → <b>Add to Home Screen</b>, then open NAS Hotel Ops from that icon and come back here.</div>';
    return '<div class="empty-state" id="accPushHelp" style="text-align:left;padding:8px 0;font-size:12.5px;">🔔 Lock-screen alerts are not supported in this browser. Please use Chrome (Android) or Safari (iPhone, from the Home Screen icon).</div>';
  }
  if(!PushState.enabled) return '<div class="empty-state" id="accPushHelp" style="text-align:left;padding:8px 0;font-size:12.5px;">🔔 Lock-screen alerts are not switched on by the hotel yet.</div>';
  if(PushState.on) return '<button class="btn btn-secondary" id="accPushBtn" onclick="App.testPush()">🔔 Lock-screen alerts: ON · Send test</button>';
  return '<button class="btn btn-primary" id="accPushBtn" onclick="App.enablePush()">🔔 Turn on lock-screen alerts</button>';
}

function vibrate(pattern){ try{ if(navigator.vibrate) navigator.vibrate(pattern); }catch(e){} }

function playChime(){
  vibrate([200, 100, 200]);
  const ctx = getAudioCtx();
  if(!ctx) return;
  const now = ctx.currentTime;
  [880, 1175].forEach((freq, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const start = now + i * 0.16;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.35, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, start + 0.35);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + 0.4);
  });
}

let newTaskBannerTimer = null;
function showNewTaskBanner(tasks){
  const el = document.getElementById('newTaskBanner');
  const detail = document.getElementById('newTaskBannerDetail');
  if(!el || !detail) return;
  el.dataset.taskIds = tasks.map(t => t.id).join(',');
  if(tasks.length === 1){
    const t = tasks[0];
    const parts = ['Room ' + t.room, t.type];
    if(t.priority === 'Urgent') parts.push('URGENT');
    detail.textContent = parts.join(' — ') + (t.description ? ': ' + t.description : '');
  } else {
    detail.textContent = tasks.length + ' new tasks — Rooms ' + tasks.map(t => t.room).join(', ');
  }
  el.classList.add('show');
  clearTimeout(newTaskBannerTimer);
  newTaskBannerTimer = setTimeout(() => el.classList.remove('show'), 8000);
}

/* ---------- Uber-style incoming task alert (2026-11) ----------
   Full-screen card that keeps ringing until the person taps Accept (department
   task / team task), Got it (task given to them) or Not now. The server keeps
   the list (/api/alerts/mine), so the same alert also repeats on the lock
   screen until answered. Only active when lock-screen alerts are switched on. */
const Incoming = { enabled: false, list: [], ringTimer: null, tickTimer: null, busy: false, pending: null };
(function injectIncomingCss(){
  const css = '#incomingOverlay{position:fixed;inset:0;z-index:2000;background:rgba(0,20,50,.92);display:flex;align-items:center;justify-content:center;padding:16px}'
    + '#incomingOverlay .inc-card{background:#fff;color:#14213d;border-radius:18px;max-width:420px;width:100%;padding:22px 20px;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.4);animation:incPop .25s ease}'
    + '@keyframes incPop{from{transform:scale(.92);opacity:0}to{transform:scale(1);opacity:1}}'
    + '#incomingOverlay .inc-ring{width:74px;height:74px;margin:0 auto 10px;border-radius:50%;background:#002E6D;color:#fff;font-size:34px;display:flex;align-items:center;justify-content:center;animation:incPulse 1.2s infinite}'
    + '@keyframes incPulse{0%{box-shadow:0 0 0 0 rgba(0,46,109,.5)}70%{box-shadow:0 0 0 22px rgba(0,46,109,0)}100%{box-shadow:0 0 0 0 rgba(0,46,109,0)}}'
    + '.inc-kicker{font-size:13px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#6b7385}'
    + '.inc-room{font-size:40px;font-weight:800;margin:4px 0}.inc-type{font-size:18px;font-weight:600}'
    + '.inc-urgent{display:inline-block;margin-top:6px;background:#B8322B;color:#fff;border-radius:6px;padding:2px 8px;font-size:12px;font-weight:700}'
    + '.inc-desc{font-size:13.5px;color:#3b4252;margin-top:8px}.inc-wait{font-size:13px;color:#6b7385;margin-top:10px}'
    + '.inc-btns{display:flex;flex-direction:column;gap:10px;margin-top:18px}'
    + '.inc-accept{background:#1E7F52;color:#fff;border:0;border-radius:12px;padding:16px;font-size:18px;font-weight:800;cursor:pointer}'
    + '.inc-later{background:#fff;color:#3b4252;border:1px solid #c9cfdb;border-radius:12px;padding:12px;font-size:15px;cursor:pointer}'
    + '.inc-more{font-size:12px;color:#6b7385;margin-top:8px}';
  const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s);
})();
function incFmt(ms){ const s = Math.max(0, Math.floor(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
async function loadIncoming(){
  if(!AUTH_TOKEN || !State.me){ Incoming.list = []; renderIncoming(); return; }
  let pays = []; // Payments (2026-11): "payment received" cards come first
  if(can('payments.view')){ try{ pays = ((await api('GET', '/api/payments/alerts')).alerts || []).map(p => Object.assign({ kind: 'PAYMENT' }, p)); }catch(e){} }
  try{ const r = await api('GET', '/api/alerts/mine'); Incoming.enabled = !!r.enabled; Incoming.list = pays.concat(r.alerts || []); }catch(e){ Incoming.list = pays; renderIncoming(); return; }
  if(Incoming.pending){ const p = Incoming.pending; Incoming.pending = null;
    if(p.do === 'accept') return App.alertAccept(p.taskId);
    if(p.do === 'ok') return App.alertOk(p.taskId); }
  renderIncoming();
}
function renderIncoming(){
  let el = document.getElementById('incomingOverlay');
  const a = Incoming.list[0];
  if(!a){ if(el) el.remove(); stopIncomingRing(); return; }
  if(!el){ el = document.createElement('div'); el.id = 'incomingOverlay'; el.setAttribute('role', 'alertdialog'); document.body.appendChild(el); }
  const akey = a.kind === 'PAYMENT' ? 'p' + a.payId : String(a.taskId);
  if(el.dataset.task === akey && el.dataset.n === String(Incoming.list.length)){ startIncomingRing(); return; } // already showing
  const accept = a.kind === 'POOL' || a.multi;
  el.dataset.task = akey; el.dataset.n = Incoming.list.length;
  if(a.kind === 'PAYMENT'){
    el.innerHTML = '<div class="inc-card"><div class="inc-ring" style="background:#1E9D5B">✓</div><div class="inc-kicker">Payment received</div>'
      + '<div class="inc-room">' + escapeHtml(a.amountText) + ' ' + escapeHtml(a.currency) + '</div><div class="inc-type">' + escapeHtml(a.guestName) + ' · ' + escapeHtml(a.purposeLabel) + '</div>'
      + '<div class="inc-wait">' + (a.method ? escapeHtml(a.method) + ' · ' : '') + 'link sent by ' + escapeHtml(a.createdByName) + '</div>'
      + '<div class="inc-btns"><button class="inc-accept" id="incPayOk" onclick="App.payAlertOk(' + a.payId + ')">👍 Got it</button><button class="inc-later" id="incPayOpen" onclick="App.payAlertOpen(' + a.payId + ')">Open payment</button></div>'
      + (Incoming.list.length > 1 ? '<div class="inc-more">+' + (Incoming.list.length - 1) + ' more waiting</div>' : '') + '</div>';
    startIncomingRing(); return;
  }
  el.innerHTML = '<div class="inc-card"><div class="inc-ring">🔔</div><div class="inc-kicker">' + (a.kind === 'POOL' ? 'New task · ' + escapeHtml(a.dept) : 'New task for you') + '</div>'
    + '<div class="inc-room">Room ' + escapeHtml(String(a.room)) + '</div><div class="inc-type">' + escapeHtml(a.type) + '</div>'
    + (a.priority === 'Urgent' ? '<div class="inc-urgent">URGENT</div>' : '')
    + (a.description ? '<div class="inc-desc">' + escapeHtml(a.description) + '</div>' : '')
    + '<div class="inc-wait">From ' + escapeHtml(a.createdBy) + ' · waiting <b id="incWait">' + incFmt(Date.now() - a.createdAt) + '</b></div>'
    + '<div class="inc-btns">' + (accept
      ? '<button class="inc-accept" id="incAccept" onclick="App.alertAccept(' + a.taskId + ')">✅ Accept</button><button class="inc-later" id="incLater" onclick="App.alertLater(' + a.taskId + ')">Not now</button>'
      : '<button class="inc-accept" id="incOk" onclick="App.alertOk(' + a.taskId + ')">👍 Got it</button>') + '</div>'
    + (Incoming.list.length > 1 ? '<div class="inc-more">+' + (Incoming.list.length - 1) + ' more waiting</div>' : '') + '</div>';
  startIncomingRing();
}
function startIncomingRing(){
  if(!Incoming.ringTimer){ const ring = () => { if(document.visibilityState === 'visible') playChime(); }; ring(); Incoming.ringTimer = setInterval(ring, 2500); }
  if(!Incoming.tickTimer) Incoming.tickTimer = setInterval(() => { const a = Incoming.list[0], w = document.getElementById('incWait'); if(a && w && a.createdAt) w.textContent = incFmt(Date.now() - a.createdAt); }, 1000);
}
function stopIncomingRing(){ clearInterval(Incoming.ringTimer); clearInterval(Incoming.tickTimer); Incoming.ringTimer = Incoming.tickTimer = null; }
async function closeTaskNotifications(taskId){
  try{ const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration('/'); if(reg) (await reg.getNotifications({ tag: 'task-' + taskId })).forEach(n => n.close()); }catch(e){}
}
async function incomingDone(taskId, action){
  Incoming.list = Incoming.list.filter(x => x.taskId !== taskId); renderIncoming(); closeTaskNotifications(taskId);
  try{ await api('POST', '/api/alerts/' + taskId + '/ack', { action }); }catch(e){}
}
if('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', ev => {
  const m = ev.data || {};
  if(m.type === 'task-alert'){ Incoming.pending = m.do ? { taskId: Number(m.taskId), do: m.do } : null; loadIncoming(); }
});

/* ---- Emergency Alert (Phase 2 #17) ----
   Deliberately its own always-on UI, not gated inside the Ops tab: a
   prominent button on every screen to trigger one, and a full-screen banner
   for every active alert every role sees (see EmergencyState above and
   App.emergencyPoll/emergencyRaise/emergencyResolve). */
function renderEmergencyUi(){
  const btn = document.getElementById('emergencyBtn');
  if(btn) btn.classList.toggle('pulse', EmergencyState.activeAlerts.length>0);
  const bannerWrap = document.getElementById('emergencyBanner');
  if(!bannerWrap) return;
  const visible = EmergencyState.activeAlerts.filter(a=>!EmergencyState.dismissedIds.has(a.id));
  if(!visible.length && !EmergencyState.showRaiseForm){
    bannerWrap.classList.add('hidden');
    bannerWrap.innerHTML = '';
    return;
  }
  bannerWrap.classList.remove('hidden');
  let html = '';
  if(visible.length){
    html += visible.map(a => (
      '<div class="emergency-alert-row"><div class="emergency-alert-text">🚨 <b>'+escapeHtml(a.type)+'</b>'
        + (a.location ? ' — '+escapeHtml(a.location) : '') + ' &middot; raised by '+displayName(a.raisedBy)+'</div>'
      + '<div class="emergency-alert-actions">'
        + (opsCanResolveEmergency() ? '<button class="um-actionbtn safe" onclick="App.emergencyResolve('+a.id+')">Resolve</button>' : '')
        + '<button class="um-actionbtn" onclick="App.emergencyDismissBanner('+a.id+')">Dismiss</button></div></div>'
    )).join('');
  }
  if(EmergencyState.showRaiseForm){
    const err = EmergencyState.raiseError ? '<div class="banner-error">'+escapeHtml(EmergencyState.raiseError)+'</div>' : '';
    html += '<div class="emergency-raise-form">'+err
      + '<input class="text-input" placeholder="Emergency type (e.g. Fire, Medical, Security)" value="'+escapeHtml(EmergencyState.raiseType)+'" oninput="App.emergencySetRaiseField(\'raiseType\',this.value)">'
      + '<input class="text-input" style="margin-top:8px;" placeholder="Location (optional)" value="'+escapeHtml(EmergencyState.raiseLocation)+'" oninput="App.emergencySetRaiseField(\'raiseLocation\',this.value)">'
      + '<div class="emergency-alert-actions" style="margin-top:8px;">'
        + '<button class="btn btn-danger" '+(EmergencyState.raising?'disabled':'')+' onclick="App.emergencyRaise()">'+(EmergencyState.raising?'RAISING…':'RAISE ALERT')+'</button>'
        + '<button class="um-actionbtn" onclick="App.emergencyCloseRaiseForm()">Cancel</button></div></div>';
  }
  bannerWrap.innerHTML = html;
}

/* =========================================================
   DATA REFRESH (polling for cross-device sync)
========================================================= */
let pollTimer = null;
// Task IDs already seen this session, so the alert fires only once per
// new task while the app stays open (and never for tasks that already
// existed the moment the app loaded).
let seenTaskIds = new Set();
let tasksSeeded = false;
async function refreshData(){
  if(!AUTH_TOKEN) return;
  try{
    const [tasksRes, staffRes, meRes] = await Promise.all([api('GET','/api/tasks'), api('GET','/api/staff'), api('GET','/api/me').catch(()=>null)]);
    // Permission matrix: pick up role-permission changes an Admin made since
    // login on the next poll (the server re-checks every request anyway).
    if(meRes && meRes.user && State.me && meRes.user.id === State.me.id) State.me.permissions = meRes.user.permissions;
    const fetchedTasks = tasksRes.tasks;
    if(!tasksSeeded){
      fetchedTasks.forEach(t => seenTaskIds.add(t.id));
      tasksSeeded = true;
    } else {
      // Housekeeping Multi-Staff Task Assignment (2026-09): every assigned
      // employee gets this same alert, not just a single assignedId — a
      // multi-staff task lists each of them in t.assignees instead.
      // 2026-11: also new, not-yet-assigned tasks for my own department
      // (the department pool), unless I created the task myself.
      const newlyAssignedToMe = fetchedTasks.filter(t =>
        !seenTaskIds.has(t.id) && State.me && (
          t.assignedId === State.me.id ||
          (t.assignees && t.assignees.some(a=>a.userId===State.me.id)) ||
          (!t.assignedId && !(t.assignees && t.assignees.length) && t.status === 'NEW' && t.dept && t.dept === State.me.dept && t.createdBy !== State.me.id)
        ));
      fetchedTasks.forEach(t => seenTaskIds.add(t.id));
      // 2026-11: with lock-screen alerts on, the full-screen ringing card (loadIncoming) replaces this one-off chime.
      if(newlyAssignedToMe.length && !Incoming.enabled){
        playChime();
        showNewTaskBanner(newlyAssignedToMe);
      }
    }
    State.tasks = fetchedTasks;
    State.staff = staffRes.staff;
    loadIncoming();
    if(meRes && meRes.user && State.me && meRes.user.id === State.me.id){ State.me.photoAt = meRes.user.photoAt; State.me.name = meRes.user.name; State.me.birthMonth = meRes.user.birthMonth; State.me.birthDay = meRes.user.birthDay; }
    await Promise.all([syncPhotos(), syncBirthdays()]);
    if(Date.now() - (State.dashboardImageCheckedAt || 0) > 60000) App.loadDashboardImagePublic();
    checkAppVersion();
  }catch(e){
    if(e.status===401 || e.status===403){ App.logout(true); return; }
  }
  State.now = Date.now();
  // Data is refreshed into State either way, but skip the actual re-render
  // while the user is mid-keystroke inside Task Type Management's Name/SLA
  // fields — this 8s background poll would otherwise do the same
  // innerHTML rebuild that ttSetForm() now deliberately avoids, silently
  // stealing focus (and closing the mobile keyboard) on a slow typist even
  // after that per-keystroke fix. The next real render (Save, Cancel, or
  // the following poll once the field isn't focused) picks up the fetch.
  const activeId = document.activeElement && document.activeElement.id;
  const typingInTaskTypeForm = activeId === 'ttNameInput' || activeId === 'ttSlaMinInput';
  // Same class of bug, same fix, for the Leave Request / Reject-reason
  // forms added 2026-09 — see the comment above.
  const typingInLeaveForm = activeId === 'leaveReasonInput' || activeId === 'leaveNotesInput' || activeId === 'leaveRejectReasonInput' || activeId === 'leaveTypeNameInput';
  // Admin > Permissions: search box / new-role name (permissions-ui.js).
  const typingInPermForm = activeId === 'permSearch' || activeId === 'permRoleName' || activeId === 'adminNameInput';
  if(!document.getElementById('appShell').classList.contains('hidden') && !typingInTaskTypeForm && !typingInLeaveForm && !typingInPermForm) renderMain();
  // Emergency Alert (Phase 2 #17): piggybacks on the same 8s poll so a
  // newly raised alert reaches every screen, not just the Ops tab.
  App.emergencyPoll();
}
function startPolling(){
  if(pollTimer) return;
  pollTimer = setInterval(refreshData, 8000);
}
function stopPolling(){
  if(pollTimer){ clearInterval(pollTimer); pollTimer = null; }
}

/* =========================================================
   APP CONTROLLER
========================================================= */
const App = {
  // ---- Navigation ----
  switchTab(tab){ State.activeTab = tab; renderMain(); document.getElementById('mainArea').scrollTop = 0; },
  openNotifications(){
    const n = notificationCount();
    if(!n){ showToast('No new notifications'); return; }
    if(State.taskFilter !== 'OVERDUE') State.taskFilter = 'OVERDUE';
    App.switchTab('tasks');
  },
  closeModal(){ hideModal(); },
  // Management Dashboard (2026-12): a separate page; a new window/tab so OPS stays open behind it.
  openMgmt(){ const w = window.open('/management', '_blank'); if(!w) location.href = '/management'; },
  // Online Booking (2026-12): Booking Manager (website bookings, prices, availability, offers) in its own window.
  openLobbyMusic(){ const w = window.open('/lobby.html', '_blank'); if(!w) location.href = '/lobby.html'; },
  openBooking(){ const w = window.open('/booking-admin/index.html', '_blank'); if(!w) location.href = '/booking-admin/index.html'; },
  openPlans(){ const w = window.open('/plans', '_blank'); if(!w) location.href = '/plans'; },
  // NAS Kitchen Hub (2026-12): opens in its own window, same sign-in.
  openKitchen(){ const w = window.open('/kitchen.html', '_blank'); if(!w) location.href = '/kitchen.html' },

  // ---- REPORTS (Owner/Admin only) ----
  async loadReport(){
    ReportState.loading = true; ReportState.error = null;
    if(State.activeTab==='reports') renderReportsScreen();
    try{
      const p = reportPeriodParamsFor(ReportState);
      const qs = '?' + Object.keys(p).filter(k=>p[k]).map(k=>k+'='+encodeURIComponent(p[k])).join('&');
      const res = await api('GET','/api/reports/summary'+qs);
      ReportState.data = res.report;
      if(res.report.dateForInput){
        if(ReportState.period==='daily' || ReportState.period==='weekly') ReportState.date = res.report.dateForInput;
        else if(ReportState.period==='monthly') ReportState.month = res.report.dateForInput;
        else if(ReportState.period==='yearly') ReportState.year = res.report.dateForInput;
      }
    }catch(e){
      ReportState.error = e.message;
      ReportState.data = null;
    }
    ReportState.loading = false;
    if(State.activeTab==='reports') renderReportsScreen();
  },
  setReportPeriod(period){
    ReportState.period = period; ReportState.data = null; ReportState.error = null; ReportState.showDetail = false;
    if(period==='daily' || period==='weekly'){ if(!ReportState.date) ReportState.date = todayRiyadhDateStrClient(); }
    else if(period==='monthly'){ if(!ReportState.month) ReportState.month = todayRiyadhDateStrClient().slice(0,7); }
    else if(period==='yearly'){ if(!ReportState.year) ReportState.year = todayRiyadhDateStrClient().slice(0,4); }
    else if(period==='custom'){ if(!ReportState.rangeStart) ReportState.rangeStart = todayRiyadhDateStrClient(); if(!ReportState.rangeEnd) ReportState.rangeEnd = todayRiyadhDateStrClient(); }
    App.loadReport();
  },
  setReportField(field, value){
    if(!value) return;
    ReportState[field] = value;
    ReportState.data = null;
    if(field!=='rangeStart' || ReportState.rangeEnd) App.loadReport();
    else renderReportsScreen();
  },
  viewReport(){ ReportState.showDetail = true; renderReportsScreen(); },
  downloadReport(){
    if(!ReportState.data){ showToast('Report not loaded yet'); return; }
    const w = window.open('', '_blank');
    if(!w){ showToast('Please allow pop-ups to download the report'); return; }
    w.document.write(buildPrintableReportHtml(ReportState.data));
    w.document.close();
    setTimeout(()=>{ try{ w.print(); }catch(e){} }, 300);
  },

  // ---- LOGIN ----
  setLoginState(s){ State.loginState = s; State.loginError=''; State.loginInfo=''; renderLogin(); },
  async submitLogin(){
    const username = document.getElementById('loginUsername').value.trim();
    const password = document.getElementById('loginPassword').value;
    State.loginError = '';
    if(!username || !password){ State.loginError = 'Enter your username and password.'; renderLogin(); return; }
    try{
      const res = await api('POST','/api/login', {username, password});
      AUTH_TOKEN = res.token;
      localStorage.setItem('hotelops_token', AUTH_TOKEN);
      State.me = res.user;
      if(res.user.mustChangePassword){ State.loginState='forceChange'; renderLogin(); return; }
      await bootAppAfterAuth();
    }catch(e){ State.loginError = e.message; renderLogin(); }
  },
  async submitForgotPassword(){
    const username = document.getElementById('forgotUsername').value.trim();
    State.loginError=''; State.loginInfo='';
    if(!username){ State.loginError='Enter your username.'; renderLogin(); return; }
    try{
      const res = await api('POST','/api/forgot-password', {username});
      State.loginInfo = res.message;
      renderLogin();
    }catch(e){ State.loginError = e.message; renderLogin(); }
  },
  async submitResetPassword(){
    const p1 = document.getElementById('rpPass1').value;
    const p2 = document.getElementById('rpPass2').value;
    State.loginError=''; State.loginInfo='';
    if(p1.length<6){ State.loginError='Password must be at least 6 characters.'; renderLogin(); return; }
    if(p1!==p2){ State.loginError='Passwords do not match.'; renderLogin(); return; }
    try{
      const res = await api('POST','/api/reset-password', {token:ResetTokenValue, newPassword:p1});
      ResetTokenValue = null;
      State.loginState = 'login';
      State.loginInfo = res.message || 'Password updated. Please log in with your new password.';
      renderLogin();
    }catch(e){ State.loginError = e.message; renderLogin(); }
  },
  async submitForceChange(){
    const p1 = document.getElementById('fcPass1').value;
    const p2 = document.getElementById('fcPass2').value;
    State.loginError='';
    if(p1.length<6){ State.loginError='Password must be at least 6 characters.'; renderLogin(); return; }
    if(p1!==p2){ State.loginError='Passwords do not match.'; renderLogin(); return; }
    try{
      await api('POST','/api/change-password', {newPassword:p1});
      await bootAppAfterAuth();
    }catch(e){ State.loginError = e.message; renderLogin(); }
  },
  async logout(silent){
    stopPolling();
    Incoming.list = []; renderIncoming();
    try{ if(AUTH_TOKEN) await api('POST','/api/logout'); }catch(e){}
    AUTH_TOKEN = null;
    localStorage.removeItem('hotelops_token');
    State.me = null; State.tasks = []; State.staff = [];
    State.loginState = 'login'; State.loginError=''; State.loginInfo='';
    seenTaskIds = new Set(); tasksSeeded = false;
    ReportState = { period:'daily', date: null, month: null, year: null, rangeStart: null, rangeEnd: null, data: null, loading: false, error: null, showDetail: false };
    AdminConfigState = { taskTypes: null, floors: null, dashboardCards: null, resetRequests: null };
    clearTimeout(newTaskBannerTimer);
    document.getElementById('newTaskBanner').classList.remove('show');
    hideModal();
    document.getElementById('appShell').classList.add('hidden');
    document.getElementById('loginScreen').classList.remove('hidden');
    renderLogin();
    if(!silent) showToast('Logged out');
  },

  // ---- NEW TASK ALERT ----
  dismissNewTaskBanner(open){
    const el = document.getElementById('newTaskBanner');
    if(!el) return;
    const ids = (el.dataset.taskIds || '').split(',').filter(Boolean).map(Number);
    el.classList.remove('show');
    clearTimeout(newTaskBannerTimer);
    if(open && ids.length){
      if(ids.length === 1) App.openTaskDetail(ids[0]);
      else { State.activeTab = 'tasks'; renderMain(); }
    }
  },

  // ---- ACCOUNT ----
  openAccount(){ AccountView = 'main'; AccountEmailDraft = null; showModal('Account', renderAccountBody()); },
  setAccountView(v){ AccountView = v; refreshModalBody(renderAccountBody()); },
  async enablePush(){
    try{
      const k = await api('GET', '/api/push/key');
      if(!k.enabled){ showToast('Lock-screen alerts are not switched on by the hotel yet.'); return; }
      const perm = await Notification.requestPermission();
      if(perm !== 'granted'){ showToast('Notifications are blocked. Allow them for this site in the phone settings, then try again.'); return; }
      const reg = await swReg(); if(!reg){ showToast('Could not start alerts on this browser.'); return; }
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if(!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(k.publicKey) });
      await api('POST', '/api/push/subscribe', { subscription: sub.toJSON() });
      PushState.on = true; refreshModalBody(renderAccountBody());
      await api('POST', '/api/push/test');
      showToast('🔔 Lock-screen alerts are ON. A test alert was sent.');
    }catch(e){ showToast(e.message || 'Could not turn on alerts.'); }
  },
  async alertAccept(id){
    if(Incoming.busy) return; Incoming.busy = true;
    let a = Incoming.list.find(x => x.taskId === id);
    try{
      if(!a){ const r = await api('GET', '/api/alerts/mine'); Incoming.list = r.alerts || []; a = Incoming.list.find(x => x.taskId === id); }
      if(!a){ showToast('This task is no longer waiting.'); renderIncoming(); return; }
      if(a.multi) await api('POST', '/api/tasks/' + id + '/assignees/' + encodeURIComponent(State.me.id) + '/accept');
      else if(a.kind === 'POOL') await api('POST', '/api/tasks/' + id + '/accept');
      await incomingDone(id, 'accept');
      showToast('✅ Accepted · Room ' + a.room);
    }catch(e){
      await incomingDone(id, 'dismiss');
      showToast(e.status === 409 || e.status === 403 ? 'Someone else already took this task.' : (e.message || 'Could not accept.'));
    }finally{ Incoming.busy = false; refreshData(); }
  },
  async alertOk(id){ await incomingDone(id, 'ok'); },
  async alertLater(id){ await incomingDone(id, 'dismiss'); },
  async testPush(){
    try{ const r = await api('POST', '/api/push/test'); showToast(r.sent ? '🔔 Test alert sent — lock the phone to see it.' : 'No alert was delivered. Turn alerts off and on again.'); }
    catch(e){ showToast(e.message); }
  },
  testSound(){ primeAudio(); playChime(); showToast('🔔 If you heard the sound, new task alerts will ring while the app is open.'); },
  async saveMyName(){
    const el = document.getElementById('accNameInput'); const name = (el ? el.value : '').trim();
    try{ const r = await api('PATCH','/api/me/name',{ name }); State.me.name = r.profile.name; AccountView='main'; refreshModalBody(renderAccountBody()); showToast('Name updated'); renderMain(); refreshData(); }
    catch(e){ showToast(e.message); }
  },
  async saveMyBirthday(clear){
    let body = { month: null, day: null };
    if(!clear){ const m = Number((document.getElementById('accBdayMonth')||{}).value), d = Number((document.getElementById('accBdayDay')||{}).value);
      if(!m || !d){ showToast('Choose the day and the month.'); return; } body = { month: m, day: d }; }
    try{ const r = await api('PUT','/api/me/birthday', body); State.me.birthMonth = r.profile.birthMonth; State.me.birthDay = r.profile.birthDay; BdayState.at = 0; AccountView='main'; refreshModalBody(renderAccountBody()); showToast(clear?'Birthday removed':'Birthday saved'); await syncBirthdays(); renderMain(); }
    catch(e){ showToast(e.message); }
  },
  async uploadMyPhoto(file){
    try{ const photo = await shrinkPhoto(file); const r = await api('PUT','/api/me/photo',{ photo });
      State.me.photoAt = r.profile.photoAt; Photos[State.me.id] = r.profile.photo; PhotosSig = null;
      refreshModalBody(renderAccountBody()); renderMain(); showToast('Photo updated'); }
    catch(e){ showToast(e.message); }
  },
  async removeMyPhoto(){
    if(!confirm('Remove your profile photo?')) return;
    try{ const r = await api('DELETE','/api/me/photo'); State.me.photoAt = null; delete Photos[State.me.id]; PhotosSig = null; refreshModalBody(renderAccountBody()); renderMain(); showToast('Photo removed'); }
    catch(e){ showToast(e.message); }
  },
  adminStartBdayEdit(id){ AdminState.bdayEditId=id; renderAdminScreen(); },
  adminCancelBdayEdit(){ AdminState.bdayEditId=null; renderAdminScreen(); },
  async adminSaveBday(id, clear){
    let body = { month: null, day: null };
    if(!clear){ const m = Number((document.getElementById('adminBdayMonth')||{}).value), d = Number((document.getElementById('adminBdayDay')||{}).value);
      if(!m || !d){ showToast('Choose the day and the month.'); return; } body = { month: m, day: d }; }
    try{ await api('PATCH','/api/users/'+id+'/birthday', body); AdminState.bdayEditId=null; BdayState.at = 0; showToast(clear?'Birthday removed':'Birthday saved'); await App.loadAdminUsers(); renderAdminScreen(); }
    catch(e){ showToast(e.message); }
  },
  async submitAccountPasswordChange(){
    const cur = document.getElementById('accCurPass').value;
    const p1 = document.getElementById('accNewPass').value;
    const p2 = document.getElementById('accNewPass2').value;
    const errEl = document.getElementById('accPassError');
    if(!cur){ errEl.innerHTML='<div class="banner-error">Enter your current password.</div>'; return; }
    if(p1.length<6){ errEl.innerHTML='<div class="banner-error">Password must be at least 6 characters.</div>'; return; }
    if(p1!==p2){ errEl.innerHTML='<div class="banner-error">Passwords do not match.</div>'; return; }
    try{
      await api('POST','/api/change-password', {currentPassword:cur, newPassword:p1});
      showToast('Password updated');
      AccountView='main';
      refreshModalBody(renderAccountBody());
    }catch(e){ errEl.innerHTML='<div class="banner-error">'+e.message+'</div>'; }
  },
  setAccountEmailDraft(v){ AccountEmailDraft = v; },
  async saveAccountEmail(){
    const msgEl = document.getElementById('accEmailMsg');
    try{
      const res = await api('PUT','/api/me/email', {email: AccountEmailDraft});
      State.me.email = res.user.email;
      AccountEmailDraft = res.user.email || '';
      showToast('Recovery email saved');
      refreshModalBody(renderAccountBody());
    }catch(e){ if(msgEl) msgEl.innerHTML='<div class="banner-error">'+e.message+'</div>'; }
  },

  // ---- NEW TASK ----
  openNewTask(){
    if(!canCreateTasks()){ showToast('You must be logged in to create tasks'); return; }
    NewTaskDraft = freshDraft();
    showModal('New Task', renderNewTaskBody());
  },
  setDraftFloorTab(id){ NewTaskDraft.floorTab = id; refreshModalBody(renderNewTaskBody()); },
  selectDraftRoom(r){ NewTaskDraft.room = r; refreshModalBody(renderNewTaskBody()); },
  // Picking a category fixes the department for this task and clears
  // whatever task type / assignment may have been chosen under a
  // previous category, so the form can't end up with a type from one
  // category paired with the department of another.
  selectDraftCategory(cat){ NewTaskDraft.category = cat; NewTaskDraft.dept = cat; NewTaskDraft.type = null; NewTaskDraft.assignedIds = []; refreshModalBody(renderNewTaskBody()); },
  selectDraftType(name){ NewTaskDraft.type = name; refreshModalBody(renderNewTaskBody()); },
  selectDraftPriority(p){ NewTaskDraft.priority = p; refreshModalBody(renderNewTaskBody()); },
  setDraftDesc(v){ NewTaskDraft.description = v; },
  // Single-select — used by every department except Housekeeping. Exactly
  // the old toggle-on/toggle-off-by-clicking-again behavior, just storing
  // into a 0-or-1-length array instead of a lone id.
  selectDraftEmployee(id){ NewTaskDraft.assignedIds = (NewTaskDraft.assignedIds[0]===id ? [] : [id]); refreshModalBody(renderNewTaskBody()); },
  // Checkbox multi-select — Housekeeping only (see MULTI_STAFF_DEPTS).
  toggleDraftEmployee(id){
    const ids = NewTaskDraft.assignedIds;
    const i = ids.indexOf(id);
    if(i===-1) ids.push(id); else ids.splice(i,1);
    refreshModalBody(renderNewTaskBody());
  },
  clearDraftEmployees(){ NewTaskDraft.assignedIds = []; refreshModalBody(renderNewTaskBody()); },
  async submitNewTask(){
    const d = NewTaskDraft;
    if(!d.room || !d.type || !d.dept) return;
    try{
      const ids = d.assignedIds || [];
      const body = { room:d.room, type:d.type, dept:d.dept, priority:d.priority, description:d.description||'' };
      // 2+ ids in a multi-staff-enabled department -> the new Housekeeping
      // Multi-Staff path. Anything else (0 or 1 id, or 2+ ids in a
      // department that isn't enabled for it) -> the original, untouched
      // single-assignee field, exactly as before this feature existed.
      if(MULTI_STAFF_DEPTS.includes(d.dept) && ids.length>=2){ body.assignedIds = ids; }
      else { body.assignedId = ids[0] || null; }
      const res = await api('POST','/api/tasks', body);
      hideModal();
      showToast('Task #'+res.task.id+' created');
      State.activeTab = 'tasks';
      State.taskFilter='ALL'; State.taskFloorFilter='ALL'; State.taskDeptFilter='ALL'; State.taskEmpFilter='ALL';
      await refreshData();
      App.openTaskDetail(res.task.id);
    }catch(e){ showToast('Could not create task: '+e.message); }
  },

  // ---- TASK DETAIL / WORKFLOW ----
  openTaskDetail(id){ showModal('Task Details', renderTaskDetailBody(id)); },
  // Assigns the task to me (if unassigned) and starts its working timer
  // immediately — there is no separate START WORK step anymore.
  async acceptTask(id){
    try{
      await api('POST','/api/tasks/'+id+'/accept');
      showToast('Task assigned — timer started');
      await refreshData();
      refreshModalBody(renderTaskDetailBody(id));
    }catch(e){ showToast(e.message); }
  },
  openCompleteForm(id){ CompleteDraft = {taskId:id, note:'', photo:null}; refreshModalBody(renderCompleteFormBody(id)); },
  setCompleteNote(v){
    CompleteDraft.note = v;
    const btn = document.querySelector('#modalBodyInner .btn-complete');
    if(btn) btn.disabled = !(v && v.trim().length>0);
  },
  setCompletePhoto(input){
    const file = input.files[0];
    if(!file) return;
    const reader = new FileReader();
    reader.onload = function(e){ CompleteDraft.photo = e.target.result; refreshModalBody(renderCompleteFormBody(CompleteDraft.taskId)); };
    reader.readAsDataURL(file);
  },
  async submitComplete(id){
    if(!CompleteDraft.note) return;
    try{
      await api('POST','/api/tasks/'+id+'/complete', {note:CompleteDraft.note, photo:CompleteDraft.photo});
      showToast('Task completed');
      await refreshData();
      refreshModalBody(renderTaskDetailBody(id));
    }catch(e){ showToast(e.message); }
  },

  // ---- HOUSEKEEPING MULTI-STAFF TASK ASSIGNMENT (2026-09) ----
  async acceptAssignee(taskId, userId){
    try{
      await api('POST','/api/tasks/'+taskId+'/assignees/'+userId+'/accept');
      showToast('Accepted');
      await refreshData();
      refreshModalBody(renderTaskDetailBody(taskId));
    }catch(e){ showToast(e.message); }
  },
  openAssigneeCompleteForm(taskId, userId){
    AssigneeCompleteDraft = {taskId, userId, note:''};
    refreshModalBody(renderAssigneeCompleteFormBody(taskId, userId));
  },
  setAssigneeCompleteNote(v){
    AssigneeCompleteDraft.note = v;
    const btn = document.querySelector('#modalBodyInner .btn-complete');
    if(btn) btn.disabled = !(v && v.trim().length>0);
  },
  async submitAssigneeComplete(){
    const d = AssigneeCompleteDraft;
    if(!d.note) return;
    try{
      await api('POST','/api/tasks/'+d.taskId+'/assignees/'+d.userId+'/complete', {note:d.note});
      showToast('Your part is completed');
      await refreshData();
      refreshModalBody(renderTaskDetailBody(d.taskId));
    }catch(e){ showToast(e.message); }
  },
  async addAssignee(taskId, userId){
    try{
      await api('POST','/api/tasks/'+taskId+'/assignees', {userId});
      showToast('Staff added');
      await refreshData();
      refreshModalBody(renderTaskDetailBody(taskId));
    }catch(e){ showToast(e.message); }
  },
  async removeAssignee(taskId, userId){
    try{
      await api('POST','/api/tasks/'+taskId+'/assignees/'+userId+'/remove');
      showToast('Staff removed');
      await refreshData();
      refreshModalBody(renderTaskDetailBody(taskId));
    }catch(e){ showToast(e.message); }
  },
  openChecklist(id){
    const items = {}; CHECKLIST_ITEMS.forEach(ci=>items[ci.key]=false);
    ChecklistDraft = {taskId:id, items};
    refreshModalBody(renderChecklistBody(id));
    // Room Inspection Checklist (Phase 2 #8): pick up whatever template an
    // Admin has activated. Silently keeps the default list above if this
    // fails or nothing is configured — never blocks checkout inspection.
    api('GET','/api/checklist-templates/active').then(res=>{
      if(!ChecklistDraft || ChecklistDraft.taskId!==id) return; // stale response, modal moved on
      if(res.items && res.items.length) CHECKLIST_ITEMS = res.items;
      const freshItems = {}; CHECKLIST_ITEMS.forEach(ci=>freshItems[ci.key]=false);
      ChecklistDraft.items = freshItems;
      refreshModalBody(renderChecklistBody(id));
    }).catch(()=>{});
  },
  toggleChecklistItem(key){ ChecklistDraft.items[key] = !ChecklistDraft.items[key]; refreshModalBody(renderChecklistBody(ChecklistDraft.taskId)); },
  async submitChecklist(id, result){
    try{
      await api('POST','/api/tasks/'+id+'/checklist', {result, items:ChecklistDraft.items});
      showToast(result==='CLEAR' ? 'ROOM CLEAR FOR CHECKOUT' : 'Issue reported');
      await refreshData();
      refreshModalBody(renderTaskDetailBody(id));
    }catch(e){ showToast(e.message); }
  },

  // ---- TASKS FILTERS ----
  setTaskFilter(f){ State.taskFilter=f; renderTasksScreen(); },
  setTaskFloorFilter(f){ State.taskFloorFilter=f; renderTasksScreen(); },
  setTaskDeptFilter(d){ State.taskDeptFilter=d; renderTasksScreen(); },
  setTaskEmpFilter(e){ State.taskEmpFilter=e; renderTasksScreen(); },

  // ---- EMPLOYEE DETAIL ----
  openEmployeeDetail(empId){
    if(!canViewEmployeeDetail(empId)) return;
    EmpDetailRange = 'today';
    showModal('Employee', renderEmployeeDetailBody(empId));
    document.getElementById('modalSheet').dataset.empId = empId;
  },
  setEmpRange(r){ EmpDetailRange = r; const empId = document.getElementById('modalSheet').dataset.empId; refreshModalBody(renderEmployeeDetailBody(empId)); },

  // ---- ROOM ACTIVITY ----
  openRoomActivity(room){ showModal('Room '+room+' Activity', renderRoomActivityBody(room)); },

  // ---- SHIFTS ----
  setShiftDeptFilter(d){ State.shiftDeptFilter=d; renderShiftsScreen(); },
  async toggleOnCall(empId){
    const e = staffById(empId);
    try{
      await api('POST','/api/users/'+empId+'/oncall', {onCall: !e.onCall});
      showToast(e.name+' is now '+(!e.onCall?'ON CALL':'not on-call'));
      await refreshData();
    }catch(err){ showToast(err.message); }
  },
  openEditShift(empId){
    if(!isAdmin()) return;
    const e = staffById(empId);
    EditShiftDraft = {empId, schedule: e.schedule.map(s=> s? {start:s.start,end:s.end} : null)};
    showModal('Edit Shift — '+escapeHtml(e.name), renderEditShiftBody(empId));
  },
  toggleShiftDayOff(dayIdx){
    const d = EditShiftDraft;
    if(d.schedule[dayIdx]) d.schedule[dayIdx] = null;
    else d.schedule[dayIdx] = {start:'09:00', end:'17:00'};
    refreshModalBody(renderEditShiftBody(d.empId));
  },
  updateShiftDraftTime(dayIdx, which, val){
    const d = EditShiftDraft;
    if(!d.schedule[dayIdx]) return;
    d.schedule[dayIdx][which] = val;
    refreshModalBody(renderEditShiftBody(d.empId));
  },
  async saveShift(empId){
    const d = EditShiftDraft;
    try{
      await api('PUT','/api/shifts/'+empId, {schedule:d.schedule});
      hideModal();
      showToast('Shift updated');
      await refreshData();
    }catch(e){
      const errEl = document.getElementById('shiftSaveError');
      if(errEl) errEl.innerHTML = '<div class="banner-error">'+e.message+'</div>';
    }
  },

  // ---- USER MANAGEMENT ----
  async openUserManagement(){
    if(!isAdmin()) return;
    try{
      const res = await api('GET','/api/users');
      UM = { view:'list', users: res.users, form:{name:'',username:'',role:'',department:''}, resultTemp:null, resultUser:null, roleEditId:null, roleDraft:null };
      showModal('User Management', renderUMBody());
    }catch(e){ showToast(e.message); }
  },
  async umRefreshList(){
    const res = await api('GET','/api/users');
    UM.users = res.users;
  },
  umStartAdd(){ UM.view='add'; UM.form={name:'',username:'',role:'',department:''}; refreshModalBody(renderUMBody()); },
  umCancelAdd(){ UM.view='list'; refreshModalBody(renderUMBody()); },
  umSetForm(key,val){ UM.form[key]=val; if(key==='role'){ refreshModalBody(renderUMBody()); } },
  async umSubmitAdd(){
    const f = UM.form;
    const errEl = () => document.getElementById('umAddError');
    try{
      const res = await api('POST','/api/users', { name:f.name, username:f.username.toLowerCase(), role:f.role, department: roleToDept(f.role) });
      UM.resultTemp = res.tempPassword; UM.resultUser = res.user; UM.view='result';
      await App.umRefreshList();
      refreshModalBody(renderUMBody());
    }catch(e){
      UM.view='add';
      refreshModalBody(renderUMBody());
      const el = errEl(); if(el) el.innerHTML = '<div class="banner-error">'+e.message+'</div>';
    }
  },
  umBackToList(){ UM.view='list'; refreshModalBody(renderUMBody()); },
  async umResetPassword(id){
    try{
      const res = await api('POST','/api/users/'+id+'/reset-password');
      UM.resultTemp = res.tempPassword; UM.resultUser = res.user; UM.view='result';
      await App.umRefreshList();
      refreshModalBody(renderUMBody());
    }catch(e){ showToast(e.message); }
  },
  async umDisable(id){
    try{ await api('POST','/api/users/'+id+'/disable'); showToast('Account disabled'); await App.umRefreshList(); refreshModalBody(renderUMBody()); await refreshData(); }
    catch(e){ showToast(e.message); }
  },
  async umEnable(id){
    try{ await api('POST','/api/users/'+id+'/enable'); showToast('Account enabled'); await App.umRefreshList(); refreshModalBody(renderUMBody()); await refreshData(); }
    catch(e){ showToast(e.message); }
  },
  umStartRoleChange(id){ UM.roleEditId=id; const u=UM.users.find(x=>x.id===id); UM.roleDraft=u?u.role:null; refreshModalBody(renderUMBody()); },
  umPickRole(role){ UM.roleDraft = role; refreshModalBody(renderUMBody()); },
  umCancelRoleChange(){ UM.roleEditId=null; refreshModalBody(renderUMBody()); },
  async umSaveRole(id){
    try{
      await api('PATCH','/api/users/'+id+'/role', {role:UM.roleDraft, department: roleToDept(UM.roleDraft)});
      showToast('Role updated');
      UM.roleEditId=null;
      await App.umRefreshList();
      refreshModalBody(renderUMBody());
      await refreshData();
    }catch(e){ showToast(e.message); }
  },

  // ---- ADMIN MANAGEMENT (dedicated tab — see renderAdminScreen) ----
  async loadAdminUsers(){
    AdminState.loading = true; AdminState.error = null;
    try{
      const res = await api('GET','/api/users');
      AdminState.users = res.users;
    }catch(e){ AdminState.error = e.message; }
    AdminState.loading = false;
    if(State.activeTab==='admin') renderAdminScreen();
  },
  adminStartAdd(){ AdminState.view='add'; AdminState.form={name:'',username:'',role:'',department:''}; renderAdminScreen(); },
  adminCancelAdd(){ AdminState.view='list'; renderAdminScreen(); },
  adminSetForm(key,val){ AdminState.form[key]=val; if(key==='role'){ renderAdminScreen(); } },
  async adminSubmitAdd(){
    const f = AdminState.form;
    try{
      const res = await api('POST','/api/users', { name:f.name, username:f.username.toLowerCase(), role:f.role, department: roleToDept(f.role) });
      AdminState.resultTemp = res.tempPassword; AdminState.resultUser = res.user; AdminState.view='result';
      await App.loadAdminUsers();
      renderAdminScreen();
    }catch(e){
      AdminState.view='add';
      renderAdminScreen();
      const el = document.getElementById('adminAddError'); if(el) el.innerHTML = '<div class="banner-error">'+escapeHtml(e.message)+'</div>';
    }
  },
  adminBackToList(){ AdminState.view='list'; renderAdminScreen(); },
  async adminResetPassword(id){
    try{
      const res = await api('POST','/api/users/'+id+'/reset-password');
      AdminState.resultTemp = res.tempPassword; AdminState.resultUser = res.user; AdminState.view='result';
      await App.loadAdminUsers();
      renderAdminScreen();
    }catch(e){ showToast(e.message); }
  },
  async adminDisable(id){
    try{ await api('POST','/api/users/'+id+'/disable'); showToast('Account disabled'); await App.loadAdminUsers(); renderAdminScreen(); await refreshData(); }
    catch(e){ showToast(e.message); }
  },
  async adminEnable(id){
    try{ await api('POST','/api/users/'+id+'/enable'); showToast('Account enabled'); await App.loadAdminUsers(); renderAdminScreen(); await refreshData(); }
    catch(e){ showToast(e.message); }
  },
  adminStartNameEdit(id){ const u=AdminState.users.find(x=>x.id===id); AdminState.nameEditId=id; AdminState.nameDraft=u?u.name:''; renderAdminScreen(); const el=document.getElementById('adminNameInput'); if(el){ el.focus(); el.select(); } },
  adminStartDeptEdit(id){ const u=AdminState.users.find(x=>x.id===id); AdminState.deptEditId=id; AdminState.deptDraft=u?(u.dept||'Management'):'Management'; renderAdminScreen(); },
  adminPickDept(d){ AdminState.deptDraft=d; renderAdminScreen(); },
  adminCancelDeptEdit(){ AdminState.deptEditId=null; AdminState.deptDraft=null; renderAdminScreen(); },
  async adminSaveDept(id){
    try{ await api('PATCH','/api/users/'+id+'/department',{ department: AdminState.deptDraft }); AdminState.deptEditId=null; AdminState.deptDraft=null; showToast('Department updated'); await App.loadAdminUsers(); renderAdminScreen(); await refreshData(); }
    catch(e){ showToast(e.message); }
  },
  adminCancelNameEdit(){ AdminState.nameEditId=null; AdminState.nameDraft=''; renderAdminScreen(); },
  async adminSaveName(id){
    const el=document.getElementById('adminNameInput'); const name=(el?el.value:AdminState.nameDraft||'').trim();
    try{ await api('PATCH','/api/users/'+id+'/name',{ name }); AdminState.nameEditId=null; AdminState.nameDraft=''; showToast('Name updated'); await App.loadAdminUsers(); renderAdminScreen(); await refreshData(); }
    catch(e){ showToast(e.message); }
  },
  adminStartRoleChange(id){ AdminState.roleEditId=id; const u=AdminState.users.find(x=>x.id===id); AdminState.roleDraft=u?u.role:null; renderAdminScreen(); },
  adminPickRole(role){ AdminState.roleDraft = role; renderAdminScreen(); },
  adminCancelRoleChange(){ AdminState.roleEditId=null; renderAdminScreen(); },
  async adminSaveRole(id){
    try{
      await api('PATCH','/api/users/'+id+'/role', {role:AdminState.roleDraft, department: roleToDept(AdminState.roleDraft)});
      showToast('Role updated');
      AdminState.roleEditId=null;
      await App.loadAdminUsers();
      renderAdminScreen();
      await refreshData();
    }catch(e){ showToast(e.message); }
  },

  // ---- ADMIN HUB NAVIGATION ----
  adminGoHub(){ AdminState.section='hub'; AdminState.view='list'; AdminConfigState.error=null; renderAdminScreen(); },
  adminGoSection(section){ AdminState.section=section; AdminConfigState.error=null; renderAdminScreen(); },

  // ---- DASHBOARD MANAGEMENT (admin only) ----
  async loadDashboardCardsAdmin(){
    AdminConfigState.loadingDash = true;
    try{
      const res = await api('GET','/api/admin/dashboard-cards');
      AdminConfigState.dashboardCards = res.cards;
    }catch(e){ AdminConfigState.error = e.message; }
    AdminConfigState.loadingDash = false;
    if(State.activeTab==='admin') renderAdminScreen();
  },
  dashCardRename(i, val){ AdminConfigState.dashboardCards[i].displayName = val; },
  dashCardToggle(i){ AdminConfigState.dashboardCards[i].visible = !AdminConfigState.dashboardCards[i].visible; renderAdminScreen(); },
  dashCardMove(i, dir){
    const arr = AdminConfigState.dashboardCards;
    const j = i+dir;
    if(j<0 || j>=arr.length) return;
    [arr[i],arr[j]] = [arr[j],arr[i]];
    renderAdminScreen();
  },
  async saveDashboardCards(){
    try{
      const res = await api('PUT','/api/admin/dashboard-cards', { cards: AdminConfigState.dashboardCards });
      AdminConfigState.dashboardCards = res.cards;
      showToast('Dashboard cards saved');
      await loadConstants();
      renderAdminScreen();
    }catch(e){ AdminConfigState.error = e.message; renderAdminScreen(); }
  },

  // ---- TASK TYPE MANAGEMENT (admin only) ----
  async loadTaskTypesAdmin(){
    AdminConfigState.loadingTT = true;
    try{
      const res = await api('GET','/api/admin/task-types');
      AdminConfigState.taskTypes = res.taskTypes;
    }catch(e){ AdminConfigState.error = e.message; }
    AdminConfigState.loadingTT = false;
    if(State.activeTab==='admin') renderAdminScreen();
  },
  ttSetForm(key,val){
    if(!AdminConfigState.ttForm) AdminConfigState.ttForm = {name:'',category:'',slaMin:30};
    AdminConfigState.ttForm[key] = val;
    // Root cause of the 2026-09 "keyboard closes after every character"
    // bug: renderAdminScreen() does a full `#mainArea.innerHTML = ...`
    // rebuild, which destroys and recreates every DOM node in Task Type
    // Management, including whichever <input> the user is actively typing
    // into. That drops focus immediately, which is exactly what closes
    // the mobile/PWA virtual keyboard after a single keystroke. The name
    // and SLA-minutes fields are plain, uncontrolled inputs — the browser
    // already shows what was typed without any re-render — so both must
    // skip it. Only re-render for changes that need a visual update the
    // input itself can't show, like the selected category chip.
    if(key==='name' || key==='slaMin') return;
    renderAdminScreen();
  },
  ttStartEdit(id){
    const t = AdminConfigState.taskTypes.find(x=>x.id===id);
    if(!t) return;
    AdminConfigState.ttEditId = id;
    AdminConfigState.ttForm = { name:t.name, category:t.category, slaMin:t.slaMin };
    renderAdminScreen();
  },
  ttCancelEdit(){ AdminConfigState.ttEditId=null; AdminConfigState.ttForm=null; renderAdminScreen(); },
  async ttSubmit(){
    const f = AdminConfigState.ttForm;
    if(!f || !f.name || !f.name.trim() || !f.category){ showToast('Enter a name and pick a category'); return; }
    const slaMin = Number(f.slaMin);
    if(!slaMin || slaMin<=0){ showToast('Enter a valid Expected Completion Time (minutes)'); return; }
    try{
      if(AdminConfigState.ttEditId){
        await api('PATCH','/api/admin/task-types/'+AdminConfigState.ttEditId, { name:f.name.trim(), category:f.category, slaMin });
        showToast('Task type updated');
      } else {
        await api('POST','/api/admin/task-types', { name:f.name.trim(), category:f.category, slaMin });
        showToast('Task type added');
      }
      AdminConfigState.ttEditId = null; AdminConfigState.ttForm = null;
      await App.loadTaskTypesAdmin();
      await loadConstants();
      renderAdminScreen();
    }catch(e){ AdminConfigState.error = e.message; renderAdminScreen(); }
  },
  async ttSetEnabled(id, enabled){
    try{
      await api('POST','/api/admin/task-types/'+id+'/'+(enabled?'enable':'disable'));
      await App.loadTaskTypesAdmin();
      await loadConstants();
      renderAdminScreen();
    }catch(e){ showToast(e.message); }
  },
  async ttMove(i, dir){
    const arr = AdminConfigState.taskTypes;
    const j = i+dir;
    if(j<0 || j>=arr.length) return;
    [arr[i],arr[j]] = [arr[j],arr[i]];
    renderAdminScreen();
    try{
      await api('PUT','/api/admin/task-types/reorder', { order: arr.map(t=>t.id) });
      await loadConstants();
    }catch(e){ showToast(e.message); await App.loadTaskTypesAdmin(); }
  },

  // ---- FLOOR & ROOM MANAGEMENT (admin only) ----
  async loadFloorsAdmin(){
    AdminConfigState.loadingFloors = true;
    try{
      const res = await api('GET','/api/admin/floors');
      AdminConfigState.floors = res.floors;
    }catch(e){ AdminConfigState.error = e.message; }
    AdminConfigState.loadingFloors = false;
    if(State.activeTab==='admin') renderAdminScreen();
  },
  setFloorAddName(v){ AdminConfigState.floorAddName = v; },
  async addFloor(){
    const name = (AdminConfigState.floorAddName||'').trim();
    if(!name){ showToast('Enter a floor name'); return; }
    try{
      await api('POST','/api/admin/floors', { name });
      AdminConfigState.floorAddName = '';
      await App.loadFloorsAdmin();
      await loadConstants();
      showToast('Floor added');
      renderAdminScreen();
    }catch(e){ AdminConfigState.error = e.message; renderAdminScreen(); }
  },
  async floorMove(i, dir){
    const arr = AdminConfigState.floors;
    const j = i+dir;
    if(j<0 || j>=arr.length) return;
    [arr[i],arr[j]] = [arr[j],arr[i]];
    renderAdminScreen();
    try{
      await api('PUT','/api/admin/floors/reorder', { order: arr.map(f=>f.id) });
      await loadConstants();
    }catch(e){ showToast(e.message); await App.loadFloorsAdmin(); }
  },
  startFloorEdit(id){
    AdminConfigState.floorEditId = id;
    const f = AdminConfigState.floors.find(x=>x.id===id);
    AdminConfigState.floorEditName = f ? f.name : '';
    renderAdminScreen();
  },
  setFloorEditName(v){ AdminConfigState.floorEditName = v; },
  async saveFloorName(id){
    const name = (AdminConfigState.floorEditName||'').trim();
    if(!name){ showToast('Enter a floor name'); return; }
    try{
      await api('PATCH','/api/admin/floors/'+id, { name });
      AdminConfigState.floorEditId = null;
      await App.loadFloorsAdmin();
      await loadConstants();
      renderAdminScreen();
    }catch(e){ showToast(e.message); }
  },
  async floorSetEnabled(id, enabled){
    try{
      await api('POST','/api/admin/floors/'+id+'/'+(enabled?'enable':'disable'));
      await App.loadFloorsAdmin();
      await loadConstants();
      renderAdminScreen();
    }catch(e){ showToast(e.message); }
  },
  setRoomAddNumber(v, floorId){ AdminConfigState.roomAddNumber = v; AdminConfigState.roomAddFloor = floorId; },
  async addRoom(floorId){
    const number = Number(AdminConfigState.roomAddNumber);
    if(!AdminConfigState.roomAddNumber || !Number.isInteger(number) || number<=0){ showToast('Enter a valid room number'); return; }
    try{
      await api('POST','/api/admin/rooms', { number, floorId });
      AdminConfigState.roomAddNumber = '';
      await App.loadFloorsAdmin();
      await loadConstants();
      showToast('Room added');
      renderAdminScreen();
    }catch(e){ AdminConfigState.error = e.message; renderAdminScreen(); }
  },
  async roomSetEnabled(number, enabled){
    try{
      await api('POST','/api/admin/rooms/'+number+'/'+(enabled?'enable':'disable'));
      await App.loadFloorsAdmin();
      await loadConstants();
      renderAdminScreen();
    }catch(e){ showToast(e.message); }
  },

  // ---- DASHBOARD IMAGE (admin only — read is separate, in loadDashboardImagePublic) ----
  async loadDashboardImageAdmin(){
    AdminConfigState.loadingImg = true;
    try{
      const res = await api('GET','/api/dashboard-image');
      AdminConfigState.dashboardImage = res.image;
    }catch(e){ AdminConfigState.error = e.message; }
    AdminConfigState.loadingImg = false;
    if(State.activeTab==='admin') renderAdminScreen();
  },
  onDashboardImageFileSelected(input){
    const file = input.files && input.files[0];
    if(!file) return;
    const okTypes = ['image/jpeg','image/jpg','image/png'];
    if(!okTypes.includes(file.type)){ showToast('Only JPG and PNG images are allowed'); input.value=''; return; }
    if(file.size > 5*1024*1024){ showToast('Image is too large (max ~4-5MB)'); input.value=''; return; }
    const reader = new FileReader();
    reader.onload = () => {
      AdminConfigState.dashboardImagePreview = reader.result;
      renderAdminScreen();
    };
    reader.onerror = () => showToast('Could not read that file');
    reader.readAsDataURL(file);
  },
  cancelDashboardImagePreview(){
    AdminConfigState.dashboardImagePreview = null;
    const el = document.getElementById('dashImgFileInput'); if(el) el.value='';
    renderAdminScreen();
  },
  async saveDashboardImage(){
    if(!AdminConfigState.dashboardImagePreview) return;
    AdminConfigState.savingImg = true;
    renderAdminScreen();
    try{
      const res = await api('PUT','/api/admin/dashboard-image', { dataUri: AdminConfigState.dashboardImagePreview });
      AdminConfigState.dashboardImage = res.image;
      AdminConfigState.dashboardImagePreview = null;
      AdminConfigState.savingImg = false;
      showToast('Dashboard image updated for all staff');
      renderAdminScreen();
      await App.loadDashboardImagePublic(); // refresh the live Home banner for this session too
    }catch(e){
      AdminConfigState.savingImg = false;
      AdminConfigState.error = e.message;
      renderAdminScreen();
    }
  },
  // ---- DASHBOARD IMAGE (public — every logged-in user, read-only) ----
  async loadDashboardImagePublic(){
    try{
      // 2026-11: only download the photo again when the Admin changed it.
      State.dashboardImageCheckedAt = Date.now();
      const known = State.dashboardImageLoaded ? String((State.dashboardImage && State.dashboardImage.updatedAt) || '') : null;
      const res = await api('GET','/api/dashboard-image' + (known !== null ? '?known=' + encodeURIComponent(known) : ''));
      if(res.unchanged) return;
      State.dashboardImage = res.image; State.dashboardImageLoaded = true;
      const el = document.getElementById('hotelBanner');
      if(el) el.src = (State.dashboardImage && State.dashboardImage.dataUri) ? State.dashboardImage.dataUri : '/hotel-bg.jpg';
    }catch(e){ /* keep whatever banner is already showing */ }
  },
};

/* =========================================================
   LEAVE MANAGEMENT (added 2026-09)
   Self-contained section: its own state object, its own render
   functions, and its own App methods (added via Object.assign below so
   the huge existing `App` object literal above never has to be touched).
   Mirrors the same conventions used everywhere else in this file
   (State-driven render*Screen functions, chip-row pickers, .btn/.text-input
   classes, adminBackBtn()-style back links) so it looks and behaves like
   a native part of the app rather than a bolted-on feature.
========================================================= */
const LeaveState = {
  view: 'hub', // 'hub' | 'request' | 'mine' | 'approvals' | 'detail' | 'adminList' | 'adminTypes' | 'reports'
  returnTo: 'hub', // where the back-link on the detail screen goes
  form: { leaveType:'', fromDate:'', toDate:'', reason:'', notes:'' }, formError:null, formSubmitting:false,
  mine:null, mineLoading:false, mineError:null,
  approvals:null, approvalsLoading:false, approvalsError:null,
  detailId:null, detail:null, detailLoading:false, detailError:null,
  rejectOpen:false, rejectReason:'', rejectSubmitting:false, rejectError:null,
  unread:0,
  admin:{ requests:null, onLeaveToday:[], upcoming:[], loading:false, error:null, filters:{ status:'', department:'' } },
  types:{ list:null, loading:false, newName:'', error:null },
  reports:{ kind:'department', fromDate:'', toDate:'', month:'', year:'', employeeId:'', data:null, loading:false, error:null },
};

// Own back-button (not adminBackBtn(), whose onclick is hardcoded to the
// ADMIN tab's hub) — same visual style (.admin-back-row), but routes back
// within the Leave tab: from the detail screen it returns to wherever the
// user came from (My Requests / Approvals / All Requests / Reports),
// from every other Leave sub-screen it returns to the Leave hub.
function leaveBackBtn(){
  return '<div class="admin-back-row" onclick="App.leaveGoBack()">‹ Leave</div>';
}
function leaveDaysPreview(from, to){
  if(!from || !to) return null;
  const a = new Date(from+'T12:00:00Z'), b = new Date(to+'T12:00:00Z');
  if(isNaN(a.getTime()) || isNaN(b.getTime()) || b < a) return null;
  return Math.round((b-a)/86400000) + 1;
}
function leaveOverallLabel(s){
  return { PENDING:'PENDING APPROVAL', IN_REVIEW:'IN REVIEW', APPROVED:'APPROVED', REJECTED:'REJECTED', CANCELLED:'CANCELLED' }[s] || s;
}
function leaveOverallPillClass(s){
  return { PENDING:'leave-pill-new', IN_REVIEW:'leave-pill-inprogress', APPROVED:'leave-pill-completed', REJECTED:'leave-pill-overdue', CANCELLED:'leave-pill-cancelled' }[s] || '';
}
function leaveStageRowHtml(label, stage){
  const s = stage.status;
  const icon = s==='APPROVED' ? '✓' : s==='REJECTED' ? '✗' : '⏳';
  const cls = s==='APPROVED' ? 'ok' : s==='REJECTED' ? 'bad' : 'pending';
  let line = '<div class="leave-stage-row '+cls+'"><span class="leave-stage-label">'+label+'</span><span class="leave-stage-val">'+icon+' '+s+'</span></div>';
  if(s!=='PENDING' && stage.by){
    line += '<div class="leave-stage-meta">by '+displayName(stage.by)+' &middot; '+new Date(stage.at).toLocaleString()+(stage.note?' &middot; "'+escapeHtml(stage.note)+'"':'')+'</div>';
  }
  return line;
}
// Client-side mirror of leave.js currentStage() — which stage (if any) is
// currently awaiting action. Only meaningful while status is PENDING/IN_REVIEW.
function leaveCurrentStage(row){
  if(row.status!=='PENDING' && row.status!=='IN_REVIEW') return null;
  if(row.accounts.status==='PENDING') return 'accounts';
  if(row.manager.status==='PENDING') return 'manager';
  if(row.owner.status==='PENDING') return 'owner';
  return null;
}

function leaveCardHtml(row, opts){
  opts = opts || {};
  let html = '<div class="leave-card" onclick="App.leaveOpenDetail('+row.id+', \''+(opts.from||'hub')+'\')">';
  html += '<div class="leave-card-top">';
  if(opts.showEmployee) html += '<div class="leave-card-emp">'+displayName(row.userId)+' <span class="leave-card-dept">&middot; '+escapeHtml(row.department)+'</span></div>';
  html += '<span class="leave-pill '+leaveOverallPillClass(row.status)+'">'+leaveOverallLabel(row.status)+'</span>';
  html += '</div>';
  html += '<div class="leave-card-type">'+escapeHtml(row.leaveType)+'</div>';
  html += '<div class="leave-card-dates">'+row.fromDate+' &rarr; '+row.toDate+' <span class="leave-card-days">('+row.days+' Day'+(row.days===1?'':'s')+')</span></div>';
  html += '</div>';
  return html;
}

function renderLeaveScreen(){
  // Employee self-service leave (Phase 3): takes over only when the server says it is enabled; otherwise unchanged.
  if(typeof leave2TakesOver === 'function' && leave2TakesOver()) return renderLeave2Screen();
  if(LeaveState.view==='request') return renderLeaveRequestForm();
  if(LeaveState.view==='mine') return renderLeaveMine();
  if(LeaveState.view==='approvals') return renderLeaveApprovals();
  if(LeaveState.view==='detail') return renderLeaveDetail();
  if(LeaveState.view==='adminList') return renderLeaveAdminList();
  if(LeaveState.view==='adminTypes') return renderLeaveTypesAdmin();
  if(LeaveState.view==='reports') return renderLeaveReports();
  return renderLeaveHub();
}
function renderLeaveHub(){
  let html = '<div class="section-title" style="margin-top:4px;">Leave</div>';
  html += '<div class="admin-hub-list">';
  if(isLeaveRequester()){
    html += adminHubCardHtml('📝','Request Leave','Submit a new leave request','App.leaveOpenRequestForm()');
    html += adminHubCardHtml('📋','My Requests','Track the status of your own requests','App.leaveOpenMine()');
  }
  if(isLeaveApprover()){
    html += adminHubCardHtml('✅','Approvals','Requests waiting for your approval','App.leaveOpenApprovals()', (LeaveState.approvals&&LeaveState.approvals.length)||null);
  }
  if(isAdmin()){
    html += adminHubCardHtml('🗂️','All Leave Requests','Every request — filter by employee, department, status','App.leaveOpenAdmin()');
    html += adminHubCardHtml('🏷️','Leave Types','Add or disable leave types','App.leaveOpenTypesAdmin()');
    html += adminHubCardHtml('📊','Leave Reports','Department / Monthly / Annual / Employee summaries','App.leaveOpenReports()');
  }
  html += '</div>';
  if(!isLeaveRequester() && !isLeaveApprover() && !isAdmin()){
    html += '<div class="empty-state" style="padding:40px 16px;"><div class="big">🌴</div>Leave Management is not available for your role.</div>';
  }
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Request Leave ---- */
function renderLeaveRequestForm(){
  if(!isLeaveRequester()){
    document.getElementById('mainArea').innerHTML = '<div class="empty-state" style="padding:40px 16px;"><div class="big">🔒</div>Your role cannot submit a Leave Request.</div>';
    return;
  }
  const f = LeaveState.form;
  let html = leaveBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Request Leave</div>';
  if(LeaveState.formError) html += '<div class="banner-error">'+escapeHtml(LeaveState.formError)+'</div>';
  html += '<div class="field-label" style="margin-top:0;">Leave Type</div>';
  html += '<div class="chip-row">'+LEAVE_TYPES.map(t=>'<button class="chip'+(f.leaveType===t?' selected':'')+'" onclick="App.leaveSetForm(\'leaveType\',\''+t+'\')">'+escapeHtml(t)+'</button>').join('')+'</div>';
  html += '<div class="field-label">From Date</div>';
  html += '<input type="date" class="text-input" value="'+(f.fromDate||'')+'" onchange="App.leaveSetForm(\'fromDate\',this.value)">';
  html += '<div class="field-label">To Date</div>';
  html += '<input type="date" class="text-input" value="'+(f.toDate||'')+'" onchange="App.leaveSetForm(\'toDate\',this.value)">';
  const days = leaveDaysPreview(f.fromDate, f.toDate);
  if(f.fromDate && f.toDate){
    html += days===null
      ? '<div class="banner-error" style="margin-top:8px;">To Date cannot be before From Date.</div>'
      : '<div class="chosen-room" style="margin-top:8px;">'+days+' Day'+(days===1?'':'s')+'</div>';
  }
  html += '<div class="field-label">Reason</div>';
  html += '<textarea id="leaveReasonInput" placeholder="e.g. Family event back home" oninput="App.leaveSetForm(\'reason\',this.value)">'+escapeHtml(f.reason||'')+'</textarea>';
  html += '<div class="field-label">Notes (optional)</div>';
  html += '<textarea id="leaveNotesInput" placeholder="Anything else your approver should know" oninput="App.leaveSetForm(\'notes\',this.value)">'+escapeHtml(f.notes||'')+'</textarea>';
  const ready = f.leaveType && f.fromDate && f.toDate && days!==null && f.reason && f.reason.trim();
  html += '<button class="btn btn-primary" id="leaveSubmitBtn" '+(ready && !LeaveState.formSubmitting?'':'disabled')+' onclick="App.leaveSubmitRequest()">'+(LeaveState.formSubmitting?'SUBMITTING…':'SUBMIT REQUEST')+'</button>';
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- My Requests ---- */
function renderLeaveMine(){
  let html = leaveBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">My Requests</div>';
  if(LeaveState.mineError) html += '<div class="banner-error">'+escapeHtml(LeaveState.mineError)+'</div>';
  if(LeaveState.mineLoading) html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  else if(!LeaveState.mine || !LeaveState.mine.length) html += '<div class="empty-state" style="padding:40px 16px;"><div class="big">🌴</div>No leave requests yet.</div>';
  else html += LeaveState.mine.map(r=>leaveCardHtml(r, {from:'mine'})).join('');
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Approvals queue ---- */
function renderLeaveApprovals(){
  let html = leaveBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Approvals</div>';
  if(LeaveState.approvalsError) html += '<div class="banner-error">'+escapeHtml(LeaveState.approvalsError)+'</div>';
  if(LeaveState.approvalsLoading) html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  else if(!LeaveState.approvals || !LeaveState.approvals.length) html += '<div class="empty-state" style="padding:40px 16px;"><div class="big">✅</div>Nothing waiting for your approval.</div>';
  else html += LeaveState.approvals.map(r=>leaveCardHtml(r, {from:'approvals', showEmployee:true})).join('');
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Detail (shared by My Requests / Approvals / Admin list) ---- */
function renderLeaveDetail(){
  let html = leaveBackBtn();
  if(LeaveState.detailLoading || !LeaveState.detail){
    html += '<div class="empty-state" style="padding:24px 16px;">'+(LeaveState.detailError?escapeHtml(LeaveState.detailError):'Loading…')+'</div>';
    document.getElementById('mainArea').innerHTML = html; return;
  }
  const r = LeaveState.detail;
  html += '<div class="section-title" style="margin-top:4px;">'+escapeHtml(r.leaveType)+'</div>';
  if(isAdmin() || isLeaveApprover()) html += '<div style="font-size:13px;color:var(--text-dim);margin-bottom:6px;">'+displayName(r.userId)+' &middot; '+escapeHtml(r.department)+'</div>';
  html += '<div class="leave-detail-dates">'+r.fromDate+' &rarr; '+r.toDate+' <span class="leave-card-days">('+r.days+' Day'+(r.days===1?'':'s')+')</span></div>';
  html += '<div style="margin:8px 0;"><span class="leave-pill '+leaveOverallPillClass(r.status)+'">'+leaveOverallLabel(r.status)+'</span></div>';
  html += '<div class="field-label" style="margin-top:14px;">Reason</div><div class="leave-detail-text">'+escapeHtml(r.reason)+'</div>';
  if(r.notes) html += '<div class="field-label">Notes</div><div class="leave-detail-text">'+escapeHtml(r.notes)+'</div>';
  html += '<div class="field-label" style="margin-top:14px;">Approval Progress</div>';
  html += '<div class="leave-stage-box">';
  html += leaveStageRowHtml('Accounts', r.accounts);
  html += leaveStageRowHtml('Manager', r.manager);
  html += leaveStageRowHtml('Owner', r.owner);
  html += '</div>';
  if(r.status==='REJECTED'){
    html += '<div class="banner-error" style="margin-top:10px;"><b>Rejected</b><br>By: '+displayName(r.rejectedBy)+'<br>Reason: '+escapeHtml(r.rejectedReason)+'<br>'+new Date(r.rejectedAt).toLocaleString()+'</div>';
  }
  if(r.status==='CANCELLED'){
    html += '<div class="empty-state" style="padding:10px 0;">Cancelled by '+displayName(r.cancelledBy)+' on '+new Date(r.cancelledAt).toLocaleString()+'</div>';
  }

  // ---- Actions ----
  const myTurn = leaveCurrentStage(r);
  const iAmApproverForThisStage = myTurn && myApprovalStage()===myTurn && r.userId!==State.me.id;
  if(iAmApproverForThisStage){
    html += '<div class="leave-action-row">';
    html += '<button class="btn btn-primary" onclick="App.leaveApprove('+r.id+')">APPROVE</button>';
    html += '<button class="btn btn-outline" style="border-color:var(--overdue);color:var(--overdue);" onclick="App.leaveOpenRejectDialog('+r.id+')">REJECT</button>';
    html += '</div>';
  }
  const iAmOwnerAndCancellable = r.userId===State.me.id && (r.status==='PENDING' || r.status==='IN_REVIEW');
  if(iAmOwnerAndCancellable){
    html += '<button class="btn btn-outline" onclick="App.leaveCancelConfirm('+r.id+')">CANCEL REQUEST</button>';
  }

  if(LeaveState.rejectOpen && LeaveState.rejectId===r.id){
    html += '<div class="field-label" style="margin-top:16px;">Rejection Reason</div>';
    if(LeaveState.rejectError) html += '<div class="banner-error">'+escapeHtml(LeaveState.rejectError)+'</div>';
    html += '<textarea id="leaveRejectReasonInput" placeholder="Explain why this request is being rejected" oninput="App.leaveSetRejectReason(this.value)">'+escapeHtml(LeaveState.rejectReason||'')+'</textarea>';
    html += '<button class="btn btn-primary" id="leaveRejectSubmitBtn" style="background:var(--overdue);" '+(LeaveState.rejectReason&&LeaveState.rejectReason.trim()&&!LeaveState.rejectSubmitting?'':'disabled')+' onclick="App.leaveSubmitReject()">'+(LeaveState.rejectSubmitting?'SUBMITTING…':'CONFIRM REJECT')+'</button>';
    html += '<button class="btn btn-outline" onclick="App.leaveCloseRejectDialog()">Cancel</button>';
  }

  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Admin: All Leave Requests ---- */
function renderLeaveAdminList(){
  let html = leaveBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">All Leave Requests</div>';
  const fl = LeaveState.admin.filters;
  html += '<div class="field-label" style="margin-top:0;">Status</div>';
  html += '<div class="chip-row">'+['','PENDING','IN_REVIEW','APPROVED','REJECTED','CANCELLED'].map(s=>'<button class="chip'+(fl.status===s?' selected':'')+'" onclick="App.leaveSetAdminFilter(\'status\',\''+s+'\')">'+(s?leaveOverallLabel(s):'All')+'</button>').join('')+'</div>';
  html += '<div class="field-label">Department</div>';
  html += '<div class="chip-row">'+[''].concat(DEPARTMENTS).map(d=>'<button class="chip'+(fl.department===d?' selected':'')+'" onclick="App.leaveSetAdminFilter(\'department\',\''+d+'\')">'+(d||'All')+'</button>').join('')+'</div>';
  if(LeaveState.admin.error) html += '<div class="banner-error">'+escapeHtml(LeaveState.admin.error)+'</div>';

  if(LeaveState.admin.onLeaveToday && LeaveState.admin.onLeaveToday.length){
    html += '<div class="field-label" style="margin-top:16px;">On Leave Today</div>';
    html += LeaveState.admin.onLeaveToday.map(r=>leaveCardHtml(r,{from:'adminList',showEmployee:true})).join('');
  }
  if(LeaveState.admin.upcoming && LeaveState.admin.upcoming.length){
    html += '<div class="field-label" style="margin-top:16px;">Upcoming Leave</div>';
    html += LeaveState.admin.upcoming.slice(0,5).map(r=>leaveCardHtml(r,{from:'adminList',showEmployee:true})).join('');
  }
  html += '<div class="field-label" style="margin-top:16px;">All Requests</div>';
  if(LeaveState.admin.loading) html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  else if(!LeaveState.admin.requests || !LeaveState.admin.requests.length) html += '<div class="empty-state" style="padding:24px 16px;">No requests match these filters.</div>';
  else html += LeaveState.admin.requests.map(r=>leaveCardHtml(r,{from:'adminList',showEmployee:true})).join('');
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Admin: Leave Types ---- */
function renderLeaveTypesAdmin(){
  let html = leaveBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Leave Types</div>';
  if(LeaveState.types.error) html += '<div class="banner-error">'+escapeHtml(LeaveState.types.error)+'</div>';
  if(LeaveState.types.loading || !LeaveState.types.list) html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  else {
    html += LeaveState.types.list.map(t=>(
      '<div class="um-card"><div class="um-name">'+escapeHtml(t.name)+(t.enabled?'':' <span class="role-tag">DISABLED</span>')+'</div>'
      +'<div class="um-actions">'+(t.enabled
        ? '<button class="um-actionbtn danger" onclick="App.leaveToggleType('+t.id+',false)">Disable</button>'
        : '<button class="um-actionbtn safe" onclick="App.leaveToggleType('+t.id+',true)">Enable</button>')+'</div></div>'
    )).join('');
  }
  html += '<div class="field-label" style="margin-top:16px;">Add Leave Type</div>';
  html += '<input class="text-input" id="leaveTypeNameInput" value="'+escapeHtml(LeaveState.types.newName||'')+'" placeholder="e.g. Hajj Leave" oninput="App.leaveSetNewTypeName(this.value)">';
  html += '<button class="btn btn-primary" id="leaveAddTypeBtn" '+(LeaveState.types.newName&&LeaveState.types.newName.trim()?'':'disabled')+' onclick="App.leaveAddType()">ADD LEAVE TYPE</button>';
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Admin: Reports ---- */
function renderLeaveReports(){
  let html = leaveBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Leave Reports</div>';
  const rp = LeaveState.reports;
  html += '<div class="chip-row">'+[['department','Department'],['monthly','Monthly'],['annual','Annual'],['employee','Employee']].map(([k,label])=>'<button class="chip'+(rp.kind===k?' selected':'')+'" onclick="App.leaveSetReportKind(\''+k+'\')">'+label+'</button>').join('')+'</div>';
  if(rp.kind==='department'){
    html += '<div class="field-label">From Date</div><input type="date" class="text-input" value="'+(rp.fromDate||'')+'" onchange="App.leaveSetReportField(\'fromDate\',this.value)">';
    html += '<div class="field-label">To Date</div><input type="date" class="text-input" value="'+(rp.toDate||'')+'" onchange="App.leaveSetReportField(\'toDate\',this.value)">';
  } else if(rp.kind==='monthly'){
    html += '<div class="field-label">Month</div><input type="month" class="text-input" value="'+(rp.month||'')+'" onchange="App.leaveSetReportField(\'month\',this.value)">';
  } else if(rp.kind==='annual'){
    html += '<div class="field-label">Year</div><input type="number" class="text-input" placeholder="e.g. 2026" value="'+(rp.year||'')+'" onchange="App.leaveSetReportField(\'year\',this.value)">';
  } else if(rp.kind==='employee'){
    html += '<div class="field-label">Employee</div><div class="chip-row">'+State.staff.map(e=>'<button class="chip'+(rp.employeeId===e.id?' selected':'')+'" onclick="App.leaveSetReportField(\'employeeId\',\''+e.id+'\')">'+escapeHtml(e.name)+'</button>').join('')+'</div>';
  }
  if(rp.error) html += '<div class="banner-error">'+escapeHtml(rp.error)+'</div>';
  if(rp.loading) html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  else if(rp.data){
    if(rp.kind==='department' || rp.kind==='monthly' || rp.kind==='annual'){
      const rows = rp.data.department || rp.data.monthly || rp.data.annual || [];
      if(!rows.length) html += '<div class="empty-state" style="padding:24px 16px;">No leave data for this period.</div>';
      else html += '<div class="leave-report-table">' + rows.map(row=>(
        '<div class="leave-report-row"><span>'+escapeHtml(row.department)+(row.leave_type?' &middot; '+escapeHtml(row.leave_type):'')+'</span><span>'+row.requests+' requests, '+(row.approvedDays||0)+' approved days</span></div>'
      )).join('') + '</div>';
    } else if(rp.kind==='employee'){
      const rows = rp.data.employee || [];
      if(!rows.length) html += '<div class="empty-state" style="padding:24px 16px;">No leave history for this employee.</div>';
      else html += rows.map(r=>leaveCardHtml(r,{from:'reports'})).join('');
    }
  }
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- App controller methods for Leave (merged into the existing App
   object rather than edited in-place, to keep this whole feature as one
   self-contained, low-risk diff against the existing 2000+-line App
   object literal above). Called exactly like any other App.xxx() method
   from onclick="" attributes in the HTML built above. ---- */
// Captured before Object.assign below overrides App.switchTab — the
// override just adds "also refresh the Leave badge count when the Leave
// tab is opened" on top of the existing behavior, without touching the
// original ~2000-line App object literal above.
const _origSwitchTab = App.switchTab;
Object.assign(App, {
  switchTab(tab){ _origSwitchTab(tab); if(tab==='leave') App.leaveLoadNotifications(); },
  leaveGoHub(){ LeaveState.view='hub'; App.switchTab('leave'); },
  leaveGoBack(){
    if(LeaveState.view==='detail'){
      if(LeaveState.returnTo==='mine') return App.leaveOpenMine();
      if(LeaveState.returnTo==='approvals') return App.leaveOpenApprovals();
      if(LeaveState.returnTo==='adminList') return App.leaveOpenAdmin();
      if(LeaveState.returnTo==='reports') return App.leaveOpenReports();
    }
    return App.leaveGoHub();
  },
  leaveOpenRequestForm(){
    LeaveState.form = { leaveType:'', fromDate:'', toDate:'', reason:'', notes:'' };
    LeaveState.formError = null;
    LeaveState.view='request'; renderLeaveScreen();
  },
  // 'reason'/'notes' are free-text fields typed character-by-character —
  // a full renderLeaveScreen() on every keystroke would rebuild the
  // textarea's DOM node and steal focus / close the mobile keyboard after
  // every character, exactly the bug already root-caused and fixed for
  // Task Type Management's Name field (see refreshData()'s
  // typingInLeaveForm guard above for the matching background-poll half
  // of that same fix). So here: update state, then patch just the submit
  // button's disabled attribute directly — never rebuild the DOM while
  // this field is focused. 'leaveType' (chip) and the date fields
  // (onchange, not oninput) don't have this problem, so they still take
  // the normal full-render path.
  leaveSetForm(key,val){
    LeaveState.form[key]=val; LeaveState.formError=null;
    if(key==='reason' || key==='notes'){
      const f = LeaveState.form;
      const days = leaveDaysPreview(f.fromDate, f.toDate);
      const ready = f.leaveType && f.fromDate && f.toDate && days!==null && f.reason && f.reason.trim();
      const btn = document.getElementById('leaveSubmitBtn');
      if(btn) btn.disabled = !ready;
      return;
    }
    renderLeaveScreen();
  },
  async leaveSubmitRequest(){
    const f = LeaveState.form;
    LeaveState.formSubmitting = true; renderLeaveScreen();
    try{
      await api('POST','/api/leave/requests', { leaveType:f.leaveType, fromDate:f.fromDate, toDate:f.toDate, reason:f.reason, notes:f.notes });
      LeaveState.formSubmitting = false;
      showToast('Leave request submitted');
      await App.leaveOpenMine();
    }catch(e){
      LeaveState.formSubmitting = false;
      LeaveState.formError = e.message;
      renderLeaveScreen();
    }
  },
  async leaveOpenMine(){
    LeaveState.view='mine'; LeaveState.mineLoading=true; LeaveState.mineError=null; renderLeaveScreen();
    try{
      const res = await api('GET','/api/leave/requests/mine');
      LeaveState.mine = res.leaveRequests;
    }catch(e){ LeaveState.mineError = e.message; }
    LeaveState.mineLoading = false; renderLeaveScreen();
  },
  async leaveOpenApprovals(){
    LeaveState.view='approvals'; LeaveState.approvalsLoading=true; LeaveState.approvalsError=null; renderLeaveScreen();
    try{
      const res = await api('GET','/api/leave/approvals');
      LeaveState.approvals = res.leaveRequests;
      LeaveState.approvalsBadge = res.leaveRequests.length || null;
    }catch(e){ LeaveState.approvalsError = e.message; }
    LeaveState.approvalsLoading = false; renderLeaveScreen();
  },
  async leaveOpenDetail(id, from){
    LeaveState.view='detail'; LeaveState.returnTo = from || 'hub'; LeaveState.detail=null; LeaveState.detailLoading=true; LeaveState.detailError=null;
    LeaveState.rejectOpen=false; LeaveState.rejectReason='';
    renderLeaveScreen();
    try{
      const res = await api('GET','/api/leave/requests/'+id);
      LeaveState.detail = res.leaveRequest;
      LeaveState.detailId = id;
    }catch(e){ LeaveState.detailError = e.message; }
    LeaveState.detailLoading = false; renderLeaveScreen();
  },
  async leaveApprove(id){
    try{
      await api('POST','/api/leave/requests/'+id+'/approve', {});
      showToast('Approved');
      if(LeaveState.returnTo==='approvals') await App.leaveOpenApprovals();
      else await App.leaveOpenDetail(id, LeaveState.returnTo);
    }catch(e){ showToast(e.message); }
  },
  leaveOpenRejectDialog(id){ LeaveState.rejectOpen=true; LeaveState.rejectId=id; LeaveState.rejectReason=''; LeaveState.rejectError=null; renderLeaveScreen(); },
  leaveCloseRejectDialog(){ LeaveState.rejectOpen=false; renderLeaveScreen(); },
  // Same DOM-patch-not-full-render fix as leaveSetForm's reason/notes branch.
  leaveSetRejectReason(val){
    LeaveState.rejectReason=val;
    const btn = document.getElementById('leaveRejectSubmitBtn');
    if(btn) btn.disabled = !(val && val.trim());
  },
  async leaveSubmitReject(){
    LeaveState.rejectSubmitting = true; renderLeaveScreen();
    try{
      await api('POST','/api/leave/requests/'+LeaveState.rejectId+'/reject', { reason: LeaveState.rejectReason });
      LeaveState.rejectSubmitting = false; LeaveState.rejectOpen = false;
      showToast('Rejected');
      if(LeaveState.returnTo==='approvals') await App.leaveOpenApprovals();
      else await App.leaveOpenDetail(LeaveState.rejectId, LeaveState.returnTo);
    }catch(e){
      LeaveState.rejectSubmitting = false;
      LeaveState.rejectError = e.message;
      renderLeaveScreen();
    }
  },
  leaveCancelConfirm(id){
    if(!confirm('Cancel this leave request?')) return;
    App.leaveCancel(id);
  },
  async leaveCancel(id){
    try{
      await api('POST','/api/leave/requests/'+id+'/cancel', {});
      showToast('Leave request cancelled');
      await App.leaveOpenDetail(id, LeaveState.returnTo);
    }catch(e){ showToast(e.message); }
  },
  async leaveOpenAdmin(){
    LeaveState.view='adminList'; renderLeaveScreen();
    await App.leaveLoadAdmin();
  },
  async leaveLoadAdmin(){
    LeaveState.admin.loading=true; LeaveState.admin.error=null; renderLeaveScreen();
    try{
      const fl = LeaveState.admin.filters;
      const qs = Object.keys(fl).filter(k=>fl[k]).map(k=>k+'='+encodeURIComponent(fl[k])).join('&');
      const res = await api('GET','/api/leave/admin'+(qs?'?'+qs:''));
      LeaveState.admin.requests = res.leaveRequests;
      LeaveState.admin.onLeaveToday = res.onLeaveToday;
      LeaveState.admin.upcoming = res.upcoming;
    }catch(e){ LeaveState.admin.error = e.message; }
    LeaveState.admin.loading = false; renderLeaveScreen();
  },
  leaveSetAdminFilter(key,val){ LeaveState.admin.filters[key]=val; App.leaveLoadAdmin(); },
  async leaveOpenTypesAdmin(){
    LeaveState.view='adminTypes'; renderLeaveScreen();
    await App.leaveLoadTypes();
  },
  async leaveLoadTypes(){
    LeaveState.types.loading=true; LeaveState.types.error=null; renderLeaveScreen();
    try{ const res = await api('GET','/api/admin/leave-types'); LeaveState.types.list = res.leaveTypes; }
    catch(e){ LeaveState.types.error = e.message; }
    LeaveState.types.loading=false; renderLeaveScreen();
  },
  // Same DOM-patch-not-full-render fix as leaveSetForm's reason/notes branch.
  leaveSetNewTypeName(val){
    LeaveState.types.newName=val;
    const btn = document.getElementById('leaveAddTypeBtn');
    if(btn) btn.disabled = !(val && val.trim());
  },
  async leaveAddType(){
    const name = (LeaveState.types.newName||'').trim();
    if(!name) return;
    try{
      await api('POST','/api/admin/leave-types', { name });
      LeaveState.types.newName='';
      showToast('Leave type added');
      await App.leaveLoadTypes();
      await loadConstants(); // refresh LEAVE_TYPES so the Request form sees it immediately
    }catch(e){ LeaveState.types.error = e.message; renderLeaveScreen(); }
  },
  async leaveToggleType(id, enabled){
    try{ await api('POST','/api/admin/leave-types/'+id+'/'+(enabled?'enable':'disable'), {}); await App.leaveLoadTypes(); await loadConstants(); }
    catch(e){ showToast(e.message); }
  },
  async leaveOpenReports(){ LeaveState.view='reports'; renderLeaveScreen(); await App.leaveLoadReports(); },
  leaveSetReportKind(kind){ LeaveState.reports.kind=kind; LeaveState.reports.data=null; App.leaveLoadReports(); },
  leaveSetReportField(key,val){ LeaveState.reports[key]=val; LeaveState.reports.data=null; App.leaveLoadReports(); },
  async leaveLoadReports(){
    const rp = LeaveState.reports;
    if(rp.kind==='monthly' && !rp.month) return renderLeaveScreen();
    if(rp.kind==='annual' && !rp.year) return renderLeaveScreen();
    if(rp.kind==='employee' && !rp.employeeId) return renderLeaveScreen();
    rp.loading=true; rp.error=null; renderLeaveScreen();
    try{
      const params = { kind: rp.kind };
      if(rp.kind==='department'){ if(rp.fromDate) params.fromDate=rp.fromDate; if(rp.toDate) params.toDate=rp.toDate; }
      if(rp.kind==='monthly') params.month = rp.month;
      if(rp.kind==='annual') params.year = rp.year;
      if(rp.kind==='employee') params.userId = rp.employeeId;
      const qs = Object.keys(params).map(k=>k+'='+encodeURIComponent(params[k])).join('&');
      rp.data = await api('GET','/api/leave/reports?'+qs);
    }catch(e){ rp.error = e.message; }
    rp.loading=false; renderLeaveScreen();
  },
  async leaveLoadNotifications(){
    try{ const res = await api('GET','/api/leave/notifications'); LeaveState.unread = res.unread; renderMain(); }
    catch(e){ /* non-fatal — badge just stays whatever it was */ }
  },
});

/* =========================================================
   OPS HUB — Feature Expansion Plan, Phase 1 (2026-09-20)
   Attendance, Announcements, Shift Handover, Staff Availability, Guest
   Complaint Log (report view), Document Expiry Reminder, Audit Log, and
   Room QR Codes — one new bottom-nav tab, following the exact same
   self-contained-block pattern the Leave feature used above: its own
   State object, a view dispatcher, and an Object.assign(App,{...}) patch
   rather than editing the ~2000-line App object literal in place. Every
   permission check below is a UI convenience only — server.js enforces
   every one of these independently (see attachments.js/audit.js/
   announcements.js/handover.js/attendance.js/documents.js/complaints.js/
   qr.js and their server.js routes), so a direct API call from a role
   that fails these checks still gets 401/403 from the server.
========================================================= */
const OpsState = {
  view: 'hub', // 'hub'|'attendance'|'announcements'|'announceCompose'|'handover'|'handoverForm'|'availability'|'complaints'|'documents'|'documentForm'|'auditLog'|'roomQr'
  //   Phase 2 (2026-09-20): |'notifications'|'roomStatus'|'checklistTemplates'
  //   |'lostFound'|'incidents'|'incidentForm'|'transport'|'transportForm'
  //   |'guestRequestCategories'|'recurringTasks'|'recurringTaskForm'|'escalationRules'|'escalationRuleForm'
  unread: 0,
  attendance: { status:null, history:null, loading:false, error:null, actionError:null, allMode:false, all:null, allLoading:false },
  announcements: { list:null, unread:0, loading:false, error:null },
  announceCompose: { title:'', body:'', pinned:false, error:null, submitting:false },
  handover: { list:null, unacknowledgedCount:0, loading:false, error:null },
  handoverForm: { notes:'', openItemsText:'', error:null, submitting:false },
  availability: { onLeaveToday:null, upcoming:null, loading:false, error:null },
  complaints: { complaints:null, byCategory:null, loading:false, error:null },
  documents: { list:null, dueSoon:null, loading:false, error:null },
  documentForm: { id:null, subjectType:'staff', subjectId:'', docName:'', expiryDate:'', reminderDaysBefore:30, notes:'', error:null, submitting:false },
  auditLog: { entries:null, loading:false, error:null },
  roomQr: { rooms:null, loading:false, error:null },

  /* ---- Feature Expansion Plan, Phase 2 (2026-09-20) ---- */
  notifications: { list:null, loading:false, error:null },
  roomStatus: { rooms:null, loading:false, error:null, filter:'ALL' },
  checklistTemplates: { templates:null, loading:false, error:null, newName:'', newItemDraft:{} },
  lostFound: { items:null, unclaimedAging:null, loading:false, error:null, form:{ description:'', foundLocation:'' } },
  incidents: { incidents:null, breakdown:null, loading:false, error:null },
  incidentForm: { type:'', severity:'Low', description:'', location:'', error:null, submitting:false },
  transport: { bookings:null, loading:false, error:null },
  transportForm: { guestName:'', flightNo:'', type:'PICKUP', scheduledAt:'', vehicleNotes:'', error:null, submitting:false },
  guestRequestCategories: { categories:null, byCategory:null, loading:false, error:null, newName:'' },
  recurringTasks: { rules:null, loading:false, error:null },
  recurringTaskForm: { taskType:'', room:'', priority:'Normal', frequency:'DAILY', dayOfWeek:0, timeOfDay:'09:00', descriptionTemplate:'', error:null, submitting:false },
  escalationRules: { rules:null, log:null, loading:false, error:null },
  escalationRuleForm: { taskType:'', minutesOverdue:30, escalateToRole:'Manager', error:null, submitting:false },
};

// Emergency Alert (Phase 2 #17) — deliberately kept OUTSIDE OpsState/Ops
// hub, since it must be reachable from every screen (topbar button) and its
// banner must show to every role, not just inside the Ops tab.
const EmergencyState = { activeAlerts: [], seenAlertIds: new Set(), seeded:false, dismissedIds: new Set(), showRaiseForm:false, raiseType:'', raiseLocation:'', raiseError:null, raising:false };

// ---- Client-side role gates (mirrors of the server.js checks in each
// new route — see e.g. canPublishAnnouncements()/canViewDocuments() etc.
// in server.js for the authoritative version). ----
function opsCanPublishAnnouncements(){ return can('announcements.publish') || can('announcements.org_wide'); }
function opsCanViewAllAttendance(){ return can('attendance.view_all'); }
function opsCanViewDocuments(){ return can('documents.view') || can('documents.manage'); }
function opsCanManageDocuments(){ return can('documents.manage'); }
function opsCanViewComplaints(){ return can('complaints.view'); }
function opsCanViewAuditLog(){ return can('audit_log.view'); }

/* ---- Phase 2 role gates (mirrors of server.js's own checks) ---- */
function opsCanViewRoomStatus(){ return can('room_status.view') || can('room_status.edit'); }
function opsCanEditRoomStatus(){ return can('room_status.edit'); }
function opsCanLogLostFound(){ return can('lost_found.log'); }
function opsCanClaimLostFound(){ return can('lost_found.claim'); }
function opsCanViewTransport(){ return can('transport.view') || can('transport.edit'); }
function opsCanEditTransport(){ return can('transport.edit'); }
function opsCanResolveEmergency(){ return can('emergency.resolve'); }

function opsBackBtn(){ return '<div class="admin-back-row" onclick="App.opsGoHub()">‹ Ops</div>'; }

function renderOpsScreen(){
  if(OpsState.view==='attendance') return renderOpsAttendance();
  if(OpsState.view==='announcements') return renderOpsAnnouncements();
  if(OpsState.view==='announceCompose') return renderOpsAnnounceCompose();
  if(OpsState.view==='handover') return renderOpsHandover();
  if(OpsState.view==='handoverForm') return renderOpsHandoverForm();
  if(OpsState.view==='availability') return renderOpsAvailability();
  if(OpsState.view==='complaints') return renderOpsComplaints();
  if(OpsState.view==='documents') return renderOpsDocuments();
  if(OpsState.view==='documentForm') return renderOpsDocumentForm();
  if(OpsState.view==='auditLog') return renderOpsAuditLog();
  if(OpsState.view==='roomQr') return renderOpsRoomQr();
  if(OpsState.view==='notifications') return renderOpsNotifications();
  if(OpsState.view==='roomStatus') return renderOpsRoomStatus();
  if(OpsState.view==='checklistTemplates') return renderOpsChecklistTemplates();
  if(OpsState.view==='lostFound') return renderOpsLostFound();
  if(OpsState.view==='incidents') return renderOpsIncidents();
  if(OpsState.view==='incidentForm') return renderOpsIncidentForm();
  if(OpsState.view==='transport') return renderOpsTransport();
  if(OpsState.view==='transportForm') return renderOpsTransportForm();
  if(OpsState.view==='guestRequestCategories') return renderOpsGuestRequestCategories();
  if(OpsState.view==='recurringTasks') return renderOpsRecurringTasks();
  if(OpsState.view==='recurringTaskForm') return renderOpsRecurringTaskForm();
  if(OpsState.view==='escalationRules') return renderOpsEscalationRules();
  if(OpsState.view==='escalationRuleForm') return renderOpsEscalationRuleForm();
  // WhatsApp Guest Services (2026-10) — screens live in whatsapp-ui.js
  if(String(OpsState.view).startsWith('wa') && typeof renderWaScreen === 'function') return renderWaScreen();
  // Guest QR Codes (2026-10) — screen lives in guestqr-admin.js
  if(OpsState.view === 'gqr' && typeof renderGqrScreen === 'function') return renderGqrScreen();
  // Guest Feedback (2026-10) — Owner/Admin + Manager only; screen in guestfb-admin.js
  if(OpsState.view === 'gfb' && typeof renderGfbScreen === 'function') return renderGfbScreen();
  // Coffee Shop Menu (2026-10) — Guest QR digital menu; screen in guestmenu-admin.js
  if(OpsState.view === 'gm' && typeof renderGmScreen === 'function') return renderGmScreen();
  return renderOpsHub();
}

function renderOpsHub(){
  let html = '<div class="section-title" style="margin-top:4px;">Ops</div>';
  html += '<div class="admin-hub-list">';
  // Management Dashboard (2026-12): opens in its own window; phone or desktop layout by screen size.
  if(can('mgmt.view')) html += adminHubCardHtml('📈','Management Dashboard','Revenue, payments, competitor rates · opens in a new window','App.openMgmt()');
    if(can('music.manage')) html += adminHubCardHtml('🎵','Lobby Music','Local player, remote controls and prayer pauses','App.openLobbyMusic()');
    if(can('booking.view')) html += adminHubCardHtml('🛏️','Online Booking','Website bookings, prices, availability, offers & coupons · opens in a new window','App.openBooking()');
  if(can('plans.view')) html += adminHubCardHtml('📅','Plans calendar','Shared plans for Owner / Admin · opens in a new window','App.openPlans()');
  // NAS Kitchen Hub (2026-12): card only for accounts with a Kitchen role (checked once per sign-in via /api/kc/access).
  if(window.__kcTok !== AUTH_TOKEN){ window.__kcTok = AUTH_TOKEN; window.__kcRole = null; fetch('/api/kc/access', { headers: AUTH_TOKEN ? { 'Authorization': 'Bearer ' + AUTH_TOKEN } : {} }).then(r => r.ok ? r.json() : null).then(d => { if(d && d.role){ window.__kcRole = d.role; if(State.activeTab === 'ops') renderMain() } }).catch(() => {}) }
  if(window.__kcRole) html += adminHubCardHtml('\u{1F373}','Kitchen Hub','Kitchen, coffee shop, purchasing, invoices, stock \u00b7 opens in a new window','App.openKitchen()')
  html += adminHubCardHtml('🕒','Attendance','Check in / check out','App.opsOpenAttendance()');
  html += adminHubCardHtml('📣','Announcements','Notice board for the whole property','App.opsOpenAnnouncements()', OpsState.announcements.unread||null);
  html += adminHubCardHtml('🔄','Shift Handover','Notes for the next shift in your department','App.opsOpenHandover()', OpsState.handover.unacknowledgedCount||null);
  html += adminHubCardHtml('🌴','Staff Availability','Who\'s on leave today and coming up','App.opsOpenAvailability()');
  if(opsCanViewComplaints()){
    html += adminHubCardHtml('📝','Guest Complaint Log','Every Guest Complaint task, by category','App.opsOpenComplaints()');
  }
  if(opsCanViewDocuments()){
    html += adminHubCardHtml('📄','Document Expiry Reminder','Track IDs, contracts, licenses, warranties','App.opsOpenDocuments()');
  }
  if(opsCanViewAuditLog()){
    html += adminHubCardHtml('🛡️','Audit Log','Who did what, across the new Ops features','App.opsOpenAuditLog()');
  }
  if(isAdmin()){
    html += adminHubCardHtml('🏷️','Room QR Codes','Scan links for every room','App.opsOpenRoomQr()');
    if(typeof renderGqrScreen === 'function') html += adminHubCardHtml('🔳','Guest QR Codes','Guest Services stickers · print, disable, statistics','App.gqrOpen()');
  }
  if(typeof gmCanOpen === 'function' && gmCanOpen()){
    html += adminHubCardHtml('☕','Coffee Shop Menu','Guest QR menu · prices, photos, sold out','App.gmOpen()');
  }
  if(typeof gmCanOpen === 'function' && gmCanOpen('laundry')){
    html += adminHubCardHtml('👕','Laundry Price List','Guest QR laundry · items, prices, available',"App.gmOpen('laundry')");
  }
  if(typeof gfbCanView === 'function' && gfbCanView()){
    html += adminHubCardHtml('⭐','Guest Feedback','Guest star ratings &amp; reviews · private to management','App.gfbOpen()');
  }
  html += '<div class="section-title" style="margin-top:20px;">Phase 2</div>';
  html += adminHubCardHtml('🔔','Notifications','Housekeeping, incidents, escalations &amp; more','App.opsOpenNotifications()', OpsState.unread||null);
  if(opsCanViewRoomStatus()){
    html += adminHubCardHtml('🛏️','Room Status','Live housekeeping grid: Dirty / Clean / Inspected','App.opsOpenRoomStatus()');
  }
  if(can('checklist.templates_view')){
    html += adminHubCardHtml('☑️','Checklist Templates','Configure the checkout inspection checklist','App.opsOpenChecklistTemplates()');
  }
  if(opsCanLogLostFound()){
    html += adminHubCardHtml('🧳','Lost &amp; Found','Register found items and process claims','App.opsOpenLostFound()');
  }
  html += adminHubCardHtml('🚧','Incident Report','Log and track operational incidents','App.opsOpenIncidents()');
  if(opsCanViewTransport()){
    html += adminHubCardHtml('🚐','Airport Transport','Pickup / drop bookings timeline','App.opsOpenTransport()');
  }
  if(can('guest_requests.report')){
    html += adminHubCardHtml('🏷️','Guest Request Categories','Tag &amp; report on Reception guest requests','App.opsOpenGuestRequestCategories()');
  }
  if(isAdmin()){
    html += adminHubCardHtml('🔁','Recurring Tasks','Auto-generate tasks on a daily/weekly schedule','App.opsOpenRecurringTasks()');
  }
  if(isAdmin() || can('escalation.log')){
    html += adminHubCardHtml('⏱️','SLA Escalation Rules','Auto-notify a role when a task runs overdue','App.opsOpenEscalationRules()');
  }
  // WhatsApp Guest Services (2026-10) — see whatsapp-ui.js
  if(typeof waHubCardsHtml === 'function') html += waHubCardsHtml();
  html += '</div>';
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Attendance ---- */
function opsFmtDT(ms){ return ms ? new Date(ms).toLocaleString() : '—'; }
function opsFmtDuration(fromMs, toMs){
  const end = toMs || Date.now();
  const mins = Math.max(0, Math.round((end - fromMs) / 60000));
  const h = Math.floor(mins/60), m = mins%60;
  return (h ? h+'h ' : '') + m+'m';
}
function renderOpsAttendance(){
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Attendance</div>';
  const a = OpsState.attendance;
  if(a.actionError) html += '<div class="banner-error">'+escapeHtml(a.actionError)+'</div>';
  if(a.loading || !a.status){
    html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  } else {
    const checkedIn = a.status.checkedIn;
    html += '<div class="um-card"><div class="um-name">'+(checkedIn ? '🟢 Checked in' : '⚪ Not checked in')
      + (checkedIn ? ' since '+opsFmtDT(a.status.since) : '')+'</div>';
    html += '<div class="um-actions">';
    html += checkedIn
      ? '<button class="btn btn-primary" style="margin-top:8px;" onclick="App.opsCheckOut()">CHECK OUT</button>'
      : '<button class="btn btn-primary" style="margin-top:8px;" onclick="App.opsCheckIn()">CHECK IN</button>';
    html += '</div></div>';
  }
  if(opsCanViewAllAttendance()){
    html += '<div class="field-label" style="margin-top:16px;display:flex;justify-content:space-between;align-items:center;">'
      + '<span>All Staff</span><button class="um-actionbtn" onclick="App.opsToggleAttendanceAll()">'+(a.allMode?'Hide':'Show')+'</button></div>';
    if(a.allMode){
      if(a.allLoading) html += '<div class="empty-state" style="padding:16px;">Loading…</div>';
      else if(!a.all || !a.all.length) html += '<div class="empty-state" style="padding:16px;">No attendance records yet.</div>';
      else html += a.all.slice(0,50).map(r=>(
        '<div class="um-card"><div class="um-name">'+displayName(r.userId)+'</div>'
        +'<div class="um-meta">In: '+opsFmtDT(r.checkInAt)+' &middot; Out: '+opsFmtDT(r.checkOutAt)+' &middot; '+opsFmtDuration(r.checkInAt, r.checkOutAt)+'</div></div>'
      )).join('');
    }
  }
  html += '<div class="field-label" style="margin-top:16px;">My History</div>';
  if(!a.history || !a.history.length) html += '<div class="empty-state" style="padding:16px;">No attendance history yet.</div>';
  else html += a.history.map(r=>(
    '<div class="um-card"><div class="um-name">'+opsFmtDT(r.checkInAt)+'</div>'
    +'<div class="um-meta">'+(r.checkOutAt ? 'Out: '+opsFmtDT(r.checkOutAt)+' &middot; '+opsFmtDuration(r.checkInAt,r.checkOutAt) : 'Still checked in')+(r.notes?' &middot; '+escapeHtml(r.notes):'')+'</div></div>'
  )).join('');
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Announcements ---- */
function renderOpsAnnouncements(){
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Announcements'
    + (opsCanPublishAnnouncements() ? '<button class="um-actionbtn" onclick="App.opsOpenAnnounceCompose()">+ New</button>' : '')+'</div>';
  const s = OpsState.announcements;
  if(s.error) html += '<div class="banner-error">'+escapeHtml(s.error)+'</div>';
  if(s.loading) html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  else if(!s.list || !s.list.length) html += '<div class="empty-state" style="padding:40px 16px;"><div class="big">📣</div>No announcements right now.</div>';
  else html += s.list.map(an => (
    '<div class="um-card'+(an.pinned?' flagged':'')+'"><div class="um-name">'+(an.pinned?'📌 ':'')+escapeHtml(an.title)
      + (an.deptScope ? ' <span class="role-tag">'+escapeHtml(an.deptScope).toUpperCase()+'</span>' : ' <span class="role-tag">ALL</span>')+'</div>'
    +'<div class="um-meta" style="white-space:pre-wrap;">'+escapeHtml(an.body)+'</div>'
    +'<div class="um-meta">'+displayName(an.createdBy)+' &middot; '+new Date(an.createdAt).toLocaleString()+'</div>'
    + ((can('announcements.org_wide') || (an.createdBy===State.me.id && can('announcements.publish'))) ? '<div class="um-actions"><button class="um-actionbtn danger" onclick="App.opsDeleteAnnouncement('+an.id+')">Delete</button></div>' : '')
    +'</div>'
  )).join('');
  document.getElementById('mainArea').innerHTML = html;
}
function renderOpsAnnounceCompose(){
  if(!opsCanPublishAnnouncements()){
    document.getElementById('mainArea').innerHTML = opsBackBtn()+'<div class="empty-state" style="padding:40px 16px;"><div class="big">🔒</div>Only Owner/Admin or Manager can publish announcements.</div>';
    return;
  }
  const f = OpsState.announceCompose;
  let html = '<div class="admin-back-row" onclick="App.opsOpenAnnouncements()">‹ Announcements</div>';
  html += '<div class="section-title" style="margin-top:4px;">New Announcement</div>';
  if(f.error) html += '<div class="banner-error">'+escapeHtml(f.error)+'</div>';
  html += '<div class="field-label" style="margin-top:0;">Title</div>';
  html += '<input class="text-input" value="'+escapeHtml(f.title)+'" oninput="App.opsSetAnnounceForm(\'title\',this.value)" placeholder="e.g. Fire drill tomorrow">';
  html += '<div class="field-label">Message</div>';
  html += '<textarea id="opsAnnounceBodyInput" oninput="App.opsSetAnnounceForm(\'body\',this.value)" placeholder="Details staff need to know">'+escapeHtml(f.body)+'</textarea>';
  html += '<label style="display:flex;align-items:center;gap:8px;margin-top:12px;font-size:13px;color:var(--text-dim);"><input type="checkbox" '+(f.pinned?'checked':'')+' onchange="App.opsSetAnnounceForm(\'pinned\',this.checked)"> Pin to top</label>';
  if(!can('announcements.org_wide')) html += '<div class="empty-state" style="text-align:left;padding:10px 0;font-size:12px;">As a '+escapeHtml(State.me.role)+', this will only be shown to '+escapeHtml(State.me.dept)+'.</div>';
  const ready = f.title.trim() && f.body.trim();
  html += '<button class="btn btn-primary" id="opsAnnouncePublishBtn" '+(ready && !f.submitting?'':'disabled')+' onclick="App.opsSubmitAnnouncement()">'+(f.submitting?'PUBLISHING…':'PUBLISH')+'</button>';
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Shift Handover ---- */
function renderOpsHandover(){
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Shift Handover<button class="um-actionbtn" onclick="App.opsOpenHandoverForm()">+ New</button></div>';
  const s = OpsState.handover;
  if(s.error) html += '<div class="banner-error">'+escapeHtml(s.error)+'</div>';
  if(s.loading) html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  else if(!s.list || !s.list.length) html += '<div class="empty-state" style="padding:40px 16px;"><div class="big">🔄</div>No handover notes yet.</div>';
  else html += s.list.map(h => (
    '<div class="um-card'+(!h.acknowledgedAt?' flagged':'')+'"><div class="um-name">'+escapeHtml(h.dept)+' &middot; '+displayName(h.fromUser)+'</div>'
    +'<div class="um-meta" style="white-space:pre-wrap;">'+escapeHtml(h.notes)+'</div>'
    + (h.openItems && h.openItems.length ? '<div class="um-meta">Open items: '+h.openItems.map(escapeHtml).join(', ')+'</div>' : '')
    +'<div class="um-meta">'+new Date(h.createdAt).toLocaleString()+'</div>'
    + (h.acknowledgedAt
        ? '<div class="um-meta">✓ Acknowledged by '+displayName(h.acknowledgedBy)+' &middot; '+new Date(h.acknowledgedAt).toLocaleString()+'</div>'
        : '<div class="um-actions"><button class="um-actionbtn safe" onclick="App.opsAcknowledgeHandover('+h.id+')">Acknowledge</button></div>')
    +'</div>'
  )).join('');
  document.getElementById('mainArea').innerHTML = html;
}
function renderOpsHandoverForm(){
  const f = OpsState.handoverForm;
  let html = '<div class="admin-back-row" onclick="App.opsOpenHandover()">‹ Shift Handover</div>';
  html += '<div class="section-title" style="margin-top:4px;">New Handover Note</div>';
  if(f.error) html += '<div class="banner-error">'+escapeHtml(f.error)+'</div>';
  html += '<div class="field-label" style="margin-top:0;">Notes for the next shift</div>';
  html += '<textarea id="opsHandoverNotesInput" oninput="App.opsSetHandoverForm(\'notes\',this.value)" placeholder="What does the next shift need to know?">'+escapeHtml(f.notes)+'</textarea>';
  html += '<div class="field-label">Open items (one per line, optional)</div>';
  html += '<textarea oninput="App.opsSetHandoverForm(\'openItemsText\',this.value)" placeholder="Room 305 towels still pending">'+escapeHtml(f.openItemsText)+'</textarea>';
  const ready = f.notes.trim();
  html += '<button class="btn btn-primary" id="opsHandoverSubmitBtn" '+(ready && !f.submitting?'':'disabled')+' onclick="App.opsSubmitHandover()">'+(f.submitting?'SAVING…':'SAVE HANDOVER')+'</button>';
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Staff Availability ---- */
function renderOpsAvailability(){
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Staff Availability</div>';
  const s = OpsState.availability;
  if(s.error) html += '<div class="banner-error">'+escapeHtml(s.error)+'</div>';
  if(s.loading || !s.onLeaveToday){
    html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  } else {
    html += '<div class="field-label" style="margin-top:0;">On Leave Today</div>';
    html += !s.onLeaveToday.length ? '<div class="empty-state" style="padding:16px;">Nobody is on leave today.</div>'
      : s.onLeaveToday.map(r=>'<div class="um-card"><div class="um-name">'+displayName(r.userId)+' <span class="role-tag">'+escapeHtml(r.department).toUpperCase()+'</span></div><div class="um-meta">'+escapeHtml(r.leaveType)+' &middot; back '+r.toDate+'</div></div>').join('');
    html += '<div class="field-label">Upcoming Leave</div>';
    html += !s.upcoming.length ? '<div class="empty-state" style="padding:16px;">Nothing upcoming.</div>'
      : s.upcoming.slice(0,10).map(r=>'<div class="um-card"><div class="um-name">'+displayName(r.userId)+' <span class="role-tag">'+escapeHtml(r.department).toUpperCase()+'</span></div><div class="um-meta">'+escapeHtml(r.leaveType)+' &middot; '+r.fromDate+' &rarr; '+r.toDate+'</div></div>').join('');
  }
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Guest Complaint Log (report) ---- */
function renderOpsComplaints(){
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Guest Complaint Log</div>';
  const s = OpsState.complaints;
  if(s.error) html += '<div class="banner-error">'+escapeHtml(s.error)+'</div>';
  if(s.loading || !s.complaints){
    html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  } else {
    if(s.byCategory && s.byCategory.length){
      html += '<div class="chip-row">'+s.byCategory.map(c=>'<span class="chip">'+escapeHtml(c.category)+' &middot; '+c.count+'</span>').join('')+'</div>';
    }
    html += '<div class="field-label">All Complaints <span class="count-pill">'+s.complaints.length+'</span></div>';
    if(!s.complaints.length) html += '<div class="empty-state" style="padding:16px;">No Guest Complaint tasks yet.</div>';
    else html += s.complaints.map(c=>(
      '<div class="um-card"><div class="um-name">Room '+c.room+(c.guestRoomNo?' (guest room '+c.guestRoomNo+')':'')+' <span class="role-tag">'+escapeHtml(c.category).toUpperCase()+'</span></div>'
      +'<div class="um-meta">'+escapeHtml(c.description||'')+'</div>'
      +'<div class="um-meta">'+c.status+' &middot; '+new Date(c.createdAt).toLocaleString()+'</div></div>'
    )).join('');
  }
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Document Expiry Reminder ---- */
function opsDaysUntil(dateStr){
  const today = new Date(new Date().toISOString().slice(0,10)+'T00:00:00Z');
  const d = new Date(dateStr+'T00:00:00Z');
  return Math.round((d-today)/86400000);
}
function opsDocCardHtml(d){
  const days = opsDaysUntil(d.expiryDate);
  const urgent = days <= 0;
  return '<div class="um-card'+(urgent?' flagged':'')+'"><div class="um-name">'+escapeHtml(d.docName)+' <span class="role-tag">'+escapeHtml(d.subjectType).toUpperCase()+'</span></div>'
    +'<div class="um-meta">Expires '+d.expiryDate+' &middot; '+(days<0?('expired '+Math.abs(days)+'d ago'):days===0?'expires today':('in '+days+'d'))+'</div>'
    + (d.notes ? '<div class="um-meta">'+escapeHtml(d.notes)+'</div>' : '')
    + (opsCanManageDocuments() ? '<div class="um-actions"><button class="um-actionbtn" onclick="App.opsEditDocument('+d.id+')">Edit</button><button class="um-actionbtn danger" onclick="App.opsDeleteDocument('+d.id+')">Delete</button></div>' : '')
    +'</div>';
}
function renderOpsDocuments(){
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Document Expiry Reminder'+(opsCanManageDocuments()?'<button class="um-actionbtn" onclick="App.opsOpenDocumentForm()">+ New</button>':'')+'</div>';
  const s = OpsState.documents;
  if(s.error) html += '<div class="banner-error">'+escapeHtml(s.error)+'</div>';
  if(s.loading || !s.list){
    html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  } else {
    html += '<div class="field-label" style="margin-top:0;">Due Soon <span class="count-pill">'+(s.dueSoon?s.dueSoon.length:0)+'</span></div>';
    html += (!s.dueSoon || !s.dueSoon.length) ? '<div class="empty-state" style="padding:16px;">Nothing due soon.</div>' : s.dueSoon.map(opsDocCardHtml).join('');
    html += '<div class="field-label">All Tracked Documents</div>';
    html += !s.list.length ? '<div class="empty-state" style="padding:16px;">No documents tracked yet.</div>' : s.list.map(opsDocCardHtml).join('');
  }
  document.getElementById('mainArea').innerHTML = html;
}
function renderOpsDocumentForm(){
  if(!opsCanManageDocuments()){
    document.getElementById('mainArea').innerHTML = opsBackBtn()+'<div class="empty-state" style="padding:40px 16px;"><div class="big">🔒</div>Only Owner/Admin can add or edit tracked documents.</div>';
    return;
  }
  const f = OpsState.documentForm;
  let html = '<div class="admin-back-row" onclick="App.opsOpenDocuments()">‹ Documents</div>';
  html += '<div class="section-title" style="margin-top:4px;">'+(f.id?'Edit Document':'New Tracked Document')+'</div>';
  if(f.error) html += '<div class="banner-error">'+escapeHtml(f.error)+'</div>';
  html += '<div class="field-label" style="margin-top:0;">Subject Type</div>';
  html += '<div class="chip-row">'+['staff','asset','company'].map(t=>'<button class="chip'+(f.subjectType===t?' selected':'')+'" onclick="App.opsSetDocForm(\'subjectType\',\''+t+'\')">'+t+'</button>').join('')+'</div>';
  html += '<div class="field-label">Subject (optional — e.g. employee id)</div>';
  html += '<input class="text-input" value="'+escapeHtml(f.subjectId)+'" oninput="App.opsSetDocForm(\'subjectId\',this.value)">';
  html += '<div class="field-label">Document Name</div>';
  html += '<input class="text-input" value="'+escapeHtml(f.docName)+'" oninput="App.opsSetDocForm(\'docName\',this.value)" placeholder="e.g. Iqama, Trade License">';
  html += '<div class="field-label">Expiry Date</div>';
  html += '<input type="date" class="text-input" value="'+(f.expiryDate||'')+'" onchange="App.opsSetDocForm(\'expiryDate\',this.value)">';
  html += '<div class="field-label">Remind (days before expiry)</div>';
  html += '<input type="number" class="text-input" value="'+f.reminderDaysBefore+'" onchange="App.opsSetDocForm(\'reminderDaysBefore\',this.value)">';
  html += '<div class="field-label">Notes</div>';
  html += '<textarea oninput="App.opsSetDocForm(\'notes\',this.value)">'+escapeHtml(f.notes)+'</textarea>';
  const ready = f.docName.trim() && f.expiryDate;
  html += '<button class="btn btn-primary" '+(ready && !f.submitting?'':'disabled')+' onclick="App.opsSubmitDocument()">'+(f.submitting?'SAVING…':(f.id?'SAVE CHANGES':'ADD DOCUMENT'))+'</button>';
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Audit Log ---- */
function renderOpsAuditLog(){
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Audit Log</div>';
  const s = OpsState.auditLog;
  if(s.error) html += '<div class="banner-error">'+escapeHtml(s.error)+'</div>';
  if(s.loading || !s.entries){
    html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  } else if(!s.entries.length){
    html += '<div class="empty-state" style="padding:40px 16px;"><div class="big">🛡️</div>No audit entries yet.</div>';
  } else {
    html += s.entries.map(e=>(
      '<div class="um-card"><div class="um-name">'+escapeHtml(e.action)+'</div>'
      +'<div class="um-meta">'+displayName(e.actorId)+' &middot; '+escapeHtml(e.entityType)+(e.entityId?' #'+escapeHtml(e.entityId):'')+'</div>'
      +'<div class="um-meta">'+new Date(e.createdAt).toLocaleString()+(e.detail?' &middot; '+escapeHtml(e.detail):'')+'</div></div>'
    )).join('');
  }
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Room QR Codes ---- */
function renderOpsRoomQr(){
  if(!isAdmin()){
    document.getElementById('mainArea').innerHTML = opsBackBtn()+'<div class="empty-state" style="padding:40px 16px;"><div class="big">🔒</div>Room QR Codes are Owner/Admin only.</div>';
    return;
  }
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Room QR Codes</div>';
  html += '<div class="empty-state" style="text-align:left;padding:10px 2px;font-size:12px;">Each room has a stable scan link. Paste it into any QR-sticker print tool to produce a physical code for the door — this screen does not render the barcode image itself yet.</div>';
  const s = OpsState.roomQr;
  if(s.error) html += '<div class="banner-error">'+escapeHtml(s.error)+'</div>';
  if(s.loading || !s.rooms){
    html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  } else {
    html += s.rooms.map(r=>{
      const link = location.origin + '/?room_scan=' + r.token;
      return '<div class="um-card"><div class="um-name">Room '+r.number+'</div>'
        +'<div class="um-meta" style="word-break:break-all;">'+escapeHtml(link)+'</div>'
        +'<div class="um-actions"><button class="um-actionbtn" onclick="App.opsCopyRoomQrLink(\''+link+'\')">Copy Link</button>'
        +'<button class="um-actionbtn danger" onclick="App.opsRegenerateRoomQr('+r.number+')">Regenerate</button></div></div>';
    }).join('');
  }
  document.getElementById('mainArea').innerHTML = html;
}

/* =========================================================
   Feature Expansion Plan — Phase 2 screens (2026-09-20)
========================================================= */

/* ---- Shared Notifications ---- */
function opsNotifIcon(type){
  return { room_status:'🛏️', incident:'🚧', emergency:'🚨', emergency_resolved:'✅', sla_escalation:'⏱️', transport_reminder:'🚐', checklist_issue:'☑️' }[type] || '🔔';
}
function renderOpsNotifications(){
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Notifications</div>';
  const s = OpsState.notifications;
  if(s.error) html += '<div class="banner-error">'+escapeHtml(s.error)+'</div>';
  if(s.loading || !s.list){
    html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  } else if(!s.list.length){
    html += '<div class="empty-state" style="padding:40px 16px;"><div class="big">🔔</div>Nothing yet.</div>';
  } else {
    html += s.list.map(n => (
      '<div class="um-card'+(!n.readAt?' flagged':'')+'"><div class="um-name">'+opsNotifIcon(n.type)+' '+escapeHtml(n.message)+'</div>'
      +'<div class="um-meta">'+new Date(n.createdAt).toLocaleString()+'</div></div>'
    )).join('');
  }
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Housekeeping Room Status (#7) ---- */
const ROOM_STATUS_FILTERS = ['ALL','Dirty','Clean','Inspected','Out of Service'];
function renderOpsRoomStatus(){
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Room Status</div>';
  const s = OpsState.roomStatus;
  if(s.error) html += '<div class="banner-error">'+escapeHtml(s.error)+'</div>';
  html += '<div class="chip-row">'+ROOM_STATUS_FILTERS.map(f=>'<span class="chip'+(s.filter===f?' selected':'')+'" onclick="App.opsSetRoomStatusFilter(\''+f+'\')">'+f+'</span>').join('')+'</div>';
  if(s.loading || !s.rooms){
    html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  } else {
    const filtered = s.filter==='ALL' ? s.rooms : s.rooms.filter(r=>r.status===s.filter);
    if(!filtered.length) html += '<div class="empty-state" style="padding:16px;">No rooms match this filter.</div>';
    else html += filtered.map(r => (
      '<div class="um-card"><div class="um-name">Room '+r.roomNo+' <span class="role-tag">'+escapeHtml(r.status).toUpperCase()+'</span>'+(r.derived?' <span class="role-tag">DERIVED</span>':'')+'</div>'
      + (r.updatedAt ? '<div class="um-meta">'+displayName(r.updatedBy)+' &middot; '+new Date(r.updatedAt).toLocaleString()+'</div>' : '')
      + (opsCanEditRoomStatus() ? '<div class="um-actions">'+ROOM_STATUS.filter(x=>x!==r.status).map(x=>'<button class="um-actionbtn" onclick="App.opsSetRoomStatus('+r.roomNo+',\''+x+'\')">Mark '+x+'</button>').join('')+'</div>' : '')
      +'</div>'
    )).join('');
  }
  document.getElementById('mainArea').innerHTML = html;
}
const ROOM_STATUS = ['Dirty','Clean','Inspected','Out of Service'];

/* ---- Room Inspection Checklist templates (#8) ---- */
function renderOpsChecklistTemplates(){
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Checklist Templates</div>';
  const s = OpsState.checklistTemplates;
  if(s.error) html += '<div class="banner-error">'+escapeHtml(s.error)+'</div>';
  if(isAdmin()){
    html += '<div class="field-label" style="margin-top:0;">New Template</div>';
    html += '<input class="text-input" value="'+escapeHtml(s.newName)+'" oninput="App.opsSetChecklistNewName(this.value)" placeholder="e.g. Deluxe Room Checkout">';
    html += '<button class="btn btn-outline" style="margin-top:8px;" onclick="App.opsCreateChecklistTemplate()" '+(s.newName.trim()?'':'disabled')+'>+ ADD TEMPLATE</button>';
  }
  if(s.loading || !s.templates){
    html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  } else if(!s.templates.length){
    html += '<div class="empty-state" style="padding:24px 16px;">No templates yet — the built-in default checklist is used.</div>';
  } else {
    html += s.templates.map(t => {
      let c = '<div class="um-card'+(t.active?' flagged':'')+'"><div class="um-name">'+escapeHtml(t.name)+(t.active?' <span class="role-tag">ACTIVE</span>':'')+'</div>';
      c += t.items.map(i=>'<div class="um-meta">• '+escapeHtml(i.label)+(isAdmin()?' <a href="javascript:void(0)" onclick="App.opsRemoveChecklistItem('+i.id+')">✕</a>':'')+'</div>').join('');
      if(isAdmin()){
        const draft = s.newItemDraft[t.id] || {key:'',label:''};
        c += '<div class="um-actions" style="flex-wrap:wrap;gap:6px;">'
          +'<input class="text-input" style="flex:1;min-width:80px;" placeholder="key" value="'+escapeHtml(draft.key||'')+'" oninput="App.opsSetChecklistItemDraft('+t.id+',\'key\',this.value)">'
          +'<input class="text-input" style="flex:2;min-width:120px;" placeholder="Label" value="'+escapeHtml(draft.label||'')+'" oninput="App.opsSetChecklistItemDraft('+t.id+',\'label\',this.value)">'
          +'<button class="um-actionbtn" onclick="App.opsAddChecklistItem('+t.id+')">+ Item</button></div>';
        c += '<div class="um-actions">'+(t.active?'':'<button class="um-actionbtn safe" onclick="App.opsActivateChecklistTemplate('+t.id+')">Activate</button>')
          +'<button class="um-actionbtn danger" onclick="App.opsDeleteChecklistTemplate('+t.id+')">Delete</button></div>';
      }
      c += '</div>';
      return c;
    }).join('');
  }
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Lost & Found (#5) ---- */
function renderOpsLostFound(){
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Lost &amp; Found</div>';
  const s = OpsState.lostFound;
  if(s.error) html += '<div class="banner-error">'+escapeHtml(s.error)+'</div>';
  html += '<div class="field-label" style="margin-top:0;">Log a Found Item</div>';
  html += '<input class="text-input" value="'+escapeHtml(s.form.description)+'" oninput="App.opsSetLostFoundForm(\'description\',this.value)" placeholder="Description (e.g. black phone charger)">';
  html += '<input class="text-input" style="margin-top:8px;" value="'+escapeHtml(s.form.foundLocation)+'" oninput="App.opsSetLostFoundForm(\'foundLocation\',this.value)" placeholder="Found location (optional)">';
  html += '<button class="btn btn-outline" style="margin-top:8px;" onclick="App.opsSubmitLostFound()" '+(s.form.description.trim()?'':'disabled')+'>+ LOG ITEM</button>';
  if(s.loading || !s.items){
    html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  } else {
    html += '<div class="field-label">Unclaimed <span class="count-pill">'+s.items.filter(i=>i.status==='UNCLAIMED').length+'</span></div>';
    const unclaimed = s.items.filter(i=>i.status==='UNCLAIMED');
    if(!unclaimed.length) html += '<div class="empty-state" style="padding:16px;">Nothing unclaimed.</div>';
    else html += unclaimed.map(i => (
      '<div class="um-card"><div class="um-name">'+escapeHtml(i.description)+'</div>'
      +'<div class="um-meta">'+(i.foundLocation?escapeHtml(i.foundLocation)+' &middot; ':'')+displayName(i.foundBy)+' &middot; '+new Date(i.foundAt).toLocaleString()+'</div>'
      + (opsCanClaimLostFound() ? '<div class="um-actions"><button class="um-actionbtn safe" onclick="App.opsClaimLostFound('+i.id+')">Mark Claimed</button></div>' : '')
      +'</div>'
    )).join('');
    const claimed = s.items.filter(i=>i.status==='CLAIMED');
    if(claimed.length){
      html += '<div class="field-label">Claimed</div>';
      html += claimed.map(i => (
        '<div class="um-card"><div class="um-name">'+escapeHtml(i.description)+'</div>'
        +'<div class="um-meta">Claimed by '+escapeHtml(i.claimedByGuest)+' &middot; '+new Date(i.claimedAt).toLocaleString()+'</div></div>'
      )).join('');
    }
  }
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Incident Report (#11) ---- */
function renderOpsIncidents(){
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Incident Report<button class="um-actionbtn" onclick="App.opsOpenIncidentForm()">+ New</button></div>';
  const s = OpsState.incidents;
  if(s.error) html += '<div class="banner-error">'+escapeHtml(s.error)+'</div>';
  if(s.loading || !s.incidents){
    html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  } else {
    if(s.breakdown && s.breakdown.byType && s.breakdown.byType.length){
      html += '<div class="chip-row">'+s.breakdown.byType.map(c=>'<span class="chip">'+escapeHtml(c.key)+' &middot; '+c.count+'</span>').join('')+'</div>';
    }
    if(!s.incidents.length) html += '<div class="empty-state" style="padding:40px 16px;"><div class="big">🚧</div>No incidents reported.</div>';
    else html += s.incidents.map(i => (
      '<div class="um-card'+(i.severity==='High'&&i.status==='OPEN'?' flagged':'')+'"><div class="um-name">'+escapeHtml(i.type)+' <span class="role-tag">'+escapeHtml(i.severity).toUpperCase()+'</span> <span class="role-tag">'+i.status+'</span></div>'
      +'<div class="um-meta">'+escapeHtml(i.description)+'</div>'
      +'<div class="um-meta">'+escapeHtml(i.dept)+(i.location?' &middot; '+escapeHtml(i.location):'')+' &middot; '+displayName(i.reportedBy)+' &middot; '+new Date(i.createdAt).toLocaleString()+'</div>'
      + (i.status==='OPEN' ? '<div class="um-actions"><button class="um-actionbtn safe" onclick="App.opsResolveIncident('+i.id+')">Resolve</button></div>' : '')
      +'</div>'
    )).join('');
  }
  document.getElementById('mainArea').innerHTML = html;
}
function renderOpsIncidentForm(){
  const f = OpsState.incidentForm;
  let html = '<div class="admin-back-row" onclick="App.opsOpenIncidents()">‹ Incident Report</div>';
  html += '<div class="section-title" style="margin-top:4px;">Report Incident</div>';
  if(f.error) html += '<div class="banner-error">'+escapeHtml(f.error)+'</div>';
  html += '<div class="field-label" style="margin-top:0;">Type</div>';
  html += '<input class="text-input" value="'+escapeHtml(f.type)+'" oninput="App.opsSetIncidentForm(\'type\',this.value)" placeholder="e.g. Slip &amp; fall, fire alarm, security">';
  html += '<div class="field-label">Severity</div>';
  html += '<select class="text-input" onchange="App.opsSetIncidentForm(\'severity\',this.value)">'+['Low','Medium','High'].map(sv=>'<option value="'+sv+'" '+(f.severity===sv?'selected':'')+'>'+sv+'</option>').join('')+'</select>';
  html += '<div class="field-label">Location (optional)</div>';
  html += '<input class="text-input" value="'+escapeHtml(f.location)+'" oninput="App.opsSetIncidentForm(\'location\',this.value)" placeholder="e.g. Lobby, Room 205">';
  html += '<div class="field-label">Description</div>';
  html += '<textarea oninput="App.opsSetIncidentForm(\'description\',this.value)" placeholder="What happened?">'+escapeHtml(f.description)+'</textarea>';
  const ready = f.type.trim() && f.description.trim();
  html += '<button class="btn btn-primary" '+(ready && !f.submitting?'':'disabled')+' onclick="App.opsSubmitIncident()">'+(f.submitting?'SUBMITTING…':'SUBMIT REPORT')+'</button>';
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Airport Pickup / Drop Tracker (#29) ---- */
function renderOpsTransport(){
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Airport Transport'+(opsCanEditTransport()?'<button class="um-actionbtn" onclick="App.opsOpenTransportForm()">+ New</button>':'')+'</div>';
  const s = OpsState.transport;
  if(s.error) html += '<div class="banner-error">'+escapeHtml(s.error)+'</div>';
  if(s.loading || !s.bookings){
    html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  } else if(!s.bookings.length){
    html += '<div class="empty-state" style="padding:40px 16px;"><div class="big">🚐</div>No bookings scheduled.</div>';
  } else {
    html += s.bookings.map(b => (
      '<div class="um-card"><div class="um-name">'+(b.type==='PICKUP'?'🛬 Pickup':'🛫 Drop')+' &middot; '+escapeHtml(b.guestName)+' <span class="role-tag">'+b.status+'</span></div>'
      +'<div class="um-meta">'+new Date(b.scheduledAt).toLocaleString()+(b.flightNo?' &middot; Flight '+escapeHtml(b.flightNo):'')+'</div>'
      + (b.vehicleNotes ? '<div class="um-meta">'+escapeHtml(b.vehicleNotes)+'</div>' : '')
      + (opsCanEditTransport() && b.status!=='COMPLETED' && b.status!=='CANCELLED' ? '<div class="um-actions">'
          + (b.status==='SCHEDULED' ? '<button class="um-actionbtn" onclick="App.opsUpdateTransport('+b.id+',\'IN_PROGRESS\')">Start</button>' : '')
          + '<button class="um-actionbtn safe" onclick="App.opsUpdateTransport('+b.id+',\'COMPLETED\')">Complete</button>'
          + '<button class="um-actionbtn danger" onclick="App.opsUpdateTransport('+b.id+',\'CANCELLED\')">Cancel</button></div>' : '')
      +'</div>'
    )).join('');
  }
  document.getElementById('mainArea').innerHTML = html;
}
function renderOpsTransportForm(){
  const f = OpsState.transportForm;
  let html = '<div class="admin-back-row" onclick="App.opsOpenTransport()">‹ Airport Transport</div>';
  html += '<div class="section-title" style="margin-top:4px;">New Booking</div>';
  if(f.error) html += '<div class="banner-error">'+escapeHtml(f.error)+'</div>';
  html += '<div class="field-label" style="margin-top:0;">Guest Name</div>';
  html += '<input class="text-input" value="'+escapeHtml(f.guestName)+'" oninput="App.opsSetTransportForm(\'guestName\',this.value)">';
  html += '<div class="field-label">Type</div>';
  html += '<select class="text-input" onchange="App.opsSetTransportForm(\'type\',this.value)"><option value="PICKUP" '+(f.type==='PICKUP'?'selected':'')+'>Pickup</option><option value="DROP" '+(f.type==='DROP'?'selected':'')+'>Drop</option></select>';
  html += '<div class="field-label">Flight No. (optional)</div>';
  html += '<input class="text-input" value="'+escapeHtml(f.flightNo)+'" oninput="App.opsSetTransportForm(\'flightNo\',this.value)">';
  html += '<div class="field-label">Scheduled Time</div>';
  html += '<input class="text-input" type="datetime-local" value="'+f.scheduledAt+'" oninput="App.opsSetTransportForm(\'scheduledAt\',this.value)">';
  html += '<div class="field-label">Vehicle Notes (optional)</div>';
  html += '<textarea oninput="App.opsSetTransportForm(\'vehicleNotes\',this.value)">'+escapeHtml(f.vehicleNotes)+'</textarea>';
  const ready = f.guestName.trim() && f.scheduledAt;
  html += '<button class="btn btn-primary" '+(ready && !f.submitting?'':'disabled')+' onclick="App.opsSubmitTransport()">'+(f.submitting?'SAVING…':'SAVE BOOKING')+'</button>';
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Guest Request Categories (#28) ---- */
function renderOpsGuestRequestCategories(){
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Guest Request Categories</div>';
  const s = OpsState.guestRequestCategories;
  if(s.error) html += '<div class="banner-error">'+escapeHtml(s.error)+'</div>';
  if(isAdmin()){
    html += '<div class="field-label" style="margin-top:0;">New Category</div>';
    html += '<input class="text-input" value="'+escapeHtml(s.newName)+'" oninput="App.opsSetGuestCategoryNewName(this.value)" placeholder="e.g. Late Checkout">';
    html += '<button class="btn btn-outline" style="margin-top:8px;" onclick="App.opsCreateGuestCategory()" '+(s.newName.trim()?'':'disabled')+'>+ ADD CATEGORY</button>';
  }
  if(s.loading || !s.categories){
    html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  } else {
    html += (s.categories||[]).map(c => (
      '<div class="um-card"><div class="um-name">'+escapeHtml(c.name)+(c.enabled?'':' <span class="role-tag">DISABLED</span>')+'</div>'
      + (isAdmin() ? '<div class="um-actions"><button class="um-actionbtn'+(c.enabled?' danger':' safe')+'" onclick="App.opsToggleGuestCategory('+c.id+','+(!c.enabled)+')">'+(c.enabled?'Disable':'Enable')+'</button></div>' : '')
      +'</div>'
    )).join('');
    if(s.byCategory && s.byCategory.length){
      html += '<div class="field-label">Request Volume</div>';
      html += '<div class="chip-row">'+s.byCategory.map(c=>'<span class="chip">'+escapeHtml(c.category)+' &middot; '+c.count+'</span>').join('')+'</div>';
    }
  }
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Recurring Tasks (#20) ---- */
function renderOpsRecurringTasks(){
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">Recurring Tasks<button class="um-actionbtn" onclick="App.opsOpenRecurringTaskForm()">+ New</button></div>';
  const s = OpsState.recurringTasks;
  if(s.error) html += '<div class="banner-error">'+escapeHtml(s.error)+'</div>';
  if(s.loading || !s.rules){
    html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  } else if(!s.rules.length){
    html += '<div class="empty-state" style="padding:40px 16px;"><div class="big">🔁</div>No recurring task rules yet.</div>';
  } else {
    html += s.rules.map(r => (
      '<div class="um-card"><div class="um-name">'+escapeHtml(r.taskType)+' &middot; Room '+r.room+(r.active?'':' <span class="role-tag">PAUSED</span>')+'</div>'
      +'<div class="um-meta">'+r.frequency+(r.frequency==='WEEKLY'?' &middot; '+(DAY_NAMES_FULL[r.dayOfWeek]||''):'')+' at '+r.timeOfDay+'</div>'
      +'<div class="um-meta">Next run: '+new Date(r.nextRunAt).toLocaleString()+'</div>'
      +'<div class="um-actions"><button class="um-actionbtn" onclick="App.opsToggleRecurringTask('+r.id+','+(!r.active)+')">'+(r.active?'Pause':'Resume')+'</button>'
      +'<button class="um-actionbtn danger" onclick="App.opsDeleteRecurringTask('+r.id+')">Delete</button></div></div>'
    )).join('');
  }
  document.getElementById('mainArea').innerHTML = html;
}
function renderOpsRecurringTaskForm(){
  const f = OpsState.recurringTaskForm;
  let html = '<div class="admin-back-row" onclick="App.opsOpenRecurringTasks()">‹ Recurring Tasks</div>';
  html += '<div class="section-title" style="margin-top:4px;">New Recurring Task Rule</div>';
  if(f.error) html += '<div class="banner-error">'+escapeHtml(f.error)+'</div>';
  html += '<div class="field-label" style="margin-top:0;">Task Type</div>';
  html += '<select class="text-input" onchange="App.opsSetRecurringTaskForm(\'taskType\',this.value)"><option value="">Select…</option>'+TASK_TYPES.map(t=>'<option value="'+escapeHtml(t.name)+'" '+(f.taskType===t.name?'selected':'')+'>'+escapeHtml(t.name)+'</option>').join('')+'</select>';
  html += '<div class="field-label">Room</div>';
  html += '<input class="text-input" type="number" value="'+escapeHtml(String(f.room))+'" oninput="App.opsSetRecurringTaskForm(\'room\',this.value)" placeholder="e.g. 101">';
  html += '<div class="field-label">Priority</div>';
  html += '<select class="text-input" onchange="App.opsSetRecurringTaskForm(\'priority\',this.value)"><option value="Normal" '+(f.priority==='Normal'?'selected':'')+'>Normal</option><option value="Urgent" '+(f.priority==='Urgent'?'selected':'')+'>Urgent</option></select>';
  html += '<div class="field-label">Frequency</div>';
  html += '<select class="text-input" onchange="App.opsSetRecurringTaskForm(\'frequency\',this.value)"><option value="DAILY" '+(f.frequency==='DAILY'?'selected':'')+'>Daily</option><option value="WEEKLY" '+(f.frequency==='WEEKLY'?'selected':'')+'>Weekly</option></select>';
  if(f.frequency==='WEEKLY'){
    html += '<div class="field-label">Day of Week</div>';
    html += '<select class="text-input" onchange="App.opsSetRecurringTaskForm(\'dayOfWeek\',this.value)">'+DAY_NAMES_FULL.map((d,i)=>'<option value="'+i+'" '+(Number(f.dayOfWeek)===i?'selected':'')+'>'+d+'</option>').join('')+'</select>';
  }
  html += '<div class="field-label">Time of Day</div>';
  html += '<input class="text-input" type="time" value="'+f.timeOfDay+'" oninput="App.opsSetRecurringTaskForm(\'timeOfDay\',this.value)">';
  html += '<div class="field-label">Description (optional)</div>';
  html += '<textarea oninput="App.opsSetRecurringTaskForm(\'descriptionTemplate\',this.value)">'+escapeHtml(f.descriptionTemplate)+'</textarea>';
  const ready = f.taskType && f.room && f.timeOfDay;
  html += '<button class="btn btn-primary" '+(ready && !f.submitting?'':'disabled')+' onclick="App.opsSubmitRecurringTask()">'+(f.submitting?'SAVING…':'SAVE RULE')+'</button>';
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- SLA Escalation Rules (#21) ---- */
function renderOpsEscalationRules(){
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">SLA Escalation Rules'+(isAdmin()?'<button class="um-actionbtn" onclick="App.opsOpenEscalationRuleForm()">+ New</button>':'')+'</div>';
  const s = OpsState.escalationRules;
  if(s.error) html += '<div class="banner-error">'+escapeHtml(s.error)+'</div>';
  if(s.loading || !s.rules){
    html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  } else {
    if(!s.rules.length) html += '<div class="empty-state" style="padding:24px 16px;">No escalation rules configured.</div>';
    else html += s.rules.map(r => (
      '<div class="um-card"><div class="um-name">'+(r.taskType?escapeHtml(r.taskType):'Any task type')+(r.active?'':' <span class="role-tag">PAUSED</span>')+'</div>'
      +'<div class="um-meta">Overdue '+r.minutesOverdue+' min &rarr; notify '+escapeHtml(r.escalateToRole)+'</div>'
      + (isAdmin() ? '<div class="um-actions"><button class="um-actionbtn" onclick="App.opsToggleEscalationRule('+r.id+','+(!r.active)+')">'+(r.active?'Pause':'Resume')+'</button>'
        +'<button class="um-actionbtn danger" onclick="App.opsDeleteEscalationRule('+r.id+')">Delete</button></div>' : '')
      +'</div>'
    )).join('');
    if(s.log && s.log.length){
      html += '<div class="field-label">Recent Escalations</div>';
      html += s.log.slice(0,20).map(e => '<div class="um-card"><div class="um-name">Task #'+e.taskId+' &middot; '+escapeHtml(e.taskType)+'</div><div class="um-meta">'+escapeHtml(e.dept)+' &rarr; '+escapeHtml(e.escalateToRole)+' &middot; '+new Date(e.escalatedAt).toLocaleString()+'</div></div>').join('');
    }
  }
  document.getElementById('mainArea').innerHTML = html;
}
function renderOpsEscalationRuleForm(){
  const f = OpsState.escalationRuleForm;
  let html = '<div class="admin-back-row" onclick="App.opsOpenEscalationRules()">‹ SLA Escalation Rules</div>';
  html += '<div class="section-title" style="margin-top:4px;">New Escalation Rule</div>';
  if(f.error) html += '<div class="banner-error">'+escapeHtml(f.error)+'</div>';
  html += '<div class="field-label" style="margin-top:0;">Task Type (optional — blank applies to all)</div>';
  html += '<select class="text-input" onchange="App.opsSetEscalationRuleForm(\'taskType\',this.value)"><option value="">Any task type</option>'+TASK_TYPES.map(t=>'<option value="'+escapeHtml(t.name)+'" '+(f.taskType===t.name?'selected':'')+'>'+escapeHtml(t.name)+'</option>').join('')+'</select>';
  html += '<div class="field-label">Minutes Overdue</div>';
  html += '<input class="text-input" type="number" value="'+f.minutesOverdue+'" oninput="App.opsSetEscalationRuleForm(\'minutesOverdue\',this.value)">';
  html += '<div class="field-label">Escalate To Role</div>';
  html += '<select class="text-input" onchange="App.opsSetEscalationRuleForm(\'escalateToRole\',this.value)">'+ROLES.map(r=>'<option value="'+escapeHtml(r)+'" '+(f.escalateToRole===r?'selected':'')+'>'+escapeHtml(r)+'</option>').join('')+'</select>';
  const ready = Number(f.minutesOverdue) > 0 && f.escalateToRole;
  html += '<button class="btn btn-primary" '+(ready && !f.submitting?'':'disabled')+' onclick="App.opsSubmitEscalationRule()">'+(f.submitting?'SAVING…':'SAVE RULE')+'</button>';
  document.getElementById('mainArea').innerHTML = html;
}

const _prevSwitchTabForOps = App.switchTab;
Object.assign(App, {
  switchTab(tab){ _prevSwitchTabForOps(tab); if(tab==='ops') App.opsLoadBadge(); },
  opsGoHub(){ OpsState.view='hub'; App.switchTab('ops'); if(App.waLoadOverview) App.waLoadOverview().then(()=>{ if(State.activeTab==='ops' && OpsState.view==='hub') renderOpsScreen(); }); },

  /* Attendance */
  async opsOpenAttendance(){
    OpsState.view='attendance';
    OpsState.attendance.loading=true; OpsState.attendance.actionError=null; renderOpsScreen();
    try{
      const res = await api('GET','/api/attendance/me');
      OpsState.attendance.status = res.status; OpsState.attendance.history = res.history;
    }catch(e){ OpsState.attendance.actionError = e.message; }
    OpsState.attendance.loading=false; renderOpsScreen();
  },
  async opsCheckIn(){
    try{ await api('POST','/api/attendance/check-in', {}); showToast('Checked in'); await App.opsOpenAttendance(); }
    catch(e){ OpsState.attendance.actionError = e.message; renderOpsScreen(); }
  },
  async opsCheckOut(){
    try{ await api('POST','/api/attendance/check-out', {}); showToast('Checked out'); await App.opsOpenAttendance(); }
    catch(e){ OpsState.attendance.actionError = e.message; renderOpsScreen(); }
  },
  async opsToggleAttendanceAll(){
    const a = OpsState.attendance;
    a.allMode = !a.allMode;
    if(a.allMode && !a.all){
      a.allLoading = true; renderOpsScreen();
      try{ const res = await api('GET','/api/attendance'); a.all = res.attendance; }
      catch(e){ a.error = e.message; }
      a.allLoading = false;
    }
    renderOpsScreen();
  },

  /* Announcements */
  async opsOpenAnnouncements(){
    OpsState.view='announcements';
    OpsState.announcements.loading=true; OpsState.announcements.error=null; renderOpsScreen();
    try{
      const res = await api('GET','/api/announcements');
      OpsState.announcements.list = res.announcements; OpsState.announcements.unread = res.unread;
      api('POST','/api/announcements/read', {}).then(()=>App.opsLoadBadge()).catch(()=>{});
    }catch(e){ OpsState.announcements.error = e.message; }
    OpsState.announcements.loading=false; renderOpsScreen();
  },
  opsOpenAnnounceCompose(){
    OpsState.announceCompose = { title:'', body:'', pinned:false, error:null, submitting:false };
    OpsState.view='announceCompose'; renderOpsScreen();
  },
  opsSetAnnounceForm(key,val){
    OpsState.announceCompose[key]=val; OpsState.announceCompose.error=null;
    if(key==='body'){
      const f = OpsState.announceCompose;
      const btn = document.getElementById('opsAnnouncePublishBtn');
      if(btn) btn.disabled = !(f.title.trim() && f.body.trim());
      return;
    }
    renderOpsScreen();
  },
  async opsSubmitAnnouncement(){
    const f = OpsState.announceCompose;
    f.submitting = true; renderOpsScreen();
    try{
      await api('POST','/api/announcements', { title:f.title, body:f.body, pinned:f.pinned });
      showToast('Announcement published');
      await App.opsOpenAnnouncements();
    }catch(e){ f.submitting=false; f.error = e.message; renderOpsScreen(); }
  },
  async opsDeleteAnnouncement(id){
    if(!confirm('Delete this announcement?')) return;
    try{ await api('DELETE','/api/announcements/'+id, undefined); await App.opsOpenAnnouncements(); }
    catch(e){ showToast(e.message); }
  },

  /* Shift Handover */
  async opsOpenHandover(){
    OpsState.view='handover';
    OpsState.handover.loading=true; OpsState.handover.error=null; renderOpsScreen();
    try{
      const res = await api('GET','/api/shift-handovers');
      OpsState.handover.list = res.handovers; OpsState.handover.unacknowledgedCount = res.unacknowledgedCount;
    }catch(e){ OpsState.handover.error = e.message; }
    OpsState.handover.loading=false; renderOpsScreen();
  },
  opsOpenHandoverForm(){
    OpsState.handoverForm = { notes:'', openItemsText:'', error:null, submitting:false };
    OpsState.view='handoverForm'; renderOpsScreen();
  },
  opsSetHandoverForm(key,val){
    OpsState.handoverForm[key]=val; OpsState.handoverForm.error=null;
    const btn = document.getElementById('opsHandoverSubmitBtn');
    if(btn) btn.disabled = !OpsState.handoverForm.notes.trim();
  },
  async opsSubmitHandover(){
    const f = OpsState.handoverForm;
    f.submitting = true; renderOpsScreen();
    try{
      const openItems = f.openItemsText.split('\n').map(s=>s.trim()).filter(Boolean);
      await api('POST','/api/shift-handovers', { notes:f.notes, openItems });
      showToast('Handover saved');
      await App.opsOpenHandover();
    }catch(e){ f.submitting=false; f.error = e.message; renderOpsScreen(); }
  },
  async opsAcknowledgeHandover(id){
    try{ await api('POST','/api/shift-handovers/'+id+'/acknowledge', {}); await App.opsOpenHandover(); App.opsLoadBadge(); }
    catch(e){ showToast(e.message); }
  },

  /* Staff Availability */
  async opsOpenAvailability(){
    OpsState.view='availability';
    OpsState.availability.loading=true; OpsState.availability.error=null; renderOpsScreen();
    try{
      const res = await api('GET','/api/leave/availability');
      OpsState.availability.onLeaveToday = res.onLeaveToday; OpsState.availability.upcoming = res.upcoming;
    }catch(e){ OpsState.availability.error = e.message; }
    OpsState.availability.loading=false; renderOpsScreen();
  },

  /* Guest Complaint Log */
  async opsOpenComplaints(){
    OpsState.view='complaints';
    OpsState.complaints.loading=true; OpsState.complaints.error=null; renderOpsScreen();
    try{
      const res = await api('GET','/api/complaints');
      OpsState.complaints.complaints = res.complaints; OpsState.complaints.byCategory = res.byCategory;
    }catch(e){ OpsState.complaints.error = e.message; }
    OpsState.complaints.loading=false; renderOpsScreen();
  },

  /* Document Expiry Reminder */
  async opsOpenDocuments(){
    OpsState.view='documents';
    OpsState.documents.loading=true; OpsState.documents.error=null; renderOpsScreen();
    try{
      const [listRes, dueRes] = await Promise.all([api('GET','/api/documents'), api('GET','/api/documents/due-soon')]);
      OpsState.documents.list = listRes.documents; OpsState.documents.dueSoon = dueRes.documents;
    }catch(e){ OpsState.documents.error = e.message; }
    OpsState.documents.loading=false; renderOpsScreen();
  },
  opsOpenDocumentForm(){
    OpsState.documentForm = { id:null, subjectType:'staff', subjectId:'', docName:'', expiryDate:'', reminderDaysBefore:30, notes:'', error:null, submitting:false };
    OpsState.view='documentForm'; renderOpsScreen();
  },
  opsEditDocument(id){
    const d = (OpsState.documents.list||[]).find(x=>x.id===id);
    if(!d) return;
    OpsState.documentForm = { id:d.id, subjectType:d.subjectType, subjectId:d.subjectId||'', docName:d.docName, expiryDate:d.expiryDate, reminderDaysBefore:d.reminderDaysBefore, notes:d.notes||'', error:null, submitting:false };
    OpsState.view='documentForm'; renderOpsScreen();
  },
  opsSetDocForm(key,val){ OpsState.documentForm[key]=val; OpsState.documentForm.error=null; renderOpsScreen(); },
  async opsSubmitDocument(){
    const f = OpsState.documentForm;
    f.submitting = true; renderOpsScreen();
    try{
      const payload = { subjectType:f.subjectType, subjectId:f.subjectId||null, docName:f.docName, expiryDate:f.expiryDate, reminderDaysBefore:Number(f.reminderDaysBefore)||30, notes:f.notes };
      if(f.id) await api('PATCH','/api/documents/'+f.id, payload);
      else await api('POST','/api/documents', payload);
      showToast(f.id?'Document updated':'Document added');
      await App.opsOpenDocuments();
    }catch(e){ f.submitting=false; f.error = e.message; renderOpsScreen(); }
  },
  async opsDeleteDocument(id){
    if(!confirm('Delete this tracked document?')) return;
    try{ await api('DELETE','/api/documents/'+id, undefined); await App.opsOpenDocuments(); }
    catch(e){ showToast(e.message); }
  },

  /* Audit Log */
  async opsOpenAuditLog(){
    OpsState.view='auditLog';
    OpsState.auditLog.loading=true; OpsState.auditLog.error=null; renderOpsScreen();
    try{ const res = await api('GET','/api/audit-log'); OpsState.auditLog.entries = res.entries; }
    catch(e){ OpsState.auditLog.error = e.message; }
    OpsState.auditLog.loading=false; renderOpsScreen();
  },

  /* Room QR Codes */
  async opsOpenRoomQr(){
    OpsState.view='roomQr';
    OpsState.roomQr.loading=true; OpsState.roomQr.error=null; renderOpsScreen();
    try{ const res = await api('GET','/api/admin/rooms/qr'); OpsState.roomQr.rooms = res.rooms; }
    catch(e){ OpsState.roomQr.error = e.message; }
    OpsState.roomQr.loading=false; renderOpsScreen();
  },
  async opsRegenerateRoomQr(number){
    if(!confirm('Regenerate the QR link for Room '+number+'? Any printed sticker for it will stop working.')) return;
    try{ await api('POST','/api/admin/rooms/'+number+'/qr/regenerate', {}); await App.opsOpenRoomQr(); }
    catch(e){ showToast(e.message); }
  },
  opsCopyRoomQrLink(link){
    if(navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(link).then(()=>showToast('Link copied')).catch(()=>showToast(link));
    } else { showToast(link); }
  },

  /* ==================== Feature Expansion Plan, Phase 2 (2026-09-20) ==================== */

  /* ---- Shared Notifications ---- */
  async opsOpenNotifications(){
    OpsState.view='notifications';
    OpsState.notifications.loading=true; OpsState.notifications.error=null; renderOpsScreen();
    try{
      const res = await api('GET','/api/notifications');
      OpsState.notifications.list = res.notifications;
      api('POST','/api/notifications/read', {}).then(()=>App.opsLoadBadge()).catch(()=>{});
    }catch(e){ OpsState.notifications.error = e.message; }
    OpsState.notifications.loading=false; renderOpsScreen();
  },

  /* ---- Housekeeping Room Status (#7) ---- */
  async opsOpenRoomStatus(){
    OpsState.view='roomStatus';
    OpsState.roomStatus.loading=true; OpsState.roomStatus.error=null; renderOpsScreen();
    try{ const res = await api('GET','/api/rooms/status'); OpsState.roomStatus.rooms = res.rooms; }
    catch(e){ OpsState.roomStatus.error = e.message; }
    OpsState.roomStatus.loading=false; renderOpsScreen();
  },
  opsSetRoomStatusFilter(f){ OpsState.roomStatus.filter=f; renderOpsScreen(); },
  async opsSetRoomStatus(roomNo, status){
    try{ await api('PATCH','/api/rooms/'+roomNo+'/status', {status}); showToast('Room '+roomNo+' marked '+status); await App.opsOpenRoomStatus(); }
    catch(e){ showToast(e.message); }
  },

  /* ---- Room Inspection Checklist templates (#8) ---- */
  async opsOpenChecklistTemplates(){
    OpsState.view='checklistTemplates';
    OpsState.checklistTemplates.loading=true; OpsState.checklistTemplates.error=null; renderOpsScreen();
    try{ const res = await api('GET','/api/admin/checklist-templates'); OpsState.checklistTemplates.templates = res.templates; }
    catch(e){ OpsState.checklistTemplates.error = e.message; }
    OpsState.checklistTemplates.loading=false; renderOpsScreen();
  },
  opsSetChecklistNewName(v){ OpsState.checklistTemplates.newName=v; },
  async opsCreateChecklistTemplate(){
    const s = OpsState.checklistTemplates;
    try{ await api('POST','/api/admin/checklist-templates', {name:s.newName}); s.newName=''; showToast('Template created'); await App.opsOpenChecklistTemplates(); }
    catch(e){ showToast(e.message); }
  },
  async opsDeleteChecklistTemplate(id){
    if(!confirm('Delete this template?')) return;
    try{ await api('DELETE','/api/admin/checklist-templates/'+id, undefined); await App.opsOpenChecklistTemplates(); }
    catch(e){ showToast(e.message); }
  },
  async opsActivateChecklistTemplate(id){
    try{ await api('POST','/api/admin/checklist-templates/'+id+'/activate', {}); showToast('Template activated'); await App.opsOpenChecklistTemplates(); }
    catch(e){ showToast(e.message); }
  },
  opsSetChecklistItemDraft(templateId, key, val){
    const s = OpsState.checklistTemplates;
    if(!s.newItemDraft[templateId]) s.newItemDraft[templateId] = {key:'',label:''};
    s.newItemDraft[templateId][key] = val;
  },
  async opsAddChecklistItem(templateId){
    const draft = OpsState.checklistTemplates.newItemDraft[templateId] || {};
    if(!draft.key || !draft.label){ showToast('Item key and label are required.'); return; }
    try{
      await api('POST','/api/admin/checklist-templates/'+templateId+'/items', {key:draft.key, label:draft.label});
      OpsState.checklistTemplates.newItemDraft[templateId] = {key:'',label:''};
      await App.opsOpenChecklistTemplates();
    }catch(e){ showToast(e.message); }
  },
  async opsRemoveChecklistItem(itemId){
    try{ await api('DELETE','/api/admin/checklist-templates/items/'+itemId, undefined); await App.opsOpenChecklistTemplates(); }
    catch(e){ showToast(e.message); }
  },

  /* ---- Lost & Found (#5) ---- */
  async opsOpenLostFound(){
    OpsState.view='lostFound';
    OpsState.lostFound.loading=true; OpsState.lostFound.error=null; renderOpsScreen();
    try{ const res = await api('GET','/api/lost-found'); OpsState.lostFound.items = res.items; OpsState.lostFound.unclaimedAging = res.unclaimedAging; }
    catch(e){ OpsState.lostFound.error = e.message; }
    OpsState.lostFound.loading=false; renderOpsScreen();
  },
  opsSetLostFoundForm(key,val){ OpsState.lostFound.form[key]=val; },
  async opsSubmitLostFound(){
    const f = OpsState.lostFound.form;
    try{
      await api('POST','/api/lost-found', {description:f.description, foundLocation:f.foundLocation});
      OpsState.lostFound.form = {description:'', foundLocation:''};
      showToast('Item logged'); await App.opsOpenLostFound();
    }catch(e){ showToast(e.message); }
  },
  async opsClaimLostFound(id){
    const claimant = prompt('Claimed by (guest name/description):');
    if(!claimant) return;
    try{ await api('POST','/api/lost-found/'+id+'/claim', {claimedByGuest:claimant}); showToast('Marked claimed'); await App.opsOpenLostFound(); }
    catch(e){ showToast(e.message); }
  },

  /* ---- Incident Report (#11) ---- */
  async opsOpenIncidents(){
    OpsState.view='incidents';
    OpsState.incidents.loading=true; OpsState.incidents.error=null; renderOpsScreen();
    try{ const res = await api('GET','/api/incidents'); OpsState.incidents.incidents = res.incidents; OpsState.incidents.breakdown = res.breakdown; }
    catch(e){ OpsState.incidents.error = e.message; }
    OpsState.incidents.loading=false; renderOpsScreen();
  },
  opsOpenIncidentForm(){
    OpsState.incidentForm = { type:'', severity:'Low', description:'', location:'', error:null, submitting:false };
    OpsState.view='incidentForm'; renderOpsScreen();
  },
  opsSetIncidentForm(key,val){ OpsState.incidentForm[key]=val; },
  async opsSubmitIncident(){
    const f = OpsState.incidentForm;
    f.submitting = true; renderOpsScreen();
    try{
      await api('POST','/api/incidents', {type:f.type, severity:f.severity, description:f.description, location:f.location});
      showToast('Incident reported'); await App.opsOpenIncidents();
    }catch(e){ f.submitting=false; f.error=e.message; renderOpsScreen(); }
  },
  async opsResolveIncident(id){
    const note = prompt('Resolution note (optional):') || '';
    try{ await api('POST','/api/incidents/'+id+'/resolve', {note}); showToast('Incident resolved'); await App.opsOpenIncidents(); }
    catch(e){ showToast(e.message); }
  },

  /* ---- Airport Pickup / Drop Tracker (#29) ---- */
  async opsOpenTransport(){
    OpsState.view='transport';
    OpsState.transport.loading=true; OpsState.transport.error=null; renderOpsScreen();
    try{ const res = await api('GET','/api/transport-bookings'); OpsState.transport.bookings = res.bookings; }
    catch(e){ OpsState.transport.error = e.message; }
    OpsState.transport.loading=false; renderOpsScreen();
  },
  opsOpenTransportForm(){
    OpsState.transportForm = { guestName:'', flightNo:'', type:'PICKUP', scheduledAt:'', vehicleNotes:'', error:null, submitting:false };
    OpsState.view='transportForm'; renderOpsScreen();
  },
  opsSetTransportForm(key,val){ OpsState.transportForm[key]=val; },
  async opsSubmitTransport(){
    const f = OpsState.transportForm;
    f.submitting = true; renderOpsScreen();
    try{
      const scheduledAt = new Date(f.scheduledAt).getTime();
      await api('POST','/api/transport-bookings', {guestName:f.guestName, flightNo:f.flightNo, type:f.type, scheduledAt, vehicleNotes:f.vehicleNotes});
      showToast('Booking saved'); await App.opsOpenTransport();
    }catch(e){ f.submitting=false; f.error=e.message; renderOpsScreen(); }
  },
  async opsUpdateTransport(id, status){
    try{ await api('PATCH','/api/transport-bookings/'+id, {status}); showToast('Booking updated'); await App.opsOpenTransport(); }
    catch(e){ showToast(e.message); }
  },

  /* ---- Guest Request Categories (#28) ---- */
  async opsOpenGuestRequestCategories(){
    OpsState.view='guestRequestCategories';
    OpsState.guestRequestCategories.loading=true; OpsState.guestRequestCategories.error=null; renderOpsScreen();
    try{
      const [catRes, reportRes] = await Promise.all([
        api('GET', isAdmin() ? '/api/admin/guest-request-categories' : '/api/guest-request-categories'),
        api('GET','/api/guest-request-categories/report').catch(()=>({byCategory:null})),
      ]);
      OpsState.guestRequestCategories.categories = isAdmin() ? catRes.categories : (catRes.categories||[]).map(name=>({id:null,name,enabled:true}));
      OpsState.guestRequestCategories.byCategory = reportRes.byCategory;
    }catch(e){ OpsState.guestRequestCategories.error = e.message; }
    OpsState.guestRequestCategories.loading=false; renderOpsScreen();
  },
  opsSetGuestCategoryNewName(v){ OpsState.guestRequestCategories.newName=v; },
  async opsCreateGuestCategory(){
    const s = OpsState.guestRequestCategories;
    try{ await api('POST','/api/admin/guest-request-categories', {name:s.newName}); s.newName=''; showToast('Category added'); await App.opsOpenGuestRequestCategories(); }
    catch(e){ showToast(e.message); }
  },
  async opsToggleGuestCategory(id, enabled){
    try{ await api('POST','/api/admin/guest-request-categories/'+id+'/'+(enabled?'enable':'disable'), {}); await App.opsOpenGuestRequestCategories(); }
    catch(e){ showToast(e.message); }
  },

  /* ---- Recurring Tasks (#20) ---- */
  async opsOpenRecurringTasks(){
    OpsState.view='recurringTasks';
    OpsState.recurringTasks.loading=true; OpsState.recurringTasks.error=null; renderOpsScreen();
    try{ const res = await api('GET','/api/admin/recurring-tasks'); OpsState.recurringTasks.rules = res.rules; }
    catch(e){ OpsState.recurringTasks.error = e.message; }
    OpsState.recurringTasks.loading=false; renderOpsScreen();
  },
  opsOpenRecurringTaskForm(){
    OpsState.recurringTaskForm = { taskType:'', room:'', priority:'Normal', frequency:'DAILY', dayOfWeek:0, timeOfDay:'09:00', descriptionTemplate:'', error:null, submitting:false };
    OpsState.view='recurringTaskForm'; renderOpsScreen();
  },
  opsSetRecurringTaskForm(key,val){ OpsState.recurringTaskForm[key]=val; renderOpsScreen(); },
  async opsSubmitRecurringTask(){
    const f = OpsState.recurringTaskForm;
    f.submitting = true; renderOpsScreen();
    try{
      await api('POST','/api/admin/recurring-tasks', {
        taskType:f.taskType, room:Number(f.room), priority:f.priority, frequency:f.frequency,
        dayOfWeek:Number(f.dayOfWeek), timeOfDay:f.timeOfDay, descriptionTemplate:f.descriptionTemplate,
      });
      showToast('Recurring rule saved'); await App.opsOpenRecurringTasks();
    }catch(e){ f.submitting=false; f.error=e.message; renderOpsScreen(); }
  },
  async opsToggleRecurringTask(id, active){
    try{ await api('POST','/api/admin/recurring-tasks/'+id+'/'+(active?'enable':'disable'), {}); await App.opsOpenRecurringTasks(); }
    catch(e){ showToast(e.message); }
  },
  async opsDeleteRecurringTask(id){
    if(!confirm('Delete this recurring rule?')) return;
    try{ await api('DELETE','/api/admin/recurring-tasks/'+id, undefined); await App.opsOpenRecurringTasks(); }
    catch(e){ showToast(e.message); }
  },

  /* ---- SLA Escalation Rules (#21) ---- */
  async opsOpenEscalationRules(){
    OpsState.view='escalationRules';
    OpsState.escalationRules.loading=true; OpsState.escalationRules.error=null; renderOpsScreen();
    try{
      const rulesRes = await api('GET','/api/admin/escalation-rules');
      OpsState.escalationRules.rules = rulesRes.rules;
      if(can('escalation.log')){
        const logRes = await api('GET','/api/admin/escalation-log').catch(()=>({entries:[]}));
        OpsState.escalationRules.log = logRes.entries;
      }
    }catch(e){ OpsState.escalationRules.error = e.message; }
    OpsState.escalationRules.loading=false; renderOpsScreen();
  },
  opsOpenEscalationRuleForm(){
    OpsState.escalationRuleForm = { taskType:'', minutesOverdue:30, escalateToRole:'Manager', error:null, submitting:false };
    OpsState.view='escalationRuleForm'; renderOpsScreen();
  },
  opsSetEscalationRuleForm(key,val){ OpsState.escalationRuleForm[key]=val; },
  async opsSubmitEscalationRule(){
    const f = OpsState.escalationRuleForm;
    f.submitting = true; renderOpsScreen();
    try{
      await api('POST','/api/admin/escalation-rules', {taskType:f.taskType||null, minutesOverdue:Number(f.minutesOverdue), escalateToRole:f.escalateToRole});
      showToast('Escalation rule saved'); await App.opsOpenEscalationRules();
    }catch(e){ f.submitting=false; f.error=e.message; renderOpsScreen(); }
  },
  async opsToggleEscalationRule(id, active){
    try{ await api('POST','/api/admin/escalation-rules/'+id+'/'+(active?'enable':'disable'), {}); await App.opsOpenEscalationRules(); }
    catch(e){ showToast(e.message); }
  },
  async opsDeleteEscalationRule(id){
    if(!confirm('Delete this escalation rule?')) return;
    try{ await api('DELETE','/api/admin/escalation-rules/'+id, undefined); await App.opsOpenEscalationRules(); }
    catch(e){ showToast(e.message); }
  },

  /* ---- Emergency Alert (#17) — reachable from every screen, not just Ops ---- */
  emergencyOpenRaiseForm(){ EmergencyState.showRaiseForm=true; EmergencyState.raiseType=''; EmergencyState.raiseLocation=''; EmergencyState.raiseError=null; renderEmergencyUi(); },
  emergencyCloseRaiseForm(){ EmergencyState.showRaiseForm=false; renderEmergencyUi(); },
  emergencySetRaiseField(key,val){ EmergencyState[key]=val; },
  async emergencyRaise(){
    if(!EmergencyState.raiseType.trim()){ EmergencyState.raiseError='Alert type is required.'; renderEmergencyUi(); return; }
    EmergencyState.raising = true; renderEmergencyUi();
    try{
      await api('POST','/api/emergency-alerts', {type:EmergencyState.raiseType, location:EmergencyState.raiseLocation});
      EmergencyState.showRaiseForm=false; EmergencyState.raising=false;
      showToast('Emergency alert raised — everyone has been notified.');
      await App.emergencyPoll();
    }catch(e){ EmergencyState.raising=false; EmergencyState.raiseError=e.message; renderEmergencyUi(); }
  },
  async emergencyResolve(id){
    if(!confirm('Mark this emergency alert as resolved?')) return;
    try{ await api('POST','/api/emergency-alerts/'+id+'/resolve', {}); showToast('Alert resolved'); await App.emergencyPoll(); }
    catch(e){ showToast(e.message); }
  },
  emergencyDismissBanner(id){ EmergencyState.dismissedIds.add(id); renderEmergencyUi(); },
  async emergencyPoll(){
    if(!AUTH_TOKEN) return;
    try{
      const res = await api('GET','/api/emergency-alerts/active');
      const fetched = res.alerts || [];
      if(!EmergencyState.seeded){
        fetched.forEach(a=>EmergencyState.seenAlertIds.add(a.id));
        EmergencyState.seeded = true;
      } else {
        const brandNew = fetched.filter(a=>!EmergencyState.seenAlertIds.has(a.id));
        fetched.forEach(a=>EmergencyState.seenAlertIds.add(a.id));
        if(brandNew.length){ playChime(); }
      }
      EmergencyState.activeAlerts = fetched;
    }catch(e){ /* non-fatal — banner just stays whatever it was */ }
    renderEmergencyUi();
  },

  /* Badge (Announcements unread + own-department unacknowledged handovers + Phase 2 shared notifications) */
  async opsLoadBadge(){
    try{
      const [annRes, hoRes, notifRes] = await Promise.all([
        api('GET','/api/announcements'),
        api('GET','/api/shift-handovers'),
        api('GET','/api/notifications'),
      ]);
      OpsState.announcements.unread = annRes.unread;
      OpsState.handover.unacknowledgedCount = hoRes.unacknowledgedCount;
      OpsState.unread = (annRes.unread||0) + (hoRes.unacknowledgedCount||0) + (notifRes.unread||0);
      renderMain();
    }catch(e){ /* non-fatal — badge just stays whatever it was */ }
  },

  /* Room QR scan deep-link: /?room_scan=<token> — resolved after login,
     mirroring how the password-reset ?token= link is handled in init(). */
  async opsResolvePendingRoomScan(){
    if(!PendingRoomScanToken) return;
    const token = PendingRoomScanToken; PendingRoomScanToken = null;
    try{
      const res = await api('GET','/api/rooms/scan/'+token);
      showToast('Room '+res.room+' scanned');
      App.opsOpenAttendance(); // lands somewhere useful; full "jump to New Task pre-filled" is a fast-follow
    }catch(e){ showToast(e.message); }
  },
});

/* =========================================================
   BOOTSTRAP
========================================================= */
async function bootAppAfterAuth(){
  await loadConstants();
  await refreshData();
  document.getElementById('loginScreen').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  State.activeTab = 'home';
  renderMain();
  startPolling();
  App.loadDashboardImagePublic(); // sets #hotelBanner's src; falls back to /hotel-bg.jpg on any error
  checkAppVersion(true); // remember which version this page loaded (2026-11)
  refreshPushState();
  try{ const qp = new URLSearchParams(location.search); const al = Number(qp.get('alert')); // opened from a task notification
    if(al){ const d = qp.get('do'); Incoming.pending = (d === 'accept' || d === 'ok') ? { taskId: al, do: d } : null; history.replaceState(null, '', '/'); }
    const pay = Number(qp.get('pay')); // opened from a "payment received" notification
    if(pay && can('payments.view') && App.payOpen){ history.replaceState(null, '', '/'); App.switchTab('payments'); App.payOpen(pay); } }catch(e){}
  loadIncoming();
  App.leaveLoadNotifications(); // populates the LEAVE nav tab's badge count on boot, not just on first visit
  App.opsLoadBadge(); // populates the OPS nav tab's badge count on boot, not just on first visit
  App.emergencyPoll(); // Emergency Alert (Phase 2 #17): picks up any already-active alert immediately on boot
  if(PendingRoomScanToken) App.opsResolvePendingRoomScan();
}

async function init(){
  // A password-reset link looks like /?token=... — check for it before
  // anything else, regardless of whether a session is already logged in,
  // since the link itself is the proof of identity here.
  const urlToken = new URLSearchParams(location.search).get('token');
  if(urlToken){
    ResetTokenValue = urlToken;
    State.loginState = 'resetPassword';
    history.replaceState(null, '', location.pathname);
    renderLogin();
    return;
  }
  // Room QR Code deep link — /?room_scan=<token>. Only meaningful once
  // logged in (the resolve endpoint requires auth, same as every other
  // API call here), so it's just remembered now and resolved from
  // bootAppAfterAuth() once a session exists, mirroring how the
  // password-reset ?token= link above is handled before any auth check.
  const roomScanToken = new URLSearchParams(location.search).get('room_scan');
  if(roomScanToken){
    PendingRoomScanToken = roomScanToken;
    history.replaceState(null, '', location.pathname);
  }
  renderLogin();
  if(!AUTH_TOKEN){ return; }
  try{
    const meRes = await api('GET','/api/me');
    State.me = meRes.user;
    if(State.me.mustChangePassword){
      State.loginState = 'forceChange';
      renderLogin();
      return;
    }
    await bootAppAfterAuth();
  }catch(e){
    AUTH_TOKEN = null;
    localStorage.removeItem('hotelops_token');
    State.loginState = 'login';
    renderLogin();
  }
}

init();
