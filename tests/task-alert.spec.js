// Uber-style task alerts (2026-11). run-all.js starts this spec's server with
// throw-away VAPID keys (made at run time, never committed), the local push
// sink allowed, and fast repeats (ALERT_REPEAT_MS=2000, ALERT_MAX_SENDS=3).
// Proves: department task rings every Housekeeping phone and repeats until
// someone accepts (max N times); the others get a quiet "taken"; a task given
// to someone rings only them until "Got it"; reassignment rings the new
// person; "Not now" stops it; the full-screen card in the app keeps ringing
// with Accept / Got it, and the lock-screen notification has those buttons.
const crypto = require('crypto');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');
const { BASE_URL, launchOpts, makeLog } = require('./helpers/login');

const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
function makePhone(){ const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys(); return { ecdh, auth: crypto.randomBytes(16), p256dh: b64u(ecdh.getPublicKey()) }; }
function decrypt(body, phone){
  const salt = body.subarray(0, 16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const ikm = hmac(hmac(phone.auth, phone.ecdh.computeSecret(asPublic)), Buffer.concat([Buffer.from('WebPush: info\0'), phone.ecdh.getPublicKey(), asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const d = crypto.createDecipheriv('aes-128-gcm', hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16), hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12));
  d.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  return JSON.parse(pt.subarray(0, pt.lastIndexOf(2)).toString());
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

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
  const got = []; // { path, data }
  const phones = {};
  const sink = http.createServer((req, res) => { const ch = []; req.on('data', c => ch.push(c)); req.on('end', () => {
    const who = req.url.slice(1); let data = null; try { data = decrypt(Buffer.concat(ch), phones[who]); } catch (e) {}
    got.push({ who, data, at: Date.now() }); res.writeHead(201); res.end(); }); });
  await new Promise(r => sink.listen(0, '127.0.0.1', r));
  const SINK = 'http://127.0.0.1:' + sink.address().port;
  const subscribe = async (who, tok) => { phones[who] = makePhone(); return call('POST', '/api/push/subscribe', { subscription: { endpoint: SINK + '/' + who, keys: { p256dh: phones[who].p256dh, auth: b64u(phones[who].auth) } } }, tok); };
  const pushes = (who, taskId) => got.filter(g => g.who === who && g.data && g.data.tag === 'task-' + taskId);
  const waitFor = async (pred, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (pred()) return true; await sleep(200); } return false; };
  const jsErrors = [];

  try {
    const OWNER = sessionOf('nasser'), RECEP = sessionOf('saudi'), JUWEL = sessionOf('juwel'), RIDOY = sessionOf('ridoy');
    await subscribe('juwel', JUWEL); await subscribe('ridoy', RIDOY);
    const newTask = async (room, tok, extra) => (await call('POST', '/api/tasks', Object.assign({ room, type: 'Extra Towels', priority: 'Normal', description: 'alert test' }, extra || {}), tok)).data.task.id;

    // ============ 1. department task rings and repeats
    const t1 = await newTask(305, RECEP);
    await waitFor(() => pushes('juwel', t1).length >= 1 && pushes('ridoy', t1).length >= 1);
    const first = pushes('juwel', t1)[0].data;
    log('Department task: every Housekeeping phone rings', pushes('ridoy', t1).length >= 1 && first.title === 'New task · Room 305' && first.kind === 'POOL' && first.taskId === t1, JSON.stringify(first));
    await waitFor(() => pushes('juwel', t1).length >= 2, 8000);
    const second = pushes('juwel', t1)[1];
    log('Not accepted: it rings again ("reminder 2/3")', !!second && /reminder 2\/3/.test(second.data.body), second && second.data.body);
    const mine = (await call('GET', '/api/alerts/mine', null, JUWEL)).data;
    log('Alert list: waiting for Juwel with kind POOL', mine.enabled === true && mine.alerts.some(a => a.taskId === t1 && a.kind === 'POOL' && a.room === 305 && a.createdBy === 'SaUdi'), JSON.stringify(mine.alerts));

    // ============ 2. accept: the others get a quiet "taken", repeats stop
    await call('POST', `/api/tasks/${t1}/accept`, {}, JUWEL);
    await call('POST', `/api/alerts/${t1}/ack`, { action: 'accept' }, JUWEL);
    await waitFor(() => pushes('ridoy', t1).some(g => g.data.silent));
    const taken = pushes('ridoy', t1).find(g => g.data.silent);
    log('After Juwel accepts: Ridoy\'s alert is quietly replaced by "taken"', !!taken && taken.data.title === 'Taken · Room 305' && /accepted by Juwel Mia/.test(taken.data.body), taken && JSON.stringify(taken.data));
    log('Ridoy\'s list no longer has it', !(await call('GET', '/api/alerts/mine', null, RIDOY)).data.alerts.some(a => a.taskId === t1));
    const nJ = pushes('juwel', t1).length, nR = pushes('ridoy', t1).length; await sleep(5000);
    log('No more rings for that task after acceptance', pushes('juwel', t1).length === nJ && pushes('ridoy', t1).length === nR, nJ + '/' + nR);
    log('The accepter gets no "taken" notice and no new "for you" alert', !pushes('juwel', t1).some(g => g.data.silent || /for you/.test(g.data.title)));

    // ============ 3. repeats stop at the maximum
    const t2 = await newTask(306, RECEP);
    await waitFor(() => pushes('ridoy', t2).length >= 3, 15000); await sleep(5000);
    log('Never more than 3 rings (ALERT_MAX_SENDS)', pushes('ridoy', t2).length === 3, String(pushes('ridoy', t2).length));
    log('…but the in-app card keeps waiting until answered', (await call('GET', '/api/alerts/mine', null, RIDOY)).data.alerts.some(a => a.taskId === t2));
    await call('POST', `/api/alerts/${t2}/ack`, { action: 'dismiss' }, RIDOY);
    log('"Not now" removes it for that person only', !(await call('GET', '/api/alerts/mine', null, RIDOY)).data.alerts.some(a => a.taskId === t2) && (await call('GET', '/api/alerts/mine', null, JUWEL)).data.alerts.some(a => a.taskId === t2));
    await call('POST', `/api/tasks/${t2}/accept`, {}, JUWEL); await call('POST', `/api/alerts/${t2}/ack`, { action: 'accept' }, JUWEL);

    // ============ 4. assigned task: only that person, until "Got it"
    const t3 = await newTask(307, OWNER, { assignedId: 'juwel' });
    await waitFor(() => pushes('juwel', t3).length >= 1);
    const a3 = pushes('juwel', t3)[0].data;
    log('Assigned task: "New task for you" with kind ASSIGNED', a3.title === 'New task for you · Room 307' && a3.kind === 'ASSIGNED' && a3.multi === false, JSON.stringify(a3));
    log('…and nobody else is alerted', pushes('ridoy', t3).length === 0);
    await waitFor(() => pushes('juwel', t3).length >= 2, 8000);
    await call('POST', `/api/alerts/${t3}/ack`, { action: 'ok' }, JUWEL);
    const n3 = pushes('juwel', t3).length; await sleep(5000);
    log('"Got it" stops the repeats', pushes('juwel', t3).length === n3 && n3 >= 2, String(n3));

    // ============ 5. reassignment rings the new person
    await call('POST', `/api/tasks/${t3}/reassign`, { assignedId: 'ridoy' }, OWNER);
    await waitFor(() => pushes('ridoy', t3).length >= 1);
    log('Reassigned task rings the new person ("for you")', pushes('ridoy', t3).length >= 1 && /for you · Room 307/.test(pushes('ridoy', t3)[0].data.title));
    await call('POST', `/api/alerts/${t3}/ack`, { action: 'ok' }, RIDOY);

    // ============ 6. creator is never alerted about their own task
    const t4 = await newTask(308, JUWEL);
    await waitFor(() => pushes('ridoy', t4).length >= 1); await sleep(1500);
    log('Creator is not alerted about their own task', pushes('juwel', t4).length === 0 && pushes('ridoy', t4).length >= 1);
    await call('POST', `/api/tasks/${t4}/accept`, {}, RIDOY); await call('POST', `/api/alerts/${t4}/ack`, { action: 'accept' }, RIDOY);

    // ============ 7. service worker: buttons + stays on screen
    const sw = await (await fetch(BASE_URL + '/sw.js')).text();
    log('Lock-screen notification has Accept / Got it buttons and stays on screen', /action: 'accept'/.test(sw) && /action: 'ok'/.test(sw) && /requireInteraction: isTask/.test(sw) && !/addEventListener\('fetch'/.test(sw));

    // ============ 8. in-app full-screen card
    const pageFor = async (tok) => {
      const ctx = await browser.newContext({ viewport: { width: 430, height: 900 } }); const p = await ctx.newPage();
      p.on('pageerror', e => jsErrors.push(e.message));
      await p.addInitScript(t => localStorage.setItem('hotelops_token', t), tok);
      await p.goto(BASE_URL + '/', { waitUntil: 'networkidle' }); await p.waitForSelector('#appShell:visible', { timeout: 10000 });
      return { ctx, p };
    };
    const J = await pageFor(JUWEL), R = await pageFor(RIDOY);
    await J.p.evaluate(() => { window.__chimes = 0; const o = playChime; window.playChime = () => { window.__chimes++; o(); }; });
    const t5 = await newTask(309, RECEP, { priority: 'Urgent', description: 'Two bath towels please' });
    await sleep(4500); await J.p.evaluate(() => loadIncoming()); await R.p.evaluate(() => loadIncoming());
    await J.p.waitForSelector('#incomingOverlay #incAccept', { timeout: 8000 });
    const card = await J.p.textContent('#incomingOverlay');
    log('App: full-screen card with room, type, URGENT, note and Accept / Not now', /Room 309/.test(card) && /Extra Towels/.test(card) && /URGENT/.test(card) && /Two bath towels please/.test(card) && /Not now/.test(card) && /waiting/.test(card), card.replace(/\s+/g, ' ').slice(0, 200));
    await sleep(5600);
    log('App: it keeps ringing while the card is open', await J.p.evaluate(() => window.__chimes >= 2), String(await J.p.evaluate(() => window.__chimes)));
    log('App: the same card is on Ridoy\'s screen', await R.p.isVisible('#incomingOverlay #incAccept'));
    await J.p.click('#incAccept');
    await J.p.waitForSelector('#incomingOverlay', { state: 'detached', timeout: 8000 });
    const row = db.prepare('SELECT status, assigned_id FROM tasks WHERE id=?').get(t5);
    log('App: Accept takes the task (IN_PROGRESS, Juwel) and closes the card', row.status === 'IN_PROGRESS' && row.assigned_id === 'juwel', JSON.stringify(row));
    const before = await J.p.evaluate(() => window.__chimes); await sleep(3000);
    log('App: ringing stops after Accept', (await J.p.evaluate(() => window.__chimes)) === before);
    await sleep(4500); await R.p.evaluate(() => loadIncoming());
    await R.p.waitForSelector('#incomingOverlay', { state: 'detached', timeout: 10000 }).catch(() => {});
    log('App: Ridoy\'s card disappears once Juwel has it', !(await R.p.$('#incomingOverlay')));

    const t6 = await newTask(310, OWNER, { assignedId: 'ridoy' });
    await sleep(4500); await R.p.evaluate(() => loadIncoming());
    await R.p.waitForSelector('#incomingOverlay #incOk', { timeout: 8000 });
    log('App: a task given to me shows "Got it" (no Not now)', /New task for you/i.test(await R.p.textContent('#incomingOverlay')) && !(await R.p.$('#incLater')));
    await R.p.click('#incOk'); await R.p.waitForSelector('#incomingOverlay', { state: 'detached', timeout: 8000 });
    log('App: "Got it" closes it on the server too', !(await call('GET', '/api/alerts/mine', null, RIDOY)).data.alerts.some(a => a.taskId === t6));

    // Opened from the notification's Accept button: /?alert=<id>&do=accept
    const t7 = await newTask(311, RECEP);
    await sleep(4500);
    await R.p.goto(BASE_URL + '/?alert=' + t7 + '&do=accept', { waitUntil: 'networkidle' });
    await waitFor(() => db.prepare('SELECT status FROM tasks WHERE id=?').get(t7).status === 'IN_PROGRESS', 8000);
    const r7 = db.prepare('SELECT status, assigned_id FROM tasks WHERE id=?').get(t7);
    log('Notification "Accept" button: opening the app accepts the task', r7.status === 'IN_PROGRESS' && r7.assigned_id === 'ridoy', JSON.stringify(r7));
    log('…and the address bar is cleaned', (await R.p.evaluate(() => location.search)) === '');
    await J.ctx.close(); await R.ctx.close();
    log('No JavaScript errors', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    sink.close();
    await browser.close();
    process.exit(summarize() ? 1 : 0);
  }
})();
