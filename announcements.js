'use strict';
// Announcements / Notice Board (Phase 1 Feature Expansion, 2026-09-20).
// Owner/Admin (org-wide) or Manager (their own department only) publish a
// notice; every active staff member sees it on Home. Unread tracking is a
// tiny per-user "last read" timestamp rather than a fan-out notifications
// table — an announcement is read once it's been seen, there's no per-user
// per-announcement state worth keeping beyond that single timestamp.
//
// Additive only (CREATE TABLE IF NOT EXISTS).
const { db } = require('./db');
const PERMS = require('./permissions'); // announcements.org_wide (Owner / Admin by default)

db.exec(`
CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  dept_scope TEXT,
  created_by TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_announcements_created ON announcements(created_at);

CREATE TABLE IF NOT EXISTS announcement_reads (
  user_id TEXT PRIMARY KEY,
  last_read_at INTEGER NOT NULL
);
`);

function announcementObj(r){
  return {
    id:r.id, title:r.title, body:r.body, deptScope:r.dept_scope || null,
    createdBy:r.created_by, pinned: !!r.pinned, expiresAt:r.expires_at, createdAt:r.created_at,
  };
}

// Visible = not expired, and either org-wide (deptScope null) or scoped to
// the viewer's own department. Owner/Admin sees everything (org-wide view
// for management, mirroring how Admin sees all task departments).
function listVisible(user){
  const now = Date.now();
  let sql = 'SELECT * FROM announcements WHERE (expires_at IS NULL OR expires_at > ?)';
  const args = [now];
  if(!PERMS.can(user, 'announcements.org_wide')){
    sql += ' AND (dept_scope IS NULL OR dept_scope = ?)';
    args.push(user.department);
  }
  sql += ' ORDER BY pinned DESC, created_at DESC LIMIT 100';
  return db.prepare(sql).all(...args).map(announcementObj);
}
function listAllAdmin(){
  return db.prepare('SELECT * FROM announcements ORDER BY created_at DESC').all().map(announcementObj);
}
function createAnnouncement({ title, body, deptScope, createdBy, pinned, expiresAt }){
  title = String(title||'').trim().slice(0, 200);
  body = String(body||'').trim().slice(0, 4000);
  if(!title) return { error:'A title is required.' };
  if(!body) return { error:'Announcement text is required.' };
  const now = Date.now();
  const info = db.prepare(`INSERT INTO announcements (title,body,dept_scope,created_by,pinned,expires_at,created_at)
    VALUES (?,?,?,?,?,?,?)`).run(title, body, deptScope || null, createdBy, pinned ? 1 : 0, expiresAt || null, now);
  return { announcement: announcementObj(db.prepare('SELECT * FROM announcements WHERE id=?').get(info.lastInsertRowid)) };
}
function deleteAnnouncement(id){
  const row = db.prepare('SELECT * FROM announcements WHERE id=?').get(id);
  if(!row) return { error:'Announcement not found.', code:404 };
  db.prepare('DELETE FROM announcements WHERE id=?').run(id);
  return { ok:true };
}
function markRead(userId){
  db.prepare('INSERT INTO announcement_reads (user_id,last_read_at) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET last_read_at=excluded.last_read_at')
    .run(userId, Date.now());
}
function unreadCount(user){
  const row = db.prepare('SELECT last_read_at FROM announcement_reads WHERE user_id=?').get(user.id);
  const since = row ? row.last_read_at : 0;
  let sql = 'SELECT COUNT(*) c FROM announcements WHERE created_at > ? AND (expires_at IS NULL OR expires_at > ?)';
  const args = [since, Date.now()];
  if(!PERMS.can(user, 'announcements.org_wide')){
    sql += ' AND (dept_scope IS NULL OR dept_scope = ?)';
    args.push(user.department);
  }
  return db.prepare(sql).get(...args).c;
}

module.exports = { listVisible, listAllAdmin, createAnnouncement, deleteAnnouncement, markRead, unreadCount, announcementObj };
