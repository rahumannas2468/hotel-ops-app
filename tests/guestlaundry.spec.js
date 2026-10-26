// Guest QR Laundry (2026-10): laundry price list (same model as the Coffee
// Shop menu), laundry orders and "pickup only" -> Laundry tasks, the new
// Laundry staff role, and the Laundry Price List admin screen.
// run-all.js starts this spec with GUEST_QR_ENABLED=1 and NO demo flag, so the
// price list is hidden until the Owner publishes it (production behaviour).
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { chromium, devices } = require('playwright');
const { BASE_URL, launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

(async () => {
  const browser = await chromium.launch(launchOpts());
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
  // Test-only staff sessions written straight into the TEST database.
  const sessionOf = (userId) => { const t = 'test-' + crypto.randomBytes(16).toString('hex'); db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(t, userId, Date.now() + 3600000); return t; };
  const userWhere = (where) => (db.prepare(`SELECT id FROM users WHERE status='ACTIVE' AND ${where} LIMIT 1`).get() || {}).id;
  const ck = () => 'ck' + crypto.randomBytes(8).toString('hex');
  const session = async (room) => (await call('GET', `/api/guest/${tok(room)}/session`)).data;
  const order = (room, items, extra) => call('POST', `/api/guest/${tok(room)}/requests`, Object.assign({ kind: 'laundry_order', items, clientKey: ck() }, extra || {}));
  const taskOf = (ref) => db.prepare('SELECT t.* FROM tasks t JOIN guest_qr_requests g ON g.task_id=t.id WHERE g.ref=?').get(ref);
  const shots = [];

  try {
    const OWNER = sessionOf(userWhere("role='Owner / Admin'"));
    const RECEP = sessionOf(userWhere("department='Reception'"));
    const HK = sessionOf(userWhere("department='Housekeeping' AND role='Housekeeping'"));

    // ================================================== migration + role
    log('Task type "Laundry Service" exists in the Laundry category (enabled)', !!db.prepare("SELECT 1 FROM task_types WHERE name='Laundry Service' AND category='Laundry' AND enabled=1").get());
    const consts = (await call('GET', '/api/constants')).data;
    log('Laundry is a department, a role and a New Task category', consts.departments.includes('Laundry') && consts.roles.includes('Laundry') && consts.taskCategories.includes('Laundry'));
    const mk = await call('POST', '/api/users', { name: 'Laundry Staff', username: 'laundry1', role: 'Laundry' }, OWNER);
    log('Owner creates a Laundry staff login (department follows the role)', mk.status === 201 && mk.data.user.role === 'Laundry' && db.prepare("SELECT department FROM users WHERE id='laundry1'").get().department === 'Laundry');
    const mkC = await call('POST', '/api/users', { name: 'Cafe Staff', username: 'cafe1', role: 'Coffee Shop' }, OWNER);
    const LAUNDRY = sessionOf('laundry1'), CAFE = sessionOf('cafe1');
    log('Only Owner / Admin can create staff logins (Reception 403)', (await call('POST', '/api/users', { name: 'X', username: 'x1', role: 'Laundry' }, RECEP)).status === 403 && mkC.status === 201);

    // ================================================== before publishing
    let s = await session(101);
    const pickup = s.catalog.find(c => c.key === 'hk_laundry');
    log('Not published → guests see no laundry prices, only "Laundry pickup only"', !s.catalog.some(c => c.shop === 'laundry') && s.laundry.demo === true && s.laundry.categories.length === 0 && pickup && pickup.dept === 'Laundry');
    log('Not published → a laundry order is refused (400)', (await order(101, [{ key: 'ld_shirt_wi', qty: 1 }])).status === 400);
    log('The Coffee Shop menu is untouched (still the existing Hotel Ops items)', s.menu.demo === true && s.catalog.some(c => c.dept === 'Coffee Shop'));

    // ================================================== admin list + permissions
    const seeded = db.prepare("SELECT COUNT(*) n, SUM(demo) d FROM guest_menu WHERE shop='laundry'").get();
    log('Laundry price list seeded once from the demo list (32 items, all demo)', seeded.n === 32 && seeded.d === 32);
    const ll = await call('GET', '/api/admin/guest-menu?shop=laundry', null, LAUNDRY);
    log('Laundry staff open the Laundry price list (no edit rights)', ll.status === 200 && ll.data.shop === 'laundry' && ll.data.canEdit === false && ll.data.items.length === 32 && ll.data.categories.map(c => c.key).join() === 'wash_iron,iron,dry_clean');
    log('Laundry staff cannot open the Coffee Shop menu (403)', (await call('GET', '/api/admin/guest-menu', null, LAUNDRY)).status === 403);
    log('Coffee Shop staff cannot open the Laundry price list (403)', (await call('GET', '/api/admin/guest-menu?shop=laundry', null, CAFE)).status === 403);
    log('Reception and Housekeeping cannot open it (403)', (await call('GET', '/api/admin/guest-menu?shop=laundry', null, RECEP)).status === 403 && (await call('GET', '/api/admin/guest-menu?shop=laundry', null, HK)).status === 403);
    const av = (key, on, who) => call('POST', `/api/admin/guest-menu/items/${key}/availability`, { available: on }, who);
    log('Laundry staff mark Socks unavailable', (await av('ld_socks_wi', false, LAUNDRY)).status === 200 && db.prepare("SELECT available FROM guest_menu WHERE key='ld_socks_wi'").get().available === 0);
    log('Laundry staff cannot change Coffee Shop items (403)', (await av('cf_latte', false, LAUNDRY)).status === 403);
    log('Coffee Shop staff cannot change laundry items (403)', (await av('ld_tshirt_wi', false, CAFE)).status === 403);
    log('Laundry staff cannot change prices or publish (403)', (await call('PUT', '/api/admin/guest-menu/items/ld_shirt_wi', { price: 1 }, LAUNDRY)).status === 403
      && (await call('POST', '/api/admin/guest-menu/publish', { shop: 'laundry', publish: true, confirm: 'PUBLISH' }, LAUNDRY)).status === 403);
    log('Owner changes the Shirt (Wash & Iron) price to 11 SAR', (await call('PUT', '/api/admin/guest-menu/items/ld_shirt_wi', { price: 11 }, OWNER)).status === 200);
    const add = await call('POST', '/api/admin/guest-menu/items', { shop: 'laundry', en: 'Bed sheet', ar: 'شرشف سرير', price: 15, cat: 'wash_iron' }, OWNER);
    log('Owner adds a laundry item (key ld_…, in the laundry list)', add.status === 201 && /^ld_bed_sheet/.test(add.data.item.key) && add.data.item.shop === 'laundry');
    log('A Coffee Shop category is refused for laundry (400)', (await call('POST', '/api/admin/guest-menu/items', { shop: 'laundry', en: 'Tea towel', ar: 'منشفة', price: 3, cat: 'tea' }, OWNER)).status === 400);
    log('Publishing needs the word PUBLISH (400)', (await call('POST', '/api/admin/guest-menu/publish', { shop: 'laundry', publish: true, confirm: 'yes' }, OWNER)).status === 400);
    const pub = await call('POST', '/api/admin/guest-menu/publish', { shop: 'laundry', publish: true, confirm: 'PUBLISH' }, OWNER);
    log('Owner publishes the Laundry price list (audited, demo flags cleared)', pub.status === 200 && pub.data.published === true && db.prepare("SELECT SUM(demo) d FROM guest_menu WHERE shop='laundry'").get().d === 0
      && !!db.prepare("SELECT 1 FROM audit_log WHERE action='guest_menu.publish' AND entity_id='laundry'").get());
    log('Publishing laundry does NOT publish the Coffee Shop menu', db.prepare("SELECT value FROM guest_qr_settings WHERE key='menu_published'").get() == null && db.prepare("SELECT SUM(demo) d FROM guest_menu WHERE shop='coffee'").get().d > 0);

    // ================================================== guest orders
    s = await session(102);
    const ld = s.catalog.filter(c => c.shop === 'laundry');
    log('Published → guests see the laundry price list in 3 services', ld.length === 33 && s.laundry.demo === false && s.laundry.categories.map(c => c.key).join() === 'wash_iron,iron,dry_clean');
    log('Unavailable items are shown as unavailable', ld.find(c => c.key === 'ld_socks_wi').available === false);
    const o = await order(102, [{ key: 'ld_shirt_wi', qty: 2, price: 0.5 }, { key: 'ld_thobe_dc', qty: 1 }], { note: 'Light starch' });
    const vat = Math.round(42 * 0.15 / 1.15 * 100) / 100;
    log('Laundry order is priced on the server (2 × 11 + 20 = 42 SAR, sent price ignored)', o.status === 201 && o.data.request.amount === 42 && o.data.request.vat === vat && o.data.request.subtotal === Math.round((42 - vat) * 100) / 100);
    log('Laundry order waits for phone confirmation', o.data.request.status === 'AWAITING_CONFIRMATION' && o.data.request.needsConfirm === true && o.data.request.dept === 'Laundry');
    const ot = taskOf(o.data.request.ref);
    log('It becomes a Laundry task ("Laundry Service") with the pieces and services listed', ot.dept === 'Laundry' && ot.type === 'Laundry Service' && ot.description.includes('2 × Shirt (Wash & Iron)') && ot.description.includes('1 × Thobe (Dry Clean)') && ot.description.includes('Guest note: Light starch'));
    log('Task tells staff to call, collect and count; no payment taken; no "demo" wording', /STAFF: call Room 102 to confirm, collect the laundry and count the pieces/.test(ot.description) && /No payment or room charge/.test(ot.description) && !/DEMO|not yet confirmed/.test(ot.description));
    log('Unavailable item cannot be ordered (409)', (await order(103, [{ key: 'ld_socks_wi', qty: 1 }])).status === 409);
    log('A Coffee Shop item cannot be put in a laundry order (400)', (await order(103, [{ key: 'cf_latte', qty: 1 }])).status === 400);
    log('A laundry item cannot be put in a Coffee Shop order (400)', (await call('POST', `/api/guest/${tok(103)}/requests`, { kind: 'coffee_order', items: [{ key: 'ld_shirt_wi', qty: 1 }], clientKey: ck() })).status === 400);
    log('A laundry item cannot be sent as a plain service request (400)', (await call('POST', `/api/guest/${tok(103)}/requests`, { kind: 'ld_shirt_wi', clientKey: ck() })).status === 400);
    log('More than 10 of one piece is refused (400)', (await order(103, [{ key: 'ld_tshirt_wi', qty: 11 }])).status === 400);
    const pk = await call('POST', `/api/guest/${tok(104)}/requests`, { kind: 'hk_laundry', note: 'Bag at the door', clientKey: ck() });
    const pt = pk.status === 201 && taskOf(pk.data.request.ref);
    log('"Laundry pickup only" becomes a Laundry task too', pk.status === 201 && pt.dept === 'Laundry' && pt.type === 'Laundry Service' && pk.data.request.needsConfirm === false);

    // ================================================== Laundry staff work the tasks
    const lt = (await call('GET', '/api/tasks', null, LAUNDRY)).data.tasks;
    log('Laundry staff see the laundry tasks', lt.some(t => t.id === ot.id) && lt.some(t => t.id === pt.id));
    log('Laundry staff see no Housekeeping / Coffee Shop / Maintenance tasks', lt.every(t => t.dept === 'Laundry'));
    log('Coffee Shop and Housekeeping staff do not see laundry tasks', !(await call('GET', '/api/tasks', null, CAFE)).data.tasks.some(t => t.dept === 'Laundry') && !(await call('GET', '/api/tasks', null, HK)).data.tasks.some(t => t.dept === 'Laundry'));
    log('Laundry staff are notified of new laundry orders', db.prepare("SELECT COUNT(*) n FROM notifications WHERE user_id='laundry1' AND type='guest_qr_request'").get().n >= 2);
    log('Coffee Shop staff cannot accept a laundry task (403)', (await call('POST', `/api/tasks/${ot.id}/accept`, null, CAFE)).status === 403);
    await call('POST', `/api/tasks/${ot.id}/accept`, null, LAUNDRY);
    let tr = await call('POST', `/api/guest/${tok(102)}/track`, { requests: [{ ref: o.data.request.ref, key: o.data.trackKey }] });
    log('Laundry staff accept → the guest sees "In progress"', tr.data.requests[0].status === 'IN_PROGRESS');
    await call('POST', `/api/tasks/${ot.id}/complete`, { note: 'Returned to room' }, LAUNDRY);
    tr = await call('POST', `/api/guest/${tok(102)}/track`, { requests: [{ ref: o.data.request.ref, key: o.data.trackKey }] });
    log('Laundry staff complete → the guest sees "Completed" and can rate', tr.data.requests[0].status === 'COMPLETED' && tr.data.requests[0].canRate === true);
    const rt = await call('POST', `/api/guest/${tok(102)}/rate`, { ref: o.data.request.ref, key: o.data.trackKey, stars: 5, comment: 'Perfect ironing' });
    const fb = (await call('GET', '/api/admin/guest-feedback', null, OWNER)).data;
    log('Guest rating is filed under Laundry in the management dashboard', rt.status === 201 && fb.byDept.find(d => d.dept === 'Laundry').count === 1);
    log('Laundry staff cannot read guest feedback (403)', (await call('GET', '/api/admin/guest-feedback', null, LAUNDRY)).status === 403);
    log('Laundry staff can request leave (Laundry is a leave-requester role)', consts.leaveRequesterRoles.includes('Laundry'));

    // ================================================== phone UI (guest)
    {
      const ctx = await browser.newContext({ ...devices['iPhone 13'] }); const p = await ctx.newPage();
      const errs = []; p.on('pageerror', e => errs.push(e.message));
      await p.goto(BASE_URL + '/g/' + tok(105)); await p.click('#goEn'); await p.waitForSelector('#tile-ld');
      log('Phone: the guest home shows a Laundry tile', (await p.textContent('#tile-ld')).includes('Laundry'));
      await p.screenshot({ path: '/tmp/laundry-1-home.png' }); shots.push('/tmp/laundry-1-home.png');
      await p.click('#tile-ld'); await p.waitForSelector('#catBar');
      log('Phone: Laundry shows Wash & Iron / Iron only / Dry Clean and "pickup only"', (await p.locator('#catBar .cat').count()) === 4 && await p.isVisible('#pickupBtn') && !(await p.$('#demoMenuTag')));
      await p.click('#cat-wash_iron'); await p.waitForSelector('#card-ld_shirt_wi');
      await p.screenshot({ path: '/tmp/laundry-2-list.png' }); shots.push('/tmp/laundry-2-list.png');
      await p.click('#add-ld_shirt_wi'); await p.click('#plus-ld_shirt_wi'); await p.click('#cat-dry_clean'); await p.click('#add-ld_suit_dc');
      log('Phone: cart bar shows 3 pieces · 62 SAR', (await p.textContent('#cartCount')).includes('3') && (await p.textContent('#total')).includes('62'));
      await p.click('#viewCartBtn'); await p.waitForSelector('#cartList');
      log('Phone: cart shows service names, VAT and total', (await p.textContent('#line-ld_shirt_wi')).includes('Wash & Iron') && (await p.textContent('#totOut')).includes('62') && (await p.textContent('#vatOut')).includes('8.09'));
      await p.fill('#cfNoteIn', 'Please hang the suit');
      await p.screenshot({ path: '/tmp/laundry-3-cart.png' }); shots.push('/tmp/laundry-3-cart.png');
      await p.click('#orderBtn'); await p.waitForSelector('#yesBtn');
      log('Phone: confirm sheet asks to send the laundry order', (await p.textContent('.sheet h3')).includes('laundry'));
      await p.click('#yesBtn'); await p.waitForSelector('#timeline');
      const ref = await p.textContent('#refOut'); const t5 = taskOf(ref.trim());
      log('Phone: order sent → tracking page shows Laundry and the lines', (await p.textContent('.card h2')).includes('Laundry') && (await p.textContent('#orderLines')).includes('Suit') && t5 && t5.dept === 'Laundry' && t5.description.includes('Guest note: Please hang the suit'));
      await p.screenshot({ path: '/tmp/laundry-4-track.png' }); shots.push('/tmp/laundry-4-track.png');
      await p.click('#newReqBtn'); await p.click('#tile-ld'); await p.waitForSelector('#cartIcon');
      log('Phone: the laundry cart is empty after ordering', await p.isHidden('#cartIconN'));
      await p.click('#langBtn'); await p.waitForSelector('#pickupBtn');
      log('Phone (Arabic): المغسلة / استلام الغسيل فقط', (await p.textContent('.head h2')).includes('المغسلة') && (await p.textContent('#pickupBtn')).includes('استلام الغسيل فقط'));
      await p.screenshot({ path: '/tmp/laundry-5-ar.png' }); shots.push('/tmp/laundry-5-ar.png');
      await p.click('#pickupBtn'); await p.waitForSelector('#yesBtn'); await p.click('#yesBtn'); await p.waitForSelector('#timeline');
      const pref = (await p.textContent('#refOut')).trim();
      log('Phone: "pickup only" sends a Laundry task', taskOf(pref).dept === 'Laundry');
      log('Phone: no JavaScript errors', errs.length === 0, errs.join(' | '));
      await ctx.close();
    }
    // ================================================== Ops UI (staff)
    {
      const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } }); const pa = await ctx.newPage();
      await login(pa, 'nasser', readSeedPassword('nasser'), 'Laundry123!');
      await pa.click('[data-tab="ops"]'); await pa.waitForSelector('text=Laundry Price List');
      await pa.click('text=Laundry Price List'); await pa.waitForSelector('#gmList');
      log('Ops: Owner opens the Laundry Price List (published, all items, editable)', (await pa.textContent('#gmTitle')).includes('Laundry Price List') && (await pa.textContent('#gmStatus')).includes('Published') && (await pa.locator('.gm-item').count()) === 33 && !!(await pa.$('#gmAddBtn')));
      await pa.screenshot({ path: '/tmp/laundry-6-admin.png', fullPage: true }); shots.push('/tmp/laundry-6-admin.png');
      await pa.evaluate(() => { OpsState.view = 'hub'; renderOpsScreen(); }); await pa.waitForSelector('text=Coffee Shop Menu');
      await pa.click('text=Coffee Shop Menu'); await pa.waitForFunction(() => document.getElementById('gmTitle') && document.getElementById('gmTitle').textContent.includes('Coffee'));
      await pa.waitForSelector('#gmList');
      log('Ops: switching to the Coffee Shop Menu shows coffee items only', (await pa.textContent('#gmTitle')).includes('Coffee Shop Menu') && (await pa.locator('.gm-item').count()) === 27);
      await ctx.close();
      const ctx2 = await browser.newContext({ ...devices['iPhone 13'] }); const lp = await ctx2.newPage();
      await login(lp, 'laundry1', mk.data.tempPassword, 'Laundry123!');
      log('Laundry staff can log in to Hotel Ops', await lp.isVisible('#appShell'));
      await lp.click('[data-tab="ops"]').catch(() => {}); await lp.waitForSelector('text=Laundry Price List', { timeout: 8000 }).catch(() => {});
      log('Laundry staff have the Laundry Price List card but not the Coffee Shop Menu', (await lp.locator('.admin-hub-card:has-text("Laundry Price List")').count()) === 1 && (await lp.locator('.admin-hub-card:has-text("Coffee Shop Menu")').count()) === 0);
      await lp.click('text=Laundry Price List'); await lp.waitForSelector('#gmList');
      log('Laundry staff see availability switches but no Edit / Add / Publish', (await lp.locator('.gm-sw').count()) === 33 && !(await lp.$('.gm-edit')) && !(await lp.$('#gmAddBtn')) && !(await lp.$('#gmPublishBtn')));
      await lp.screenshot({ path: '/tmp/laundry-7-staff.png', fullPage: true }); shots.push('/tmp/laundry-7-staff.png');
      await ctx2.close();
    }
    // ================================================== unpublish
    await call('POST', '/api/admin/guest-menu/publish', { shop: 'laundry', publish: false }, OWNER);
    s = await session(106);
    log('Owner un-publishes → guests are back to "pickup only"', !s.catalog.some(c => c.shop === 'laundry') && s.catalog.some(c => c.key === 'hk_laundry'));
    log('Nothing was deleted (33 laundry rows kept)', db.prepare("SELECT COUNT(*) n FROM guest_menu WHERE shop='laundry'").get().n === 33);
  } catch (e) { log('Spec crashed', false, e.stack); }
  console.log('SCREENSHOTS ' + shots.join(' '));
  await browser.close();
  const failed = summarize(); process.exit(failed ? 1 : 0);
})();
