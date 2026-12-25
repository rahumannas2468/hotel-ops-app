'use strict';
// Shared notifications: notify one user, everyone in a role, or all staff.
// Leave requests keep their own notifications in leave.js.
const { db } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  ref_type TEXT,
  ref_id TEXT,
  severity TEXT NOT NULL DEFAULT 'normal',
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at);
`);

function notificationObj(r){
  return {
    id:r.id, type:r.type, message:r.message, refType:r.ref_type, refId:r.ref_id,
    severity:r.severity, readAt:r.read_at, createdAt:r.created_at,
  };
}

function notifyUser(userId, type, message, { refType, refId, severity } = {}){
  db.prepare(`INSERT INTO notifications (user_id,type,message,ref_type,ref_id,severity,created_at)
    VALUES (?,?,?,?,?,?,?)`).run(userId, type, message, refType || null, refId != null ? String(refId) : null, severity || 'normal', Date.now());
}
// Notifies every ACTIVE user with the given role, optionally skipping one
// user (e.g. the actor who triggered the event, so nobody gets notified
// about their own action).
function notifyRole(role, type, message, { refType, refId, severity, excludeUserId } = {}){
  const users = db.prepare('SELECT id FROM users WHERE role=? AND status=?').all(role, 'ACTIVE');
  users.forEach(u => { if(u.id !== excludeUserId) notifyUser(u.id, type, message, { refType, refId, severity }); });
}
// Notifies every ACTIVE user regardless of role/department — used only by
// Emergency Alert, which is deliberately org-wide and bypasses the normal
// per-department filtering every other feature respects.
function notifyBroadcast(type, message, { refType, refId, severity, excludeUserId } = {}){
  const users = db.prepare("SELECT id FROM users WHERE status='ACTIVE'").all();
  users.forEach(u => { if(u.id !== excludeUserId) notifyUser(u.id, type, message, { refType, refId, severity }); });
}
function listForUser(userId, limit){
  const cap = Math.min(Math.max(Number(limit) || 50, 1), 200);
  return db.prepare('SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT ?').all(userId, cap).map(notificationObj);
}
function unreadCount(userId){
  return db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND read_at IS NULL').get(userId).c;
}
function markAllRead(userId){
  db.prepare('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL').run(Date.now(), userId);
}

module.exports = { notifyUser, notifyRole, notifyBroadcast, listForUser, unreadCount, markAllRead, notificationObj };