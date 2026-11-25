// Lock-screen alerts (Web Push) + self-updating app (2026-11).
// run-all.js starts this spec's server with a throw-away VAPID key pair made
// at run time (never committed) and PUSH_ALLOW_LOCAL_TEST=1, so a local HTTP
// "push service" (sink) below can receive and DECRYPT the real encrypted
// pushes (RFC 8291) — proving what a phone would show.
const crypto = require('crypto');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');
const { BASE_URL, launchOpts, makeLog } = require('./helpers/login');

const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();

// A fake phone: its own P-256 key + auth secret, and the receiver side of RFC 8291.
function makePhone(){
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  return { ecdh, auth: crypto.randomBytes(16), p256dh: b64u(ecdh.getPublicKey()) };
}
function decrypt(body, phone){
  const salt = body.subarray(0, 16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const shared = phone.ecdh.computeSecret(asPublic);
  const ikm = hmac(hmac(phone.auth, shared), Buffer.concat([Buffer.from('WebPush: info\0'), phone.ecdh.getPublicKey(), asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  return JSON.parse(pt.subarray(0, pt.lastIndexOf(2)).toString());
}

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const call = async (method, path, body, bearer) => {
    const h = { 'Content-Type': 'application/json' }; if (bearer) h.Authorization = 'Bearer ' + bearer;
    const r = await fetch(BASE_URL + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch (e) {}
    return { status: r.status, data };
  };
  const sessionOf = (userId) => {
    const t = 'test-' + crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(t, userId, Date.now() + 3600000);
    db.prepare('UPDATE users SET must_change_password=0 WHERE id=?').run(userId);
    return t;
  };
  // Local push service: records every request; answers 201, or 410 for /gone.
  const got = [];
  const sink = http.createServer((req, res) => { const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
    got.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) }); res.writeHead(req.url.startsWith('/gone') ? 410 : 201); res.end(); }); });
  await new Promise(r => sink.listen(0, '127.0.0.1', r));
  const SINK = 'http://127.0.0.1:' + sink.address().port;
  const waitFor = async (pred, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const x = got.find(pred); if (x) return x; await new Promise(r => setTimeout(r, 200)); } return null; };
  const jsErrors = [];

  try {
    const OWNER = sessionOf('nasser'), HK = sessionOf('juwel'), HK2 = sessionOf('ridoy'), RECEP = sessionOf('saudi');

    // ================================================== 1. app version
    const v = await call('GET', '/api/version');
    log('GET /api/version answers a version (no login needed, no data)', v.status === 200 && typeof v.data.version === 'string' && v.data.version.length > 3 && Object.keys(v.data).length === 1);

    // ================================================== 2. keys & subscribe
    log('Push key needs a session (401)', (await call('GET', '/api/push/key')).status === 401);
    const k = await call('GET', '/api/push/key', null, HK);
    log('Push is switched on with the VAPID public key', k.status === 200 && k.data.enabled === true && k.data.publicKey === process.env.VAPID_PUBLIC_KEY && k.data.devices === 0);
    log('The private key is never sent to the app', !JSON.stringify(k.data).includes(process.env.VAPID_PRIVATE_KEY));
    const phone = makePhone(), phone2 = makePhone();
    const sub = (p, path) => ({ subscription: { endpoint: SINK + path, keys: { p256dh: p.p256dh, auth: b64u(p.auth) } } });
    const bad = [];
    bad.push((await call('POST', '/api/push/subscribe', { subscription: { endpoint: 'http://evil.example/x', keys: { p256dh: phone.p256dh, auth: b64u(phone.auth) } } }, HK)).status);
    bad.push((await call('POST', '/api/push/subscribe', { subscription: { endpoint: SINK + '/x', keys: { p256dh: 'short', auth: b64u(phone.auth) } } }, HK)).status);
    bad.push((await call('POST', '/api/push/subscribe', {}, HK)).status);
    log('Bad subscriptions refused (plain http to another host, bad keys, empty)', bad.every(s => s === 400), bad.join(','));
    log('Subscribe needs a session (401)', (await call('POST', '/api/push/subscribe', sub(phone, '/juwel'))).status === 401);
    const s1 = await call('POST', '/api/push/subscribe', sub(phone, '/juwel'), HK);
    const s2 = await call('POST', '/api/push/subscribe', sub(phone2, '/ridoy'), HK2);
    log('Housekeeping phones subscribe', s1.status === 200 && s1.data.devices === 1 && s2.status === 200);
    log('Subscribing again does not duplicate', (await call('POST', '/api/push/subscribe', sub(phone, '/juwel'), HK)).data.devices === 1);

    // ================================================== 3. test push is a real encrypted, VAPID-signed push
    const tp = await call('POST', '/api/push/test', null, HK);
    const t1 = await waitFor(r => r.path === '/juwel');
    log('Test alert delivered', tp.status === 200 && tp.data.sent === 1 && !!t1);
    log('Push uses aes128gcm + high urgency + TTL', t1 && t1.headers['content-encoding'] === 'aes128gcm' && t1.headers.urgency === 'high' && Number(t1.headers.ttl) > 0);
    let vapidOk = false;
    if (t1) { const m = /vapid t=([^,]+), k=(.+)$/.exec(t1.headers.authorization || ''); if (m) { const [h, p, sg] = m[1].split('.'); const P = unb64u(m[2]);
      const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(P.subarray(1, 33)), y: b64u(P.subarray(33)) }, format: 'jwk' });
      vapidOk = crypto.verify('sha256', Buffer.from(h + '.' + p), { key: pub, dsaEncoding: 'ieee-p1363' }, unb64u(sg)) && JSON.parse(unb64u(p)).aud === SINK; } }
    log('VAPID signature verifies with the public key', vapidOk);
    let d1 = null; try { d1 = decrypt(t1.body, phone); } catch (e) {}
    log('Phone decrypts the alert text', d1 && /NAS Hotel Ops/.test(d1.title) && /working/.test(d1.body), JSON.stringify(d1));

    // ================================================== 4. task alerts
    got.length = 0;
    const a = await call('POST', '/api/tasks', { room: 305, type: 'Extra Towels', priority: 'Normal', description: 'push test' }, RECEP);
    const pa = await waitFor(r => r.path === '/juwel'), pb = await waitFor(r => r.path === '/ridoy');
    let da = null; try { da = decrypt(pa.body, phone); } catch (e) {}
    log('New Housekeeping task → every Housekeeping phone gets an alert', a.status === 201 && !!pa && !!pb, 'task ' + a.status);
    log('Alert reads "New task · Room 305 — Extra Towels · Housekeeping"', da && da.title === 'New task · Room 305' && /Extra Towels · Housekeeping/.test(da.body), JSON.stringify(da));
    got.length = 0;
    const m = await call('POST', '/api/tasks', { room: 205, type: 'AC Problem', priority: 'Urgent', description: 'other dept' }, RECEP);
    await new Promise(r => setTimeout(r, 6000));
    log('A Maintenance task does not alert Housekeeping', m.status === 201 && !got.some(r => r.path === '/juwel' || r.path === '/ridoy'), m.status + ' ' + JSON.stringify(m.data && (m.data.error || m.data.task && m.data.task.dept)) + ' ' + got.map(r => r.path + ':' + (()=>{try{return JSON.stringify(decrypt(r.body, r.path==='/juwel'?phone:phone2))}catch(e){return '?'}})()).join(' '));
    got.length = 0;
    const own = await call('POST', '/api/tasks', { room: 201, type: 'Room Cleaning', priority: 'Normal', description: 'own' }, HK);
    const pOwn = await waitFor(r => r.path === '/ridoy'); await new Promise(r => setTimeout(r, 1500));
    log('A task I create myself does not alert me (colleagues still get it)', !got.some(r => r.path === '/juwel') && (own.status !== 201 || !!pOwn), 'status ' + own.status);
    got.length = 0;
    const as = await call('POST', '/api/tasks', { room: 302, type: 'Extra Towels', priority: 'Normal', description: 'assigned', assignedId: 'juwel' }, OWNER);
    const pAs = await waitFor(r => r.path === '/juwel'); await new Promise(r => setTimeout(r, 1500));
    let dAs = null; try { dAs = decrypt(pAs.body, phone); } catch (e) {}
    log('A task assigned to someone alerts only that person ("New task for you")', as.status === 201 && dAs && dAs.title === 'New task for you · Room 302' && !got.some(r => r.path === '/ridoy'), as.status + ' ' + JSON.stringify(as.data && as.data.error) + ' ' + JSON.stringify(dAs) + ' ' + got.map(r=>r.path).join(','));

    // ================================================== 5. on-shift filter (roster on)
    db.prepare(`INSERT INTO roster_settings (key,value) VALUES ('enabled','1') ON CONFLICT(key) DO UPDATE SET value='1'`).run();
    const now = Date.now(), loc = new Date(now + 3 * 3600000), today = loc.toISOString().slice(0, 10);
    const cur = loc.getUTCHours();
    const pad = n => String((n + 24) % 24).padStart(2, '0') + ':00';
    const up = db.prepare(`INSERT INTO roster_assignments (user_id, work_date, kind, start, end, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(user_id, work_date) DO UPDATE SET kind=excluded.kind, start=excluded.start, end=excluded.end`);
    up.run('juwel', today, 'SHIFT', pad(cur - 2), pad(cur + 3), now);     // on shift now
    up.run('ridoy', today, 'OFF', null, null, now);                        // day off
    const yd = new Date(now + 3 * 3600000 - 86400000).toISOString().slice(0, 10); up.run('ridoy', yd, 'OFF', null, null, now);
    got.length = 0;
    const c = await call('POST', '/api/tasks', { room: 306, type: 'Extra Towels', priority: 'Normal', description: 'shift test' }, RECEP);
    const pc = await waitFor(r => r.path === '/juwel'); await new Promise(r => setTimeout(r, 1500));
    log('Roster on: only staff on shift now get department alerts (off-duty phones stay quiet)', c.status === 201 && !!pc && !got.some(r => r.path === '/ridoy'));
    db.prepare(`UPDATE roster_settings SET value='0' WHERE key='enabled'`).run();

    // ================================================== 6. dead subscription cleaned up, unsubscribe
    const phone3 = makePhone();
    await call('POST', '/api/push/subscribe', sub(phone3, '/gone'), RECEP);
    await call('POST', '/api/push/test', null, RECEP);
    await waitFor(r => r.path === '/gone'); await new Promise(r => setTimeout(r, 500));
    log('A subscription the push service reports as gone (410) is removed', !db.prepare(`SELECT 1 FROM push_subscriptions WHERE endpoint=?`).get(SINK + '/gone'));
    const un = await call('POST', '/api/push/unsubscribe', { endpoint: SINK + '/ridoy' }, HK2);
    log('Unsubscribe removes the phone', un.status === 200 && !db.prepare(`SELECT 1 FROM push_subscriptions WHERE user_id='ridoy'`).get());
    log('Nobody can remove someone else\'s phone', (await call('POST', '/api/push/unsubscribe', { endpoint: SINK + '/juwel' }, RECEP)).status === 200 && !!db.prepare(`SELECT 1 FROM push_subscriptions WHERE user_id='juwel'`).get());

    // ================================================== 7. UI: alerts button + self-update
    const ctx = await browser.newContext({ viewport: { width: 430, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => jsErrors.push(e.message));
    await page.addInitScript(t => localStorage.setItem('hotelops_token', t), HK2);
    await page.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#appShell:visible', { timeout: 10000 });
    await page.waitForTimeout(1200);
    await page.evaluate(() => App.openAccount());
    await page.waitForSelector('#accTestSound', { timeout: 5000 });
    const btn = await page.$('#accPushBtn'), help = await page.$('#accPushHelp');
    const txt = btn ? await btn.textContent() : (help ? await help.textContent() : '');
    log('UI: My Profile offers "Turn on lock-screen alerts"', /lock-screen alerts/i.test(txt), txt);
    log('UI: the service worker is registered', await page.evaluate(async () => !!(navigator.serviceWorker && await navigator.serviceWorker.getRegistration('/'))));
    const swJs = await fetch(BASE_URL + '/sw.js'); const swTxt = await swJs.text();
    log('sw.js is served fresh and only handles push (no caching of the app)', swJs.status === 200 && /no-cache/.test(swJs.headers.get('cache-control') || '') && /addEventListener\('push'/.test(swTxt) && !/addEventListener\('fetch'/.test(swTxt));
    await page.evaluate(() => App.closeModal());
    // A deploy happened: the server's version differs from the one this page loaded.
    await page.evaluate(() => { window.__marker = 'old-page'; AppVersion = 'an-older-version'; });
    await page.evaluate(() => checkAppVersion(true));
    await page.waitForFunction(() => !window.__marker, null, { timeout: 8000 }).catch(() => {});
    log('UI: after a deploy the open app reloads itself (no logout, no cookie clearing)', await page.evaluate(() => !window.__marker) && await page.isVisible('#appShell'));
    // Not while someone is typing.
    await page.waitForSelector('#appShell:visible', { timeout: 10000 }); await page.waitForTimeout(800);
    await page.evaluate(() => { window.__marker2 = 1; const i = document.createElement('input'); i.id = 'tmpType'; document.body.appendChild(i); i.focus(); AppVersion = 'older-again'; });
    await page.evaluate(() => checkAppVersion(true)); await page.waitForTimeout(1500);
    log('UI: it waits while someone is typing', await page.evaluate(() => window.__marker2 === 1));
    await ctx.close();
    log('No JavaScript errors', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    sink.close();
    await browser.close();
    const failed = summarize();
    process.exit(failed ? 1 : 0);
  }
})();
