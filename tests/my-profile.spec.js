// My Profile (2026-11): every employee can change their own display name
// (applies at once, audited), add / change / remove a profile photo, and
// save a birthday (day + month only). On the day, everyone sees a birthday
// greeting on Home. Owner / Admin can set a birthday for staff. Photos are
// served only to signed-in users; staff lists never carry photo data or
// birthdays.
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');
const { BASE_URL, launchOpts, makeLog } = require('./helpers/login');

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const todayRiyadh = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);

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
  // Test-only sessions written straight into the TEST database.
  const sessionOf = (userId) => {
    const t = 'test-' + crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(t, userId, Date.now() + 3600000);
    db.prepare('UPDATE users SET must_change_password=0 WHERE id=?').run(userId);
    return t;
  };
  const user = (id) => db.prepare('SELECT * FROM users WHERE id=?').get(id);
  const jsErrors = [];
  const pageFor = async (token, width = 430) => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => jsErrors.push(e.message));
    page.on('dialog', d => d.accept());
    await page.addInitScript(t => localStorage.setItem('hotelops_token', t), token);
    await page.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#appShell:visible', { timeout: 10000 });
    return { ctx, page };
  };

  try {
    const OWNER = sessionOf('nasser'), HK = sessionOf('juwel'), RECEP = sessionOf('saudi');
    const before = user('juwel');
    const T = todayRiyadh(), M = Number(T.slice(5, 7)), D = Number(T.slice(8, 10));

    // ================================================== 1. own name
    log('No session → 401', (await call('PATCH', '/api/me/name', { name: 'Juel' })).status === 401);
    const bad = [];
    for (const n of ['', 'A', 'x'.repeat(61), '<b>x</b>']) bad.push((await call('PATCH', '/api/me/name', { name: n }, HK)).status);
    log('Invalid names refused (400)', bad.every(s => s === 400), bad.join(','));
    const rn = await call('PATCH', '/api/me/name', { name: '  Juel   Mia ' }, HK);
    const after = user('juwel');
    log('Employee changes their own name at once (spaces tidied)', rn.status === 200 && rn.data.profile.name === 'Juel Mia' && after.name === 'Juel Mia');
    log('Username, role, department, status unchanged', after.username === before.username && after.role === before.role && after.department === before.department && after.status === before.status);
    log('Audit row user.rename_self (old → new)', !!db.prepare(`SELECT 1 FROM audit_log WHERE action='user.rename_self' AND entity_id='juwel' AND actor_id='juwel' AND detail=?`).get(before.name + ' → Juel Mia'));
    log('Others see the new name in the staff list', (await call('GET', '/api/staff', null, RECEP)).data.staff.some(s => s.id === 'juwel' && s.name === 'Juel Mia'));

    // ================================================== 2. photo
    log('Non-image data refused', (await call('PUT', '/api/me/photo', { photo: 'data:text/html;base64,PHNjcmlwdD4=' }, HK)).status === 400);
    log('Oversized photo refused', (await call('PUT', '/api/me/photo', { photo: 'data:image/jpeg;base64,' + 'A'.repeat(400001) }, HK)).status === 400);
    log('No session → 401 for photos', (await call('GET', '/api/photos')).status === 401);
    const ph = await call('PUT', '/api/me/photo', { photo: 'data:image/png;base64,' + PNG }, HK);
    log('Employee saves a photo', ph.status === 200 && user('juwel').photo === 'data:image/png;base64,' + PNG && ph.data.profile.photoAt > 0);
    const photos = await call('GET', '/api/photos', null, RECEP);
    log('Signed-in colleagues get the photo for avatars', photos.status === 200 && photos.data.photos.juwel === 'data:image/png;base64,' + PNG);
    const staff = (await call('GET', '/api/staff', null, RECEP)).data.staff.find(s => s.id === 'juwel');
    log('Staff list carries only photoAt (no photo data, no birthday)', staff.photoAt > 0 && !('photo' in staff) && !('birthMonth' in staff));
    const del = await call('DELETE', '/api/me/photo', null, HK);
    log('Employee removes the photo', del.status === 200 && user('juwel').photo === null && !(await call('GET', '/api/photos', null, RECEP)).data.photos.juwel);
    log('Photo changes are audited', db.prepare(`SELECT COUNT(*) n FROM audit_log WHERE action='user.photo' AND entity_id='juwel'`).get().n === 2);

    // ================================================== 3. birthday
    const bb = [];
    bb.push((await call('PUT', '/api/me/birthday', { month: 2, day: 30 }, HK)).status);
    bb.push((await call('PUT', '/api/me/birthday', { month: 13, day: 1 }, HK)).status);
    bb.push((await call('PUT', '/api/me/birthday', { month: 4, day: 0 }, HK)).status);
    log('Invalid birthdays refused (30 Feb, month 13, day 0)', bb.every(s => s === 400), bb.join(','));
    const b1 = await call('PUT', '/api/me/birthday', { month: M, day: D }, HK);
    log('Employee saves their birthday (no year stored)', b1.status === 200 && user('juwel').birth_month === M && user('juwel').birth_day === D);
    const bt = await call('GET', '/api/birthdays/today', null, RECEP);
    log('Today\'s birthdays list the employee', bt.status === 200 && bt.data.date === T && bt.data.people.some(p => p.id === 'juwel' && p.name === 'Juel Mia'));
    log('Non-admin cannot set someone else\'s birthday (403)', (await call('PATCH', '/api/users/saudi/birthday', { month: M, day: D }, RECEP)).status === 403);
    const ab = await call('PATCH', '/api/users/lalmia/birthday', { month: M, day: D }, OWNER);
    log('Owner / Admin sets a birthday for staff', ab.status === 200 && user('lalmia').birth_month === M);
    db.prepare(`UPDATE users SET status='DISABLED' WHERE id='lalmia'`).run();
    log('Disabled employees are not listed', !(await call('GET', '/api/birthdays/today', null, RECEP)).data.people.some(p => p.id === 'lalmia'));
    db.prepare(`UPDATE users SET status='ACTIVE' WHERE id='lalmia'`).run();
    const au = (await call('GET', '/api/users', null, OWNER)).data.users.find(u => u.id === 'lalmia');
    log('Admin user list shows the birthday', au.birthMonth === M && au.birthDay === D);
    const cl = await call('PUT', '/api/me/birthday', { month: null, day: null }, HK);
    log('Employee can remove their birthday', cl.status === 200 && user('juwel').birth_month === null);
    await call('PUT', '/api/me/birthday', { month: M, day: D }, HK);

    // ================================================== 4. UI: employee profile
    {
      const { ctx, page } = await pageFor(HK);
      await page.waitForTimeout(500);
      const ban = await page.textContent('#bdayBanner').catch(() => '');
      log('UI: birthday person sees "Happy Birthday" on Home', /Happy Birthday, Juel Mia/.test(ban || ''), ban);
      await page.evaluate(() => App.openAccount());
      await page.waitForSelector('#accEditName', { timeout: 5000 });
      log('UI: profile shows Add Photo, Edit My Name and Birthday', (await page.isVisible('#accPhotoBtn')) && /Birthday: \d+ \w+/.test(await page.textContent('#accBirthday')));
      await page.click('#accEditName');
      await page.fill('#accNameInput', 'Juel');
      await page.click('#accNameSave');
      await page.waitForFunction(() => document.getElementById('userChipText').textContent === 'Juel', null, { timeout: 5000 }).catch(() => {});
      log('UI: saving the name updates the database and the header', user('juwel').name === 'Juel' && (await page.textContent('#userChipText')) === 'Juel');
      await page.setInputFiles('#accPhotoFile', { name: 'me.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') });
      await page.waitForFunction(() => !!document.querySelector('#userChipAvatar img'), null, { timeout: 8000 }).catch(() => {});
      const saved = user('juwel').photo || '';
      log('UI: a picked photo is shrunk to JPEG and saved', saved.startsWith('data:image/jpeg;base64,') && saved.length < 60000, saved.slice(0, 30) + ' len ' + saved.length);
      log('UI: the header avatar shows the photo', (await page.locator('#userChipAvatar img').count()) === 1 && (await page.locator('#accAvatar img').count()) === 1);
      await page.click('#accBirthday');
      await page.selectOption('#accBdayDay', '5');
      await page.selectOption('#accBdayMonth', '6');
      await page.click('#accBdaySave');
      await page.waitForSelector('#accBirthday', { timeout: 5000 });
      log('UI: birthday saved from the profile (5 June)', user('juwel').birth_month === 6 && user('juwel').birth_day === 5 && /5 June/.test(await page.textContent('#accBirthday')));
      await page.evaluate(() => App.closeModal());
      await ctx.close();
      await call('PUT', '/api/me/birthday', { month: M, day: D }, HK);
    }
    // ================================================== 5. UI: colleague sees greeting + avatar; admin card
    {
      const { ctx, page } = await pageFor(RECEP);
      await page.waitForSelector('#bdayBanner', { timeout: 8000 }).catch(() => {});
      const ban = (await page.textContent('#bdayBanner').catch(() => '')) || '';
      log('UI: a colleague sees "Today is the birthday of Juel"', /Today is the birthday of .*Juel/.test(ban) && (await page.locator('#bdayBanner img').count()) >= 1, ban);
      await ctx.close();
    }
    {
      const { ctx, page } = await pageFor(OWNER, 1100);
      await page.evaluate(() => App.switchTab('admin'));
      await page.evaluate(async () => { AdminState.section = 'users'; AdminState.view = 'list'; await App.loadAdminUsers(); renderAdminScreen(); });
      await page.waitForSelector('#adminAv-juwel', { timeout: 10000 });
      log('UI: User Management shows the photo on the card', (await page.locator('#adminAv-juwel img').count()) === 1);
      await page.click('#adminBday-saudi');
      await page.selectOption('#adminBdayDay', '1');
      await page.selectOption('#adminBdayMonth', '3');
      await page.click('#adminBdaySave');
      await page.waitForTimeout(600);
      log('UI: Admin sets a staff birthday from the card', user('saudi').birth_month === 3 && user('saudi').birth_day === 1 && /1 March/.test(await page.textContent('#adminBday-saudi')));
      await ctx.close();
    }
    log('No JavaScript errors', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    await browser.close();
    const failed = summarize();
    process.exit(failed ? 1 : 0);
  }
})();
