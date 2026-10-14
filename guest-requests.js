'use strict';
// Guest Request Categories (Feature Expansion Plan, Phase 2 #28, 2026-09-20).
// Mirrors config.js's proven Admin-editable task_types pattern exactly
// (add/rename-by-recreate/enable-disable/reorder via sort_order) rather than
// inventing a new CRUD shape. A Reception-originated guest request (any
// task) can optionally be tagged with one of these categories — purely a
// reporting/filter tag, the same relationship complaints.js's
// complaint_category has to the Guest Complaint task type. No new task
// lifecycle, no new permission model.
//
// tasks.guest_request_category: added via guarded ALTER TABLE, the same
// pattern complaints.js/db.js already use — nullable, so every existing
// task row is completely unaffected.
const { db } = require('./db');

function withTransaction(fn){
  db.exec('BEGIN');
  try{ fn(); db.exec('COMMIT'); }
  catch(e){ db.exec('ROLLBACK'); throw e; }
}

db.exec(`
CREATE TABLE IF NOT EXISTS guest_request_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1
);
`);

const taskCols = db.prepare("PRAGMA table_info(tasks)").all().map(c => c.name);
if(!taskCols.includes('guest_request_category')){
  db.exec('ALTER TABLE tasks ADD COLUMN guest_request_category TEXT');
}

function categoryObj(r){ return { id:r.id, name:r.name, sortOrder:r.sort_order, enabled: !!r.enabled }; }

function listPublic(){
  return db.prepare('SELECT name FROM guest_request_categories WHERE enabled=1 ORDER BY sort_order').all().map(r => r.name);
}
function listAdmin(){
  return db.prepare('SELECT * FROM guest_request_categories ORDER BY sort_order').all().map(categoryObj);
}
function addCategory(name){
  name = String(name||'').trim();
  if(!name) return { error:'Category name is required.' };
  if(db.prepare('SELECT 1 FROM guest_request_categories WHERE name=?').get(name)) return { error:'That category already exists.' };
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order),-1) m FROM guest_request_categories').get().m;
  const info = db.prepare('INSERT INTO guest_request_categories (name,sort_order,enabled) VALUES (?,?,1)').run(name, maxOrder+1);
  return { category: categoryObj(db.prepare('SELECT * FROM guest_request_categories WHERE id=?').get(info.lastInsertRowid)) };
}
function setCategoryEnabled(id, enabled){
  const row = db.prepare('SELECT * FROM guest_request_categories WHERE id=?').get(id);
  if(!row) return null;
  db.prepare('UPDATE guest_request_categories SET enabled=? WHERE id=?').run(enabled?1:0, id);
  return categoryObj(db.prepare('SELECT * FROM guest_request_categories WHERE id=?').get(id));
}

// Optional tag applied at task-creation time — only ever set when the
// caller sends it, exactly like complaints.js's normalizeComplaintFields().
function normalizeGuestRequestCategory(body){
  const cat = body && body.guestRequestCategory ? String(body.guestRequestCategory).slice(0, 100) : null;
  return cat;
}
function requestVolumeByCategory({ from, to } = {}){
  let sql = `SELECT guest_request_category cat, COUNT(*) count FROM tasks WHERE guest_request_category IS NOT NULL`;
  const args = [];
  if(from){ sql += ' AND created_at>=?'; args.push(Number(from)); }
  if(to){ sql += ' AND created_at<=?'; args.push(Number(to)); }
  sql += ' GROUP BY guest_request_category ORDER BY count DESC';
  return db.prepare(sql).all(...args).map(r => ({ category:r.cat, count:r.count }));
}

module.exports = { listPublic, listAdmin, addCategory, setCategoryEnabled, normalizeGuestRequestCategory, requestVolumeByCategory };