'use strict';
// Incident Report (Feature Expansion Plan, Phase 2 #11, 2026-09-20). A
// lightweight, org-wide register any operational role can file from a
// "Report Incident" quick-action — deliberately separate from the tasks
// table (an incident isn't assigned/accepted/completed the way a task is;
// it's opened and later resolved). Evidence photos/documents reuse the
// Attachments module (#26) with entityType='incident'. A High severity
// incident pushes immediately to Manager + Owner/Admin via the shared
// notify.js module (Phase 2's generalized version of leave.js's
// notify/notifyRole pattern).
//
// Additive only (CREATE TABLE IF NOT EXISTS).
const { db } = require('./db');
const NOTIFY = require('./notify');

db.exec(`
CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'Low',
  description TEXT NOT NULL,
  reported_by TEXT NOT NULL,
  dept TEXT NOT NULL,
  location TEXT,
  status TEXT NOT NULL DEFAULT 'OPEN',
  resolved_at INTEGER,
  resolved_by TEXT,
  resolution_note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status);
CREATE INDEX IF NOT EXISTS idx_incidents_created ON incidents(created_at);
`);

const SEVERITIES = ['Low', 'Medium', 'High'];

function incidentObj(r){
  return {
    id:r.id, type:r.type, severity:r.severity, description:r.description, reportedBy:r.reported_by, dept:r.dept,
    location:r.location || '', status:r.status, resolvedAt:r.resolved_at, resolvedBy:r.resolved_by,
    resolutionNote:r.resolution_note || '', createdAt:r.created_at,
  };
}
function create({ type, severity, description, reportedBy, dept, location }){
  type = String(type||'').trim().slice(0, 100);
  description = String(description||'').trim().slice(0, 2000);
  severity = SEVERITIES.includes(severity) ? severity : 'Low';
  if(!type) return { error:'Incident type is required.' };
  if(!description) return { error:'A description is required.' };
  const now = Date.now();
  const info = db.prepare(`INSERT INTO incidents (type,severity,description,reported_by,dept,location,status,created_at)
    VALUES (?,?,?,?,?,?,'OPEN',?)`).run(type, severity, description, reportedBy, dept, location ? String(location).slice(0,200) : null, now);
  const row = db.prepare('SELECT * FROM incidents WHERE id=?').get(info.lastInsertRowid);
  if(severity === 'High'){
    NOTIFY.notifyRole('Manager', 'incident', `High-severity incident reported (${type}) in ${dept}.`, { refType:'incident', refId:row.id, severity:'high', excludeUserId: reportedBy });
    NOTIFY.notifyRole('Owner / Admin', 'incident', `High-severity incident reported (${type}) in ${dept}.`, { refType:'incident', refId:row.id, severity:'high', excludeUserId: reportedBy });
  }
  return { incident: incidentObj(row) };
}
function listAll({ dept, status, from, to } = {}){
  let sql = 'SELECT * FROM incidents WHERE 1=1';
  const args = [];
  if(dept){ sql += ' AND dept=?'; args.push(dept); }
  if(status){ sql += ' AND status=?'; args.push(status); }
  if(from){ sql += ' AND created_at>=?'; args.push(Number(from)); }
  if(to){ sql += ' AND created_at<=?'; args.push(Number(to)); }
  sql += ' ORDER BY created_at DESC';
  return db.prepare(sql).all(...args).map(incidentObj);
}
function resolve(id, resolvedBy, note){
  const row = db.prepare('SELECT * FROM incidents WHERE id=?').get(id);
  if(!row) return { error:'Incident not found.', code:404 };
  if(row.status === 'RESOLVED') return { error:'Incident is already resolved.', code:409 };
  db.prepare(`UPDATE incidents SET status='RESOLVED', resolved_at=?, resolved_by=?, resolution_note=? WHERE id=?`)
    .run(Date.now(), resolvedBy, note ? String(note).slice(0,1000) : null, id);
  return { incident: incidentObj(db.prepare('SELECT * FROM incidents WHERE id=?').get(id)) };
}
// Incidents by type/department/month reporting view.
function breakdown({ from, to } = {}){
  const rows = listAll({ from, to });
  const byType = {}, byDept = {}, byMonth = {};
  rows.forEach(r => {
    byType[r.type] = (byType[r.type]||0) + 1;
    byDept[r.dept] = (byDept[r.dept]||0) + 1;
    const month = new Date(r.createdAt).toISOString().slice(0,7);
    byMonth[month] = (byMonth[month]||0) + 1;
  });
  const toSorted = obj => Object.entries(obj).map(([k,count]) => ({ key:k, count })).sort((a,b) => b.count - a.count);
  return { byType: toSorted(byType), byDept: toSorted(byDept), byMonth: toSorted(byMonth) };
}

module.exports = { SEVERITIES, create, listAll, resolve, breakdown, incidentObj };