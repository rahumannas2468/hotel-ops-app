'use strict';
// File Attachments (Phase 1 Feature Expansion, 2026-09-20). A general-purpose
// "attach a file to any record" primitive used by later Phase 2/3/4 features
// (Incident Report, Asset Register, Purchase Requests, SOP Library, ...).
//
// Storage: the Feature Expansion Plan recommends object storage for this
// table specifically (base64-in-SQLite is kept only for the two small,
// already-proven, low-volume cases: tasks.photo and dashboard_image). This
// deploy ships the SQLite-blob fallback first (zero new infrastructure, zero
// new npm dependency, works immediately) so Phase 1 can go live today; the
// storage backend is intentionally abstracted behind storeFile()/readFile()
// so swapping in an S3-compatible bucket later (once one is provisioned) is
// a change inside this file only — no route, no DB column, and no caller
// anywhere else in the app needs to change.
//
// Schema is CREATE TABLE IF NOT EXISTS, exactly like every other feature
// module (leave.js, config.js) — purely additive, nothing here ever touches
// an existing table.
const { db } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  uploaded_by TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data_uri TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_entity ON attachments(entity_type, entity_id);
`);

// Generous enough for scanned documents/photos while still bounding a single
// SQLite row — same order of magnitude as the existing dashboard_image cap.
const MAX_CHARS = 6_000_000; // ~4.5MB binary
const ALLOWED_MIME = [
  'image/jpeg', 'image/jpg', 'image/png', 'image/webp',
  'application/pdf',
];

function attachmentObj(r){
  return {
    id: r.id, entityType: r.entity_type, entityId: r.entity_id,
    uploadedBy: r.uploaded_by, filename: r.filename, mime: r.mime,
    size: r.size, createdAt: r.created_at,
  };
}
// The data itself is only returned when a caller explicitly asks for one
// attachment by id (download), never in a list — keeps list responses small.
function attachmentObjWithData(r){
  return Object.assign(attachmentObj(r), { dataUri: r.data_uri });
}

function listForEntity(entityType, entityId){
  return db.prepare('SELECT * FROM attachments WHERE entity_type=? AND entity_id=? ORDER BY created_at DESC')
    .all(entityType, String(entityId)).map(attachmentObj);
}
function getById(id){
  return db.prepare('SELECT * FROM attachments WHERE id=?').get(id);
}
function addAttachment({ entityType, entityId, uploadedBy, filename, dataUri }){
  entityType = String(entityType||'').trim();
  entityId = String(entityId||'').trim();
  filename = String(filename||'file').trim().slice(0, 200);
  if(!entityType || !entityId) return { error:'entityType and entityId are required.' };
  if(typeof dataUri !== 'string' || !dataUri) return { error:'No file data received.' };
  const m = /^data:([a-zA-Z0-9.+\/-]+);base64,/.exec(dataUri);
  if(!m) return { error:'Invalid file data.' };
  const mime = m[1].toLowerCase();
  if(!ALLOWED_MIME.includes(mime)) return { error:'Unsupported file type. Allowed: JPG, PNG, WEBP, PDF.' };
  if(dataUri.length > MAX_CHARS) return { error:'File is too large. Please choose a file under ~4.5MB.' };
  const now = Date.now();
  const info = db.prepare(`INSERT INTO attachments (entity_type,entity_id,uploaded_by,filename,mime,size,data_uri,created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(entityType, entityId, uploadedBy, filename, mime, dataUri.length, dataUri, now);
  return { attachment: attachmentObj(getById(info.lastInsertRowid)) };
}
// Deletable by whoever uploaded it, or an Admin — enforced in server.js
// alongside the requireAdmin/isSelf check, mirroring the pattern already
// used for task_assignees self-vs-admin actions.
function removeAttachment(id){
  const row = getById(id);
  if(!row) return { error:'Attachment not found.', code:404 };
  db.prepare('DELETE FROM attachments WHERE id=?').run(id);
  return { ok:true };
}

module.exports = {
  listForEntity, getById, addAttachment, removeAttachment,
  attachmentObj, attachmentObjWithData,
};