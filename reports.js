'use strict';
// Admin Reports: Daily / Weekly / Monthly / Yearly / Custom-range summaries
// over the tasks table. Nothing here ever writes to the database — every
// report is a pure read, safely re-runnable for any past period forever.
const fs = require('fs');
const path = require('path');
const SHARED = require('./shared-data');

// Saudi Arabia has used a fixed UTC+3 offset (Arabia Standard Time) with no
// daylight saving since 1968, so "the Riyadh day" can be computed with
// plain arithmetic instead of a timezone database lookup.
const RIYADH_OFFSET_MS = 3 * 60 * 60 * 1000;
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function riyadhDateStr(ms){
  const s = new Date(ms + RIYADH_OFFSET_MS);
  return s.getUTCFullYear() + '-' + String(s.getUTCMonth()+1).padStart(2,'0') + '-' + String(s.getUTCDate()).padStart(2,'0');
}
function todayRiyadhStr(){ return riyadhDateStr(Date.now()); }

// [startMs, endMs) in real UTC epoch ms that correspond to 00:00–24:00 on
// dateStr in Riyadh local time.
function riyadhDayBounds(dateStr){
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr||''));
  if(!m) return null;
  const [, y, mo, d] = m.map(Number);
  const startMs = Date.UTC(y, mo-1, d, 0, 0, 0) - RIYADH_OFFSET_MS;
  return { startMs, endMs: startMs + 24*60*60*1000 };
}
function fmtDateOnly(ms){
  const s = new Date(ms + RIYADH_OFFSET_MS);
  return s.getUTCDate() + ' ' + MONTHS[s.getUTCMonth()] + ' ' + s.getUTCFullYear();
}
function fmtTimeOnly(ms){
  const s = new Date(ms + RIYADH_OFFSET_MS);
  let h = s.getUTCHours();
  const min = String(s.getUTCMinutes()).padStart(2,'0');
  const ap = h>=12 ? 'PM' : 'AM';
  h = h%12; if(h===0) h=12;
  return h+':'+min+' '+ap;
}
// e.g. "21 Aug 2026, 2:35 PM"
function fmtRiyadh(ms){
  if(ms===null || ms===undefined) return null;
  return fmtDateOnly(ms)+', '+fmtTimeOnly(ms);
}
function fmtDuration(mins){
  if(mins === null || mins === undefined) return null;
  if(mins < 60) return mins+' min';
  const h = Math.floor(mins/60), m = mins%60;
  return h+'h'+(m? ' '+m+'m' : '');
}
function dateLabelFor(dateStr){
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if(!m) return dateStr;
  return Number(m[3])+' '+MONTHS[Number(m[2])-1]+' '+m[1];
}

/* ---------------------------------------------------------
   Period resolution — daily / weekly / monthly / yearly / custom, all in
   Riyadh local time. Every helper returns { startMs, endMs, label,
   period }, the exact shape buildReport() expects.
--------------------------------------------------------- */
function riyadhNowParts(){
  const s = new Date(Date.now() + RIYADH_OFFSET_MS);
  return { y:s.getUTCFullYear(), mo:s.getUTCMonth()+1, d:s.getUTCDate() };
}
function addDaysToDateStr(dateStr, days){
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  const [, y, mo, d] = m.map(Number);
  const base = Date.UTC(y, mo-1, d) + days*86400000;
  const s = new Date(base);
  return s.getUTCFullYear()+'-'+String(s.getUTCMonth()+1).padStart(2,'0')+'-'+String(s.getUTCDate()).padStart(2,'0');
}
function weekBoundsFor(dateStr){
  // Monday-start week containing dateStr.
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  const [, y, mo, d] = m.map(Number);
  const jsDay = new Date(Date.UTC(y, mo-1, d)).getUTCDay(); // 0=Sun..6=Sat
  const mondayOffset = jsDay===0 ? -6 : 1-jsDay;
  const mondayStr = addDaysToDateStr(dateStr, mondayOffset);
  const sundayStr = addDaysToDateStr(mondayStr, 6);
  const start = riyadhDayBounds(mondayStr);
  const end = riyadhDayBounds(sundayStr);
  return { startMs: start.startMs, endMs: end.endMs, label: dateLabelFor(mondayStr)+' – '+dateLabelFor(sundayStr) };
}
function monthBoundsFor(year, month){ // month: 1-12
  const firstStr = year+'-'+String(month).padStart(2,'0')+'-01';
  const start = riyadhDayBounds(firstStr);
  const nextMonth = month===12 ? {y:year+1,m:1} : {y:year,m:month+1};
  const nextFirstStr = nextMonth.y+'-'+String(nextMonth.m).padStart(2,'0')+'-01';
  const end = riyadhDayBounds(nextFirstStr);
  return { startMs: start.startMs, endMs: end.startMs, label: MONTHS[month-1]+' '+year };
}
function yearBoundsFor(year){
  const start = riyadhDayBounds(year+'-01-01');
  const end = riyadhDayBounds((year+1)+'-01-01');
  return { startMs: start.startMs, endMs: end.startMs, label: String(year) };
}

function resolvePeriodBounds(period, params){
  params = params || {};
  const now = riyadhNowParts();
  if(period === 'weekly'){
    const dateStr = params.date || todayRiyadhStr();
    if(!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) throw new Error('Invalid date.');
    const b = weekBoundsFor(dateStr);
    return Object.assign({ period, dateForInput: dateStr }, b);
  }
  if(period === 'monthly'){
    const monthStr = params.month || (now.y+'-'+String(now.mo).padStart(2,'0'));
    const m = /^(\d{4})-(\d{2})$/.exec(monthStr);
    if(!m) throw new Error('Invalid month.');
    const b = monthBoundsFor(Number(m[1]), Number(m[2]));
    return Object.assign({ period, dateForInput: monthStr }, b);
  }
  if(period === 'yearly'){
    const year = Number(params.year) || now.y;
    if(!Number.isInteger(year) || year < 2000 || year > 2100) throw new Error('Invalid year.');
    const b = yearBoundsFor(year);
    return Object.assign({ period, dateForInput: String(year) }, b);
  }
  if(period === 'custom'){
    const start = params.start, end = params.end;
    const sb = riyadhDayBounds(start), eb = riyadhDayBounds(end);
    if(!sb || !eb) throw new Error('Invalid date range.');
    if(eb.startMs < sb.startMs) throw new Error('End date must be on or after start date.');
    return { period, startMs: sb.startMs, endMs: eb.endMs, label: dateLabelFor(start)+' – '+dateLabelFor(end), rangeStart: start, rangeEnd: end };
  }
  // default: daily
  const dateStr = params.date || todayRiyadhStr();
  const b = riyadhDayBounds(dateStr);
  if(!b) throw new Error('Invalid date.');
  return { period:'daily', startMs: b.startMs, endMs: b.endMs, label: dateLabelFor(dateStr), dateForInput: dateStr };
}

// Departments whose staff can be assigned operational tasks — used for the
// Employee Performance table. Kept here (not in shared-data.js) because it
// is purely a reporting concern, not a validation rule.
const OPERATIONAL_DEPTS = ['Reception','Housekeeping','Maintenance','Coffee Shop','Laundry'];

/**
 * Build the full report for an arbitrary [startMs,endMs) window (already
 * resolved by resolvePeriodBounds). Scope: every task CREATED inside the
 * window, regardless of its current status — so a task created on the last
 * day of a month but still open keeps showing up in *that month's* report
 * forever, and a report for a past period is always reproducible the same
 * way. Nothing here deletes, mutates, or resets a single task/user row.
 */
function buildReport(db, bounds){
  const { startMs, endMs, label, period } = bounds;
  const rows = db.prepare('SELECT * FROM tasks WHERE created_at >= ? AND created_at < ? ORDER BY created_at ASC')
    .all(startMs, endMs);
  const users = db.prepare('SELECT id, name, department, role FROM users').all();
  const userMap = new Map(users.map(u => [u.id, u]));
  const nameOf = id => id && userMap.has(id) ? userMap.get(id).name : (id || null);
  const now = Date.now();

  const tasks = rows.map(r => {
    const durationMin = r.completed_at ? Math.round((r.completed_at - r.created_at)/60000) : null;
    // Task Timer Logic: use the assignment-based due_at when this task has
    // one (set the moment it was assigned — see server.js). Only tasks
    // created before that feature (no due_at) fall back to the old
    // creation-time + priority-based SLA_MIN calculation.
    const slaMin = SHARED.SLA_MIN[r.priority] || SHARED.SLA_MIN.Normal;
    const isOverdue = r.status !== 'COMPLETED' && (r.due_at ? now > r.due_at : (now - r.created_at) > slaMin*60000);
    return {
      id: r.id, room: r.room, type: r.type, dept: r.dept, priority: r.priority,
      description: r.description || '',
      status: r.status, overdue: isOverdue,
      createdAt: r.created_at,
      createdDateLabel: fmtDateOnly(r.created_at),
      createdTimeLabel: fmtTimeOnly(r.created_at),
      createdAtLabel: fmtRiyadh(r.created_at),
      createdByName: nameOf(r.created_by),
      assignedToId: r.assigned_id,
      assignedToName: r.assigned_id ? nameOf(r.assigned_id) : null,
      completedAt: r.completed_at,
      completedAtLabel: r.completed_at ? fmtRiyadh(r.completed_at) : null,
      completedByName: r.completed_by ? nameOf(r.completed_by) : null,
      durationMin,
      durationLabel: fmtDuration(durationMin),
    };
  });

  const completedTasks = tasks.filter(t => t.status === 'COMPLETED');
  const pendingTasks = tasks.filter(t => t.status === 'NEW');
  const inProgressTasks = tasks.filter(t => t.status === 'ACCEPTED' || t.status === 'IN_PROGRESS');
  const overdueTasks = tasks.filter(t => t.overdue);
  const urgentTasks = tasks.filter(t => t.priority === 'Urgent');
  const total = tasks.length;
  const completionRate = total ? Math.round((completedTasks.length/total)*100) : 0;

  // ---- Department-wise totals ----
  const deptOrder = SHARED.DEPARTMENTS.filter(d => d !== 'Management');
  const departmentWise = deptOrder.map(dept => {
    const list = tasks.filter(t => t.dept === dept);
    return {
      dept,
      total: list.length,
      completed: list.filter(t=>t.status==='COMPLETED').length,
      pending: list.filter(t=>t.status==='NEW').length,
      inProgress: list.filter(t=>t.status==='ACCEPTED'||t.status==='IN_PROGRESS').length,
      overdue: list.filter(t=>t.overdue).length,
    };
  }).filter(d => d.total > 0);

  // ---- Task Type-wise totals ----
  const typeMap = new Map();
  tasks.forEach(t => {
    if(!typeMap.has(t.type)) typeMap.set(t.type, { type:t.type, dept:t.dept, total:0, completed:0 });
    const e = typeMap.get(t.type);
    e.total++;
    if(t.status==='COMPLETED') e.completed++;
  });
  const taskTypeWise = Array.from(typeMap.values()).sort((a,b) => b.total - a.total);

  // ---- Employee performance (Reception/Housekeeping/Maintenance/Coffee Shop) ----
  // Housekeeping Multi-Staff Task Assignment (2026-09): a multi-staff task
  // has assigned_id=NULL (no single owner — see task_assignees), so the
  // plain `t.assignedToId === u.id` filter below only ever catches
  // single-assignee tasks, exactly as before this feature. Each employee's
  // OWN contribution to a multi-staff task is attributed separately here,
  // straight from THEIR OWN task_assignees row status (not the overall task
  // status — one teammate finishing first must count as "completed" in
  // their own personal stats even while the task itself is still
  // IN_PROGRESS waiting on someone else). This only ever grows per-employee
  // personal totals; department-wise/task-type-wise/overall totals above
  // are still purely per-task and completely unaffected.
  const taskIds = rows.map(r => r.id);
  const assigneeRows = taskIds.length
    ? db.prepare(`SELECT * FROM task_assignees WHERE task_id IN (${taskIds.map(()=>'?').join(',')})`).all(...taskIds)
    : [];
  const taskById = new Map(tasks.map(t => [t.id, t]));
  const employeePerformance = users
    .filter(u => OPERATIONAL_DEPTS.includes(u.department))
    .sort((a,b) => a.department.localeCompare(b.department) || a.name.localeCompare(b.name))
    .map(u => {
      const mine = tasks.filter(t => t.assignedToId === u.id);
      const myAssigneeRows = assigneeRows.filter(a => a.user_id === u.id);
      const myMulti = myAssigneeRows.map(a => {
        const t = taskById.get(a.task_id);
        if(!t) return null;
        const personalStatus = a.status === 'COMPLETED' ? 'COMPLETED' : (a.status === 'ACCEPTED' ? 'IN_PROGRESS' : 'NEW');
        return { status: personalStatus, overdue: personalStatus !== 'COMPLETED' && t.overdue };
      }).filter(Boolean);
      return {
        id: u.id, name: u.name, dept: u.department,
        assigned: mine.length + myMulti.length,
        completed: mine.filter(t => t.status==='COMPLETED').length + myMulti.filter(x=>x.status==='COMPLETED').length,
        pending: mine.filter(t => t.status==='NEW').length + myMulti.filter(x=>x.status==='NEW').length,
        inProgress: mine.filter(t => t.status==='ACCEPTED'||t.status==='IN_PROGRESS').length + myMulti.filter(x=>x.status==='IN_PROGRESS').length,
        overdue: mine.filter(t => t.overdue).length + myMulti.filter(x=>x.overdue).length,
      };
    });

  return {
    period, label,
    generatedAt: Date.now(),
    generatedAtLabel: fmtRiyadh(Date.now()),
    total,
    completed: completedTasks.length,
    pending: pendingTasks.length,
    inprogress: inProgressTasks.length,
    overdue: overdueTasks.length,
    urgent: urgentTasks.length,
    completionRate,
    departmentWise, taskTypeWise, employeePerformance,
  };
}

function logoDataUri(){
  try{
    const buf = fs.readFileSync(path.join(__dirname, 'public', 'logo.png'));
    return 'data:image/png;base64,'+buf.toString('base64');
  }catch(e){ return null; }
}

function esc(s){
  if(s===null || s===undefined) return '';
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

module.exports = {
  RIYADH_OFFSET_MS, riyadhDateStr, todayRiyadhStr, riyadhDayBounds,
  fmtRiyadh, fmtDateOnly, fmtTimeOnly, fmtDuration, dateLabelFor,
  resolvePeriodBounds, buildReport,
  logoDataUri, esc,
};
