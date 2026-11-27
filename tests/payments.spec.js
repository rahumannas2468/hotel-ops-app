// Payments — Lite payment links (2026-11). run-all.js starts this spec's server
// pointed at a FAKE Lite API on 127.0.0.1:18761 (started below) with dummy
// test values (LITE_API_KEY=sk_sandbox_ci_dummy, LITE_WEBHOOK_SECRET=ci-webhook-secret,
// PAY_POLL_MS=2000) — no real Lite account, key or money is involved.
// Proves: who can see / create / refund, validation, the request Ops sends to
// Lite, signed webhook -> instant check -> PAID + alerts, polling alone also
// catches a payment, disable, refund (Owner only), duplicate webhooks ignored,
// and the Payments tab / paid alert in the app.
const crypto = require('crypto');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');
const { BASE_URL, launchOpts, makeLog } = require('./helpers/login');
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const call = async (method, path, body, bearer, headers) => {
    const h = Object.assign({ 'Content-Type': 'application/json' }, headers || {}); if (bearer) h.Authorization = 'Bearer ' + bearer;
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
  // ---------- fake Lite API
  const links = {}, reqs = [];
  const lite = http.createServer((req, res) => { const ch = []; req.on('data', c => ch.push(c)); req.on('end', () => {
    let body = null; try { body = JSON.parse(Buffer.concat(ch).toString() || 'null'); } catch (e) {}
    const u = new URL(req.url, 'http://x'); reqs.push({ method: req.method, path: u.pathname + u.search, headers: req.headers, body });
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.headers['x-api-key'] !== 'sk_sandbox_ci_dummy') return send(401, { message: 'bad key' });
    let m;
    if (req.method === 'POST' && u.pathname === '/api/v1/payment-links') {
      const id = crypto.randomUUID();
      links[id] = { id, hostedUrl: 'https://pay.example.test/l/' + id, status: 'ACTIVE', paidCount: 0, amount: body.amount, merchantReferenceId: body.merchant_reference_id, expiresAt: body.expires_at };
      return send(201, links[id]);
    }
    if ((m = u.pathname.match(/^\/api\/v1\/payment-links\/([\w-]+)$/))) {
      const l = links[m[1]]; if (!l) return send(404, { message: 'not found' });
      if (req.method === 'PATCH') { l.status = body.status; return send(200, l); }
      return send(200, l);
    }
    if (req.method === 'GET' && u.pathname === '/api/v1/payments') {
      const ref = u.searchParams.get('order_id'); const l = Object.values(links).find(x => x.merchantReferenceId === ref && x.status === 'PAID');
      return send(200, { data: l ? [{ id: 'pay_' + l.id.slice(0, 8), status: 'CAPTURED', cardBrand: 'MADA' }] : [] });
    }
    if ((m = u.pathname.match(/^\/api\/v1\/payments\/([\w-]+)\/refund$/)) && req.method === 'POST') return send(202, { payment: { id: m[1] } });
    send(404, { message: 'no route' });
  }); });
  await new Promise(r => lite.listen(18761, '127.0.0.1', r));
  const pay = id => { const l = links[id]; l.status = 'PAID'; l.paidCount = 1; l.lastPaidAt = new Date().toISOString(); };
  const sign = data => crypto.createHmac('sha256', 'ci-webhook-secret').update(JSON.stringify(data)).digest('hex');
  const row = id => db.prepare('SELECT * FROM pay_links WHERE id=?').get(id);
  const waitFor = async (pred, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (pred()) return true; await sleep(200); } return false; };
  const jsErrors = [];

  try {
    const OWNER = sessionOf('nasser'), RECEP = sessionOf('saudi'), ACC = sessionOf('ahmad'), HK = sessionOf('juwel');

    // ============ access
    const stR = (await call('GET', '/api/payments/status', null, RECEP)).data;
    log('Connected in TEST mode (sandbox key)', stR.connected === true && stR.mode === 'test' && stR.webhookSigned === true);
    log('Reception: view + create, no refund', stR.canView && stR.canCreate && !stR.canRefund);
    const stO = (await call('GET', '/api/payments/status', null, OWNER)).data;
    log('Owner: refund allowed', stO.canView && stO.canCreate && stO.canRefund);
    log('Housekeeping cannot open Payments (403)', (await call('GET', '/api/payments', null, HK)).status === 403);
    log('Needs a login (401)', (await call('GET', '/api/payments')).status === 401);

    // ============ validation
    const bad = await call('POST', '/api/payments/links', { purpose: 'DEPOSIT', guestName: 'Guest B', phone: '12', amount: '0' }, RECEP);
    log('Bad mobile / amount refused with a clear message', bad.status === 400 && /mobile/.test(bad.data.error) && /amount/.test(bad.data.error), bad.data && bad.data.error);
    log('Housekeeping cannot create (403)', (await call('POST', '/api/payments/links', { purpose: 'DEPOSIT', guestName: 'X Y', phone: '0512345678', amount: '10' }, HK)).status === 403);
    log('Nothing was sent to Lite for refused requests', reqs.length === 0);

    // ============ create
    const c1 = await call('POST', '/api/payments/links', { purpose: 'DEPOSIT', guestName: 'Guest B', phone: '0551234567', amount: '500', room: '', expiresHours: 24, description: 'Booking deposit · 1 night' }, RECEP);
    const L1 = c1.data && c1.data.link;
    log('Reception creates a link (201) with Lite\'s hosted URL', c1.status === 201 && L1.status === 'ACTIVE' && /^https:\/\/pay\.example\.test\/l\//.test(L1.hostedUrl), JSON.stringify(c1.data).slice(0, 200));
    const r1 = reqs.find(r => r.method === 'POST');
    log('Ops sends Lite: SINGLE_USE, 50000 halalas, SAR, our reference, expiry', r1 && r1.body.mode === 'SINGLE_USE' && r1.body.amount === 50000 && r1.body.currency === 'SAR' && /^NAS-/.test(r1.body.merchant_reference_id) && !!r1.body.expires_at && r1.body.description === 'Booking deposit · 1 night', JSON.stringify(r1 && r1.body));
    log('…with the guest (+966 551234567) and an idempotency key', r1.body.customer.phone_country_code === '+966' && r1.body.customer.phone_number === '551234567' && r1.body.customer.first_name === 'Guest' && !!r1.headers['x-idempotency-key']);
    log('The API key goes only in the x-api-key header (never to the app)', r1.headers['x-api-key'] === 'sk_sandbox_ci_dummy' && !JSON.stringify(c1.data).includes('sk_sandbox'));
    const list1 = (await call('GET', '/api/payments', null, ACC)).data;
    log('Accounts sees it as WAITING', list1.kpis.waiting === 1 && list1.links[0].id === L1.id && list1.links[0].createdByName === 'SaUdi');

    // ============ signed webhook -> instant check -> PAID
    const liteId1 = row(L1.id).lite_id; pay(liteId1);
    const wh = { event: 'payment.captured', mode: 'sandbox', data: { id: 'pay_wh_1', orderId: row(L1.id).ref, amount: 50000, currency: 'SAR', status: 'CAPTURED', paymentMethod: 'APPLE_PAY', channelId: null } };
    const w1 = await call('POST', '/api/payments/lite-webhook', wh, null, { 'x-lite-signature': sign(wh.data), 'x-idempotency-key': 'wh-1' });
    await waitFor(() => row(L1.id).status === 'PAID', 5000);
    log('Signed webhook: link becomes PAID right away', w1.status === 200 && row(L1.id).status === 'PAID', row(L1.id).status);
    // The id comes from the signed webhook or from Lite's payment list (whichever arrives first).
    log('…and the payment id is kept (for refunds)', ['pay_wh_1', 'pay_' + liteId1.slice(0, 8)].includes(row(L1.id).payment_id) && !!row(L1.id).method, row(L1.id).payment_id);
    const pid1 = row(L1.id).payment_id;
    const dup = await call('POST', '/api/payments/lite-webhook', wh, null, { 'x-lite-signature': sign(wh.data), 'x-idempotency-key': 'wh-1' });
    log('Same webhook twice is ignored', dup.data.duplicate === true);
    const forged = { event: 'payment.captured', data: { id: 'evil', orderId: 'NAS-NOPE', status: 'CAPTURED' } };
    const fr = await call('POST', '/api/payments/lite-webhook', forged, null, { 'x-lite-signature': 'deadbeef', 'x-idempotency-key': 'wh-forged' });
    log('A forged webhook cannot mark anything paid (Ops asks Lite itself)', fr.status === 200 && !db.prepare(`SELECT 1 FROM pay_links WHERE payment_id='evil'`).get());

    // ============ alerts
    const aR = (await call('GET', '/api/payments/alerts', null, RECEP)).data.alerts;
    const aA = (await call('GET', '/api/payments/alerts', null, ACC)).data.alerts;
    const aO = (await call('GET', '/api/payments/alerts', null, OWNER)).data.alerts;
    log('Paid alert for the creator, Accounts and the Owner', [aR, aA, aO].every(a => a.some(x => x.payId === L1.id && x.amountText === '500.00' && x.guestName === 'Guest B')), JSON.stringify(aA));
    log('No alert for Housekeeping', (await call('GET', '/api/payments/alerts', null, HK)).data.alerts.length === 0);
    await call('POST', `/api/payments/alerts/${L1.id}/ack`, {}, RECEP);
    log('"Got it" closes it for that person only', !(await call('GET', '/api/payments/alerts', null, RECEP)).data.alerts.length && (await call('GET', '/api/payments/alerts', null, ACC)).data.alerts.length === 1);

    // ============ polling alone also catches a payment (no webhook)
    const c2 = (await call('POST', '/api/payments/links', { purpose: 'LATE_CHECKOUT', guestName: 'Guest C', phone: '+966 55 765 4321', amount: '150', room: '212' }, ACC)).data.link;
    pay(row(c2.id).lite_id);
    await waitFor(() => row(c2.id).status === 'PAID', 8000);
    log('Without a webhook the minute check still finds the payment', row(c2.id).status === 'PAID' && row(c2.id).payment_id === 'pay_' + row(c2.id).lite_id.slice(0, 8) && row(c2.id).method === 'MADA', JSON.stringify({ s: row(c2.id).status, p: row(c2.id).payment_id }));

    // ============ disable
    const c3 = (await call('POST', '/api/payments/links', { purpose: 'EXTRA_BED', guestName: 'Guest D', phone: '0501112222', amount: '80', room: '118' }, RECEP)).data.link;
    const d3 = await call('POST', `/api/payments/links/${c3.id}/disable`, {}, RECEP);
    log('Disable a waiting link (Lite told DISABLED)', d3.status === 200 && d3.data.link.status === 'DISABLED' && links[row(c3.id).lite_id].status === 'DISABLED');
    log('A disabled link cannot be disabled again', (await call('POST', `/api/payments/links/${c3.id}/disable`, {}, RECEP)).status === 409);

    // ============ refund
    log('Reception cannot refund (403)', (await call('POST', `/api/payments/links/${L1.id}/refund`, { amount: '100', reason: 'x' }, RECEP)).status === 403);
    log('Refund needs a reason', (await call('POST', `/api/payments/links/${L1.id}/refund`, { amount: '100' }, OWNER)).status === 400);
    log('Refund cannot exceed the payment', (await call('POST', `/api/payments/links/${L1.id}/refund`, { amount: '600', reason: 'too much' }, OWNER)).status === 400);
    const rf = await call('POST', `/api/payments/links/${L1.id}/refund`, { amount: '100', reason: 'One night shortened' }, OWNER);
    const rq = reqs.find(r => /\/refund$/.test(r.path));
    log('Owner refunds 100 SAR: Lite gets 10000 halalas + reason', rf.status === 200 && rf.data.link.refundedAmount === 10000 && rq && rq.path === '/api/v1/payments/' + pid1 + '/refund' && rq.body.amount === 10000 && rq.body.reason === 'One night shortened' && !!rq.headers['x-idempotency-key']);
    const det = (await call('GET', `/api/payments/links/${L1.id}`, null, OWNER)).data;
    log('Timeline: created → paid → refunded (logged)', ['created', 'paid', 'refunded'].every(k => det.events.some(e => e.kind === k)) && !!db.prepare(`SELECT 1 FROM audit_log WHERE action='payments.refund'`).get());
    const kp = (await call('GET', '/api/payments', null, OWNER)).data.kpis;
    log('Today\'s total = 500 - 100 + 150 = 550.00', kp.paidTodayText === '550.00', JSON.stringify(kp));

    // ============ UI
    const pageFor = async (tok) => {
      const ctx = await browser.newContext({ viewport: { width: 430, height: 900 } }); const p = await ctx.newPage();
      p.on('pageerror', e => jsErrors.push(e.message));
      await p.addInitScript(t => localStorage.setItem('hotelops_token', t), tok);
      await p.goto(BASE_URL + '/', { waitUntil: 'networkidle' }); await p.waitForSelector('#appShell:visible', { timeout: 10000 });
      return { ctx, p };
    };
    const ackAll = async tok => { for (const a of (await call('GET', '/api/payments/alerts', null, tok)).data.alerts) await call('POST', `/api/payments/alerts/${a.payId}/ack`, {}, tok); };
    await ackAll(RECEP); await ackAll(ACC); await ackAll(OWNER);
    const H = await pageFor(HK);
    log('UI: Housekeeping has no PAY tab', !(await H.p.isVisible('#navPayBtn')));
    await H.ctx.close();
    const R = await pageFor(RECEP);
    log('UI: Reception has the PAY tab', await R.p.isVisible('#navPayBtn'));
    await R.p.click('#navPayBtn');
    await R.p.waitForSelector('#pyNewBtn', { timeout: 8000 });
    const txt = await R.p.textContent('#mainArea');
    log('UI: list shows TEST MODE, totals and links', /TEST MODE/.test(txt) && /Paid today/.test(txt) && /Guest B · Booking deposit/.test(txt) && /PART REFUNDED/.test(txt), txt.slice(0, 160));
    await R.p.click('#pyNewBtn');
    await R.p.waitForSelector('#pyName');
    await R.p.click('#pyPurpose .py-chip[data-code="TRANSPORT"]');
    await R.p.fill('#pyName', 'Guest E'); await R.p.fill('#pyPhone', '0559998877'); await R.p.fill('#pyAmount', '300'); await R.p.fill('#pyDesc', 'Airport pickup');
    await R.p.click('#pyCreateCopy');
    await R.p.waitForSelector('#pyUrl', { timeout: 8000 });
    const nr = db.prepare(`SELECT * FROM pay_links WHERE guest_name='Guest E'`).get();
    log('UI: form creates the link and opens its details with the URL', !!nr && nr.purpose === 'TRANSPORT' && nr.amount === 30000 && nr.description === 'Airport pickup' && /pay\.example\.test/.test(await R.p.textContent('#pyUrl')));
    await sleep(500);
    log('UI: "copied link" is recorded in the timeline', !!db.prepare(`SELECT 1 FROM pay_events WHERE link_id=? AND kind='sent'`).get(nr.id));
    log('UI: Reception sees no Refund button', !(await R.p.$('#pyRefundBtn')));
    await R.ctx.close();
    // paid alert card for Accounts
    const A = await pageFor(ACC);
    pay(nr.lite_id); await waitFor(() => row(nr.id).status === 'PAID', 8000);
    await A.p.evaluate(() => loadIncoming());
    await A.p.waitForSelector('#incomingOverlay #incPayOk', { timeout: 8000 });
    const card = await A.p.textContent('#incomingOverlay');
    log('UI: full-screen "Payment received" card for Accounts', /Payment received/i.test(card) && /300\.00 SAR/.test(card) && /Guest E · Transport/.test(card), card.replace(/\s+/g, ' ').slice(0, 160));
    // first card is the oldest unanswered one: answer them all
    for (let i = 0; i < 4 && await A.p.$('#incPayOk'); i++) { await A.p.click('#incPayOk'); await sleep(300); }
    log('UI: "Got it" clears the cards', !(await A.p.$('#incomingOverlay')));
    await A.p.goto(BASE_URL + '/?pay=' + L1.id, { waitUntil: 'networkidle' });
    await A.p.waitForSelector('.py-tl', { timeout: 8000 });
    log('UI: opening /?pay=<id> (from the notification) shows that payment', /500\.00 SAR/.test(await A.p.textContent('#mainArea')) && (await A.p.evaluate(() => location.search)) === '');
    await A.ctx.close();
    await ackAll(OWNER);
    const O = await pageFor(OWNER);
    await O.p.click('#navPayBtn'); await O.p.waitForSelector('.py-card');
    await O.p.click(`.py-card[data-pay="${c2.id}"]`); await O.p.waitForSelector('#pyRefundBtn');
    await O.p.click('#pyRefundBtn'); await O.p.fill('#pyRefReason', 'Guest left early'); await O.p.click('#pyRefundGo');
    await waitFor(() => row(c2.id).refunded_amount === 15000, 6000);
    log('UI: Owner refunds in full from the details screen', row(c2.id).refunded_amount === 15000);
    await O.ctx.close();
    log('No JavaScript errors', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    lite.close();
    await browser.close();
    process.exit(summarize() ? 1 : 0);
  }
})();
