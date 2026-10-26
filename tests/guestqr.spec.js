// Guest QR Services (2026-10). Fresh TEST database; run-all.js starts this
// spec's server with GUEST_QR_ENABLED=1 (every other spec runs without it and
// phase1-ops.spec.js proves the public routes are inert). Covers: 45 room
// tokens, session, request -> Hotel Ops task, replay + duplicate protection,
// coffee orders priced server-side and held for staff confirmation, complaint
// + photo validation, rate limiting, tracking keys and privacy, staff
// accept/complete reflected to the guest, disable / regenerate, admin list and
// stats, and the mobile guest UI (iPhone + Android sizes, English + Arabic).
const { DatabaseSync } = require('node:sqlite');
const { chromium, devices } = require('playwright');
const { BASE_URL, launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const tok = (room) => db.prepare('SELECT token FROM guest_qr WHERE room=?').get(room).token;
  const g = async (method, path, body) => {
    const r = await fetch(BASE_URL + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch (e) {}
    return { status: r.status, data };
  };
  const ck = () => 'ck' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  try {
    // ================================================== tokens
    const rows = db.prepare('SELECT room, token FROM guest_qr ORDER BY room').all();
    const expected = [...Array(13)].flatMap((_, i) => [101 + i, 201 + i, 301 + i]).concat([401, 402, 403, 404, 405, 406]).sort((a, b) => a - b);
    log('45 rooms have a guest QR token (101–113, 201–213, 301–313, 401–406)', rows.length === 45 && JSON.stringify(rows.map(r => r.room)) === JSON.stringify(expected));
    log('Every token is unique and long (≥ 24 chars, URL-safe)', new Set(rows.map(r => r.token)).size === 45 && rows.every(r => /^[A-Za-z0-9_-]{24,}$/.test(r.token)));
    log('Guest QR tokens are separate from the staff room-scan tokens', !rows.some(r => { const s = db.prepare('SELECT qr_token FROM rooms WHERE number=?').get(r.room); return s && s.qr_token === r.token; }));

    // ================================================== session
    const T101 = tok(101);
    const s1 = await g('GET', `/api/guest/${T101}/session`);
    log('Scanning room 101 opens a session for room 101 (no login)', s1.status === 200 && s1.data.room === 101);
    const cat = s1.data.catalog;
    log('Catalog: housekeeping, maintenance, coffee (with prices), reception and complaint items', ['Housekeeping', 'Maintenance', 'Coffee Shop', 'Reception'].every(d => cat.some(c => c.dept === d)) && cat.some(c => c.key === 'cp_complaint') && cat.filter(c => c.dept === 'Coffee Shop').every(c => c.price > 0));
    log('Hotel information is included', Array.isArray(s1.data.info) && s1.data.info.length > 0);
    log('The session reveals no guest name, booking or earlier requests', JSON.stringify(Object.keys(s1.data).sort()) === '["catalog","hotel","info","laundry","menu","room"]' && !/guest_name|booking|folio/i.test(JSON.stringify(s1.data)));
    const bad = await g('GET', `/api/guest/notarealtoken123456789/session`);
    log('An unknown QR token is refused (404)', bad.status === 404);
    const html = await fetch(`${BASE_URL}/g/${T101}`); const htmlText = await html.text();
    log('/g/<token> serves the guest page with no-referrer + noindex', html.status === 200 && htmlText.includes('Guest Services') && htmlText.includes('no-referrer') && htmlText.includes('noindex'));

    // ================================================== request -> task
    const k1 = ck();
    const r1 = await g('POST', `/api/guest/${T101}/requests`, { kind: 'hk_towels', note: 'Two bath towels please', clientKey: k1 });
    log('Housekeeping request is accepted with a NAS-101-#### reference and a tracking key', r1.status === 201 && /^NAS-101-\d{4}$/.test(r1.data.request.ref) && r1.data.trackKey.length >= 20, JSON.stringify(r1.data));
    const req1 = db.prepare('SELECT * FROM guest_qr_requests WHERE ref=?').get(r1.data.request.ref);
    const task1 = db.prepare('SELECT * FROM tasks WHERE id=?').get(req1.task_id);
    log('It becomes a NEW Hotel Ops task in the Housekeeping queue', task1 && task1.status === 'NEW' && task1.dept === 'Housekeeping' && task1.room === 101 && task1.created_by === 'guest-qr' && task1.guest_request_category === 'Guest QR');
    log('Task text carries the reference, the note and an "identity not verified" warning', task1.description.includes(r1.data.request.ref) && task1.description.includes('Two bath towels') && /NOT verified/.test(task1.description));
    log('Only the hash of the tracking key is stored', req1.track_hash !== r1.data.trackKey && req1.track_hash.length === 64 && !JSON.stringify(req1).includes(r1.data.trackKey));
    log('Housekeeping staff are notified', !!db.prepare(`SELECT 1 FROM notifications WHERE type='guest_qr_request' AND message LIKE ?`).get('%' + r1.data.request.ref + '%'));
    const rep = await g('POST', `/api/guest/${T101}/requests`, { kind: 'hk_towels', clientKey: k1 });
    log('A double tap / replay (same clientKey) returns the same request, no second task', rep.status === 200 && rep.data.request.ref === r1.data.request.ref && db.prepare(`SELECT COUNT(*) n FROM tasks WHERE created_by='guest-qr'`).get().n === 1);
    const dup = await g('POST', `/api/guest/${T101}/requests`, { kind: 'hk_towels', clientKey: ck() });
    log('The same service again within 15 minutes is a duplicate (409 with the open reference)', dup.status === 409 && dup.data.duplicateRef === r1.data.request.ref);

    // ================================================== validation
    const v = async (body) => (await g('POST', `/api/guest/${T101}/requests`, Object.assign({ clientKey: ck() }, body))).status;
    log('Unknown service is refused (400)', await v({ kind: 'free_money' }) === 400);
    log('Missing / malformed clientKey is refused (400)', (await g('POST', `/api/guest/${T101}/requests`, { kind: 'hk_water' })).status === 400);
    log('Complaint needs a description (400)', await v({ kind: 'cp_complaint', note: '' }) === 400);
    log('Wake-up call needs a valid time (400)', await v({ kind: 'rc_wakeup', time: '25:99' }) === 400);
    log('A photo on a housekeeping request is refused (400)', await v({ kind: 'hk_water', photo: PNG }) === 400);
    log('A non-image "photo" is refused (400)', await v({ kind: 'mt_tv', photo: 'data:text/html;base64,PHNjcmlwdD4=' }) === 400);
    log('An oversized photo is refused (413)', await v({ kind: 'mt_tv', photo: 'data:image/png;base64,' + 'A'.repeat(3600000) }) === 413);

    // ================================================== coffee
    const c1 = await g('POST', `/api/guest/${T101}/requests`, { kind: 'coffee_order', items: [{ key: 'cf_latte', qty: 2, price: 0.01 }, { key: 'cf_croissant', qty: 1 }], note: 'No sugar', clientKey: ck() });
    const latte = cat.find(c => c.key === 'cf_latte').price, crois = cat.find(c => c.key === 'cf_croissant').price;
    log('Coffee order total is computed by the server (client prices ignored)', c1.status === 201 && c1.data.request.amount === latte * 2 + crois, JSON.stringify(c1.data && c1.data.request));
    log('Coffee order waits for staff confirmation (status AWAITING_CONFIRMATION)', c1.data.request.needsConfirm === true && c1.data.request.status === 'AWAITING_CONFIRMATION');
    const ct = db.prepare('SELECT t.* FROM tasks t JOIN guest_qr_requests g ON g.task_id=t.id WHERE g.ref=?').get(c1.data.request.ref);
    log('Coffee Shop task says "STAFF CONFIRMATION REQUIRED … call Room 101"', ct.dept === 'Coffee Shop' && /STAFF CONFIRMATION REQUIRED/.test(ct.description) && /Room 101/.test(ct.description));
    log('Coffee: quantity 11 is refused (400)', await v({ kind: 'coffee_order', items: [{ key: 'cf_tea', qty: 11 }] }) === 400);
    log('Coffee: a non-menu item is refused (400)', await v({ kind: 'coffee_order', items: [{ key: 'hk_towels', qty: 1 }] }) === 400);

    // ================================================== complaint with photo
    const cp = await g('POST', `/api/guest/${T101}/requests`, { kind: 'cp_complaint', note: 'Noise from the corridor at night', photo: PNG, clientKey: ck() });
    log('Complaint with a photo is accepted', cp.status === 201 && cp.data.request.hasPhoto === true);
    log('Complaint goes to Reception as an Urgent "Guest Complaint" task and the Owner is alerted',
      (() => { const t = db.prepare('SELECT t.* FROM tasks t JOIN guest_qr_requests g ON g.task_id=t.id WHERE g.ref=?').get(cp.data.request.ref); return t.type === 'Guest Complaint' && t.priority === 'Urgent'; })()
      && !!db.prepare(`SELECT 1 FROM notifications WHERE user_id='nasser' AND message LIKE ?`).get('%' + cp.data.request.ref + '%'));

    // ================================================== tracking + privacy
    const tr = await g('POST', `/api/guest/${T101}/track`, { requests: [{ ref: r1.data.request.ref, key: r1.data.trackKey }, { ref: c1.data.request.ref, key: c1.data.trackKey }] });
    log('Tracking with the right keys returns both requests', tr.status === 200 && tr.data.requests.length === 2);
    const trBad = await g('POST', `/api/guest/${T101}/track`, { requests: [{ ref: r1.data.request.ref, key: 'wrong-key-wrong-key-123' }] });
    log('A wrong tracking key returns nothing', trBad.status === 200 && trBad.data.requests.length === 0);
    const tr102 = await g('POST', `/api/guest/${tok(102)}/track`, { requests: [{ ref: r1.data.request.ref, key: r1.data.trackKey }] });
    log("Another room's QR cannot read room 101's request even with the key", tr102.data.requests.length === 0);

    // ================================================== staff workflow reflected
    const pages = {};
    for (const u of ['abdulhalim', 'nasser', 'saudi']) {
      const ctx = await browser.newContext(); const p = await ctx.newPage();
      await login(p, u, readSeedPassword(u), 'GuestQrTest123'); pages[u] = p;
    }
    const call = (u, m, path, body) => pages[u].evaluate(async ([m, p, b]) => { try { return { ok: true, data: await api(m, p, b) } } catch (e) { return { ok: false, status: e.status, error: e.message } } }, [m, path, body]);
    const acc = await call('abdulhalim', 'POST', `/api/tasks/${task1.id}/accept`);
    const tr2 = await g('POST', `/api/guest/${T101}/track`, { requests: [{ ref: r1.data.request.ref, key: r1.data.trackKey }] });
    log('Staff accepts in Hotel Ops → guest sees IN_PROGRESS with the accepted time', acc.ok && tr2.data.requests[0].status === 'IN_PROGRESS' && tr2.data.requests[0].acceptedAt > 0, JSON.stringify(acc.error || ''));
    const done = await call('abdulhalim', 'POST', `/api/tasks/${task1.id}/complete`, { note: 'Delivered' });
    const tr3 = await g('POST', `/api/guest/${T101}/track`, { requests: [{ ref: r1.data.request.ref, key: r1.data.trackKey }] });
    log('Staff completes → guest sees COMPLETED', done.ok && tr3.data.requests[0].status === 'COMPLETED');
    const again = await g('POST', `/api/guest/${T101}/requests`, { kind: 'hk_towels', clientKey: ck() });
    log('After completion the same service can be requested again', again.status === 201);
    const cTask = db.prepare('SELECT task_id FROM guest_qr_requests WHERE ref=?').get(c1.data.request.ref).task_id;
    await call('nasser', 'POST', `/api/tasks/${cTask}/accept`);
    const tr4 = await g('POST', `/api/guest/${T101}/track`, { requests: [{ ref: c1.data.request.ref, key: c1.data.trackKey }] });
    log('Coffee: once staff confirm (accept) the order shows IN_PROGRESS', tr4.data.requests[0].status === 'IN_PROGRESS');
    const cpTask = db.prepare('SELECT task_id FROM guest_qr_requests WHERE ref=?').get(cp.data.request.ref).task_id;
    const ph = await call('saudi', 'GET', `/api/tasks/${cpTask}/guest-photo`);
    log('Staff can open the complaint photo from the task', ph.ok && ph.data.photo === PNG);
    const phAnon = await g('GET', `/api/tasks/${cpTask}/guest-photo`);
    log('The photo is not readable without a staff login (401)', phAnon.status === 401);

    // ================================================== rate limit (room 113)
    const T113 = tok(113); const kinds = ['hk_water', 'hk_toiletries', 'hk_pillow', 'hk_linen', 'hk_laundry', 'mt_tv', 'mt_wifi'];
    const st = [];
    for (const k of kinds) st.push((await g('POST', `/api/guest/${T113}/requests`, { kind: k, clientKey: ck() })).status);
    log('Rate limit: the 7th request from one room within 10 minutes is refused (429)', st.slice(0, 6).every(s => s === 201) && st[6] === 429, st.join(','));

    // ================================================== disable / regenerate
    const nonAdmin = await call('saudi', 'GET', '/api/admin/guest-qr');
    log('Admin QR list is Owner/Admin only (403 for Reception)', !nonAdmin.ok && nonAdmin.status === 403);
    const list = await call('nasser', 'GET', '/api/admin/guest-qr');
    const r101 = list.data.rooms.find(r => r.room === 101);
    log('Admin list: 45 rooms with /g/<token> links and usage statistics', list.ok && list.data.rooms.length === 45 && r101.url.endsWith('/g/' + T101) && r101.scansTotal >= 1 && r101.requests30 >= 4, JSON.stringify(r101));
    await call('nasser', 'POST', '/api/admin/guest-qr/102/disable');
    log('Disabled QR → the guest gets 410 and cannot send requests', (await g('GET', `/api/guest/${tok(102)}/session`)).status === 410 && (await g('POST', `/api/guest/${tok(102)}/requests`, { kind: 'hk_water', clientKey: ck() })).status === 410);
    await call('nasser', 'POST', '/api/admin/guest-qr/102/enable');
    log('Enabled again → works', (await g('GET', `/api/guest/${tok(102)}/session`)).status === 200);
    const old = tok(103);
    await call('nasser', 'POST', '/api/admin/guest-qr/103/regenerate');
    log('Regenerate: the old sticker stops working, the new token works', (await g('GET', `/api/guest/${old}/session`)).status === 404 && (await g('GET', `/api/guest/${tok(103)}/session`)).status === 200 && tok(103) !== old);
    log('QR admin actions are audited', db.prepare(`SELECT COUNT(*) n FROM audit_log WHERE action IN ('guest_qr.disable','guest_qr.enable','guest_qr.regenerate')`).get().n === 3);

    // ================================================== guest UI (mobile)
    for (const [label, dev] of [['iPhone', devices['iPhone 13']], ['Android', devices['Pixel 7']]]) {
      const ctx = await browser.newContext({ ...dev }); const p = await ctx.newPage();
      const errs = []; p.on('pageerror', e => errs.push(e.message));
      await p.goto(`${BASE_URL}/g/${tok(205)}`); await p.waitForSelector('#goEn');
      log(`${label}: welcome shows "Room 205 detected from QR"`, (await p.textContent('#roomDetected')).includes('Room 205'));
      await p.screenshot({ path: `/tmp/gqr-${label}-1-welcome.png` });
      const heroLogo = await p.evaluate(() => { const i = document.querySelector('.hero-img img'); return i && i.complete && i.naturalWidth > 0 && /brand\/logo-white-full\.png$/.test(i.src); });
      log(`${label}: welcome uses the official NAS logo file (no typed brand name)`, heroLogo && !/Defaf|NAS HOTEL/.test(await p.textContent('body')));
      await p.click('#goEn'); await p.waitForSelector('#roomChip');
      const hdr = async () => p.evaluate(() => { const i = document.querySelector('.bar .mark img'); return i && i.complete && i.naturalWidth > 0 ? i.src.split('/').pop() : null; });
      log(`${label}: header shows the white English NAS logo`, (await hdr()) === 'logo-white-en.png');
      const bar = await p.evaluate(() => getComputedStyle(document.querySelector('.bar')).backgroundColor);
      log(`${label}: header is NAS Blue (#002E6D)`, bar === 'rgb(0, 46, 109)', bar);
      log(`${label}: dashboard with Room 205 chip and all service buttons`, (await p.textContent('#roomChip')).includes('205') && await p.locator('.tile').count() === 7 && await p.isVisible('#myBtn') && await p.isVisible('#callBtn'));
      await p.screenshot({ path: `/tmp/gqr-${label}-2-dashboard.png` });
      await p.click('#tile-hk'); await p.click('#opt-hk_pillow'); await p.fill('#noteIn', 'One extra pillow <b>please</b>');
      await p.click('#sendBtn'); await p.click('#yesBtn'); await p.waitForSelector('#refOut');
      const ref = await p.textContent('#refOut');
      log(`${label}: housekeeping request → tracking screen with reference and timeline`, /^NAS-205-\d{4}$/.test(ref) && (await p.textContent('#timeline')).includes('Sent'));
      log(`${label}: guest text is shown as text (no HTML injection)`, !(await p.$('.kv b b')));
      await p.screenshot({ path: `/tmp/gqr-${label}-3-tracking.png` });
      // coffee
      await p.click('#newReqBtn'); await p.click('#tile-cf');
      await p.evaluate(() => document.querySelectorAll('.pc .pimg img').forEach(i => { i.loading = 'eager'; }));
      await p.waitForFunction(() => [...document.querySelectorAll('.pc .pimg img')].every(i => i.complete));
      const nCf = cat.filter(c => c.dept === 'Coffee Shop').length;
      const cards = await p.evaluate(() => [...document.querySelectorAll('.pc')].map(c => { const i = c.querySelector('.pimg img'); return { ok: i ? i.naturalWidth > 0 : !!c.querySelector('.pimg .ph'), name: !!c.querySelector('.pname').textContent, price: /\d/.test(c.querySelector('.price').textContent) }; }));
      log(`${label}: coffee shows every menu item as a card with a photo (or branded placeholder), name and price`, cards.length === nCf && cards.every(c => c.ok && c.name && c.price), JSON.stringify(cards.filter(c => !c.ok)));
      const cols = await p.evaluate(() => getComputedStyle(document.querySelector('.pgrid')).gridTemplateColumns.split(' ').length);
      log(`${label}: coffee cards are a 2-column grid on the phone`, cols === 2, String(cols));
      log(`${label}: empty cart → no cart bar`, await p.evaluate(() => document.querySelector('#cartBar').hidden));
      await p.click('#add-cf_latte'); await p.click('#plus-cf_latte'); await p.click('#add-cf_juice'); await p.click('#minus-cf_juice'); await p.click('#add-cf_tea');
      const tot = await p.textContent('#total');
      const exp = cat.find(c => c.key === 'cf_latte').price * 2 + cat.find(c => c.key === 'cf_tea').price;
      log(`${label}: coffee quantities and total update (${exp} SAR)`, tot.startsWith(String(exp)), tot);
      log(`${label}: selected cards are highlighted with a quantity badge`, await p.evaluate(() => document.querySelector('#card-cf_latte').classList.contains('sel') && document.querySelector('#qb-cf_latte').textContent === '2' && document.querySelector('#qb-cf_juice').hidden && !document.querySelector('#card-cf_juice').classList.contains('sel')));
      const obar = await p.evaluate(() => { const r = document.querySelector('.orderbar').getBoundingClientRect(); return Math.abs(r.bottom - window.innerHeight) < 2 && document.querySelector('#cartCount').textContent.includes('3'); });
      log(`${label}: cart bar with item count and total stays at the bottom of the screen`, obar);
      await p.screenshot({ path: `/tmp/gqr-${label}-5-coffee.png` });
      await p.click('#viewCartBtn'); await p.waitForSelector('#cartList');
      await p.click('#orderBtn'); await p.click('#yesBtn'); await p.waitForSelector('#refOut');
      log(`${label}: coffee order shows "Awaiting confirmation"`, (await p.textContent('#timeline')).includes('Awaiting confirmation'));
      // maintenance with photo
      await p.click('#newReqBtn'); await p.click('#tile-mt'); await p.click('#opt-mt_tv');
      await p.setInputFiles('#photoIn', { name: 'tv.png', mimeType: 'image/png', buffer: Buffer.from(PNG.split(',')[1], 'base64') });
      await p.waitForSelector('.photo img'); await p.click('#sendBtn'); await p.click('#yesBtn'); await p.waitForSelector('#refOut');
      const mref = await p.textContent('#refOut');
      log(`${label}: maintenance request with a photo is sent`, db.prepare('SELECT has_photo FROM guest_qr_requests WHERE ref=?').get(mref).has_photo === 1);
      // staff completes the pillow request → guest view updates
      const hkTask = db.prepare('SELECT task_id FROM guest_qr_requests WHERE ref=?').get(ref).task_id;
      await call('abdulhalim', 'POST', `/api/tasks/${hkTask}/accept`); await call('abdulhalim', 'POST', `/api/tasks/${hkTask}/complete`, { note: 'ok' });
      await p.click('[data-go="dash"]'); await p.click('#myBtn'); await p.waitForTimeout(800);
      const lst = await p.textContent('#reqList');
      log(`${label}: My Requests lists this phone's 3 requests and shows Completed`, (await p.locator('.req').count()) === 3 && lst.includes('Completed'));
      // Arabic
      await p.click('#langBtn');
      log(`${label}: Arabic switches the page to RTL with Arabic labels`, (await p.evaluate(() => document.documentElement.dir)) === 'rtl' && (await p.textContent('#reqList')).includes('مكتمل'));
      await p.click('[data-go="dash"]'); await p.screenshot({ path: `/tmp/gqr-${label}-4-arabic.png` });
      log(`${label}: Arabic header shows the white Arabic NAS logo`, (await p.evaluate(() => { const i = document.querySelector('.bar .mark img'); return i && i.complete && i.naturalWidth > 0 ? i.src.split('/').pop() : null; })) === 'logo-white-ar.png');
      await p.click('#tile-inf');
      log(`${label}: Hotel Information opens (check-in / check-out)`, (await p.textContent('#infoList')).length > 20);
      await p.click('[data-go="dash"]'); await p.click('#callBtn');
      log(`${label}: Call Reception shows the room-phone extension`, (await p.textContent('main')).includes('0'));
      const ow = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      log(`${label}: no horizontal scrolling`, !ow);
      log(`${label}: no JavaScript errors`, errs.length === 0, errs.join(' | '));
      // privacy: a second guest on another phone
      const ctx2 = await browser.newContext({ ...dev }); const p2 = await ctx2.newPage();
      await p2.goto(`${BASE_URL}/g/${tok(205)}`); await p2.click('#goEn'); await p2.click('#myBtn'); await p2.waitForTimeout(500);
      log(`${label}: another phone scanning the same room sees none of these requests`, (await p2.textContent('#reqList')).includes('No requests'));
      await ctx2.close(); await ctx.close();
      db.exec(`DELETE FROM guest_qr_requests WHERE room=205`);   // keep the second device loop independent of the duplicate rule
    }
    // ================================================== admin QR screen (Owner)
    {
      const pa = pages.nasser;
      await pa.click('[data-tab="ops"]'); await pa.waitForTimeout(500);
      await pa.click('text=Guest QR Codes'); await pa.waitForSelector('.gqr-card');
      log('Admin: Guest QR Codes screen lists 45 rooms with a QR image each', (await pa.locator('.gqr-card img').count()) === 45);
      log('Admin: summary shows 30-day scans and requests', (await pa.textContent('.gqr-sum')).includes('scans · 30 days'));
      const [dl] = await Promise.all([pa.waitForEvent('download'), pa.click('#gqr-101 >> text=Download')]);
      const dlPath = '/tmp/gqr-room-101.png'; await dl.saveAs(dlPath);
      log('Admin: single QR downloads as a PNG named for the room', dl.suggestedFilename() === 'NAS-Hotel-Room-101-QR.png' && require('fs').statSync(dlPath).size > 1000);
      pa.once('dialog', d => d.accept());
      await pa.click('#gqr-104 >> text=Disable'); await pa.waitForTimeout(800);
      log('Admin: Disable from the screen switches the room code off', (await pa.textContent('#gqr-104')).includes('Off') && (await g('GET', `/api/guest/${tok(104)}/session`)).status === 410);
      await pa.click('#gqr-104 >> text=Enable'); await pa.waitForTimeout(800);
      const urls = await pa.evaluate(() => GqrState.rooms.map(r => r.url));
      require('fs').writeFileSync('/tmp/gqr-urls.json', JSON.stringify(urls));
      const cards = await pa.evaluate(() => { const d = document.createElement('div'); d.innerHTML = gqrPrintHtml(GqrState.rooms); return [d.querySelectorAll('.gqp-card').length, d.querySelectorAll('.gqp-page').length]; });
      log('Print sheet: all 45 active codes on 8 A4 pages of 6', cards[0] === 45 && cards[1] === 8, JSON.stringify(cards));
      await pa.evaluate(() => { let b = document.getElementById('gqrPrint'); if(!b){ b = document.createElement('div'); b.id = 'gqrPrint'; document.body.appendChild(b); } b.innerHTML = gqrPrintHtml(GqrState.rooms); });
      await pa.waitForTimeout(500);
      log('Print cards use the official full-colour NAS logo', await pa.evaluate(() => { const l = [...document.querySelectorAll('#gqrPrint .gqp-logo')]; return l.length === 45 && l.every(i => i.complete && i.naturalWidth > 0 && /brand\/logo-color\.png$/.test(i.src)); }) && !/NAS HOTEL|DEFAF/.test(await pa.textContent('#gqrPrint')));
      await pa.emulateMedia({ media: 'print' });
      await pa.pdf({ path: '/tmp/gqr-all.pdf', format: 'A4', printBackground: true });
      await pa.emulateMedia({ media: 'screen' });
      log('Print sheet renders to a PDF', require('fs').statSync('/tmp/gqr-all.pdf').size > 20000);
      const non = await call('saudi', 'GET', '/api/admin/guest-qr');
      log('Admin screen data stays Owner/Admin only', !non.ok);
    }
    const pd = await browser.newContext({ ...devices['iPhone 13'] }); const pp = await pd.newPage();
    await call('nasser', 'POST', '/api/admin/guest-qr/106/disable');
    await pp.goto(`${BASE_URL}/g/${tok(106)}`); await pp.waitForTimeout(800);
    log('A disabled QR shows a clear "not active, contact Reception" page', (await pp.textContent('#app')).includes('not active'));
    await pd.close();
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    await browser.close();
    const failed = summarize();
    process.exit(failed ? 1 : 0);
  }
})();
