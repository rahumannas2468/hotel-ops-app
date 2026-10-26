// Guest QR v2 (2026-10): full guest-facing service catalog, Coffee Shop demo
// digital menu (categories, photos, availability, cart, VAT-inclusive totals,
// staff confirmation), guest star ratings (one per completed request) and the
// management-only Guest Feedback dashboard (Owner / Admin + Manager; every
// other role is refused by the API and by the data layer).
// Fresh TEST database; run-all.js starts this spec's server with
// GUEST_QR_ENABLED=1, GUEST_QR_DEMO_MENU=1 and TRUST_PROXY=1 (so the test can
// spread requests over several client addresses).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const { chromium, devices } = require('playwright');
const { BASE_URL, launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const tok = (room) => db.prepare('SELECT token FROM guest_qr WHERE room=?').get(room).token;
  let ipN = 10;
  const g = async (method, p, body, ip) => {
    const r = await fetch(BASE_URL + p, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip || ('10.9.0.' + ipN) }, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch (e) {}
    return { status: r.status, data };
  };
  const ck = () => 'ck' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  const req = async (room, body) => { ipN++; return g('POST', `/api/guest/${tok(room)}/requests`, Object.assign({ clientKey: ck() }, body)); };
  const taskOf = (ref) => db.prepare('SELECT t.* FROM tasks t JOIN guest_qr_requests g ON g.task_id=t.id WHERE g.ref=?').get(ref);

  try {
    // ================================================== A. service catalog
    const s = await g('GET', `/api/guest/${tok(101)}/session`);
    const cat = s.data.catalog, keys = new Set(cat.map(c => c.key));
    const NEED = {
      Housekeeping: ['hk_clean', 'hk_towels', 'hk_pillow', 'hk_blanket', 'hk_water', 'hk_tissue', 'hk_toiletries', 'hk_trash', 'hk_other'],
      Maintenance: ['mt_ac', 'mt_tv', 'mt_wifi', 'mt_light', 'mt_water', 'mt_leak', 'mt_door', 'mt_power', 'mt_furniture', 'mt_other'],
      Reception: ['rc_desk', 'rc_luggage', 'rc_wakeup', 'rc_taxi', 'rc_room', 'rc_general'],
    };
    for (const [d, list] of Object.entries(NEED)) {
      const miss = list.filter(k => !keys.has(k) || cat.find(c => c.key === k).dept !== d);
      log(`Catalog: all requested ${d} services are offered`, !miss.length, miss.join(','));
    }
    const cps = cat.filter(c => c.complaint);
    log('Catalog: 7 complaint categories (cleanliness, staff, noise, AC, maintenance delay, housekeeping delay, other)',
      cps.length === 7 && ['cp_cleanliness', 'cp_staff', 'cp_noise', 'cp_ac', 'cp_mt_delay', 'cp_hk_delay', 'cp_complaint'].every(k => keys.has(k)));
    log('Catalog: every item has English and Arabic names', cat.every(c => c.en && c.ar && /[؀-ۿ]/.test(c.ar)));
    log('Catalog: no internal / HR items (leave, schedule, payroll, room checks, deliveries)',
      !cat.some(c => /leave|payroll|salary|roster|schedule|shift|room check|checkout check|outside food|recurring/i.test(c.en + ' ' + (c.descEn || ''))));
    // Every service maps to an existing, enabled Hotel Ops task type (read from the module source).
    const src = fs.readFileSync(path.join(__dirname, '..', 'guestqr.js'), 'utf8');
    const block = src.slice(src.indexOf('const SERVICES = ['), src.indexOf('];', src.indexOf('const SERVICES = [')));
    const types = [...block.matchAll(/^\s*\['[a-z_]+', '[^']+', '[^']*', '[^']*', '[^']*', '[^']*', '([^']+)'/gm)].map(m => m[1]);
    const enabledTypes = new Set(db.prepare('SELECT name FROM task_types WHERE enabled=1').all().map(r => r.name));
    log(`Every service maps to an existing Hotel Ops task type (${types.length} services)`, types.length >= 35 && types.every(t => enabledTypes.has(t)), types.filter(t => !enabledTypes.has(t)).join(','));

    const trash = await req(102, { kind: 'hk_trash' });
    log('Trash collection → Housekeeping task', trash.status === 201 && taskOf(trash.data.request.ref).dept === 'Housekeeping');
    const lost = await req(102, { kind: 'hk_lost', note: 'Black phone charger' });
    log('Lost item → "Lost & Found" task', lost.status === 201 && taskOf(lost.data.request.ref).type === 'Lost & Found');
    const furn = await req(103, { kind: 'mt_furniture', note: 'Wardrobe door loose' });
    log('Furniture problem → Maintenance task', furn.status === 201 && taskOf(furn.data.request.ref).dept === 'Maintenance');
    const leak = await req(103, { kind: 'mt_leak' });
    log('Water leakage → Urgent "Water Problem" task', leak.status === 201 && taskOf(leak.data.request.ref).type === 'Water Problem' && taskOf(leak.data.request.ref).priority === 'Urgent');
    log('Taxi assistance needs time / destination (400 without a note)', (await req(104, { kind: 'rc_taxi' })).status === 400);
    const taxi = await req(104, { kind: 'rc_taxi', note: '7:30 to the airport' });
    log('Taxi assistance → Reception task', taxi.status === 201 && taskOf(taxi.data.request.ref).dept === 'Reception');
    const noise = await req(105, { kind: 'cp_noise', note: 'Loud music next door' });
    const nt = noise.status === 201 && taskOf(noise.data.request.ref);
    log('Noise complaint → Urgent "Guest Complaint" with complaint category "Noise" (Guest Complaint Log)', nt && nt.type === 'Guest Complaint' && nt.priority === 'Urgent' && nt.complaint_category === 'Noise' && noise.data.request.titleEn === 'Complaint: Noise');
    log('Complaint alerts the Owner', !!db.prepare(`SELECT 1 FROM notifications WHERE user_id='nasser' AND message LIKE ?`).get('%' + noise.data.request.ref + '%'));
    const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    log('Any complaint category may carry a photo', (await req(105, { kind: 'cp_cleanliness', photo: PNG })).status === 201);

    // ================================================== B. Coffee Shop demo menu
    const menu = s.data.menu, cf = cat.filter(c => c.dept === 'Coffee Shop');
    log('Menu is flagged as DEMO with 15% VAT-inclusive prices', menu.demo === true && menu.vatRate === 0.15 && menu.pricesIncludeVat === true);
    log('Menu categories: Coffee, Tea, Drinks, Juice, Bakery, Sandwiches, Snacks', JSON.stringify(menu.categories.map(c => c.key)) === '["coffee","tea","drinks","juice","bakery","sandwiches","snacks"]' && menu.categories.every(c => c.ar));
    const NAMES = ['Espresso', 'Americano', 'Cappuccino', 'Latte', 'Spanish latte', 'Mocha', 'Arabic coffee', 'Karak tea', 'Black tea', 'Green tea', 'Hot chocolate', 'Fresh orange juice', 'Lemon mint', 'Croissant', 'Chocolate croissant', 'Blueberry muffin', 'Cookies (2 pcs)', 'Club sandwich', 'Chicken sandwich', 'Cheese sandwich'];
    log(`Menu has ${cf.length} items including all requested ones`, cf.length >= 25 && NAMES.every(n => cf.some(c => c.en === n)), NAMES.filter(n => !cf.some(c => c.en === n)).join(','));
    log('Every menu item: SAR price, EN + AR description, category and availability', cf.every(c => c.price > 0 && c.descEn && c.descAr && menu.categories.some(m => m.key === c.cat) && typeof c.available === 'boolean'));
    log('Some items are marked Unavailable', cf.filter(c => !c.available).length >= 1);
    let photoOk = true, nPhotos = 0;
    for (const c of cf.filter(c => c.photoUrl)) {
      const r = await fetch(BASE_URL + c.photoUrl); nPhotos++;
      const b = Buffer.from(await r.arrayBuffer());
      if (r.status !== 200 || !/image\/jpeg/.test(r.headers.get('content-type')) || b[0] !== 0xFF || b[1] !== 0xD8 || b.length < 5000) photoOk = false;
    }
    log(`Every product photo is served from this server as a real JPEG (${nPhotos} photos, no external links)`, photoOk && nPhotos >= 8 && cf.every(c => !c.photoUrl || /^\/guest\/menu\/[a-z_]+\.jpg$/.test(c.photoUrl)));
    const off = cf.find(c => !c.available);
    const offR = await req(106, { kind: 'coffee_order', items: [{ key: off.key, qty: 1 }] });
    log('Ordering an unavailable item is refused (409)', offR.status === 409 && offR.data.unavailable === off.key);
    log('The same item twice in one order is refused (400)', (await req(106, { kind: 'coffee_order', items: [{ key: 'cf_latte', qty: 1 }, { key: 'cf_latte', qty: 1 }] })).status === 400);
    const order = await req(106, { kind: 'coffee_order', items: [{ key: 'cf_latte', qty: 2, price: 1 }, { key: 'cf_karak', qty: 1 }, { key: 'cf_sandwich', qty: 1 }], note: 'Less sugar' });
    const pr = (k) => cf.find(c => c.key === k).price;
    const total = pr('cf_latte') * 2 + pr('cf_karak') + pr('cf_sandwich');
    const vat = Math.round(total * 0.15 / 1.15 * 100) / 100;
    const o = order.data && order.data.request;
    log(`Order totals verified server-side: total ${total}, VAT ${vat}, subtotal ${Math.round((total - vat) * 100) / 100}`, order.status === 201 && o.amount === total && o.total === total && o.vat === vat && o.subtotal === Math.round((total - vat) * 100) / 100, JSON.stringify(o));
    log('Order lines carry quantity × unit price = line total', o.items.length === 3 && o.items.every(l => l.line === Math.round(l.qty * l.price * 100) / 100));
    const ot = taskOf(o.ref);
    log('Coffee task: awaiting staff confirmation, no payment / room charge, demo prices flagged', o.status === 'AWAITING_CONFIRMATION' && ot.dept === 'Coffee Shop' && /STAFF CONFIRMATION REQUIRED/.test(ot.description) && /No payment or room charge/.test(ot.description) && /DEMO MENU/.test(ot.description) && ot.description.includes('VAT ' + vat));

    // ================================================== C. ratings (API)
    const pages = {};
    const as = async (u, pw) => { const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } }); const p = await ctx.newPage(); await login(p, u, pw, 'GuestFb123'); pages[u] = p; };
    for (const u of ['nasser', 'saudi', 'abdulhalim', 'rahuman', 'ahmad']) await as(u, readSeedPassword(u));
    const call = (u, m, p, b) => pages[u].evaluate(async ([m, p, b]) => { try { return { ok: true, data: await api(m, p, b) }; } catch (e) { return { ok: false, status: e.status, error: e.message }; } }, [m, p, b]);
    const mk = await call('nasser', 'POST', '/api/users', { name: 'Maha Manager', username: 'mahafb', role: 'Manager' });
    await as('mahafb', mk.data.tempPassword);
    const mkC = await call('nasser', 'POST', '/api/users', { name: 'Cafe Staff', username: 'cafefb', role: 'Coffee Shop' });
    await as('cafefb', mkC.data.tempPassword);
    const mgrId = db.prepare(`SELECT id FROM users WHERE username='mahafb'`).get().id;

    const rate = (room, body) => { ipN++; return g('POST', `/api/guest/${tok(room)}/rate`, body); };
    const t1 = trash.data;
    log('Rating before the task is completed is refused (409)', (await rate(102, { ref: t1.request.ref, key: t1.trackKey, stars: 5 })).status === 409);
    const ht = taskOf(t1.request.ref);
    await call('abdulhalim', 'POST', `/api/tasks/${ht.id}/accept`); await call('abdulhalim', 'POST', `/api/tasks/${ht.id}/complete`, { note: 'Done' });
    const tr = await g('POST', `/api/guest/${tok(102)}/track`, { requests: [{ ref: t1.request.ref, key: t1.trackKey }] });
    log('Staff completes → guest sees COMPLETED and "can rate"', tr.data.requests[0].status === 'COMPLETED' && tr.data.requests[0].canRate === true && tr.data.requests[0].rating === null);
    log('Wrong tracking key cannot rate (404)', (await rate(102, { ref: t1.request.ref, key: 'x'.repeat(24), stars: 5 })).status === 404);
    log("Another room's QR cannot rate this request (404)", (await rate(110, { ref: t1.request.ref, key: t1.trackKey, stars: 5 })).status === 404);
    const bads = [await rate(102, { ref: t1.request.ref, key: t1.trackKey, stars: 0 }), await rate(102, { ref: t1.request.ref, key: t1.trackKey, stars: 6 }), await rate(102, { ref: t1.request.ref, key: t1.trackKey, stars: 2.5 })];
    log('Stars must be a whole number 1–5 (400)', bads.every(b => b.status === 400));
    log('No rating exists until the guest submits one (nothing auto-created)', db.prepare('SELECT COUNT(*) n FROM guest_qr_ratings').get().n === 0);
    const r5 = await rate(102, { ref: t1.request.ref, key: t1.trackKey, stars: 5, comment: 'Very quick, thank you <script>x</script>' });
    log('Guest rates 5★ with a comment → confirmation shows their stars', r5.status === 201 && r5.data.request.rating.stars === 5 && r5.data.request.canRate === false);
    const again = await rate(102, { ref: t1.request.ref, key: t1.trackKey, stars: 1 });
    log('One rating per request: a second rating is refused (409) and the first is kept', again.status === 409 && again.data.alreadyRated === true && db.prepare('SELECT COUNT(*) n, MAX(stars) s FROM guest_qr_ratings').get().n === 1 && db.prepare('SELECT stars FROM guest_qr_ratings').get().stars === 5);
    const tr2 = await g('POST', `/api/guest/${tok(102)}/track`, { requests: [{ ref: t1.request.ref, key: t1.trackKey }] });
    log('Guest tracking shows only their own stars (no review text, no other reviews)', tr2.data.requests[0].rating.stars === 5 && !JSON.stringify(tr2.data).includes('Very quick'));
    // low rating → management notification only
    const mt = taskOf(furn.data.request.ref);
    await call('rahuman', 'POST', `/api/tasks/${mt.id}/accept`); await call('rahuman', 'POST', `/api/tasks/${mt.id}/complete`, { note: 'Fixed' });
    const low = await rate(103, { ref: furn.data.request.ref, key: furn.data.trackKey, stars: 1, comment: 'Took three hours, rude technician' });
    const lowN = db.prepare(`SELECT user_id, message FROM notifications WHERE type='guest_low_rating'`).all();
    log('Low rating (1★) alerts Owner / Admin and Manager', low.status === 201 && lowN.some(n => n.user_id === 'nasser') && lowN.some(n => n.user_id === mgrId));
    log('…and nobody else (not Reception, Housekeeping, Maintenance, Coffee Shop, Accounts)', lowN.every(n => n.user_id === 'nasser' || db.prepare('SELECT role FROM users WHERE id=?').get(n.user_id).role === 'Manager' || db.prepare('SELECT role FROM users WHERE id=?').get(n.user_id).role === 'Owner / Admin'));
    log('The alert names the request, never the guest\'s written review', lowN.every(n => n.message.includes(furn.data.request.ref) && !n.message.includes('rude')));
    // coffee: confirm + complete, rate 4
    const ctk = taskOf(o.ref);
    await call('cafefb', 'POST', `/api/tasks/${ctk.id}/accept`);
    const trC = await g('POST', `/api/guest/${tok(106)}/track`, { requests: [{ ref: o.ref, key: order.data.trackKey }] });
    log('Coffee Shop confirms (accept) → order IN_PROGRESS, still not rateable', trC.data.requests[0].status === 'IN_PROGRESS' && trC.data.requests[0].canRate === false);
    await call('cafefb', 'POST', `/api/tasks/${ctk.id}/complete`, { note: 'Delivered' });
    log('Coffee order rated 4★ after delivery', (await rate(106, { ref: o.ref, key: order.data.trackKey, stars: 4 })).status === 201);

    // ================================================== D. review privacy: API + data layer
    log('Feedback API without login → 401', (await g('GET', '/api/admin/guest-feedback')).status === 401);
    for (const u of ['saudi', 'abdulhalim', 'rahuman', 'cafefb', 'ahmad']) {
      const r = await call(u, 'GET', '/api/admin/guest-feedback');
      const role = db.prepare('SELECT role FROM users WHERE username=?').get(u).role;
      log(`Feedback API refused for ${role} (403)`, !r.ok && r.status === 403);
    }
    log('Follow-up (ack) refused for Reception (403)', (await call('saudi', 'POST', `/api/admin/guest-feedback/${low.data && 1}/ack`)).status === 403);
    const taskJson = JSON.stringify((await call('abdulhalim', 'GET', '/api/tasks')).data) + JSON.stringify((await call('rahuman', 'GET', '/api/tasks')).data) + JSON.stringify((await call('saudi', 'GET', '/api/tasks')).data);
    log('Staff task lists contain no stars or review text', !/Very quick|rude technician|guest_qr_ratings|stars/i.test(taskJson));
    const notifJson = JSON.stringify((await call('rahuman', 'GET', '/api/notifications')).data || '');
    log('The rated technician gets no rating notification', !/rating|rude/i.test(notifJson));
    // data layer: call the module directly against a copy of the test DB
    const copy = '/tmp/gqr-fb-layer.db';
    try { fs.unlinkSync(copy); } catch (e) {}
    db.exec(`VACUUM INTO '${copy}'`);
    const layer = execFileSync(process.execPath, ['-e', `
      const G = require('./guestqr');
      const out = {};
      for (const role of ['Reception','Housekeeping','Maintenance','Coffee Shop','Accounts']) out[role] = G.feedback({ id:'x', role, status:'ACTIVE' }).code;
      out.none = G.feedback(null).code;
      out.suspendedMgr = G.feedback({ id:'y', role:'Manager', status:'SUSPENDED' }).code;
      out.ackReception = G.ackRating({ id:'x', role:'Reception', status:'ACTIVE' }, 1).code;
      out.owner = G.feedback({ id:'nasser', role:'Owner / Admin', status:'ACTIVE' }).summary.total;
      console.log('@@' + JSON.stringify(out));`], { cwd: path.join(__dirname, '..'), env: { ...process.env, HOTEL_DB_PATH: copy, GUEST_QR_ENABLED: '0' }, encoding: 'utf8' });
    const L = JSON.parse(layer.split('@@')[1]);
    log('Data layer refuses non-management roles even without the API (403)', ['Reception', 'Housekeeping', 'Maintenance', 'Coffee Shop', 'Accounts', 'none', 'suspendedMgr', 'ackReception'].every(k => L[k] === 403) && L.owner === 3, JSON.stringify(L));

    // ================================================== E. dashboard data (Owner + Manager)
    const fbO = await call('nasser', 'GET', '/api/admin/guest-feedback');
    const fbM = await call('mahafb', 'GET', '/api/admin/guest-feedback');
    const d = fbO.data;
    log('Owner and Manager can read the feedback dashboard', fbO.ok && fbM.ok && fbM.data.summary.total === 3);
    log('Overall average and total reviews', d.summary.total === 3 && d.summary.avg === Math.round((5 + 1 + 4) / 3 * 100) / 100, JSON.stringify(d.summary));
    log('1–5 star breakdown', JSON.stringify(d.breakdown) === JSON.stringify({ 1: 1, 2: 0, 3: 0, 4: 1, 5: 1 }));
    const bd = Object.fromEntries(d.byDept.map(x => [x.dept, x]));
    log('Department ratings: Housekeeping 5, Maintenance 1, Coffee Shop 4, Reception/Complaints none', bd.Housekeeping.avg === 5 && bd.Maintenance.avg === 1 && bd['Coffee Shop'].avg === 4 && bd.Reception.count === 0 && bd.Complaints.count === 0);
    log('Completed vs rated tasks', d.summary.completed === 3 && d.summary.ratedOfCompleted === 3 && d.summary.rateRate === 100, JSON.stringify(d.summary));
    log('Low rating alerts list with task reference', d.low.length === 1 && d.low[0].ref === furn.data.request.ref && d.low[0].taskId === mt.id && d.low[0].comment.includes('rude'));
    log('Room-wise feedback (worst first)', d.rooms[0].room === 103 && d.rooms.length === 3);
    log('Written feedback list', d.comments.length === 2);
    log('Rating history and daily trend', d.history.length === 3 && d.daily.length >= 1);
    const fut = await call('nasser', 'GET', `/api/admin/guest-feedback?from=${Date.now() + 86400000}&to=${Date.now() + 2 * 86400000}`);
    log('Date filter (a future range has no reviews)', fut.ok && fut.data.summary.total === 0);
    const dep = await call('nasser', 'GET', '/api/admin/guest-feedback?dept=Housekeeping');
    log('Department filter', dep.ok && dep.data.summary.total === 1 && dep.data.summary.avg === 5);
    const rf = await call('nasser', 'GET', '/api/admin/guest-feedback?room=106');
    log('Room filter', rf.ok && rf.data.summary.total === 1 && rf.data.history[0].room === 106);
    const ack = await call('mahafb', 'POST', `/api/admin/guest-feedback/${d.low[0].id}/ack`);
    const ack2 = await call('nasser', 'POST', `/api/admin/guest-feedback/${d.low[0].id}/ack`);
    log('Manager marks the low rating as followed up (once)', ack.ok && !ack2.ok && ack2.status === 404 && (await call('nasser', 'GET', '/api/admin/guest-feedback')).data.summary.lowOpen === 0);

    // ================================================== F. Ops dashboard UI
    {
      const pa = pages.nasser;
      await pa.click('[data-tab="ops"]'); await pa.waitForTimeout(500);
      await pa.click('text=Guest Feedback'); await pa.waitForSelector('#gfbKpis');
      log('Ops: Owner opens Guest Feedback (KPIs, departments, breakdown)', (await pa.textContent('#gfbAvg')).trim() === String(d.summary.avg) && (await pa.textContent('#gfbTotal')).trim() === '3' && await pa.isVisible('#gfbDepts') && await pa.isVisible('#gfbBreakdown'));
      await pa.screenshot({ path: '/tmp/gfb-1-overview.png', fullPage: true });
      await pa.click('#gfbTab-comments');
      log('Ops: written feedback is shown as text (no HTML injection)', (await pa.textContent('#gfbComments')).includes('<script>x</script>') && !(await pa.$('#gfbComments script')));
      await pa.click('#gfbTab-low'); await pa.screenshot({ path: '/tmp/gfb-2-low.png', fullPage: true });
      await pa.click('#gfbTab-rooms');
      log('Ops: room-wise table', (await pa.locator('#gfbRooms tbody tr').count()) === 3);
      await pa.selectOption('#gfbDept', 'Coffee Shop'); await pa.waitForTimeout(600);
      log('Ops: department filter updates the dashboard', (await pa.textContent('#gfbTotal')).trim() === '1');
      const mp = pages.mahafb;
      await mp.click('[data-tab="ops"]'); await mp.waitForTimeout(500);
      log('Ops: Manager sees the Guest Feedback card', await mp.isVisible('text=Guest Feedback'));
      for (const u of ['saudi', 'abdulhalim', 'cafefb']) {
        const p = pages[u]; await p.click('[data-tab="ops"]').catch(() => {}); await p.waitForTimeout(400);
        log(`Ops: no Guest Feedback card for ${u}`, !(await p.locator('.admin-hub-card:has-text("Guest Feedback")').count()));
        await p.evaluate(() => App.gfbOpen()); await p.waitForTimeout(400);
        log(`Ops: forcing the screen open as ${u} shows "management only", no data`, (await p.textContent('#mainArea')).includes('Owner / Admin and Manager only') && !(await p.textContent('#mainArea')).includes('rude'));
      }
    }

    // ================================================== G. guest UI: menu, cart, rating (iPhone + Android)
    let roomUi = 201;
    for (const [label, dev] of [['iPhone', devices['iPhone 13']], ['Android', devices['Pixel 7']]]) {
      const room = roomUi++;
      const ctx = await browser.newContext({ ...dev, extraHTTPHeaders: { 'X-Forwarded-For': '10.8.0.' + room } }); const p = await ctx.newPage();
      const errs = []; p.on('pageerror', e => errs.push(e.message));
      const badImg = []; p.on('response', r => { if (/\/guest\/menu\//.test(r.url()) && r.status() !== 200) badImg.push(r.url()); });
      await p.goto(`${BASE_URL}/g/${tok(room)}`); await p.click('#goEn'); await p.waitForSelector('#roomChip');
      // a housekeeping request first (to rate later)
      await p.click('#tile-hk');
      log(`${label}: housekeeping list shows all services`, (await p.locator('.opt').count()) === cat.filter(c => c.dept === 'Housekeeping').length);
      await p.click('#opt-hk_tissue'); await p.click('#sendBtn'); await p.click('#yesBtn'); await p.waitForSelector('#refOut');
      const hkRef = (await p.textContent('#refOut')).trim();
      // complaint categories
      await p.click('#newReqBtn'); await p.click('#tile-cp');
      log(`${label}: complaint screen lists the 7 complaint categories`, (await p.locator('.opt').count()) === 7);
      await p.click('[data-go="dash"]');
      // coffee menu
      await p.click('#tile-cf'); await p.waitForSelector('#catBar');
      log(`${label}: demo menu is clearly labelled`, (await p.textContent('#demoMenuTag')).includes('Demo menu'));
      log(`${label}: category filters (All + 7)`, (await p.locator('#catBar .cat').count()) === 8);
      await p.screenshot({ path: `/tmp/gqr2-${label}-1-menu.png` });
      await p.click('#cat-bakery');
      const bakery = await p.evaluate(() => [...document.querySelectorAll('.pc')].map(c => c.dataset.cat));
      log(`${label}: Bakery filter shows only bakery items`, bakery.length === cf.filter(c => c.cat === 'bakery').length && bakery.every(c => c === 'bakery'));
      log(`${label}: unavailable item shows "Unavailable" and cannot be added`, await p.isDisabled(`#add-${cf.find(c => c.cat === 'bakery' && !c.available).key}`) && (await p.textContent('.pc.off')).includes('Unavailable'));
      await p.click('#cat-all');
      await p.evaluate(() => document.querySelectorAll('.pc .pimg img').forEach(i => { i.loading = 'eager'; }));
      await p.waitForFunction(() => [...document.querySelectorAll('.pc .pimg img')].every(i => i.complete));
      const imgs = await p.evaluate(() => ({ photos: [...document.querySelectorAll('.pc .pimg img')].filter(i => i.naturalWidth > 0).length, broken: [...document.querySelectorAll('.pc .pimg img')].filter(i => !i.naturalWidth).length, ph: document.querySelectorAll('.pc .pimg .ph').length, cards: document.querySelectorAll('.pc').length }));
      log(`${label}: product photos load, others show the branded placeholder, none broken`, imgs.broken === 0 && imgs.photos === cf.filter(c => c.photoUrl).length && imgs.photos + imgs.ph === imgs.cards && !badImg.length, JSON.stringify(imgs));
      const cols = await p.evaluate(() => getComputedStyle(document.querySelector('.pgrid')).gridTemplateColumns.split(' ').length);
      log(`${label}: two-column product grid`, cols === 2);
      await p.click('#add-cf_spanish'); await p.click('#plus-cf_spanish'); await p.click('#add-cf_croissant'); await p.click('#add-cf_lemonmint');
      log(`${label}: cart icon and bar count 4 items`, (await p.textContent('#cartIconN')).trim() === '4' && (await p.textContent('#cartCount')).includes('4'));
      await p.screenshot({ path: `/tmp/gqr2-${label}-2-menu-added.png` });
      await p.click('#viewCartBtn'); await p.waitForSelector('#cartList');
      log(`${label}: cart lists 3 lines`, (await p.locator('.cl').count()) === 3);
      await p.click('#plus-cf_croissant'); await p.click('#rm-cf_lemonmint');
      const exp = pr('cf_spanish') * 2 + pr('cf_croissant') * 2, expVat = Math.round(exp * 0.15 / 1.15 * 100) / 100;
      const sums = await p.evaluate(() => [document.querySelector('#subOut').textContent, document.querySelector('#vatOut').textContent, document.querySelector('#totOut').textContent]);
      const num = (x) => parseFloat(x.replace(/[^\d.]/g, ''));
      log(`${label}: quantity update + remove item → subtotal / VAT / total (${exp})`, (await p.locator('.cl').count()) === 2 && num(sums[2]) === exp && num(sums[1]) === expVat && num(sums[0]) === Math.round((exp - expVat) * 100) / 100, sums.join(' | '));
      await p.fill('#cfNoteIn', 'Extra napkins');
      await p.screenshot({ path: `/tmp/gqr2-${label}-3-cart.png` });
      await p.click('#orderBtn');
      log(`${label}: confirm sheet shows the order total`, (await p.textContent('.sheet')).includes(String(exp)));
      await p.click('#yesBtn'); await p.waitForSelector('#refOut');
      const cfRef = (await p.textContent('#refOut')).trim();
      const srv = db.prepare('SELECT amount, note FROM guest_qr_requests WHERE ref=?').get(cfRef);
      log(`${label}: order request sent — server total matches the cart and the note is kept`, srv.amount === exp && srv.note === 'Extra napkins');
      log(`${label}: order tracking shows reference, VAT and "Awaiting confirmation"`, /^NAS-\d{3}-\d{4}$/.test(cfRef) && (await p.textContent('#orderLines')).includes('VAT') && (await p.textContent('#timeline')).includes('Awaiting confirmation'));
      await p.screenshot({ path: `/tmp/gqr2-${label}-4-order.png` });
      log(`${label}: cart is empty after ordering`, await p.evaluate(() => Object.keys(GuestApp.state.cart).length === 0));
      // staff completes the housekeeping request → rating
      const hkT = taskOf(hkRef);
      await call('abdulhalim', 'POST', `/api/tasks/${hkT.id}/accept`); await call('abdulhalim', 'POST', `/api/tasks/${hkT.id}/complete`, { note: 'ok' });
      await p.click('[data-go="dash"]'); await p.evaluate(() => GuestApp.refresh()); await p.waitForSelector('#rateBanner');
      log(`${label}: dashboard invites the guest to rate the completed request`, (await p.textContent('#rateBanner')).includes(hkRef));
      await p.click('#rateBanner'); await p.waitForSelector('#rateCard');
      log(`${label}: rating card "How was our service?" with 5 stars, Submit disabled until a star is chosen`, (await p.textContent('#rateQ')).includes('How was our service?') && (await p.locator('.starpick button').count()) === 5 && await p.isDisabled('#rateBtn'));
      await p.click('#star-4');
      log(`${label}: choosing 4 stars highlights 4 and shows "Very good"`, (await p.locator('.starpick button.on').count()) === 4 && (await p.textContent('#starLbl')).includes('Very good'));
      await p.fill('#rateNote', 'Fast and friendly');
      await p.screenshot({ path: `/tmp/gqr2-${label}-5-rate.png` });
      await p.click('#rateBtn'); await p.waitForSelector('#rateDone');
      const rr = db.prepare('SELECT x.stars, x.comment FROM guest_qr_ratings x JOIN guest_qr_requests g ON g.id=x.request_id WHERE g.ref=?').get(hkRef);
      log(`${label}: rating saved once (4★ + comment) and the guest sees "Thank you"`, rr && rr.stars === 4 && rr.comment === 'Fast and friendly' && (await p.textContent('#rateDone')).includes('Thank you'));
      await p.screenshot({ path: `/tmp/gqr2-${label}-6-thanks.png` });
      await p.reload(); await p.waitForSelector('#roomChip');
      log(`${label}: after reload the request stays rated (no second rating offered)`, !(await p.$('#rateBanner')));
      await p.click('#myBtn'); await p.waitForSelector('#reqList .req');
      log(`${label}: My Requests shows the stars on the rated request`, !!(await p.$(`#req-${hkRef} .stars`)));
      // Arabic
      await p.click('#langBtn'); await p.click('[data-go="dash"]'); await p.click('#tile-cf'); await p.waitForSelector('#catBar');
      log(`${label}: Arabic menu is RTL with Arabic categories and prices in ريال`, (await p.evaluate(() => document.documentElement.dir)) === 'rtl' && (await p.textContent('#catBar')).includes('المخبوزات') && (await p.textContent('.pgrid')).includes('ريال'));
      await p.screenshot({ path: `/tmp/gqr2-${label}-7-menu-ar.png` });
      await p.click('[data-go="dash"]'); await p.click('#myBtn'); await p.click(`#req-${hkRef}`); await p.waitForSelector('#rateDone');
      log(`${label}: Arabic rating confirmation`, (await p.textContent('#rateDone')).includes('شكراً'));
      const ow = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      log(`${label}: no horizontal scrolling`, !ow);
      log(`${label}: no JavaScript errors`, errs.length === 0, errs.join(' | '));
      await ctx.close();
    }
    // Arabic rating screen screenshot (fresh request in Arabic)
    {
      const ctx = await browser.newContext({ ...devices['iPhone 13'], extraHTTPHeaders: { 'X-Forwarded-For': '10.8.1.1' } }); const p = await ctx.newPage();
      await p.goto(`${BASE_URL}/g/${tok(305)}`); await p.click('#goAr'); await p.click('#tile-hk'); await p.click('#opt-hk_water'); await p.click('#sendBtn'); await p.click('#yesBtn'); await p.waitForSelector('#refOut');
      const ref = (await p.textContent('#refOut')).trim(); const t = taskOf(ref);
      await call('abdulhalim', 'POST', `/api/tasks/${t.id}/accept`); await call('abdulhalim', 'POST', `/api/tasks/${t.id}/complete`, { note: 'ok' });
      await p.evaluate(() => GuestApp.refresh()); await p.waitForSelector('#rateCard'); await p.click('#star-5');
      log('Arabic rating screen: "كيف كانت خدمتنا؟" and "ممتاز" for 5 stars', (await p.textContent('#rateQ')).includes('كيف كانت خدمتنا') && (await p.textContent('#starLbl')).includes('ممتاز'));
      await p.screenshot({ path: '/tmp/gqr2-arabic-rate.png' });
      await ctx.close();
    }
    {
      const pa = pages.nasser; await pa.evaluate(() => { GfbState.dept = ''; return App.gfbLoad(); }); await pa.waitForTimeout(500);
      await pa.evaluate(() => App.gfbSet('tab', 'overview')); await pa.setViewportSize({ width: 430, height: 900 });
      await pa.screenshot({ path: '/tmp/gfb-3-mobile.png', fullPage: true });
    }
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    await browser.close();
    const failed = summarize();
    process.exit(failed ? 1 : 0);
  }
})();
