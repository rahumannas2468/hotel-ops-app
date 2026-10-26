// Guest QR hardening (security review 2026-10):
//  - hotel Wi-Fi: many rooms behind ONE address are not blocked by the per-address limit;
//  - guest photos are capped per room per day and by a daily byte budget, so a
//    leaked QR code cannot fill the disk Hotel Ops runs on;
//  - a guest photo on a task is only visible to staff who can see that task.
// run-all.js starts this spec with GUEST_QR_ENABLED=1, GUEST_QR_PHOTO_BUDGET_MB=1 and GUEST_QR_PHOTO_TOTAL_MB=2.
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { BASE_URL, makeLog } = require('./helpers/login');

(async () => {
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const tok = (room) => db.prepare('SELECT token FROM guest_qr WHERE room=?').get(room).token;
  const call = async (method, path, body, bearer) => {
    const h = { 'Content-Type': 'application/json' }; if (bearer) h.Authorization = 'Bearer ' + bearer;
    const r = await fetch(BASE_URL + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch (e) {}
    return { status: r.status, data };
  };
  const ck = () => 'ck' + crypto.randomBytes(8).toString('hex');
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const req = (room, kind, extra) => call('POST', `/api/guest/${tok(room)}/requests`, Object.assign({ kind, clientKey: ck(), note: 'test note' }, extra || {}));
  // Test-only staff sessions written straight into the TEST database.
  const sessionFor = (where, ...args) => {
    const u = db.prepare(`SELECT id FROM users WHERE status='ACTIVE' AND ${where} LIMIT 1`).get(...args);
    if (!u) return null;
    const t = 'test-' + crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(t, u.id, Date.now() + 3600000);
    return { token: t, id: u.id };
  };

  try {
    // ---------------- hotel Wi-Fi (all requests come from 127.0.0.1 here)
    const kinds = ['hk_towels', 'hk_pillow', 'hk_water', 'hk_tissue', 'hk_trash'];
    const rooms = [101, 102, 103, 104, 105];
    const st = [];
    for (const room of rooms) for (const k of kinds) st.push((await req(room, k)).status);
    log('Hotel Wi-Fi: 25 requests from 5 rooms behind one address are all accepted (old limit stopped at 20)', st.length === 25 && st.every(s => s === 201), st.join(','));
    let scanOk = true;
    for (let i = 0; i < 80; i++) { const s = await call('GET', `/api/guest/${tok(106 + (i % 5))}/session`); if (s.status !== 200) { scanOk = false; break; } }
    log('Hotel Wi-Fi: 80 page opens from one address are not blocked (old limit 60)', scanOk);
    log('Per-room limit still applies: the 6th request from room 101 in 10 minutes is accepted, the 7th refused',
      (await req(101, 'hk_clean')).status === 201 && (await req(101, 'hk_laundry')).status === 429);

    // ---------------- photo caps
    const mt = ['mt_ac', 'mt_tv', 'mt_wifi', 'mt_light', 'mt_power'];
    const ps = [];
    for (const k of mt) ps.push((await req(201, k, { photo: PNG })).status);
    const sixth = await req(201, 'mt_water', { photo: PNG });
    log('Photos: 5 photos per room per day are accepted', ps.every(s => s === 201), ps.join(','));
    log('Photos: the 6th photo from the same room today is refused with a clear message', sixth.status === 429 && sixth.data && sixth.data.photoLimit === true && /without a photo/.test(sixth.data.error));
    const noPhoto = await req(201, 'mt_water');
    log('Photos: the same request without a photo still goes through', noPhoto.status === 201);
    // Total cap (2 MB in this spec): an OLD stored photo (2 days ago, outside the daily window) fills it.
    const anyReq = db.prepare('SELECT id FROM guest_qr_requests ORDER BY id LIMIT 1').get().id;
    const addFiller = (bytes, at) => db.prepare('INSERT INTO guest_qr_photos (request_id,mime,data_uri,created_at) VALUES (?,?,?,?)').run(anyReq, 'image/png', 'x'.repeat(bytes), at);
    const filler = addFiller(2 * 1024 * 1024, Date.now() - 2 * 86400000);
    const total = await req(202, 'mt_ac', { photo: PNG });
    log('Photos: once the TOTAL guest-photo storage cap is reached, new photos are refused (disk protection)', total.status === 429 && total.data && total.data.photoLimit === true);
    db.prepare('DELETE FROM guest_qr_photos WHERE rowid=?').run(filler.lastInsertRowid);   // test DB only
    // Daily budget (1 MB in this spec): fill it with a photo stored today, then a new photo is refused.
    addFiller(1024 * 1024, Date.now());
    const budget = await req(202, 'mt_ac', { photo: PNG });
    log('Photos: once the daily storage budget is used, new photos are refused (disk protection)', budget.status === 429 && budget.data && budget.data.photoLimit === true);
    log('Photos: refused photo requests create no task', db.prepare("SELECT COUNT(*) n FROM guest_qr_requests WHERE room=202").get().n === 0);

    // ---------------- guest photo visibility for staff
    const photoTask = db.prepare("SELECT g.task_id t FROM guest_qr_requests g JOIN guest_qr_photos p ON p.request_id=g.id WHERE g.room=201 ORDER BY g.id LIMIT 1").get().t;
    const owner = sessionFor("role='Owner / Admin'");
    const recep = sessionFor("department='Reception'");
    const maint = sessionFor("department='Maintenance' AND role<>'Owner / Admin'");
    const hk = sessionFor("department='Housekeeping' AND role<>'Owner / Admin'");
    const acc = sessionFor("department='Accounts'");
    const see = async (s) => (await call('GET', `/api/tasks/${photoTask}/guest-photo`, null, s.token)).status;
    log('Guest photo: no login → 401', (await call('GET', `/api/tasks/${photoTask}/guest-photo`)).status === 401);
    log('Guest photo: Owner / Admin can see it', owner && (await see(owner)) === 200);
    log('Guest photo: Reception can see it', recep && (await see(recep)) === 200);
    log('Guest photo: Maintenance (the task\'s department) can see it', maint && (await see(maint)) === 200);
    log('Guest photo: Housekeeping (other department) cannot see it', hk && (await see(hk)) === 404);
    log('Guest photo: Accounts cannot see it', !acc || (await see(acc)) === 404, acc ? '' : 'no Accounts user seeded');
    if (hk) {
      db.prepare('UPDATE tasks SET assigned_id=? WHERE id=?').run(hk.id, photoTask);
      log('Guest photo: a staff member the task is assigned to can see it', (await see(hk)) === 200);
      log('Guest photo: once assigned to someone else, other Maintenance staff cannot', (await see(maint)) === 404);
    }
    // ---------------- client address used for the guest limits
    const { guestIpFrom } = require('../guestqr');
    const fake = (h) => ({ headers: h, socket: { remoteAddress: '10.0.0.1' } });
    const saved = process.env.TRUST_PROXY; delete process.env.TRUST_PROXY;
    log('Client address: behind Railway the proxy-added (last) X-Forwarded-For entry is used',
      guestIpFrom(fake({ 'x-forwarded-for': '203.0.113.7' }), () => 'X') === '203.0.113.7');
    log('Client address: a guest cannot forge it by sending their own X-Forwarded-For first',
      guestIpFrom(fake({ 'x-forwarded-for': '6.6.6.6, 203.0.113.7' }), () => 'X') === '203.0.113.7');
    log('Client address: no proxy header → the socket address', guestIpFrom(fake({}), () => 'X') === '10.0.0.1');
    process.env.TRUST_PROXY = '1';
    log('Client address: with TRUST_PROXY=1 the server\'s own rule is kept unchanged', guestIpFrom(fake({ 'x-forwarded-for': '1.1.1.1' }), () => 'SERVER') === 'SERVER');
    if (saved === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = saved;
  } catch (e) { log('Spec crashed', false, e.stack); }
  const failed = summarize(); process.exit(failed ? 1 : 0);
})();
