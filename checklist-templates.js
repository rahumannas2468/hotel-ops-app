'use strict';
// Room Inspection Checklist (Feature Expansion Plan, Phase 2 #8, 2026-09-20).
// The checkout-inspection checklist already existed (POST
// /api/tasks/:id/checklist in server.js, added earlier alongside Task Timer
// Logic) and already stores whatever `items` object the client sends as
// JSON — it never enforced a hardcoded shape server-side, so no server.js
// change was even required to "accept dynamic item IDs". What was actually
// hardcoded was the CLIENT: public/app.js rendered a fixed 7-item list. This
// module gives an Admin a real, editable template (add/remove/reorder
// items) that the client now renders instead of that fixed list — and,
// critically, ships a DEFAULT_ITEMS fallback identical to the old hardcoded
// list, so a database with zero configured templates (i.e. every existing
// production install, right after this deploy) renders exactly the same
// checklist as before. Nothing breaks until an Admin actively configures a
// template.
//
// Additive only (CREATE TABLE IF NOT EXISTS).
const { db } = require('./db');

function withTransaction(fn){
  db.exec('BEGIN');
  try{ fn(); db.exec('COMMIT'); }
  catch(e){ db.exec('ROLLBACK'); throw e; }
}

db.exec(`
CREATE TABLE IF NOT EXISTS checklist_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS checklist_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id INTEGER NOT NULL,
  item_key TEXT NOT NULL,
  label TEXT NOT NULL,
  sort_order INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_checklist_items_template ON checklist_items(template_id);
`);

// The exact 7 items the old hardcoded checklist used in production —
// preserved verbatim as the zero-configuration fallback.
const DEFAULT_ITEMS = [
  { key:'roomCondition', label:'Room condition acceptable' },
  { key:'minibar', label:'Minibar checked/restocked' },
  { key:'towels', label:'Towels present and clean' },
  { key:'linen', label:'Linen changed' },
  { key:'damage', label:'No damage found' },
  { key:'lostFound', label:'Checked for lost & found items' },
  { key:'bathroom', label:'Bathroom cleaned and stocked' },
];

function itemObj(r){ return { id:r.id, key:r.item_key, label:r.label, sortOrder:r.sort_order }; }
function templateObj(r){
  const items = db.prepare('SELECT * FROM checklist_items WHERE template_id=? ORDER BY sort_order').all(r.id).map(itemObj);
  return { id:r.id, name:r.name, active: !!r.active, createdAt:r.created_at, items };
}

function listAdmin(){
  return db.prepare('SELECT * FROM checklist_templates ORDER BY created_at').all().map(templateObj);
}
function createTemplate(name){
  name = String(name||'').trim();
  if(!name) return { error:'Template name is required.' };
  const info = db.prepare('INSERT INTO checklist_templates (name,active,created_at) VALUES (?,0,?)').run(name, Date.now());
  return { template: templateObj(db.prepare('SELECT * FROM checklist_templates WHERE id=?').get(info.lastInsertRowid)) };
}
function deleteTemplate(id){
  const row = db.prepare('SELECT * FROM checklist_templates WHERE id=?').get(id);
  if(!row) return { error:'Template not found.', code:404 };
  withTransaction(() => {
    db.prepare('DELETE FROM checklist_items WHERE template_id=?').run(id);
    db.prepare('DELETE FROM checklist_templates WHERE id=?').run(id);
  });
  return { ok:true };
}
// Exactly one active template at a time — activating one deactivates every
// other, so getActiveItems() below never has to pick among several.
function setActive(id){
  const row = db.prepare('SELECT * FROM checklist_templates WHERE id=?').get(id);
  if(!row) return { error:'Template not found.', code:404 };
  withTransaction(() => {
    db.prepare('UPDATE checklist_templates SET active=0').run();
    db.prepare('UPDATE checklist_templates SET active=1 WHERE id=?').run(id);
  });
  return { template: templateObj(db.prepare('SELECT * FROM checklist_templates WHERE id=?').get(id)) };
}
function addItem(templateId, key, label){
  const tmpl = db.prepare('SELECT * FROM checklist_templates WHERE id=?').get(templateId);
  if(!tmpl) return { error:'Template not found.', code:404 };
  key = String(key||'').trim().replace(/[^a-zA-Z0-9_]/g, '');
  label = String(label||'').trim().slice(0, 200);
  if(!key || !label) return { error:'Item key and label are required.', code:400 };
  if(db.prepare('SELECT 1 FROM checklist_items WHERE template_id=? AND item_key=?').get(templateId, key)){
    return { error:'That item key already exists on this template.', code:400 };
  }
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order),-1) m FROM checklist_items WHERE template_id=?').get(templateId).m;
  db.prepare('INSERT INTO checklist_items (template_id,item_key,label,sort_order) VALUES (?,?,?,?)').run(templateId, key, label, maxOrder+1);
  return { template: templateObj(tmpl) };
}
function removeItem(itemId){
  const row = db.prepare('SELECT * FROM checklist_items WHERE id=?').get(itemId);
  if(!row) return { error:'Item not found.', code:404 };
  db.prepare('DELETE FROM checklist_items WHERE id=?').run(itemId);
  return { template: templateObj(db.prepare('SELECT * FROM checklist_templates WHERE id=?').get(row.template_id)) };
}
// What the checkout-inspection UI actually renders: the active template's
// items, or DEFAULT_ITEMS when no template has ever been activated.
function getActiveItems(){
  const active = db.prepare('SELECT * FROM checklist_templates WHERE active=1').get();
  if(!active) return DEFAULT_ITEMS;
  const items = db.prepare('SELECT * FROM checklist_items WHERE template_id=? ORDER BY sort_order').all(active.id).map(itemObj);
  return items.length ? items.map(i => ({ key:i.key, label:i.label })) : DEFAULT_ITEMS;
}

module.exports = { DEFAULT_ITEMS, listAdmin, createTemplate, deleteTemplate, setActive, addItem, removeItem, getActiveItems };