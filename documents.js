'use strict';
// Document Expiry Reminder (Phase 1 Feature Expansion, 2026-09-20). Tracks
// any expiring document (staff ID/Iqama, contract, license, insurance,
// warranty, ...) and surfaces what's due soon. No scheduler needed for this
// MVP — "due soon" is a passive query evaluated whenever the Admin screen
// loads, exactly as scoped in the Feature Expansion Plan.
//
// Additive only (CREATE TABLE IF NOT EXISTS).
const { db } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS tracked_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_type TEXT NOT NULL,
  subject_id TEXT,
  doc_name TEXT NOT NULL,
  expiry_date TEXT NOT NULL,
  reminder_days_before INTEGER NOT NULL DEFAULT 30,
  notes TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tracked_documents_expiry ON tracked_documents(expiry_date);
`);

function isValidDateStr(s){ return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(s + 'T00:00:00Z').getTime()); }

function documentObj(r){
  return {
    id:r.id, subjectType:r.subject_type, subjectId:r.subject_id || null,
    docName:r.doc_name, expiryDate:r.expiry_date, reminderDaysBefore:r.reminder_days_before,
    notes:r.notes || '', createdBy:r.created_by, createdAt:r.created_at,
  };
}
function create({ subjectType, subjectId, docName, expiryDate, reminderDaysBefore, notes, createdBy }){
  subjectType = String(subjectType||'').trim();
  docName = String(docName||'').trim().slice(0, 200);
  if(!subjectType) return { error:'Subject type is required.' };
  if(!docName) return { error:'Document name is required.' };
  if(!isValidDateStr(expiryDate)) return { error:'A valid expiry date (YYYY-MM-DD) is required.' };
  const days = Number.isFinite(Number(reminderDaysBefore)) && Number(reminderDaysBefore) >= 0 ? Number(reminderDaysBefore) : 30;
  const now = Date.now();
  const info = db.prepare(`INSERT INTO tracked_documents
    (subject_type,subject_id,doc_name,expiry_date,reminder_days_before,notes,created_by,created_at)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(subjectType, subjectId ? String(subjectId) : null, docName, expiryDate, days, notes ? String(notes).slice(0,1000) : null, createdBy, now);
  return { document: documentObj(db.prepare('SELECT * FROM tracked_documents WHERE id=?').get(info.lastInsertRowid)) };
}
function update(id, { docName, expiryDate, reminderDaysBefore, notes }){
  const row = db.prepare('SELECT * FROM tracked_documents WHERE id=?').get(id);
  if(!row) return { error:'Document not found.', code:404 };
  const name = docName != null ? String(docName).trim().slice(0,200) : row.doc_name;
  const expiry = expiryDate != null ? expiryDate : row.expiry_date;
  if(!isValidDateStr(expiry)) return { error:'A valid expiry date (YYYY-MM-DD) is required.', code:400 };
  const days = reminderDaysBefore != null ? Number(reminderDaysBefore) : row.reminder_days_before;
  db.prepare('UPDATE tracked_documents SET doc_name=?, expiry_date=?, reminder_days_before=?, notes=? WHERE id=?')
    .run(name, expiry, days, notes != null ? String(notes).slice(0,1000) : row.notes, id);
  return { document: documentObj(db.prepare('SELECT * FROM tracked_documents WHERE id=?').get(id)) };
}
function remove(id){
  const row = db.prepare('SELECT * FROM tracked_documents WHERE id=?').get(id);
  if(!row) return { error:'Document not found.', code:404 };
  db.prepare('DELETE FROM tracked_documents WHERE id=?').run(id);
  return { ok:true };
}
function listAll(){
  return db.prepare('SELECT * FROM tracked_documents ORDER BY expiry_date ASC').all().map(documentObj);
}
// "Due soon" = expiry_date is within reminder_days_before days from today
// (or already past). todayStr is a YYYY-MM-DD string, consistent with how
// leave.js treats "today" elsewhere in this app.
function listDueSoon(todayStr){
  const today = new Date(todayStr + 'T00:00:00Z');
  return listAll().filter(d => {
    const expiry = new Date(d.expiryDate + 'T00:00:00Z');
    const daysUntil = Math.round((expiry - today) / 86400000);
    return daysUntil <= d.reminderDaysBefore;
  }).sort((a,b) => a.expiryDate < b.expiryDate ? -1 : 1);
}

module.exports = { create, update, remove, listAll, listDueSoon, documentObj };