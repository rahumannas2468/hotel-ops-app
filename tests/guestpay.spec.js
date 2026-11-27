// Coffee Shop menu + payment at checkout (2026-11). run-all.js starts this
// spec's server with the guest QR routes on and Lite pointed at a FAKE Lite
// API on 127.0.0.1:18762 (dummy key, dummy webhook secret) — no real account,
// key or money. Proves: the Owner loads the 65-item NAS POS menu (prices,
// Arabic names, photos), guests see it only once published, and pick how to
// pay — pay now (Lite, order reaches the Coffee Shop only once paid), pay on
// delivery (Coffee Shop marks cash / card), charge to room (Reception /
// Accounts mark it posted in Jaras) — with permissions, audit and the screens.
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
  // A Coffee Shop employee (not in the seed): a copy of a Housekeeping account.
  const cols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
  const src = db.prepare("SELECT * FROM users WHERE id='juwel'").get();
  const cs = Object.assign({}, src, { id: 'csbarista', name: 'Cafe Barista', role: 'Coffee Shop' });
  if (cols.includes('department')) cs.department = 'Coffee Shop';
  if (cols.includes('dept')) cs.dept = 'Coffee Shop';
  if (cols.includes('username')) cs.username = 'csbarista';
  db.prepare(`INSERT INTO users (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map(c => cs[c] === undefined ? null : cs[c]));
  const tok = (room) => db.prepare('SELECT token FROM guest_qr WHERE room=?').get(room).token;
  const ck = () => crypto.randomBytes(9).toString('base64url');
  const g = (method, path, body) => call(method, path, body);

  // ---------- fake Lite API (same paths as https://api.lite.sa)
  const links = {}, reqs = []; let liteDown = false;
  const lite = http.createServer((req, res) => { const ch = []; req.on('data', c => ch.push(c)); req.on('end', () => {
    let body = null; try { body = JSON.parse(Buffer.concat(ch).toString() || 'null'); } catch (e) {}
    const u = new URL(req.url, 'http://x'); reqs.push({ method: req.method, path: u.pathname + u.search, headers: req.headers, body });
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    let m;
    if ((m = u.pathname.match(/^\/pay\/([\w-]+)$/))) { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><title>Fake Lite</title><h1 id="fakeLite">Fake Lite payment page ' + m[1] + '</h1>'); }
    if (req.headers['x-api-key'] !== 'sk_sandbox_ci_dummy') return send(401, { message: 'bad key' });
    if (req.method === 'POST' && u.pathname === '/payment-links') {
      if (liteDown) return send(503, { message: 'down' });
      const id = crypto.randomUUID();
      links[id] = { id, hostedUrl: 'http://127.0.0.1:18762/pay/' + id, status: 'ACTIVE', paidCount: 0, amount: body.amount, merchantReferenceId: body.merchant_reference_id };
      return send(201, links[id]);
    }
    if ((m = u.pathname.match(/^\/payment-links\/([\w-]+)$/))) { const l = links[m[1]]; return l ? send(200, l) : send(404, { message: 'nf' }); }
    if (req.method === 'GET' && u.pathname === '/payments') {
      const l = Object.values(links).find(x => x.merchantReferenceId === u.searchParams.get('order_id') && x.status === 'PAID');
      return send(200, { data: l ? [{ id: 'pay_' + l.id.slice(0, 8), status: 'CAPTURED', cardBrand: 'APPLE_PAY' }] : [] });
    }
    send(404, { message: 'no route' });
  }); });
  await new Promise(r => lite.listen(18762, '127.0.0.1', r));
  const liteIdOf = (reqRow) => db.prepare('SELECT lite_id FROM pay_links WHERE id=?').get(reqRow.pay_link_id).lite_id;
  const reqByRef = (ref) => db.prepare('SELECT * FROM guest_qr_requests WHERE ref=?').get(ref);
  const taskOf = (ref) => { const r = reqByRef(ref); return r && r.task_id ? db.prepare('SELECT * FROM tasks WHERE id=?').get(r.task_id) : null; };
  const waitFor = async (pred, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (pred()) return true; await sleep(200); } return false; };
  const jsErrors = [];
  // Tap a staff button; the screen refreshes itself every few seconds, so tap again if the first tap hit a re-drawn button.
  const tapUntil = async (p, sel, done) => { for (let i = 0; i < 4 && !done(); i++) { await p.click(sel, { timeout: 4000 }).catch(() => {}); await waitFor(done, 4000); } return done(); };
  // Staff pages: the full-screen "new task / payment received" cards (tested in their own specs) are kept out of the way.
  const quiet = (p) => p.evaluate(() => { try{ Incoming.list = []; window.renderIncoming = () => {}; App.loadIncoming = async () => {}; }catch(e){} const o = document.getElementById('incomingOverlay'); if(o) o.remove(); });
  const pageFor = async (tokn, url = '/') => {
    const ctx = await browser.newContext({ viewport: { width: 430, height: 900 } }); const p = await ctx.newPage();
    p.on('pageerror', e => jsErrors.push(e.message));
    if (tokn) await p.addInitScript(t => localStorage.setItem('hotelops_token', t), tokn);
    await p.goto(BASE_URL + url, { waitUntil: 'networkidle' });
    return { ctx, p };
  };

  try {
    const OWNER = sessionOf('nasser'), RECEP = sessionOf('saudi'), ACC = sessionOf('ahmad'), HK = sessionOf('juwel'), CS = sessionOf('csbarista');

    // ============ the NAS Coffee Shop menu (POS) — Owner loads it
    const a0 = (await call('GET', '/api/admin/guest-menu?shop=coffee', null, OWNER)).data;
    log('Menu manager offers the NAS menu: 65 items, not loaded yet', a0.posMenu && a0.posMenu.items === 65 && a0.posMenu.loaded === false);
    log('Coffee Shop staff cannot load it (403)', (await call('POST', '/api/admin/guest-menu/load-pos', { confirm: 'LOAD' }, CS)).status === 403);
    log('Loading needs the typed word LOAD (400)', (await call('POST', '/api/admin/guest-menu/load-pos', { confirm: 'yes' }, OWNER)).status === 400);
    // Owner loads it from the screen
    {
      const O = await pageFor(OWNER); await O.p.waitForSelector('#appShell:visible', { timeout: 10000 }); await quiet(O.p);
      await O.p.evaluate(() => App.gmOpen('coffee')); await O.p.waitForSelector('#gmPos', { timeout: 8000 });
      log('UI: "NAS Coffee Shop menu — 65 items with photos" card for the Owner', /65 items with photos/.test(await O.p.textContent('#gmPos')));
      await O.p.fill('#gmLoadConfirm', 'LOAD'); await O.p.click('#gmLoadPosBtn');
      await O.p.waitForSelector('#gm-cfm_hot_v60', { timeout: 8000 });
      log('UI: after loading, the card is gone and Hot V60 is listed with its photo', !(await O.p.$('#gmPos')) && (await O.p.getAttribute('#gm-cfm_hot_v60 .gm-th img', 'src')) === '/guest/menu/cfm_hot_v60.jpg');
      await O.ctx.close();
    }
    const items = db.prepare("SELECT * FROM guest_menu WHERE shop='coffee' AND key LIKE 'cfm%'").all();
    const price = (k) => (items.find(i => i.key === k) || {}).price;
    log('65 NAS items added (audited); the 27 demo items are hidden, not deleted', items.length === 65 && db.prepare("SELECT COUNT(*) n FROM guest_menu WHERE shop='coffee' AND active=0").get().n === 27
      && db.prepare("SELECT COUNT(*) n FROM guest_menu WHERE shop='coffee'").get().n === 92 && !!db.prepare("SELECT 1 FROM audit_log WHERE action='guest_menu.load_pos'").get());
    log('POS prices kept exactly (Hot V60 16, Spanish Latte 18, Large Saudi Coffee 30, Small Water 2, Baja Mix 18, Breakfast Package 30)',
      price('cfm_hot_v60') === 16 && price('cfm_spanish_latte') === 18 && price('cfm_large_saudi_coffee') === 30 && price('cfm_small_water') === 2 && price('cfm_baja_mix') === 18 && price('cfm_breakfast_package') === 30);
    log('Every NAS item has an Arabic name and a category from the POS', items.every(i => /[؀-ۿ]/.test(i.title_ar) && ['hot', 'cold', 'breakfast', 'sandwiches', 'snacks'].includes(i.cat))
      && items.filter(i => i.cat === 'hot').length === 18 && items.filter(i => i.cat === 'cold').length === 21 && items.filter(i => i.cat === 'breakfast').length === 5 && items.filter(i => i.cat === 'sandwiches').length === 8 && items.filter(i => i.cat === 'snacks').length === 13);
    const a1 = (await call('GET', '/api/admin/guest-menu?shop=coffee', null, OWNER)).data;
    log('Menu manager: 5 POS categories, every NAS item has a built-in photo', a1.categories.map(c => c.key).join() === 'hot,cold,breakfast,sandwiches,snacks' && a1.items.filter(i => /^cfm_/.test(i.key)).every(i => i.builtInPhoto) && a1.posMenu.loaded === true);
    log('Loading again adds nothing and changes nothing', (await call('POST', '/api/admin/guest-menu/load-pos', { confirm: 'LOAD' }, OWNER)).data.added === 0);
    const ph = await fetch(BASE_URL + '/guest/menu/cfm_hot_v60.jpg');
    log('Photo file is served (image/jpeg)', ph.status === 200 && /image\/jpeg/.test(ph.headers.get('content-type')));

    // ============ guests: not published → no payment choice; published → menu + 3 ways to pay
    const T = tok(201);
    const s0 = (await g('GET', `/api/guest/${T}/session`)).data;
    log('Not published: guests do not see the NAS menu and get no payment choice', !s0.catalog.some(c => /^cfm_/.test(c.key)) && s0.menu.payMethods.length === 0);
    log('Not published: a payment choice is refused (409)', (await g('POST', `/api/guest/${T}/requests`, { kind: 'coffee_order', items: [{ key: 'cf_latte', qty: 1 }], payMethod: 'ROOM', clientKey: ck() })).status === 409);
    log('Owner publishes', (await call('POST', '/api/admin/guest-menu/publish', { publish: true, confirm: 'PUBLISH', shop: 'coffee' }, OWNER)).data.published === true);
    const s1 = (await g('GET', `/api/guest/${T}/session`)).data;
    const cf = s1.catalog.filter(c => c.shop === 'coffee');
    log('Published: guests see the 65 NAS items in 5 categories, with photos', cf.length === 65 && s1.menu.categories.map(c => c.key).join() === 'hot,cold,breakfast,sandwiches,snacks' && cf.every(c => /^\/guest\/menu\/cfm_[a-z0-9_]+\.jpg$/.test(c.photoUrl)) && s1.menu.demo === false);
    log('Published: Pay now (Lite), Pay on delivery and Charge to room are offered', s1.menu.payMethods.join() === 'ONLINE,ON_DELIVERY,ROOM');
    log('Unknown payment option refused (400)', (await g('POST', `/api/guest/${T}/requests`, { kind: 'coffee_order', items: [{ key: 'cfm_latte', qty: 1 }], payMethod: 'CRYPTO', clientKey: ck() })).status === 400);

    // ============ charge to room
    const room = await g('POST', `/api/guest/${T}/requests`, { kind: 'coffee_order', items: [{ key: 'cfm_spanish_latte', qty: 2 }, { key: 'cfm_croissant', qty: 1 }], payMethod: 'ROOM', clientKey: ck() });
    const rr = room.data.request;
    log('Charge to room: order sent (41 SAR = 2 × 18 + 5), awaiting phone confirmation', room.status === 201 && rr.amount === 41 && rr.status === 'AWAITING_CONFIRMATION' && rr.pay.method === 'ROOM' && rr.pay.status === 'TO_POST');
    const rt = taskOf(rr.ref);
    log('…Coffee Shop task tells staff to call and Reception / Accounts to post 41 SAR to Room 201 in Jaras', rt && rt.dept === 'Coffee Shop' && /CHARGE TO ROOM 201/.test(rt.description) && /post 41 SAR to Room 201 in Jaras/.test(rt.description));
    log('…Reception and Accounts are told there is a room charge to post', !!db.prepare("SELECT 1 FROM notifications n JOIN users u ON u.id=n.user_id WHERE n.type='guest_room_charge' AND u.role='Reception'").get() && !!db.prepare("SELECT 1 FROM notifications n JOIN users u ON u.id=n.user_id WHERE n.type='guest_room_charge' AND u.role='Accounts'").get());
    const csList = (await call('GET', '/api/guest-orders?filter=open', null, CS)).data;
    log('Coffee Shop sees it but cannot mark it posted', csList.orders.some(o => o.ref === rr.ref && !o.canPost) && (await call('POST', `/api/guest-orders/${rr.ref}/payment`, { action: 'posted' }, CS)).status === 403);
    log('Housekeeping cannot open guest order payments (403)', (await call('GET', '/api/guest-orders', null, HK)).status === 403);

    // ============ pay on delivery
    const del = await g('POST', `/api/guest/${T}/requests`, { kind: 'coffee_order', items: [{ key: 'cfm_hot_v60', qty: 1 }, { key: 'cfm_pancake', qty: 1 }], payMethod: 'ON_DELIVERY', clientKey: ck() });
    const dr = del.data.request;
    log('Pay on delivery: order sent (24 SAR), "collect on delivery"', del.status === 201 && dr.amount === 24 && dr.pay.status === 'COLLECT' && dr.status === 'AWAITING_CONFIRMATION');
    log('…task tells staff to collect 24 SAR (cash or card)', /PAY ON DELIVERY: collect 24 SAR \(cash or card\)/.test(taskOf(dr.ref).description));
    log('Housekeeping cannot mark it paid (403)', (await call('POST', `/api/guest-orders/${dr.ref}/payment`, { action: 'cash' }, HK)).status === 403);
    const bt = (await call('GET', '/api/guest-orders/by-task/' + taskOf(dr.ref).id, null, CS)).data;
    log('Coffee Shop sees the payment on the task (with cash / card buttons)', bt.order && bt.order.ref === dr.ref && bt.order.canCollect === true);

    // ============ pay now (Lite)
    const before = reqs.length;
    const on = await g('POST', `/api/guest/${T}/requests`, { kind: 'coffee_order', items: [{ key: 'cfm_iced_latte', qty: 1 }, { key: 'cfm_cookies', qty: 2 }], payMethod: 'ONLINE', clientKey: ck() });
    const or = on.data.request;
    log('Pay now: order created with a Lite payment page, waiting for payment', on.status === 201 && /^http:\/\/127\.0\.0\.1:18762\/pay\//.test(on.data.payUrl) && or.status === 'AWAITING_PAYMENT' && or.pay.status === 'AWAITING_PAYMENT' && or.pay.url === on.data.payUrl && or.amount === 32);
    log('…nothing reaches the Coffee Shop before payment (no task)', !reqByRef(or.ref).task_id);
    const lr = reqs.slice(before).find(r => r.method === 'POST');
    log('…Lite gets 3200 halalas, our reference, 1 hour, the room page as return address, no guest data', lr && lr.body.amount === 3200 && lr.body.currency === 'SAR' && lr.body.mode === 'SINGLE_USE' && /^NAS-/.test(lr.body.merchant_reference_id)
      && lr.body.redirect_urls && lr.body.redirect_urls.success === 'https://guest.test.local/g/' + T && !lr.body.customer && lr.body.metadata.source === 'guest-qr'
      && Math.abs(Date.parse(lr.body.expires_at) - Date.now() - 3600000) < 120000, JSON.stringify(lr && lr.body).slice(0, 300));
    const pl = db.prepare('SELECT * FROM pay_links WHERE id=?').get(reqByRef(or.ref).pay_link_id);
    log('…the link is in Payments as "Guest · room QR", Coffee Shop, Room 201', pl && pl.source === 'guest-qr' && pl.purpose === 'COFFEE_SHOP' && pl.room === '201' && pl.amount === 3200);
    // guest pays on Lite; back on the room page the order is checked at once
    const lid = liteIdOf(reqByRef(or.ref)); links[lid].status = 'PAID'; links[lid].paidCount = 1;
    const key = on.data.trackKey;
    let tr = (await g('POST', `/api/guest/${T}/track`, { requests: [{ ref: or.ref, key }] })).data.requests[0];
    await waitFor(() => !!reqByRef(or.ref).task_id, 6000);
    tr = (await g('POST', `/api/guest/${T}/track`, { requests: [{ ref: or.ref, key }] })).data.requests[0];
    const ot = taskOf(or.ref);
    log('Once Lite says paid: order reaches the Coffee Shop, marked PAID ONLINE, no phone call needed', tr.pay.status === 'PAID' && !tr.pay.url && ot && /PAID ONLINE ✓ 32 SAR via Lite/.test(ot.description) && reqByRef(or.ref).needs_confirm === 0 && tr.status === 'SENT');
    log('…and Accounts gets the "payment received" alert', !!db.prepare("SELECT 1 FROM pay_alerts WHERE link_id=? AND user_id='ahmad'").get(pl.id));
    // a second online order that is never paid
    const on2 = await g('POST', `/api/guest/${T}/requests`, { kind: 'coffee_order', items: [{ key: 'cfm_mojito', qty: 1 }], payMethod: 'ONLINE', clientKey: ck() });
    const lid2 = liteIdOf(reqByRef(on2.data.request.ref)); links[lid2].status = 'EXPIRED';
    await waitFor(() => reqByRef(on2.data.request.ref).pay_status === 'EXPIRED', 8000);
    const tr2 = (await g('POST', `/api/guest/${T}/track`, { requests: [{ ref: on2.data.request.ref, key: on2.data.trackKey }] })).data.requests[0];
    log('Not paid in time: order cancelled, never sent to the Coffee Shop', tr2.status === 'CANCELLED' && tr2.pay.status === 'EXPIRED' && !reqByRef(on2.data.request.ref).task_id);
    // Lite unreachable
    liteDown = true;
    const keyDown = ck();
    const down = await g('POST', `/api/guest/${T}/requests`, { kind: 'coffee_order', items: [{ key: 'cfm_tuna', qty: 1 }], payMethod: 'ONLINE', clientKey: keyDown });
    log('Lite unreachable: guest is asked to choose another way to pay (502)', down.status === 502 && down.data.payUnavailable === true);
    const retry = await g('POST', `/api/guest/${T}/requests`, { kind: 'coffee_order', items: [{ key: 'cfm_tuna', qty: 1 }], payMethod: 'ON_DELIVERY', clientKey: keyDown });
    log('…the same tap can be retried with another option (new order, not a replay)', retry.status === 201 && retry.data.request.pay.status === 'COLLECT');
    liteDown = false;
    const acc = (await call('GET', '/api/guest-orders?filter=all', null, ACC)).data;
    log('Accounts list: failed online attempt hidden; room charge / delivery / paid online listed', !acc.orders.some(o => o.status === 'FAILED') && ['TO_POST', 'COLLECT', 'PAID', 'EXPIRED'].every(s => acc.orders.some(o => o.status === s)) && acc.canPost === true);

    // ============ staff screens
    // Reception: Payments tab → room charge → "Posted in Jaras"
    {
      const R = await pageFor(RECEP); await R.p.waitForSelector('#appShell:visible', { timeout: 10000 });
      await R.p.waitForSelector('#splashScreen', { state: 'hidden', timeout: 10000 }).catch(() => {}); await quiet(R.p);
      await R.p.click('#navPayBtn'); await R.p.waitForSelector('#pyCoffeeOrders', { timeout: 8000 });
      log('UI: Payments tab shows "Coffee orders to settle" with the room charge', /1 room charge to post/.test(await R.p.textContent('#pyCoffeeOrders')) && await R.p.isVisible('#gpPost-' + rr.ref));
      // (the audit row is written just after the status — wait for both)
      await tapUntil(R.p, '#gpPost-' + rr.ref, () => reqByRef(rr.ref).pay_status === 'POSTED' && !!db.prepare("SELECT 1 FROM audit_log WHERE action='guest_order.room_charge_posted'").get());
      log('UI: Reception taps "Posted in Jaras" → posted, by whom, audited', reqByRef(rr.ref).pay_status === 'POSTED' && reqByRef(rr.ref).pay_done_by === 'saudi' && !!db.prepare("SELECT 1 FROM audit_log WHERE action='guest_order.room_charge_posted'").get());
      log('Posting twice is refused (409)', (await call('POST', `/api/guest-orders/${rr.ref}/payment`, { action: 'posted' }, ACC)).status === 409);
      await R.ctx.close();
    }
    // Coffee Shop: task detail → "Paid – cash"
    {
      const C = await pageFor(CS); await C.p.waitForSelector('#appShell:visible', { timeout: 10000 });
      await C.p.waitForSelector('#splashScreen', { state: 'hidden', timeout: 10000 }).catch(() => {}); await quiet(C.p);
      const tid = taskOf(dr.ref).id;
      await C.p.waitForFunction(id => State.tasks && State.tasks.some(t => t.id === id), tid, { timeout: 10000 });
      await C.p.evaluate(id => App.openTaskDetail(id), tid);
      await C.p.waitForSelector('#gpCash-' + dr.ref, { timeout: 8000 });
      log('UI: Coffee Shop task shows "Pay on delivery · 24.00 SAR" with cash / card buttons', /Pay on delivery · 24\.00 SAR/.test(await C.p.textContent('#gpay-' + tid)) && await C.p.isVisible('#gpCard-' + dr.ref));
      await tapUntil(C.p, '#gpCash-' + dr.ref, () => reqByRef(dr.ref).pay_status === 'PAID_CASH' && !!db.prepare("SELECT 1 FROM audit_log WHERE action='guest_order.paid_on_delivery'").get());
      log('UI: barista taps "Paid – cash" → recorded and audited', reqByRef(dr.ref).pay_status === 'PAID_CASH' && reqByRef(dr.ref).pay_done_by === 'csbarista' && !!db.prepare("SELECT 1 FROM audit_log WHERE action='guest_order.paid_on_delivery'").get());
      await C.ctx.close();
    }
    // Guest page: menu, photos, the three choices, charge to room
    {
      const G = await pageFor(null, '/g/' + tok(202));
      await G.p.click('#goEn'); await G.p.click('#tile-cf'); await G.p.waitForSelector('#catBar', { timeout: 8000 });
      log('UI guest: categories Hot Drinks … Snacks, Hot V60 card with its photo and 16 SAR',
        /Hot Drinks/.test(await G.p.textContent('#catBar')) && /Snacks/.test(await G.p.textContent('#catBar')) && (await G.p.getAttribute('#card-cfm_hot_v60 img', 'src')) === '/guest/menu/cfm_hot_v60.jpg' && /16/.test(await G.p.textContent('#card-cfm_hot_v60 .price')));
      await G.p.click('#add-cfm_hot_v60'); await G.p.click('#add-cfm_croissant'); await G.p.click('#viewCartBtn');
      await G.p.waitForSelector('#payOpts');
      log('UI guest: cart offers Pay now / Pay on delivery / Charge to my room; order button waits for a choice',
        (await G.p.locator('#payOpts .opt').count()) === 3 && await G.p.isDisabled('#orderBtn'));
      await G.p.click('#pay-ROOM');
      log('UI guest: choosing "Charge to my room" explains it', /added to your room bill/.test(await G.p.textContent('#payNote')) && !(await G.p.isDisabled('#orderBtn')));
      await G.p.click('#orderBtn'); await G.p.click('#yesBtn');
      await G.p.waitForSelector('#payStatus', { timeout: 8000 });
      log('UI guest: order sent — "Charge to room", Room 202', (await G.p.textContent('#payStatus')) === 'Charge to room' && /Charged to Room 202/.test(await G.p.textContent('#payBox')));
      // pay now → goes to (fake) Lite page; coming back shows the order
      await G.p.click('#newReqBtn'); await G.p.click('#tile-cf'); await G.p.click('#add-cfm_latte'); await G.p.click('#viewCartBtn');
      await G.p.click('#pay-ONLINE'); await G.p.click('#orderBtn');
      log('UI guest: confirm asks "Place this order and pay now?"', /pay now/.test(await G.p.textContent('.sheet h3')));
      await Promise.all([G.p.waitForURL(/127\.0\.0\.1:18762\/pay\//, { timeout: 10000 }), G.p.click('#yesBtn')]);
      log('UI guest: taken to the secure payment page', await G.p.isVisible('#fakeLite'));
      const last = db.prepare("SELECT * FROM guest_qr_requests WHERE room=202 AND pay_method='ONLINE' ORDER BY id DESC").get();
      const l3 = liteIdOf(last); links[l3].status = 'PAID'; links[l3].paidCount = 1;
      await G.p.goto(BASE_URL + '/g/' + tok(202), { waitUntil: 'networkidle' });
      await G.p.waitForSelector('#refOut', { timeout: 8000 });
      log('UI guest: back on the room page, that order is shown', (await G.p.textContent('#refOut')) === last.ref);
      await waitFor(() => reqByRef(last.ref).pay_status === 'PAID', 15000);
      await G.p.evaluate(() => GuestApp.refresh()); await sleep(800);
      log('UI guest: …and shows "Paid online" once Lite confirms', reqByRef(last.ref).pay_status === 'PAID' && /Paid online/.test(await G.p.textContent('#payStatus')));
      await G.ctx.close();
    }
    log('No JavaScript errors', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    lite.close();
    await browser.close();
    process.exit(summarize() ? 1 : 0);
  }
})();
