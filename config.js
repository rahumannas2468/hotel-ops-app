'use strict';
// Server/admin-controlled operational configuration: Floors, Rooms, Task
// Types (grouped into the 4 fixed categories) and Dashboard Card display
// settings. This is the layer that used to be the static shared-data.js —
// moving it into the database (instead of a source file) is what lets an
// Owner/Admin add a floor, rename a task type, or hide a dashboard card
// from inside the app, with the change reaching every installed device
// (web + the mobile wrapper, since both read the same live /api/constants)
// instantly and with **no new app-store release**.
//
// Schema is created with CREATE TABLE IF NOT EXISTS (additive only, exactly
// like db.js) and every table is seeded from the exact values that were
// already live in shared-data.js **only if the table is empty** — so this
// migration is a no-op on behavior: the first boot after this deploy
// produces identical floors/rooms/task types/dashboard cards to what was
// already in production, and nothing in users/tasks/sessions is touched.
const { db } = require('./db');
const SHARED = require('./shared-data');

// node:sqlite's DatabaseSync has no .transaction() helper (that is a
// better-sqlite3-only API) — this wraps a block of statements in a plain
// BEGIN/COMMIT (rolling back on error) using the same db handle.
function withTransaction(fn){
  db.exec('BEGIN');
  try{ fn(); db.exec('COMMIT'); }
  catch(e){ db.exec('ROLLBACK'); throw e; }
}

db.exec(`
CREATE TABLE IF NOT EXISTS floors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS rooms (
  number INTEGER PRIMARY KEY,
  floor_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS task_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS dashboard_cards (
  key TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  visible INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL
);
-- Single-row table (id is always 1) holding the Admin-uploaded Home/Dashboard
-- hero photo (NAS UI Redesign, 2026-09). Stored as a base64 data: URI
-- directly in SQLite — the exact same proven pattern already used for task
-- completion photos (tasks.photo) — so it lives on the same persistent
-- Railway volume as the rest of the database (HOTEL_DB_PATH) and survives a
-- redeploy/restart with zero new infrastructure. Absent/NULL means "no
-- Admin-uploaded image yet" — the frontend then falls back to the bundled
-- default /hotel-bg.jpg shipped in public/, never an empty screen.
CREATE TABLE IF NOT EXISTS dashboard_image (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data_uri TEXT,
  mime TEXT,
  updated_at INTEGER,
  updated_by TEXT
);
`);

// task_types.sla_min: added via guarded ALTER TABLE (Task Timer Logic,
// 2026-09) — every Task Type gets an Admin-editable "Expected Completion
// Time" in minutes. Existing rows get the DEFAULT (30) the first time this
// runs; Admin can then edit each type's value from Task Type Management.
const taskTypeCols = db.prepare("PRAGMA table_info(task_types)").all().map(c => c.name);
if(!taskTypeCols.includes('sla_min')){
  db.exec('ALTER TABLE task_types ADD COLUMN sla_min INTEGER NOT NULL DEFAULT 30');
}

/* ---------------------------------------------------------
   One-time seed from the values already live in shared-data.js —
   only runs the first time each table is empty.
--------------------------------------------------------- */
(function seedFloorsAndRooms(){
  const count = db.prepare('SELECT COUNT(*) c FROM floors').get().c;
  if(count > 0) return;
  const insFloor = db.prepare('INSERT INTO floors (id,name,sort_order,enabled) VALUES (?,?,?,1)');
  const insRoom = db.prepare('INSERT INTO rooms (number,floor_id,enabled) VALUES (?,?,1)');
  withTransaction(() => {
    SHARED.FLOORS.forEach((f, i) => {
      insFloor.run(f.id, f.name, i);
      f.rooms.forEach(r => insRoom.run(r, f.id));
    });
  });
})();

(function seedTaskTypes(){
  const count = db.prepare('SELECT COUNT(*) c FROM task_types').get().c;
  if(count > 0) return;
  const ins = db.prepare('INSERT INTO task_types (name,category,sort_order,enabled) VALUES (?,?,?,1)');
  withTransaction(() => {
    SHARED.TASK_TYPES.forEach((t, i) => ins.run(t.name, t.dept, i));
  });
})();
// Laundry (2026-10): databases seeded before the Laundry department existed
// get its one task type added once. Additive only — nothing else is touched,
// and if an admin later renames or disables it, it is never re-added.
(function addLaundryTaskType(){
  if(db.prepare("SELECT 1 FROM task_types WHERE category='Laundry'").get()) return;
  if(db.prepare("SELECT 1 FROM task_types WHERE name='Laundry Service'").get()) return;
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order),-1) m FROM task_types').get().m;
  db.prepare("INSERT INTO task_types (name,category,sort_order,enabled) VALUES ('Laundry Service','Laundry',?,1)").run(maxOrder + 1);
})();

const DASHBOARD_CARD_DEFAULTS = [
  { key:'total', displayName:'Total' },
  { key:'completed', displayName:'Completed' },
  { key:'pending', displayName:'Pending' },
  { key:'inprogress', displayName:'In Progress' },
  { key:'overdue', displayName:'Overdue' },
  { key:'urgent', displayName:'Urgent' },
];
const DASHBOARD_CARD_KEYS = DASHBOARD_CARD_DEFAULTS.map(c => c.key);

(function seedDashboardCards(){
  const count = db.prepare('SELECT COUNT(*) c FROM dashboard_cards').get().c;
  if(count > 0) return;
  const ins = db.prepare('INSERT INTO dashboard_cards (key,display_name,visible,sort_order) VALUES (?,?,1,?)');
  withTransaction(() => {
    DASHBOARD_CARD_DEFAULTS.forEach((c, i) => ins.run(c.key, c.displayName, i));
  });
})();

// Ensures the single row (id=1) exists so later UPDATEs always have a row
// to target — mirrors the report_settings "INSERT OR IGNORE" pattern in
// db.js. Leaves data_uri NULL until an Admin actually uploads an image.
db.prepare('INSERT OR IGNORE INTO dashboard_image (id, data_uri, mime, updated_at, updated_by) VALUES (1, NULL, NULL, NULL, NULL)').run();

/* ---------------------------------------------------------
   Floors & Rooms
--------------------------------------------------------- */
// Public shape — identical to the old static shared-data.js FLOORS array
// (rooms as a plain array of numbers) so /api/constants and every existing
// frontend consumer (getFloor(), the New Task floor tabs, task filters)
// keep working with zero changes. Disabled floors/rooms are simply left
// out — nothing downstream needs to know "disabled" is a concept.
function listFloorsPublic(){
  const floors = db.prepare('SELECT * FROM floors WHERE enabled=1 ORDER BY sort_order').all();
  const roomsByFloor = db.prepare('SELECT number, floor_id FROM rooms WHERE enabled=1 ORDER BY number').all();
  return floors.map(f => ({
    id: f.id, name: f.name,
    rooms: roomsByFloor.filter(r => r.floor_id === f.id).map(r => r.number),
  }));
}
function listAllEnabledRoomNumbers(){
  return db.prepare('SELECT number FROM rooms WHERE enabled=1').all().map(r => r.number);
}
function isValidRoom(number){
  const row = db.prepare('SELECT 1 FROM rooms WHERE number=? AND enabled=1').get(number);
  return !!row;
}
// Admin shape — every floor/room, enabled or not, plus the raw fields the
// management UI needs to edit.
function listFloorsAdmin(){
  const floors = db.prepare('SELECT * FROM floors ORDER BY sort_order').all();
  const rooms = db.prepare('SELECT * FROM rooms ORDER BY number').all();
  return floors.map(f => ({
    id: f.id, name: f.name, sortOrder: f.sort_order, enabled: !!f.enabled,
    rooms: rooms.filter(r => r.floor_id === f.id).map(r => ({ number:r.number, enabled: !!r.enabled })),
  }));
}
function nextFloorId(){
  const rows = db.prepare("SELECT id FROM floors WHERE id LIKE 'F%'").all();
  let max = 0;
  rows.forEach(r => { const n = parseInt(String(r.id).slice(1), 10); if(!isNaN(n) && n>max) max = n; });
  return 'F' + (max + 1);
}
function addFloor(name){
  const id = nextFloorId();
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order),-1) m FROM floors').get().m;
  db.prepare('INSERT INTO floors (id,name,sort_order,enabled) VALUES (?,?,?,1)').run(id, name, maxOrder+1);
  return db.prepare('SELECT * FROM floors WHERE id=?').get(id);
}
function renameFloor(id, name){
  const row = db.prepare('SELECT * FROM floors WHERE id=?').get(id);
  if(!row) return null;
  db.prepare('UPDATE floors SET name=? WHERE id=?').run(name, id);
  return db.prepare('SELECT * FROM floors WHERE id=?').get(id);
}
function setFloorEnabled(id, enabled){
  const row = db.prepare('SELECT * FROM floors WHERE id=?').get(id);
  if(!row) return null;
  db.prepare('UPDATE floors SET enabled=? WHERE id=?').run(enabled?1:0, id);
  return db.prepare('SELECT * FROM floors WHERE id=?').get(id);
}
function reorderFloors(idsInOrder){
  const existing = db.prepare('SELECT id FROM floors').all().map(r=>r.id);
  if(!Array.isArray(idsInOrder) || idsInOrder.length !== existing.length) return false;
  if(!existing.every(id => idsInOrder.includes(id))) return false;
  const upd = db.prepare('UPDATE floors SET sort_order=? WHERE id=?');
  withTransaction(() => { idsInOrder.forEach((id,i) => upd.run(i, id)); });
  return true;
}
function addRoom(number, floorId){
  number = Number(number);
  if(!Number.isInteger(number) || number <= 0) return { error:'Invalid room number.' };
  const floor = db.prepare('SELECT * FROM floors WHERE id=?').get(floorId);
  if(!floor) return { error:'Floor not found.' };
  const exists = db.prepare('SELECT 1 FROM rooms WHERE number=?').get(number);
  if(exists) return { error:'That room number already exists.' };
  db.prepare('INSERT INTO rooms (number,floor_id,enabled) VALUES (?,?,1)').run(number, floorId);
  return { room: db.prepare('SELECT * FROM rooms WHERE number=?').get(number) };
}
function renameRoomNumber(oldNumber, newNumber){
  oldNumber = Number(oldNumber); newNumber = Number(newNumber);
  const row = db.prepare('SELECT * FROM rooms WHERE number=?').get(oldNumber);
  if(!row) return { error:'Room not found.' };
  if(!Number.isInteger(newNumber) || newNumber <= 0) return { error:'Invalid room number.' };
  if(newNumber !== oldNumber && db.prepare('SELECT 1 FROM rooms WHERE number=?').get(newNumber)){
    return { error:'That room number already exists.' };
  }
  db.prepare('UPDATE rooms SET number=? WHERE number=?').run(newNumber, oldNumber);
  return { room: db.prepare('SELECT * FROM rooms WHERE number=?').get(newNumber) };
}
function setRoomFloor(number, floorId){
  number = Number(number);
  const row = db.prepare('SELECT * FROM rooms WHERE number=?').get(number);
  if(!row) return { error:'Room not found.' };
  const floor = db.prepare('SELECT * FROM floors WHERE id=?').get(floorId);
  if(!floor) return { error:'Floor not found.' };
  db.prepare('UPDATE rooms SET floor_id=? WHERE number=?').run(floorId, number);
  return { room: db.prepare('SELECT * FROM rooms WHERE number=?').get(number) };
}
function setRoomEnabled(number, enabled){
  number = Number(number);
  const row = db.prepare('SELECT * FROM rooms WHERE number=?').get(number);
  if(!row) return null;
  db.prepare('UPDATE rooms SET enabled=? WHERE number=?').run(enabled?1:0, number);
  return db.prepare('SELECT * FROM rooms WHERE number=?').get(number);
}

/* ---------------------------------------------------------
   Task Types
--------------------------------------------------------- */
function listTaskTypesPublic(){
  return db.prepare('SELECT name, category, sla_min FROM task_types WHERE enabled=1 ORDER BY sort_order')
    .all().map(r => ({ name:r.name, dept:r.category, slaMin:r.sla_min }));
}
function findEnabledTaskType(name){
  return db.prepare('SELECT * FROM task_types WHERE name=? AND enabled=1').get(name);
}
function listTaskTypesAdmin(){
  return db.prepare('SELECT * FROM task_types ORDER BY sort_order').all().map(r => ({
    id:r.id, name:r.name, category:r.category, sortOrder:r.sort_order, enabled: !!r.enabled, slaMin:r.sla_min,
  }));
}
// Validates and normalizes an "Expected Completion Time" (minutes) value;
// falls back to `fallback` (a positive integer) when not supplied/invalid.
function normalizeSlaMin(slaMin, fallback){
  if(slaMin === undefined || slaMin === null || slaMin === ''){
    return { value: fallback };
  }
  const n = Number(slaMin);
  if(!Number.isFinite(n) || n <= 0 || Math.round(n) !== n){
    return { error:'Expected Completion Time must be a whole number of minutes greater than 0.' };
  }
  return { value: n };
}
function addTaskType(name, category, slaMin){
  name = String(name||'').trim();
  if(!name) return { error:'Task type name is required.' };
  if(!SHARED.TASK_CATEGORIES.includes(category)) return { error:'Invalid category.' };
  if(db.prepare('SELECT 1 FROM task_types WHERE name=?').get(name)) return { error:'That task type already exists.' };
  const slaResult = normalizeSlaMin(slaMin, 30);
  if(slaResult.error) return { error: slaResult.error };
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order),-1) m FROM task_types').get().m;
  const info = db.prepare('INSERT INTO task_types (name,category,sort_order,enabled,sla_min) VALUES (?,?,?,1,?)').run(name, category, maxOrder+1, slaResult.value);
  return { taskType: db.prepare('SELECT * FROM task_types WHERE id=?').get(info.lastInsertRowid) };
}
function updateTaskType(id, { name, category, slaMin }){
  const row = db.prepare('SELECT * FROM task_types WHERE id=?').get(id);
  if(!row) return { error:'Task type not found.' };
  name = String(name||'').trim();
  if(!name) return { error:'Task type name is required.' };
  if(!SHARED.TASK_CATEGORIES.includes(category)) return { error:'Invalid category.' };
  const dup = db.prepare('SELECT id FROM task_types WHERE name=? AND id<>?').get(name, id);
  if(dup) return { error:'That task type name is already used.' };
  // Editing a Task Type's default SLA never retroactively changes tasks
  // already assigned — those keep the sla_min_snapshot captured on the
  // tasks row itself at the moment they were assigned (see server.js).
  const slaResult = normalizeSlaMin(slaMin, row.sla_min);
  if(slaResult.error) return { error: slaResult.error };
  db.prepare('UPDATE task_types SET name=?, category=?, sla_min=? WHERE id=?').run(name, category, slaResult.value, id);
  return { taskType: db.prepare('SELECT * FROM task_types WHERE id=?').get(id) };
}
function setTaskTypeEnabled(id, enabled){
  const row = db.prepare('SELECT * FROM task_types WHERE id=?').get(id);
  if(!row) return null;
  db.prepare('UPDATE task_types SET enabled=? WHERE id=?').run(enabled?1:0, id);
  return db.prepare('SELECT * FROM task_types WHERE id=?').get(id);
}
function reorderTaskTypes(idsInOrder){
  const existing = db.prepare('SELECT id FROM task_types').all().map(r=>r.id);
  if(!Array.isArray(idsInOrder) || idsInOrder.length !== existing.length) return false;
  const idsNum = idsInOrder.map(Number);
  if(!existing.every(id => idsNum.includes(id))) return false;
  const upd = db.prepare('UPDATE task_types SET sort_order=? WHERE id=?');
  withTransaction(() => { idsNum.forEach((id,i) => upd.run(i, id)); });
  return true;
}

/* ---------------------------------------------------------
   Dashboard Cards
   Only display_name / visible / sort_order are ever editable — the 6 keys
   themselves (and therefore what each card MEANS and how its number is
   calculated) are fixed in code and can never be added to, removed, or
   renamed via the API. See server.js computeCardStats() for where the
   actual numbers come from (always the live tasks table, never admin input).
--------------------------------------------------------- */
function listDashboardCardsPublic(){
  return db.prepare('SELECT key, display_name FROM dashboard_cards WHERE visible=1 ORDER BY sort_order')
    .all().map(r => ({ key:r.key, displayName:r.display_name }));
}
function listDashboardCardsAdmin(){
  return db.prepare('SELECT * FROM dashboard_cards ORDER BY sort_order').all().map(r => ({
    key:r.key, displayName:r.display_name, visible: !!r.visible, sortOrder:r.sort_order,
  }));
}
function saveDashboardCards(cards){
  if(!Array.isArray(cards) || cards.length !== DASHBOARD_CARD_KEYS.length) return { error:'Must provide all 6 dashboard cards.' };
  const keys = cards.map(c => c.key);
  if(!DASHBOARD_CARD_KEYS.every(k => keys.includes(k)) || new Set(keys).size !== keys.length){
    return { error:'Dashboard card keys cannot be added, removed, or renamed.' };
  }
  for(const c of cards){
    if(!c.displayName || !String(c.displayName).trim()) return { error:'Every card needs a display name.' };
  }
  const upd = db.prepare('UPDATE dashboard_cards SET display_name=?, visible=?, sort_order=? WHERE key=?');
  withTransaction(() => {
    cards.forEach((c, i) => upd.run(String(c.displayName).trim(), c.visible?1:0, i, c.key));
  });
  return { cards: listDashboardCardsAdmin() };
}

/* ---------------------------------------------------------
   Dashboard Image (Admin-controlled Home hero photo)
   Read by every authenticated user (staff are read-only); written only
   through the Owner/Admin-gated PUT route in server.js. See the
   CREATE TABLE comment above for why this uses the base64-in-SQLite
   pattern instead of localStorage or a filesystem/volume path.
--------------------------------------------------------- */
const DASHBOARD_IMAGE_ALLOWED_MIME = ['image/jpeg', 'image/jpg', 'image/png'];
const DASHBOARD_IMAGE_MAX_CHARS = 6_000_000; // ~4.5MB binary — generous for a hero photo, well under the 8MB request body cap

function getDashboardImage(){
  const row = db.prepare('SELECT data_uri, mime, updated_at, updated_by FROM dashboard_image WHERE id=1').get();
  if(!row || !row.data_uri) return null;
  return { dataUri: row.data_uri, mime: row.mime, updatedAt: row.updated_at, updatedBy: row.updated_by };
}
// Validates the data: URI's declared mime type and overall size before
// ever writing it — an oversized or wrong-type upload is rejected outright
// (400) rather than silently truncated, since truncating an image (unlike
// truncating a task-completion photo) would just corrupt it.
function setDashboardImage(dataUri, updatedBy){
  if(typeof dataUri !== 'string' || !dataUri) return { error:'No image data received.' };
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,/.exec(dataUri);
  if(!m) return { error:'Invalid image data.' };
  const mime = m[1].toLowerCase();
  if(!DASHBOARD_IMAGE_ALLOWED_MIME.includes(mime)) return { error:'Only JPG and PNG images are allowed.' };
  if(dataUri.length > DASHBOARD_IMAGE_MAX_CHARS) return { error:'Image is too large. Please choose a smaller file (max ~4MB).' };
  const now = Date.now();
  db.prepare('UPDATE dashboard_image SET data_uri=?, mime=?, updated_at=?, updated_by=? WHERE id=1').run(dataUri, mime, now, updatedBy);
  return { image: getDashboardImage() };
}

module.exports = {
  DASHBOARD_CARD_KEYS,
  listFloorsPublic, listAllEnabledRoomNumbers, isValidRoom, listFloorsAdmin,
  addFloor, renameFloor, setFloorEnabled, reorderFloors,
  addRoom, renameRoomNumber, setRoomFloor, setRoomEnabled,
  listTaskTypesPublic, findEnabledTaskType, listTaskTypesAdmin,
  addTaskType, updateTaskType, setTaskTypeEnabled, reorderTaskTypes,
  listDashboardCardsPublic, listDashboardCardsAdmin, saveDashboardCards,
  getDashboardImage, setDashboardImage,
};
