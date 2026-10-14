'use strict';
// Recurring Tasks (Feature Expansion Plan, Phase 2 #20, 2026-09-20). The
// first background job in this codebase (confirmed by grep before this
// rollout) — ticks via the shared scheduler.js and, when a rule is due,
// inserts a normal row directly into the existing `tasks` table using the
// exact same columns/defaults POST /api/tasks uses for an unassigned task
// (status NEW, no assignee) — so a generated task behaves identically to a
// manually created one in every screen/report that already exists. No
// change to the tasks table, no change to the task-completion/assignment
// code path at all.
//
// A rule still needs a concrete room number (tasks.room is NOT NULL and
// this module intentionally does not touch that constraint) — for a
// property-wide recurring check with no natural single room, the Admin
// picks a representative room (e.g. a common-area/lobby room already in the
// floor plan) exactly as they would when filing that same check manually
// today.
//
// Additive only (CREATE TABLE IF NOT EXISTS).
const { db } = require('./db');
const CONFIG = require('./config');
const SCHEDULER = require('./scheduler');

db.exec(`
CREATE TABLE IF NOT EXISTS recurring_task_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_type TEXT NOT NULL,
  dept TEXT NOT NULL,
  room INTEGER NOT NULL,
  priority TEXT NOT NULL DEFAULT 'Normal',
  frequency TEXT NOT NULL,
  day_of_week INTEGER,
  time_of_day TEXT NOT NULL,
  description_template TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  next_run_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recurring_rules_next_run ON recurring_task_rules(next_run_at);
`);

const FREQUENCIES = ['DAILY', 'WEEKLY'];

function parseTimeOfDay(s){
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(s||''));
  if(!m) return null;
  return { h: Number(m[1]), m: Number(m[2]) };
}
// Computes the next run timestamp strictly after `fromMs`, for the given
// frequency/day-of-week/time-of-day, in server local time.
function computeNextRun(fromMs, frequency, dayOfWeek, timeOfDay){
  const t = parseTimeOfDay(timeOfDay);
  if(!t) return null;
  const d = new Date(fromMs);
  d.setSeconds(0, 0);
  d.setHours(t.h, t.m, 0, 0);
  if(frequency === 'WEEKLY'){
    const targetDow = Number(dayOfWeek);
    while(d.getDay() !== targetDow || d.getTime() <= fromMs){
      d.setDate(d.getDate() + 1);
    }
  } else {
    // DAILY
    if(d.getTime() <= fromMs) d.setDate(d.getDate() + 1);
  }
  return d.getTime();
}

function ruleObj(r){
  return {
    id:r.id, taskType:r.task_type, dept:r.dept, room:r.room, priority:r.priority, frequency:r.frequency,
    dayOfWeek:r.day_of_week, timeOfDay:r.time_of_day, descriptionTemplate:r.description_template || '',
    active: !!r.active, nextRunAt:r.next_run_at, createdBy:r.created_by, createdAt:r.created_at,
  };
}
function create({ taskType, room, priority, frequency, dayOfWeek, timeOfDay, descriptionTemplate, createdBy }){
  const taskTypeRow = CONFIG.findEnabledTaskType(taskType);
  if(!taskTypeRow) return { error:'Invalid task type.' };
  if(!CONFIG.isValidRoom(Number(room))) return { error:'Invalid room number.' };
  if(!FREQUENCIES.includes(frequency)) return { error:'Frequency must be DAILY or WEEKLY.' };
  if(frequency === 'WEEKLY' && !(Number.isInteger(Number(dayOfWeek)) && dayOfWeek >= 0 && dayOfWeek <= 6)){
    return { error:'A day of week (0-6) is required for a WEEKLY rule.' };
  }
  const nextRunAt = computeNextRun(Date.now(), frequency, frequency === 'WEEKLY' ? Number(dayOfWeek) : null, timeOfDay);
  if(!nextRunAt) return { error:'Time of day must be in HH:MM (24-hour) format.' };
  const now = Date.now();
  const info = db.prepare(`INSERT INTO recurring_task_rules
    (task_type,dept,room,priority,frequency,day_of_week,time_of_day,description_template,active,next_run_at,created_by,created_at)
    VALUES (?,?,?,?,?,?,?,?,1,?,?,?)`)
    .run(taskType, taskTypeRow.category, Number(room), priority === 'Urgent' ? 'Urgent' : 'Normal', frequency,
      frequency === 'WEEKLY' ? Number(dayOfWeek) : null, timeOfDay, descriptionTemplate ? String(descriptionTemplate).slice(0,2000) : null,
      nextRunAt, createdBy, now);
  return { rule: ruleObj(db.prepare('SELECT * FROM recurring_task_rules WHERE id=?').get(info.lastInsertRowid)) };
}
function listAll(){
  return db.prepare('SELECT * FROM recurring_task_rules ORDER BY created_at DESC').all().map(ruleObj);
}
function setActive(id, active){
  const row = db.prepare('SELECT * FROM recurring_task_rules WHERE id=?').get(id);
  if(!row) return { error:'Rule not found.', code:404 };
  db.prepare('UPDATE recurring_task_rules SET active=? WHERE id=?').run(active?1:0, id);
  return { rule: ruleObj(db.prepare('SELECT * FROM recurring_task_rules WHERE id=?').get(id)) };
}
function remove(id){
  const row = db.prepare('SELECT * FROM recurring_task_rules WHERE id=?').get(id);
  if(!row) return { error:'Rule not found.', code:404 };
  db.prepare('DELETE FROM recurring_task_rules WHERE id=?').run(id);
  return { ok:true };
}

// Scheduler tick: for every active rule whose next_run_at has passed,
// creates a normal unassigned task row (identical shape to a manually
// created one — see server.js POST /api/tasks) and advances next_run_at.
function tick(){
  const now = Date.now();
  const due = db.prepare('SELECT * FROM recurring_task_rules WHERE active=1 AND next_run_at<=?').all(now);
  const insertTask = db.prepare(`INSERT INTO tasks (room,type,dept,priority,description,status,created_by,created_at)
    VALUES (?,?,?,?,?,'NEW',?,?)`);
  due.forEach(rule => {
    insertTask.run(rule.room, rule.task_type, rule.dept, rule.priority,
      rule.description_template || `Recurring task: ${rule.task_type}`, rule.created_by, now);
    const next = computeNextRun(now, rule.frequency, rule.day_of_week, rule.time_of_day);
    db.prepare('UPDATE recurring_task_rules SET next_run_at=? WHERE id=?').run(next, rule.id);
  });
}
SCHEDULER.registerTick('recurring-tasks', tick);

module.exports = { FREQUENCIES, computeNextRun, create, listAll, setActive, remove, tick, ruleObj };