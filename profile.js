'use strict';
/* =========================================================
   My Profile (2026-11)
   - Every employee can change their own display name (applies at once,
     audited as user.rename_self) and their profile photo.
   - Birthday (day + month only, no year). On the day, everyone sees a
     birthday greeting on Home. Owner / Admin can also set it for staff.
   The username, password, role, department and every task / roster /
   leave record are keyed by the user id and never change here.
   Schema: additive columns on users only.
========================================================= */
const { db } = require('./db');
const AUDIT = require('./audit');

for(const [col, def] of [['photo', 'TEXT'], ['photo_updated_at', 'INTEGER'], ['birth_month', 'INTEGER'], ['birth_day', 'INTEGER']]){
  if(!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} ${def}`);
}

const PHOTO_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;
const PHOTO_MAX = 400000; // characters (~300 KB); the app shrinks photos to 256 px first
const RIYADH_OFFSET_MS = 3 * 3600000;
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function todayRiyadh(now = Date.now()){ return new Date(now + RIYADH_OFFSET_MS).toISOString().slice(0, 10); }
function cleanName(v){ return String(v || '').trim().replace(/\s+/g, ' '); }
function nameError(name){
  if(name.length < 2 || name.length > 60) return 'Name must be 2-60 characters.';
  if(/[<>]/.test(name)) return 'Name cannot contain < or >.';
  return null;
}
function birthdayError(m, d){
  if(m === null && d === null) return null;
  if(!Number.isInteger(m) || !Number.isInteger(d) || m < 1 || m > 12 || d < 1 || d > MONTH_DAYS[m - 1]) return 'Choose a valid day and month.';
  return null;
}
// People whose birthday is on the given Riyadh date. 29 Feb birthdays show on 28 Feb in other years.
function birthdaysOn(dateStr){
  const m = Number(dateStr.slice(5, 7)), d = Number(dateStr.slice(8, 10));
  const y = Number(dateStr.slice(0, 4));
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const rows = db.prepare(`SELECT id, name, department, birth_month, birth_day FROM users WHERE status='ACTIVE' AND birth_month IS NOT NULL`).all();
  return rows.filter(r => (r.birth_month === m && r.birth_day === d) || (!leap && m === 2 && d === 28 && r.birth_month === 2 && r.birth_day === 29))
    .map(r => ({ id: r.id, name: r.name, dept: r.department }));
}

function register({ route, authenticate, sendJSON, readBody, requireAdmin }){
  const me = (req, res) => { const a = authenticate(req); if(!a){ sendJSON(res, 401, { error: 'Not authenticated.' }); return null; } return a.user; };
  const fresh = (id) => db.prepare('SELECT id, name, photo, photo_updated_at, birth_month, birth_day FROM users WHERE id=?').get(id);
  const profileOf = (r) => ({ id: r.id, name: r.name, photo: r.photo || null, photoAt: r.photo_updated_at || null, birthMonth: r.birth_month || null, birthDay: r.birth_day || null });

  route('GET', /^\/api\/me\/profile$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    sendJSON(res, 200, { profile: profileOf(fresh(u.id)) });
  });

  route('PATCH', /^\/api\/me\/name$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    const body = await readBody(req);
    const name = cleanName(body.name); const e = nameError(name);
    if(e) return sendJSON(res, 400, { error: e });
    const old = fresh(u.id).name;
    if(name !== old){
      db.prepare('UPDATE users SET name=? WHERE id=?').run(name, u.id);
      AUDIT.logAudit(u.id, 'user.rename_self', 'user', u.id, `${old} → ${name}`);
    }
    sendJSON(res, 200, { profile: profileOf(fresh(u.id)) });
  });

  route('PUT', /^\/api\/me\/photo$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    const body = await readBody(req);
    const photo = String(body.photo || '');
    if(!PHOTO_RE.test(photo)) return sendJSON(res, 400, { error: 'Photo must be a JPEG, PNG or WebP image.' });
    if(photo.length > PHOTO_MAX) return sendJSON(res, 400, { error: 'Photo is too large.' });
    db.prepare('UPDATE users SET photo=?, photo_updated_at=? WHERE id=?').run(photo, Date.now(), u.id);
    AUDIT.logAudit(u.id, 'user.photo', 'user', u.id, 'photo updated');
    sendJSON(res, 200, { profile: profileOf(fresh(u.id)) });
  });

  route('DELETE', /^\/api\/me\/photo$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    db.prepare('UPDATE users SET photo=NULL, photo_updated_at=? WHERE id=?').run(Date.now(), u.id);
    AUDIT.logAudit(u.id, 'user.photo', 'user', u.id, 'photo removed');
    sendJSON(res, 200, { profile: profileOf(fresh(u.id)) });
  });

  const setBirthday = async (req, res, actor, targetId) => {
    const body = await readBody(req);
    const clear = body.month === null || body.month === '' || body.month === undefined;
    const m = clear ? null : Number(body.month), d = clear ? null : Number(body.day);
    const e = birthdayError(m, d); if(e) return sendJSON(res, 400, { error: e });
    db.prepare('UPDATE users SET birth_month=?, birth_day=? WHERE id=?').run(m, d, targetId);
    AUDIT.logAudit(actor.id, 'user.birthday', 'user', targetId, clear ? 'cleared' : `${d}/${m}`);
    sendJSON(res, 200, { profile: profileOf(fresh(targetId)) });
  };
  route('PUT', /^\/api\/me\/birthday$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    return setBirthday(req, res, u, u.id);
  });
  route('PATCH', /^\/api\/users\/([a-z0-9._-]+)\/birthday$/, async (req, res, p) => {
    const auth = authenticate(req);
    if(!requireAdmin(auth, res)) return;
    if(!db.prepare('SELECT 1 FROM users WHERE id=?').get(p[0])) return sendJSON(res, 404, { error: 'User not found.' });
    return setBirthday(req, res, auth.user, p[0]);
  });

  // Profile photos of active staff, for avatars. Any signed-in user.
  route('GET', /^\/api\/photos$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    const photos = {};
    for(const r of db.prepare(`SELECT id, photo FROM users WHERE status='ACTIVE' AND photo IS NOT NULL`).all()) photos[r.id] = r.photo;
    sendJSON(res, 200, { photos });
  });

  route('GET', /^\/api\/birthdays\/today$/, async (req, res) => {
    const u = me(req, res); if(!u) return;
    const today = todayRiyadh();
    sendJSON(res, 200, { date: today, people: birthdaysOn(today) });
  });
}

module.exports = { register, birthdaysOn, todayRiyadh, PHOTO_MAX };
