'use strict';
// SLA Escalation Rules (Feature Expansion Plan, Phase 2 #21, 2026-09-20).
// Reads the existing Task Timer/SLA snapshot fields (tasks.due_at, added by
// the earlier Task Timer Logic change) — this module adds no columns to
// tasks and never touches the SLA snapshot logic itself. It only watches
// for tasks that go past a configured number of minutes overdue and fires a
// one-time notification (via the shared notify.js) to the configured role,
// using the shared scheduler.js tick also used by Recurring Tasks (#20).
//
// task_escalations exists purely to make each (task, rule) escalation
// fire exactly once — without it, every tick after the threshold is
// crossed would re-notify the same still-overdue task.
//
// Additive only (CREATE TABLE IF NOT EXISTS).
const { db } = require('./db');
const SHARED = require('./shared-data');
const NOTIFY = require('./notify');
const SCHEDULER = require('./scheduler');

db.exec(`
CREATE TABLE IF NOT EXISTS escalation_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_type TEXT,
  minutes_overdue INTEGER NOT NULL,
  escalate_to_role TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS task_escalations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  rule_id INTEGER NOT NULL,
  escalated_at INTEGER NOT NULL,
  UNIQUE(task_id, rule_id)
);
`);

function ruleObj(r){
  return { id:r.id, taskType:r.task_type || null, minutesOverdue:r.minutes_overdue, escalateToRole:r.escalate_to_role, active: !!r.active, createdAt:r.created_at };
}
function create({ taskType, minutesOverdue, escalateToRole }){
  const minutes = Number(minutesOverdue);
  if(!Number.isFinite(minutes) || minutes <= 0) return { error:'Minutes overdue must be a positive number.' };
  if(!SHARED.ROLES.includes(escalateToRole)) return { error:'Invalid role.' };
  const now = Date.now();
  const info = db.prepare(`INSERT INTO escalation_rules (task_type,minutes_overdue,escalate_to_role,active,created_at)
    VALUES (?,?,?,1,?)`).run(taskType ? String(taskType) : null, minutes, escalateToRole, now);
  return { rule: ruleObj(db.prepare('SELECT * FROM escalation_rules WHERE id=?').get(info.lastInsertRowid)) };
}
function listAll(){
  return db.prepare('SELECT * FROM escalation_rules ORDER BY created_at DESC').all().map(ruleObj);
}
function setActive(id, active){
  const row = db.prepare('SELECT * FROM escalation_rules WHERE id=?').get(id);
  if(!row) return { error:'Rule not found.', code:404 };
  db.prepare('UPDATE escalation_rules SET active=? WHERE id=?').run(active?1:0, id);
  return { rule: ruleObj(db.prepare('SELECT * FROM escalation_rules WHERE id=?').get(id)) };
}
function remove(id){
  const row = db.prepare('SELECT * FROM escalation_rules WHERE id=?').get(id);
  if(!row) return { error:'Rule not found.', code:404 };
  db.prepare('DELETE FROM escalation_rules WHERE id=?').run(id);
  return { ok:true };
}
// Escalation frequency by task type/department reporting view.
function escalationLog(limit){
  const cap = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  return db.prepare(`SELECT te.*, t.type as task_type, t.dept as dept, er.escalate_to_role as escalate_to_role
    FROM task_escalations te
    JOIN tasks t ON t.id = te.task_id
    JOIN escalation_rules er ON er.id = te.rule_id
    ORDER BY te.escalated_at DESC LIMIT ?`).all(cap)
    .map(r => ({ taskId:r.task_id, ruleId:r.rule_id, taskType:r.task_type, dept:r.dept, escalateToRole:r.escalate_to_role, escalatedAt:r.escalated_at }));
}

// Scheduler tick: for every active rule, find tasks past that rule's
// threshold (not yet completed, due_at set — i.e. currently assigned/timed)
// that haven't already been escalated under this exact rule, notify the
// configured role once, and record it so it never re-fires for that pair.
function tick(){
  const now = Date.now();
  const rules = db.prepare('SELECT * FROM escalation_rules WHERE active=1').all();
  const alreadyStmt = db.prepare('SELECT 1 FROM task_escalations WHERE task_id=? AND rule_id=?');
  const insertEsc = db.prepare('INSERT INTO task_escalations (task_id,rule_id,escalated_at) VALUES (?,?,?)');
  rules.forEach(rule => {
    let sql = `SELECT * FROM tasks WHERE status<>'COMPLETED' AND due_at IS NOT NULL AND due_at<=?`;
    const args = [now - rule.minutes_overdue * 60000];
    if(rule.task_type){ sql += ' AND type=?'; args.push(rule.task_type); }
    const overdueTasks = db.prepare(sql).all(...args);
    overdueTasks.forEach(task => {
      if(alreadyStmt.get(task.id, rule.id)) return;
      NOTIFY.notifyRole(rule.escalate_to_role, 'sla_escalation',
        `Task #${task.id} (${task.type}, room ${task.room}) is more than ${rule.minutes_overdue} min overdue.`,
        { refType:'task', refId:task.id, severity:'high' });
      insertEsc.run(task.id, rule.id, now);
    });
  });
}
SCHEDULER.registerTick('sla-escalation', tick);

module.exports = { create, listAll, setActive, remove, escalationLog, tick, ruleObj };