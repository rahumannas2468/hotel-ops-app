'use strict';
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword, genTempPassword } = require('./auth');

// Configurable so a persistent volume path can be supplied in production
// (e.g. HOTEL_DB_PATH=/data/hotel.db) instead of the app's own folder.
const DB_PATH = process.env.HOTEL_DB_PATH
  ? path.resolve(process.env.HOTEL_DB_PATH)
  : path.join(__dirname, 'hotel.db');
const db = new DatabaseSync(DB_PATH);

// WAL mode: readers don't block writers and vice versa (safe for this
// app's concurrency level) and it's what makes a hot, consistent backup
// via VACUUM INTO (see scripts/backup.js) possible without stopping the server.
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  department TEXT NOT NULL,
  title TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  must_change_password INTEGER NOT NULL DEFAULT 1,
  reset_requested INTEGER NOT NULL DEFAULT 0,
  on_call_eligible INTEGER NOT NULL DEFAULT 0,
  on_call INTEGER NOT NULL DEFAULT 0,
  last_login INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS shifts (
  user_id TEXT NOT NULL,
  day_index INTEGER NOT NULL,
  start TEXT,
  end TEXT,
  PRIMARY KEY (user_id, day_index)
);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room INTEGER NOT NULL,
  type TEXT NOT NULL,
  dept TEXT NOT NULL,
  priority TEXT NOT NULL,
  description TEXT,
  assigned_id TEXT,
  status TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  accepted_at INTEGER,
  accepted_by TEXT,
  started_at INTEGER,
  completed_at INTEGER,
  completed_by TEXT,
  completion_note TEXT,
  photo TEXT,
  checklist TEXT,
  checklist_result TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Single-row table (id is always 1) holding the Owner/Admin's Daily
-- Operations Report email configuration. Added via CREATE TABLE IF NOT
-- EXISTS so it appears alongside existing production data on first boot
-- after this deploy without touching users/tasks/sessions at all.
-- last_sent_date (a Riyadh YYYY-MM-DD string) is the dedup key the future
-- scheduler will use so a Railway restart near the send time can't result
-- in the same day's report going out twice.
CREATE TABLE IF NOT EXISTS report_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  recipient_email TEXT,
  delivery_time TEXT NOT NULL DEFAULT '23:59',
  last_sent_date TEXT,
  last_sent_at INTEGER,
  updated_at INTEGER,
  updated_by TEXT
);

-- Password-reset link tracking. Only a SHA-256 hash of each token is ever
-- stored (never the raw token, same principle as password_hash) so a
-- database read alone can't be used to reset anyone's password. A row is
-- single-use (used_at gets set the moment it's redeemed) and expires 30
-- minutes after creation, both enforced in server.js at redemption time.
CREATE TABLE IF NOT EXISTS password_resets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_password_resets_token_hash ON password_resets(token_hash);

-- Housekeeping Multi-Staff Task Assignment (2026-09). Purely additive: no
-- ALTER on the existing tasks table at all, so every historical task row
-- (single-assignee, using tasks.assigned_id) is completely untouched and
-- keeps working exactly as before. A task only gets rows here when it was
-- created (or later staffed up) with 2+ employees selected — see server.js.
-- Each row tracks ONE employee's own participation in ONE task through its
-- own lifecycle: ASSIGNED -> ACCEPTED -> COMPLETED. The task-level timer
-- (tasks.assigned_at/due_at/sla_min_snapshot) is unaffected by any of this —
-- it still starts once, at task creation/staffing time, exactly like the
-- existing single-assignee flow, and is never reset by an individual
-- employee's accept/complete.
CREATE TABLE IF NOT EXISTS task_assignees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ASSIGNED',
  assigned_at INTEGER,
  accepted_at INTEGER,
  completed_at INTEGER,
  completion_note TEXT,
  UNIQUE(task_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_task_assignees_task ON task_assignees(task_id);
CREATE INDEX IF NOT EXISTS idx_task_assignees_user ON task_assignees(user_id);
`);

db.prepare(`INSERT OR IGNORE INTO report_settings (id, enabled, delivery_time) VALUES (1, 0, '23:59')`).run();

// users.email: added via ALTER TABLE (guarded, so this only ever runs
// once per database) rather than in the CREATE TABLE above, because the
// users table already exists in production with real accounts — this
// pattern adds the column without touching a single existing row.
const userCols = db.prepare("PRAGMA table_info(users)").all().map(c => c.name);
if(!userCols.includes('email')){
  db.exec('ALTER TABLE users ADD COLUMN email TEXT');
}

// tasks.assigned_at / due_at / sla_min_snapshot: added via guarded ALTER
// TABLE (Task Timer Logic, 2026-09) so existing historical rows are never
// touched or deleted. New logic: the "working" timer starts the moment an
// employee is assigned (assigned_at), due_at = assigned_at + the Task
// Type's Expected Completion Time (minutes) snapshotted at that exact
// moment onto sla_min_snapshot — so a later Admin edit to a Task Type's
// default SLA never retroactively changes an already-assigned task's due
// time. Old started_at/accepted_at columns are left in place, untouched,
// purely for historical/legacy rows created before this change.
const taskCols = db.prepare("PRAGMA table_info(tasks)").all().map(c => c.name);
if(!taskCols.includes('assigned_at')){
  db.exec('ALTER TABLE tasks ADD COLUMN assigned_at INTEGER');
}
if(!taskCols.includes('due_at')){
  db.exec('ALTER TABLE tasks ADD COLUMN due_at INTEGER');
}
if(!taskCols.includes('sla_min_snapshot')){
  db.exec('ALTER TABLE tasks ADD COLUMN sla_min_snapshot INTEGER');
}

function sh(start, end){ return { start, end }; }
const OFF = null;

const SEED_USERS = [
  { id:'nasser', name:'Nasser Ahmad', username:'nasser', role:'Owner / Admin', department:'Management', title:'Owner / Admin',
    schedule:[sh('09:00','18:00'),sh('09:00','18:00'),sh('09:00','18:00'),sh('09:00','18:00'),sh('09:00','18:00'),OFF,OFF] },
  { id:'saudi', name:'SaUdi', username:'saudi', role:'Reception', department:'Reception',
    schedule:[sh('15:00','23:00'),sh('15:00','23:00'),sh('15:00','23:00'),sh('15:00','23:00'),sh('15:00','23:00'),OFF,sh('15:00','23:00')] },
  { id:'turkey', name:'Turkey', username:'turkey', role:'Reception', department:'Reception',
    schedule:[sh('16:00','19:00'),sh('16:00','19:00'),OFF,sh('07:00','15:00'),sh('07:00','15:00'),sh('07:00','15:00'),sh('07:00','15:00')] },
  { id:'amnah', name:'Amnah Mam', username:'amnah', role:'Reception', department:'Reception',
    schedule:[sh('07:00','15:00'),sh('07:00','15:00'),sh('07:00','15:00'),sh('10:00','17:00'),sh('10:00','17:00'),sh('15:00','23:00'),OFF] },
  { id:'omer', name:'Adwani Omer', username:'omer', role:'Reception', department:'Reception',
    schedule:[sh('23:00','07:00'),OFF,OFF,sh('23:00','07:00'),sh('23:00','07:00'),sh('23:00','07:00'),sh('23:00','07:00')] },
  { id:'abdulhalim', name:'Abdulhalim', username:'abdulhalim', role:'Housekeeping', department:'Housekeeping',
    schedule:[sh('07:00','16:00'),sh('07:00','16:00'),sh('07:00','16:00'),sh('07:00','16:00'),sh('07:00','16:00'),OFF,sh('07:00','16:00')] },
  { id:'ridoy', name:'Al amin Ridoy', username:'ridoy', role:'Housekeeping', department:'Housekeeping',
    schedule:[sh('07:00','16:00'),sh('07:00','16:00'),OFF,sh('07:00','16:00'),sh('07:00','16:00'),sh('07:00','16:00'),sh('07:00','16:00')] },
  { id:'rane', name:'Rane Nas Islam', username:'rane', role:'Housekeeping', department:'Housekeeping',
    schedule:[sh('15:00','00:00'),sh('15:00','00:00'),sh('15:00','00:00'),OFF,sh('15:00','00:00'),sh('15:00','00:00'),sh('15:00','00:00')] },
  { id:'juwel', name:'Juwel Mia', username:'juwel', role:'Housekeeping', department:'Housekeeping',
    schedule:[sh('15:00','00:00'),OFF,sh('15:00','00:00'),sh('15:00','00:00'),sh('15:00','00:00'),sh('15:00','00:00'),sh('15:00','00:00')] },
  { id:'lalmia', name:'Md Lal Mia', username:'lalmia', role:'Housekeeping', department:'Housekeeping',
    schedule:[sh('22:00','07:00'),sh('22:00','07:00'),sh('22:00','07:00'),sh('22:00','07:00'),OFF,sh('22:00','07:00'),sh('22:00','07:00')] },
  { id:'reyad', name:'MD Reyad', username:'reyad', role:'Housekeeping', department:'Housekeeping',
    schedule:[sh('22:00','07:00'),sh('22:00','07:00'),sh('22:00','07:00'),sh('22:00','07:00'),sh('22:00','07:00'),sh('22:00','07:00'),OFF] },
  { id:'rahuman', name:'RAHUMAN', username:'rahuman', role:'Maintenance', department:'Maintenance', onCallEligible:true,
    schedule:[sh('07:00','16:00'),sh('07:00','16:00'),sh('07:00','16:00'),OFF,sh('07:00','16:00'),sh('07:00','16:00'),sh('07:00','16:00')] },
  { id:'sumon', name:'SUMON', username:'sumon', role:'Maintenance', department:'Maintenance', onCallEligible:true,
    schedule:[sh('15:00','00:00'),sh('15:00','00:00'),sh('15:00','00:00'),sh('15:00','00:00'),OFF,sh('15:00','00:00'),sh('15:00','00:00')] },
  { id:'ahmad', name:'Ahmad', username:'ahmad', role:'Accounts', department:'Accounts',
    schedule:[sh('09:00','17:00'),sh('09:00','17:00'),sh('09:00','17:00'),sh('09:00','17:00'),sh('09:00','17:00'),OFF,OFF] },
];

// Production hardening note: earlier prototype builds of this app seeded
// every account with the SAME hardcoded temporary password
// ('Temp-1234'), which is fine for a disposable local demo but is a real
// credential-stuffing risk once the app is reachable from the public
// internet — anyone could guess it before an employee's first login. Each
// seeded account now gets its own randomly generated temp password (same
// mechanism already used for accounts Admin creates later), printed once
// to the server console / INITIAL_CREDENTIALS.txt on first boot only.

function seedIfEmpty(){
  const countRow = db.prepare('SELECT COUNT(*) AS c FROM users').get();
  if(countRow.c > 0) return { seeded:false, credentials:[] };

  const insertUser = db.prepare(`INSERT INTO users
    (id,name,username,password_hash,role,department,title,status,must_change_password,reset_requested,on_call_eligible,on_call,last_login,created_at)
    VALUES (?,?,?,?,?,?,?,?,1,0,?,0,NULL,?)`);
  const insertShift = db.prepare(`INSERT INTO shifts (user_id, day_index, start, end) VALUES (?,?,?,?)`);

  const credentials = [];
  const now = Date.now();
  for(const u of SEED_USERS){
    const tempPassword = genTempPassword();
    const hash = hashPassword(tempPassword);
    insertUser.run(u.id, u.name, u.username, hash, u.role, u.department, u.title || null, 'ACTIVE', u.onCallEligible?1:0, now);
    u.schedule.forEach((s, i) => insertShift.run(u.id, i, s ? s.start : null, s ? s.end : null));
    credentials.push({ username:u.username, tempPassword, name:u.name, role:u.role });
  }

  seedSampleTasks();
  return { seeded:true, credentials };
}

function ago(min){ return Date.now() - min*60000; }

function seedSampleTasks(){
  const insertTask = db.prepare(`INSERT INTO tasks
    (room,type,dept,priority,description,assigned_id,status,created_by,created_at,accepted_at,accepted_by,started_at,completed_at,completed_by,completion_note,photo,checklist,checklist_result)
    VALUES (@room,@type,@dept,@priority,@description,@assigned_id,@status,@created_by,@created_at,@accepted_at,@accepted_by,@started_at,@completed_at,@completed_by,@completion_note,@photo,@checklist,@checklist_result)`);

  const rows = [
    { room:107, type:'AC Problem', dept:'Maintenance', priority:'Urgent', description:'Guest says AC is not cooling.', assigned_id:'rahuman', status:'IN_PROGRESS', created_by:'saudi', created_at:ago(12), accepted_at:ago(10), accepted_by:'rahuman', started_at:ago(8), completed_at:null, completed_by:null, completion_note:null, photo:null, checklist:null, checklist_result:null },
    { room:205, type:'Extra Towels', dept:'Housekeeping', priority:'Normal', description:'Guest requested 2 extra towels.', assigned_id:'abdulhalim', status:'NEW', created_by:'amnah', created_at:ago(7), accepted_at:null, accepted_by:null, started_at:null, completed_at:null, completed_by:null, completion_note:null, photo:null, checklist:null, checklist_result:null },
    { room:312, type:'Food Delivery', dept:'Housekeeping', priority:'Normal', description:'Room service order delivery.', assigned_id:'reyad', status:'COMPLETED', created_by:'turkey', created_at:ago(160), accepted_at:ago(158), accepted_by:'reyad', started_at:ago(155), completed_at:ago(140), completed_by:'reyad', completion_note:'Delivered to guest, tray placed inside room.', photo:null, checklist:null, checklist_result:null },
    { room:404, type:'Water Problem', dept:'Maintenance', priority:'Urgent', description:'Water leak reported near bathroom sink.', assigned_id:'sumon', status:'NEW', created_by:'saudi', created_at:ago(19), accepted_at:null, accepted_by:null, started_at:null, completed_at:null, completed_by:null, completion_note:null, photo:null, checklist:null, checklist_result:null },
    { room:103, type:'Checkout Check', dept:'Housekeeping', priority:'Normal', description:'Guest checked out, inspect room.', assigned_id:'ridoy', status:'COMPLETED', created_by:'amnah', created_at:ago(200), accepted_at:ago(198), accepted_by:'ridoy', started_at:ago(190), completed_at:ago(170), completed_by:'ridoy', completion_note:'Room clear for checkout.', photo:null, checklist: JSON.stringify({roomCondition:true,minibar:true,towels:true,linen:true,damage:true,lostFound:true,bathroom:true}), checklist_result:'CLEAR' },
    { room:208, type:'Guest Complaint', dept:'Reception', priority:'Normal', description:'Guest complains about noise from hallway.', assigned_id:null, status:'NEW', created_by:'amnah', created_at:ago(34), accepted_at:null, accepted_by:null, started_at:null, completed_at:null, completed_by:null, completion_note:null, photo:null, checklist:null, checklist_result:null },
    { room:105, type:'Food Delivery', dept:'Housekeeping', priority:'Normal', description:'Outside food arrived for guest.', assigned_id:'juwel', status:'NEW', created_by:'saudi', created_at:ago(4), accepted_at:null, accepted_by:null, started_at:null, completed_at:null, completed_by:null, completion_note:null, photo:null, checklist:null, checklist_result:null },
    { room:211, type:'Room Cleaning', dept:'Housekeeping', priority:'Normal', description:'Daily room cleaning requested.', assigned_id:'rane', status:'IN_PROGRESS', created_by:'turkey', created_at:ago(25), accepted_at:ago(23), accepted_by:'rane', started_at:ago(20), completed_at:null, completed_by:null, completion_note:null, photo:null, checklist:null, checklist_result:null },
    { room:310, type:'Electrical Problem', dept:'Maintenance', priority:'Urgent', description:'Room light socket sparking.', assigned_id:'rahuman', status:'NEW', created_by:'amnah', created_at:ago(3), accepted_at:null, accepted_by:null, started_at:null, completed_at:null, completed_by:null, completion_note:null, photo:null, checklist:null, checklist_result:null },
    { room:109, type:'TV Problem', dept:'Maintenance', priority:'Normal', description:'TV has no signal.', assigned_id:null, status:'NEW', created_by:'saudi', created_at:ago(10), accepted_at:null, accepted_by:null, started_at:null, completed_at:null, completed_by:null, completion_note:null, photo:null, checklist:null, checklist_result:null },
    { room:213, type:'Room Check', dept:'Housekeeping', priority:'Normal', description:'Manager requested room inspection.', assigned_id:'lalmia', status:'COMPLETED', created_by:'nasser', created_at:ago(90), accepted_at:ago(88), accepted_by:'lalmia', started_at:ago(85), completed_at:ago(60), completed_by:'lalmia', completion_note:'Room in good condition, no issues.', photo:null, checklist:null, checklist_result:null },
    { room:402, type:'Internet / Wi-Fi Problem', dept:'Maintenance', priority:'Normal', description:'Guest cannot connect to Wi-Fi.', assigned_id:'sumon', status:'IN_PROGRESS', created_by:'turkey', created_at:ago(40), accepted_at:ago(38), accepted_by:'sumon', started_at:ago(35), completed_at:null, completed_by:null, completion_note:null, photo:null, checklist:null, checklist_result:null },
    { room:306, type:'Guest Complaint', dept:'Housekeeping', priority:'Normal', description:'Guest says room was not cleaned properly.', assigned_id:'abdulhalim', status:'ACCEPTED', created_by:'amnah', created_at:ago(15), accepted_at:ago(13), accepted_by:'abdulhalim', started_at:null, completed_at:null, completed_by:null, completion_note:null, photo:null, checklist:null, checklist_result:null },
    { room:112, type:'Extra Pillow', dept:'Housekeeping', priority:'Normal', description:'Guest requested 2 extra pillows.', assigned_id:null, status:'NEW', created_by:'saudi', created_at:ago(2), accepted_at:null, accepted_by:null, started_at:null, completed_at:null, completed_by:null, completion_note:null, photo:null, checklist:null, checklist_result:null },
    { room:303, type:'Room Service Delivery', dept:'Housekeeping', priority:'Normal', description:'Breakfast tray delivery.', assigned_id:'reyad', status:'COMPLETED', created_by:'omer', created_at:ago(55), accepted_at:ago(53), accepted_by:'reyad', started_at:ago(50), completed_at:ago(45), completed_by:'reyad', completion_note:'Delivered on time.', photo:null, checklist:null, checklist_result:null },
    { room:406, type:'Lost & Found', dept:'Housekeeping', priority:'Normal', description:'Guest left phone charger in room, found by housekeeping.', assigned_id:'rane', status:'COMPLETED', created_by:'nasser', created_at:ago(120), accepted_at:ago(118), accepted_by:'rane', started_at:ago(115), completed_at:ago(100), completed_by:'rane', completion_note:'Item logged and stored at reception.', photo:null, checklist:null, checklist_result:null },
  ];
  rows.forEach(r => insertTask.run(r));
}

module.exports = { db, seedIfEmpty };
