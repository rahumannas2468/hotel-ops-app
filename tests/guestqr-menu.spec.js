// Coffee Shop Menu manager for the Guest QR digital menu (2026-10).
// Fresh TEST database; run-all.js starts this spec's server with
// GUEST_QR_ENABLED=1 only (no demo-menu flag), so this proves: until the
// Owner publishes, guests keep the existing Hotel Ops coffee items; Owner /
// Admin edits names, prices, photos, visibility and publishes; Manager and
// Coffee Shop staff can only mark items available / sold out; every other
// role is refused; nothing is hard-deleted.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { chromium, devices } = require('playwright');
const { BASE_URL, launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const tok = (room) => db.prepare('SELECT token FROM guest_qr WHERE room=?').get(room).token;
  const g = async (method, p, body) => {
    const r = await fetch(BASE_URL + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch (e) {}
    return { status: r.status, data };
  };
  const ck = () => 'ck' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  const JPG = 'data:image/jpeg;base64,' + fs.readFileSync(path.join(__dirname, '..', 'public', 'guest', 'menu', 'cf_latte.jpg')).toString('base64');
  const session = async (room) => (await g('GET', `/api/guest/${tok(room)}/session`)).data;

  try {
    // ================================================== before publishing
    let s = await session(101);
    let cf = s.catalog.filter(c => c.dept === 'Coffee Shop');
    const wa = db.prepare(`SELECT key FROM wa_catalog WHERE dept='Coffee Shop' AND active=1`).all().map(r => r.key).sort();
    log('Not published, no demo flag → guests keep the existing Hotel Ops coffee items (labelled demo)', JSON.stringify(cf.map(c => c.key).sort()) === JSON.stringify(wa) && s.menu.demo === true);
    log('The editable menu is seeded once from the demo list (27 items, all flagged demo)', db.prepare("SELECT COUNT(*) n FROM guest_menu WHERE shop='coffee'").get().n === 27 && db.prepare("SELECT SUM(demo) d FROM guest_menu WHERE shop='coffee'").get().d === 27);

    const pages = {};
    const as = async (u, pw, vp) => { const ctx = await browser.newContext(vp || { viewport: { width: 1100, height: 900 } }); const p = await ctx.newPage(); await login(p, u, pw, 'GuestMenu123'); pages[u] = p; };
    for (const u of ['nasser', 'saudi', 'abdulhalim', 'rahuman', 'ahmad']) await as(u, readSeedPassword(u));
    const call = (u, m, p, b) => pages[u].evaluate(async ([m, p, b]) => { try { return { ok: true, data: await api(m, p, b) }; } catch (e) { return { ok: false, status: e.status, error: e.message }; } }, [m, p, b]);
    const mk = await call('nasser', 'POST', '/api/users', { name: 'Maha Manager', username: 'mahamenu', role: 'Manager' }); await as('mahamenu', mk.data.tempPassword);
    const mkC = await call('nasser', 'POST', '/api/users', { name: 'Cafe Staff', username: 'cafemenu', role: 'Coffee Shop' }); await as('cafemenu', mkC.data.tempPassword, { ...devices['iPhone 13'] });

    // ================================================== access
    log('Menu admin API without login → 401', (await g('GET', '/api/admin/guest-menu')).status === 401);
    const lo = await call('nasser', 'GET', '/api/admin/guest-menu');
    log('Owner: full menu with edit rights', lo.ok && lo.data.items.length === 27 && lo.data.canEdit === true && lo.data.published === false);
    const lc = await call('cafemenu', 'GET', '/api/admin/guest-menu'), lm = await call('mahamenu', 'GET', '/api/admin/guest-menu');
    log('Coffee Shop staff and Manager: can open the menu, availability only (no edit rights)', lc.ok && lm.ok && lc.data.canEdit === false && lm.data.canEdit === false);
    for (const u of ['saudi', 'abdulhalim', 'rahuman', 'ahmad']) {
      const r = await call(u, 'GET', '/api/admin/guest-menu');
      log(`Menu admin refused for ${db.prepare('SELECT role FROM users WHERE username=?').get(u).role} (403)`, !r.ok && r.status === 403);
    }

    // ================================================== edit (Owner only) + validation
    const put = (u, key, b) => call(u, 'PUT', '/api/admin/guest-menu/items/' + key, b);
    log('Coffee Shop staff cannot change a price (403)', (await put('cafemenu', 'cf_latte', { price: 1 })).status === 403);
    log('Manager cannot change a price (403)', (await put('mahamenu', 'cf_latte', { price: 1 })).status === 403);
    log('Price 0 is refused (400)', (await put('nasser', 'cf_latte', { price: 0 })).status === 400);
    log('Price with 3 decimals is refused (400)', (await put('nasser', 'cf_latte', { price: 16.125 })).status === 400);
    log('Arabic name must be Arabic (400)', (await put('nasser', 'cf_latte', { ar: 'Latte' })).status === 400);
    log('Unknown category is refused (400)', (await put('nasser', 'cf_latte', { cat: 'cocktails' })).status === 400);
    log('A price like 16.10 is accepted', (await put('nasser', 'cf_latte', { price: 16.1 })).ok);
    const ed = await put('nasser', 'cf_latte', { price: 17.5, descEn: 'Double shot with steamed milk', descAr: 'جرعتان مع حليب مبخر' });
    log('Owner edits price and description', ed.ok && ed.data.item.price === 17.5 && ed.data.item.descEn === 'Double shot with steamed milk');
    log('Price changes are audited (old → new)', !!db.prepare(`SELECT 1 FROM audit_log WHERE action='guest_menu.edit' AND detail LIKE '%16.1→17.5%'`).get());
    const add = await call('nasser', 'POST', '/api/admin/guest-menu/items', { en: 'Saffron tea', ar: 'شاي بالزعفران', descEn: 'With cardamom', descAr: 'بالهيل', price: 12, cat: 'tea' });
    log('Owner adds a new item (key from the English name, not demo)', add.ok && add.data.item.key === 'cf_saffron_tea' && add.data.item.demo === false);
    log('Coffee Shop staff cannot add items (403)', (await call('cafemenu', 'POST', '/api/admin/guest-menu/items', { en: 'X tea', ar: 'شاي', price: 5, cat: 'tea' })).status === 403);
    const hide = await put('nasser', 'cf_chips', { active: false });
    log('Hiding an item keeps it in the menu manager (no delete)', hide.ok && db.prepare(`SELECT active FROM guest_menu WHERE key='cf_chips'`).get().active === 0);

    // ================================================== availability (Owner / Manager / Coffee Shop)
    const av = (u, key, on) => call(u, 'POST', `/api/admin/guest-menu/items/${key}/availability`, { available: on });
    log('Coffee Shop staff marks Mocha sold out', (await av('cafemenu', 'cf_mocha', false)).ok && db.prepare(`SELECT available FROM guest_menu WHERE key='cf_mocha'`).get().available === 0);
    log('Manager can mark an item available', (await av('mahamenu', 'cf_mango', true)).ok);
    log('Reception cannot change availability (403)', (await av('saudi', 'cf_mocha', true)).status === 403);

    // ================================================== photos (Owner)
    const ph = (u, key, b) => call(u, 'POST', `/api/admin/guest-menu/items/${key}/photo`, b);
    log('Coffee Shop staff cannot upload photos (403)', (await ph('cafemenu', 'cf_americano', { photo: JPG })).status === 403);
    log('A non-image photo is refused (400)', (await ph('nasser', 'cf_americano', { photo: 'data:text/html;base64,PHNjcmlwdD4=' })).status === 400);
    log('An oversized photo is refused (413)', (await ph('nasser', 'cf_americano', { photo: 'data:image/jpeg;base64,' + 'A'.repeat(2200000) })).status === 413);
    log('Owner uploads a photo for Americano', (await ph('nasser', 'cf_americano', { photo: JPG })).ok && db.prepare(`SELECT photo_ver FROM guest_menu WHERE key='cf_americano'`).get().photo_ver === 1);

    // ================================================== publish
    log('Publishing needs the typed confirmation (400)', (await call('nasser', 'POST', '/api/admin/guest-menu/publish', { publish: true, confirm: 'yes' })).status === 400);
    log('Coffee Shop staff cannot publish (403)', (await call('cafemenu', 'POST', '/api/admin/guest-menu/publish', { publish: true, confirm: 'PUBLISH' })).status === 403);
    log('Manager cannot publish (403)', (await call('mahamenu', 'POST', '/api/admin/guest-menu/publish', { publish: true, confirm: 'PUBLISH' })).status === 403);
    const pub = await call('nasser', 'POST', '/api/admin/guest-menu/publish', { publish: true, confirm: 'PUBLISH' });
    log('Owner publishes the menu (audited, demo flags cleared)', pub.ok && pub.data.published === true && db.prepare("SELECT SUM(demo) d FROM guest_menu WHERE shop='coffee'").get().d === 0 && !!db.prepare(`SELECT 1 FROM audit_log WHERE action='guest_menu.publish'`).get());
    s = await session(102); cf = s.catalog.filter(c => c.dept === 'Coffee Shop');
    log('Guests now see the published menu without the demo label', s.menu.demo === false && cf.length === 27);
    log('…with the new price and the new item', cf.find(c => c.key === 'cf_latte').price === 17.5 && !!cf.find(c => c.key === 'cf_saffron_tea'));
    log('…the sold-out item as unavailable and the hidden item not at all', cf.find(c => c.key === 'cf_mocha').available === false && !cf.find(c => c.key === 'cf_chips'));
    const am = cf.find(c => c.key === 'cf_americano');
    const pr = await fetch(BASE_URL + am.photoUrl); const pb = Buffer.from(await pr.arrayBuffer());
    log('The uploaded photo is served to guests under their room token', /^\/api\/guest\/[A-Za-z0-9_-]+\/menu-photo\/cf_americano\?v=1$/.test(am.photoUrl) && pr.status === 200 && pr.headers.get('content-type') === 'image/jpeg' && pb.equals(Buffer.from(JPG.split(',')[1], 'base64')));
    log('The photo URL does not work with an unknown token (404)', (await fetch(BASE_URL + am.photoUrl.replace(tok(102), 'notarealtoken123456789'))).status === 404);
    await put('nasser', 'cf_americano', { active: false });
    log('A hidden item\'s photo is no longer served (404)', (await fetch(BASE_URL + am.photoUrl)).status === 404);
    await put('nasser', 'cf_americano', { active: true });
    const ord = await g('POST', `/api/guest/${tok(102)}/requests`, { kind: 'coffee_order', items: [{ key: 'cf_latte', qty: 2 }, { key: 'cf_saffron_tea', qty: 1 }], clientKey: ck() });
    log('Orders use the published prices (2 × 17.5 + 12 = 47)', ord.status === 201 && ord.data.request.amount === 47);
    const ot = db.prepare('SELECT t.description FROM tasks t JOIN guest_qr_requests g ON g.task_id=t.id WHERE g.ref=?').get(ord.data.request.ref).description;
    log('The task no longer says "demo prices"', !/DEMO MENU|not yet confirmed/.test(ot) && /STAFF CONFIRMATION REQUIRED/.test(ot));
    log('Sold-out item cannot be ordered (409)', (await g('POST', `/api/guest/${tok(103)}/requests`, { kind: 'coffee_order', items: [{ key: 'cf_mocha', qty: 1 }], clientKey: ck() })).status === 409);
    log('Hidden item cannot be ordered (400)', (await g('POST', `/api/guest/${tok(103)}/requests`, { kind: 'coffee_order', items: [{ key: 'cf_chips', qty: 1 }], clientKey: ck() })).status === 400);

    // ================================================== Ops UI
    {
      const pa = pages.nasser;
      await pa.click('[data-tab="ops"]'); await pa.waitForTimeout(500);
      await pa.click('text=Coffee Shop Menu'); await pa.waitForSelector('#gmList');
      log('Ops: Owner sees the published status and all items', (await pa.textContent('#gmStatus')).includes('Published') && (await pa.locator('.gm-item').count()) === 28);
      await pa.screenshot({ path: '/tmp/gm-1-owner.png', fullPage: true });
      await pa.click('#gmCat-bakery');
      log('Ops: category filter', (await pa.locator('.gm-item').count()) === 4);
      await pa.click('#gmEdit-cf_croissant'); await pa.waitForSelector('#gmForm-cf_croissant');
      await pa.fill('#gmF-price', '9.5'); await pa.fill('#gmF-descEn', 'Fresh butter croissant');
      await pa.setInputFiles('#gmPhotoIn', path.join(__dirname, '..', 'public', 'guest', 'menu', 'cf_croissant.jpg'));
      await pa.waitForFunction(() => GmState.data && GmState.data.items.find(i => i.key === 'cf_croissant').hasPhoto, null, { timeout: 8000 }).catch(() => {});
      await pa.screenshot({ path: '/tmp/gm-2-edit.png', fullPage: true });
      await pa.click('#gmEdit-cf_croissant').catch(() => {}); await pa.waitForSelector('#gmForm-cf_croissant').catch(() => {});
      await pa.fill('#gmF-price', '9.5'); await pa.fill('#gmF-descEn', 'Fresh butter croissant');
      await pa.click('#gmSave'); await pa.waitForTimeout(700);
      const cr = db.prepare(`SELECT price, desc_en, photo_data FROM guest_menu WHERE key='cf_croissant'`).get();
      log('Ops: Owner edits price + description and uploads a photo from the form', cr.price === 9.5 && cr.desc_en === 'Fresh butter croissant' && /^data:image\/jpeg;base64,/.test(cr.photo_data || ''));
      await pa.click('#gmCat-all'); await pa.fill('#gmSearch', 'saffron'); await pa.waitForTimeout(200);
      log('Ops: search', (await pa.locator('.gm-item').count()) === 1);
      const cp = pages.cafemenu;
      await cp.click('[data-tab="ops"]').catch(() => {}); await cp.waitForTimeout(500);
      await cp.click('text=Coffee Shop Menu'); await cp.waitForSelector('#gmList');
      log('Ops: Coffee Shop staff see availability switches but no Edit / Add / Publish', (await cp.locator('.gm-sw').count()) === 28 && !(await cp.$('.gm-edit')) && !(await cp.$('#gmAddBtn')) && !(await cp.$('#gmPublishBtn')));
      await cp.click('label.gm-sw:has(#gmAv-cf_karak)'); await cp.waitForTimeout(700);
      log('Ops: Coffee Shop staff mark Karak tea sold out from the phone', db.prepare(`SELECT available FROM guest_menu WHERE key='cf_karak'`).get().available === 0);
      await cp.screenshot({ path: '/tmp/gm-3-coffee-staff.png', fullPage: true });
      const rp = pages.saudi; await rp.click('[data-tab="ops"]').catch(() => {}); await rp.waitForTimeout(400);
      log('Ops: Reception has no Coffee Shop Menu card', !(await rp.locator('.admin-hub-card:has-text("Coffee Shop Menu")').count()));
    }
    // guest sees the change
    {
      const ctx = await browser.newContext({ ...devices['Pixel 7'] }); const p = await ctx.newPage();
      const errs = []; p.on('pageerror', e => errs.push(e.message));
      await p.goto(`${BASE_URL}/g/${tok(110)}`); await p.click('#goEn'); await p.click('#tile-cf'); await p.waitForSelector('#catBar');
      log('Guest page: published menu has no demo label', !(await p.$('#demoMenuTag')));
      await p.click('#cat-bakery'); await p.waitForFunction(() => { const i = document.querySelector('#card-cf_croissant img'); return i && i.complete; });
      log('Guest page: the uploaded croissant photo and new price show', await p.evaluate(() => { const i = document.querySelector('#card-cf_croissant img'); return i.naturalWidth > 0 && /menu-photo\/cf_croissant/.test(i.src); }) && (await p.textContent('#card-cf_croissant')).includes('9.50'));
      await p.click('#cat-tea');
      log('Guest page: Karak tea now shows Unavailable', (await p.textContent('#card-cf_karak')).includes('Unavailable'));
      await p.screenshot({ path: '/tmp/gm-4-guest.png' });
      log('Guest page: no JavaScript errors', !errs.length, errs.join('|'));
      await ctx.close();
    }
    // unpublish
    const un = await call('nasser', 'POST', '/api/admin/guest-menu/publish', { publish: false });
    s = await session(104);
    log('Owner can unpublish → guests are back on the old Hotel Ops items (labelled demo)', un.ok && s.menu.demo === true && JSON.stringify(s.catalog.filter(c => c.dept === 'Coffee Shop').map(c => c.key).sort()) === JSON.stringify(wa));
    log('Nothing was deleted (28 menu rows kept)', db.prepare("SELECT COUNT(*) n FROM guest_menu WHERE shop='coffee'").get().n === 28);
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    await browser.close();
    const failed = summarize();
    process.exit(failed ? 1 : 0);
  }
})();
