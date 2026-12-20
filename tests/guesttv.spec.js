// In-room TV requests (guesttv.js, 2026-12).
// run-all.js starts this spec with GUEST_QR_ENABLED=1 and GUEST_TV_ENABLED=1.
//  - an unknown TV is remembered as "waiting" and gets no catalog;
//  - Owner / Admin assigns it to a room; then it gets the free-request catalog;
//  - a TV request becomes a normal Guest QR request + task for THAT room;
//  - paid orders, complaints and free-text-required items are refused;
//  - tracking works only with the request's own key; disable / remove work;
//  - TV answers allow a packaged app with no web origin (CORS "*") and preflight;
//  - non-admin staff cannot list or assign TVs.
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { BASE_URL, makeLog } = require('./helpers/login');

(async () => {
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const call = async (method, path, body, bearer, headers) => {
    const h = Object.assign({ 'Content-Type': 'application/json' }, headers || {}); if (bearer) h.Authorization = 'Bearer ' + bearer;
    const r = await fetch(BASE_URL + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch (e) {}
    return { status: r.status, data, headers: r.headers };
  };
  const sessionFor = (where) => {
    const u = db.prepare(`SELECT id FROM users WHERE status='ACTIVE' AND ${where} LIMIT 1`).get();
    if (!u) return null;
    const t = 'test-' + crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(t, u.id, Date.now() + 3600000);
    return t;
  };
  const ck = () => 'ck' + crypto.randomBytes(8).toString('hex');
  const DUID = 'TESTTV' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const ROOM = db.prepare('SELECT number FROM rooms WHERE enabled=1 ORDER BY number LIMIT 1').get().number;

  try {
    const h1 = await call('POST', '/api/tv/hello', { duid: DUID, version: '2.2.0' }, null, { Origin: 'null' });
    log('Unknown TV: 409 not set up, no catalog', h1.status === 409 && h1.data.registered === false && !h1.data.catalog, JSON.stringify(h1.data));
    log('TV answer allows a packaged app (Access-Control-Allow-Origin: *)', h1.headers.get('access-control-allow-origin') === '*');
    const pre = await fetch(BASE_URL + '/api/tv/requests', { method: 'OPTIONS', headers: { Origin: 'null', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
    log('Preflight for TV routes answers 204 with CORS *', pre.status === 204 && pre.headers.get('access-control-allow-origin') === '*');
    const bad = await call('POST', '/api/tv/hello', { duid: '<script>' });
    log('Invalid TV id refused', bad.status === 400);

    const staff = sessionFor("role!='Owner / Admin'");
    const admin = sessionFor("role='Owner / Admin'");
    const l0 = await call('GET', '/api/admin/guest-tv', null, staff);
    log('Non-admin staff cannot list TVs', l0.status === 403);
    const l1 = await call('GET', '/api/admin/guest-tv', null, admin);
    log('Admin sees the waiting TV', l1.status === 200 && l1.data.tvs.some(t => t.duid === DUID && t.room === null && t.appVersion === '2.2.0'));
    const a0 = await call('POST', '/api/admin/guest-tv', { duid: DUID, room: 99999 }, admin);
    log('Assign to a room that does not exist is refused', a0.status === 400);
    const a1 = await call('POST', '/api/admin/guest-tv', { duid: DUID, room: ROOM }, admin);
    log('Admin assigns the TV to a room', a1.status === 200);

    const h2 = await call('POST', '/api/tv/hello', { duid: DUID, version: '2.2.0' });
    const keys = (h2.data && h2.data.catalog || []).map(c => c.key);
    log('Assigned TV gets its room and the free-request catalog', h2.status === 200 && h2.data.room === ROOM && keys.includes('hk_towels') && keys.includes('mt_ac') && keys.includes('rc_call'), String(keys.length));
    log('Catalog has no paid, complaint or free-text-required items', !keys.some(k => /^cp_/.test(k) || /^cfm?_|^ld_/.test(k) || ['hk_lost', 'hk_other', 'mt_other', 'rc_taxi', 'rc_room', 'rc_wakeup'].includes(k)));
    log('Laundry is not offered on the TV (no laundry pickup)', !keys.includes('hk_laundry'));
    log('Coffee Shop not offered while the menu is not published', h2.data.coffee && h2.data.coffee.available === false);
    log('TV never receives the room QR token', !JSON.stringify(h2.data).includes(db.prepare('SELECT token FROM guest_qr WHERE room=?').get(ROOM).token));

    const key = ck();
    const r1 = await call('POST', '/api/tv/requests', { duid: DUID, kind: 'hk_towels', clientKey: key });
    const row = r1.data && r1.data.request && db.prepare('SELECT * FROM guest_qr_requests WHERE ref=?').get(r1.data.request.ref);
    log('TV request is created as a Guest QR request for that room with a task', r1.status === 201 && row && row.room === ROOM && !!row.task_id && !!r1.data.trackKey);
    const r2 = await call('POST', '/api/tv/requests', { duid: DUID, kind: 'hk_towels', clientKey: key });
    log('Same clientKey (double press) does not create a second request', r2.status === 200 && r2.data.replay === true);
    const cf0 = await call('POST', '/api/tv/requests', { duid: DUID, kind: 'coffee_order', clientKey: ck(), payMethod: 'ROOM', items: [{ key: 'x', qty: 1 }] });
    log('Coffee order refused while the menu is not published (409)', cf0.status === 409);
    for (const k of ['cp_noise', 'laundry_order', 'hk_laundry', 'hk_other', 'rc_wakeup']) {
      const r = await call('POST', '/api/tv/requests', { duid: DUID, kind: k, clientKey: ck(), note: 'x', items: [{ key: 'x', qty: 1 }] });
      log('TV cannot send ' + k, r.status === 400);
    }
    const t1 = await call('POST', '/api/tv/track', { duid: DUID, requests: [{ ref: r1.data.request.ref, key: r1.data.trackKey }] });
    log('TV can follow its request', t1.status === 200 && t1.data.requests.length === 1 && t1.data.requests[0].status);
    const t2 = await call('POST', '/api/tv/track', { duid: DUID, requests: [{ ref: r1.data.request.ref, key: 'wrong-key-123456' }] });
    log('Wrong tracking key shows nothing', t2.status === 200 && t2.data.requests.length === 0);

    // ---- Coffee Shop orders from the TV (v2.3): published menu only, pay on delivery / charge to room only
    db.prepare(`INSERT INTO guest_qr_settings (key,value) VALUES ('menu_published','1') ON CONFLICT(key) DO UPDATE SET value='1'`).run();
    const h3 = await call('POST', '/api/tv/hello', { duid: DUID, version: '2.3.0' });
    const cf = h3.data && h3.data.coffee;
    const pub = db.prepare(`SELECT key, price FROM guest_menu WHERE shop='coffee' AND active=1 AND available=1 ORDER BY sort_order, key LIMIT 2`).all();
    log('Published menu: TV gets the OPS names and prices', cf && cf.available === true && cf.items.length > 0 && pub.every(p => cf.items.some(i => i.key === p.key && i.price === p.price)) && cf.cats.length > 0, cf && String(cf.items.length));
    log('TV payment options: only pay on delivery and charge to room', cf && JSON.stringify(cf.pay) === '["ON_DELIVERY","ROOM"]');
    log('Menu sent to the TV has no photos or room token', !/photo|\/api\/guest\//.test(JSON.stringify(cf)));
    const items = pub.map(p => ({ key: p.key, qty: 2 }));
    const total = Math.round(pub.reduce((t, p) => t + p.price * 2, 0) * 100) / 100;
    for (const [pm, code] of [['ONLINE', 400], [undefined, 400]]) {
      const r = await call('POST', '/api/tv/requests', { duid: DUID, kind: 'coffee_order', clientKey: ck(), payMethod: pm, items });
      log('Coffee order with payment ' + pm + ' is refused', r.status === code);
    }
    const o1 = await call('POST', '/api/tv/requests', { duid: DUID, kind: 'coffee_order', clientKey: ck(), payMethod: 'ON_DELIVERY', items });
    const or1 = o1.data && o1.data.request && db.prepare('SELECT * FROM guest_qr_requests WHERE ref=?').get(o1.data.request.ref);
    log('Coffee order (pay on delivery) reaches the Coffee Shop as a task for that room', o1.status === 201 && or1 && or1.room === ROOM && or1.kind === 'coffee_order' && or1.pay_method === 'ON_DELIVERY' && or1.pay_status === 'COLLECT' && !!or1.task_id && Math.abs(or1.amount - total) < 0.001, JSON.stringify(o1.data));
    const task = or1 && db.prepare('SELECT dept, description FROM tasks WHERE id=?').get(or1.task_id);
    log('Coffee task: Coffee Shop department, staff told to call the room', task && task.dept === 'Coffee Shop' && /Call Room|call the room/i.test(task.description || ''), task && task.dept);
    const o2 = await call('POST', '/api/tv/requests', { duid: DUID, kind: 'coffee_order', clientKey: ck(), payMethod: 'ROOM', items: [items[0]] });
    const or2 = o2.data && o2.data.request && db.prepare('SELECT * FROM guest_qr_requests WHERE ref=?').get(o2.data.request.ref);
    log('Coffee order (charge to room) is marked for posting in Jaras', o2.status === 201 && or2 && or2.pay_method === 'ROOM' && or2.pay_status === 'TO_POST');
    db.prepare('UPDATE guest_menu SET available=0 WHERE key=?').run(pub[0].key);
    const o3 = await call('POST', '/api/tv/requests', { duid: DUID, kind: 'coffee_order', clientKey: ck(), payMethod: 'ROOM', items: [items[0]] });
    log('Sold-out item is refused and leaves the TV menu', o3.status === 409 && !(await call('POST', '/api/tv/hello', { duid: DUID })).data.coffee.items.some(i => i.key === pub[0].key));
    db.prepare('UPDATE guest_menu SET available=1 WHERE key=?').run(pub[0].key);
    const t3 = await call('POST', '/api/tv/track', { duid: DUID, requests: [{ ref: o1.data.request.ref, key: o1.data.trackKey }] });
    log('TV can follow its coffee order', t3.status === 200 && t3.data.requests.length === 1);

    await call('POST', `/api/admin/guest-tv/${DUID}/disable`, null, admin);
    const d1 = await call('POST', '/api/tv/requests', { duid: DUID, kind: 'hk_water', clientKey: ck() });
    log('Disabled TV cannot send requests', d1.status === 410);
    await call('POST', `/api/admin/guest-tv/${DUID}/remove`, null, admin);
    const d2 = await call('POST', '/api/tv/requests', { duid: DUID, kind: 'hk_water', clientKey: ck() });
    log('Removed TV is unknown again', d2.status === 404);
  } catch (e) {
    log('Unexpected error', false, e.stack);
  }
  process.exit(summarize() ? 1 : 0);
})();
