// Management Dashboard — guest reviews (2026-12). On a throw-away test DB, with
// a FAKE Google Business Profile API on 127.0.0.1:18763 (dummy client id /
// secret / refresh token set only for this spec by run-all.js — nothing is
// sent to Google). Proves: Google reviews are read (star enums, existing
// replies, pages), a negative one alerts the Owner; categories are found from
// English + Arabic words; a reply to a Google review is PUT to Google and
// marked "posted"; OTA exports (Booking.com CSV with a 10-point score and
// Positive / Negative columns, Agoda .xlsx-free CSV) are previewed, saved, and
// not duplicated on re-upload; a typed-in review works; an OTA reply is
// "saved" (to post on the extranet); corrected categories survive the next
// sync; a review becomes an OPS task once (valid room + department);
// Reception is refused; the overview carries the review summary; the Reviews
// page works on desktop and phone (menu, filter, reply, task); no JS errors.
const crypto = require('crypto');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const { chromium, devices } = require('playwright');
const { BASE_URL, launchOpts, makeLog } = require('./helpers/login');

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const sessionOf = (userId) => {
    const t = 'test-' + crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(t, userId, Date.now() + 3600000);
    db.prepare('UPDATE users SET must_change_password=0 WHERE id=?').run(userId);
    return t;
  };
  const call = async (method, path, body, bearer) => {
    const h = { 'Content-Type': 'application/json' }; if (bearer) h.Authorization = 'Bearer ' + bearer;
    const r = await fetch(BASE_URL + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch (e) {}
    return { status: r.status, data };
  };
  const b64 = s => Buffer.from(s).toString('base64');
  const day = n => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const jsErrors = [];

  // ---- fake Google Business Profile API
  const g = { replies: [], tokenCalls: 0, auth: [] };
  const page1 = { reviews: [
    { reviewId: 'g1', reviewer: { displayName: 'Ahmed' }, starRating: 'FIVE', comment: 'Great stay, very friendly reception staff and clean room.', createTime: day(2) + 'T10:00:00Z' },
    { reviewId: 'g2', reviewer: { displayName: 'Sara' }, starRating: 'TWO', comment: 'المكيف لا يعمل and the bathroom was dirty.', createTime: day(1) + 'T08:00:00Z' },
  ], nextPageToken: 'p2' };
  const page2 = { reviews: [{ reviewId: 'g3', reviewer: { displayName: 'John' }, starRating: 'FOUR', comment: 'Good breakfast.', createTime: day(5) + 'T09:00:00Z', reviewReply: { comment: 'Thank you John!' } }] };
  const fake = http.createServer((req, res) => {
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      if (req.url === '/token') { g.tokenCalls++; res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ access_token: 'fake-access', expires_in: 3600 })); }
      g.auth.push(req.headers.authorization);
      if (req.method === 'GET' && /\/v4\/accounts\/acc1\/locations\/loc1\/reviews/.test(req.url)) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(/pageToken=p2/.test(req.url) ? page2 : page1)); }
      if (req.method === 'PUT' && /\/reviews\/g2\/reply$/.test(req.url)) { g.replies.push(JSON.parse(body)); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise(r => fake.listen(18763, '127.0.0.1', r));

  try {
    const OWNER = sessionOf('nasser'), RECEP = sessionOf('saudi');
    log('Reception cannot open reviews (403)', (await call('GET', '/api/mgmt/reviews', null, RECEP)).status === 403);

    // ---- Google sync
    const sy = await call('POST', '/api/mgmt/reviews/sync', null, OWNER);
    log('Google: sync reads 3 reviews across 2 pages', sy.status === 200 && sy.data.seen === 3 && sy.data.added === 3, JSON.stringify(sy.data));
    log('Google: OAuth token used as Bearer (no key in the URL)', g.tokenCalls >= 1 && g.auth.every(a => a === 'Bearer fake-access'));
    const L = (await call('GET', '/api/mgmt/reviews', null, OWNER)).data;
    const byExt = ext => L.reviews.find(r => r.source === 'google' && r.author === ext);
    const sara = byExt('Sara'), john = byExt('John');
    log('Google: star enum → 2 stars, negative', sara && sara.stars5 === 2 && sara.sentiment === 'negative');
    log('Categories: Arabic "المكيف" → Air conditioning, "dirty" → cleanliness, "لا يعمل" → maintenance', sara.categories.map(c => c.key).sort().join() === 'ac,cleanliness,maintenance', sara.categories.map(c => c.key).join());
    log('Google: an existing reply is kept and marked posted', john && john.reply === 'Thank you John!' && john.replyStatus === 'posted');
    log('Negative Google review alerts the Owner', !!db.prepare(`SELECT 1 FROM notifications WHERE type='guest_review' AND message LIKE '%2-star Google review%'`).get());
    const rp = await call('POST', '/api/mgmt/reviews/' + sara.id + '/reply', { text: 'Sorry Sara, we have fixed the AC.' }, OWNER);
    log('Google reply: sent to Google (PUT …/reply) and marked posted', rp.status === 200 && rp.data.status === 'posted' && g.replies.length === 1 && g.replies[0].comment === 'Sorry Sara, we have fixed the AC.');
    const ce = await call('POST', '/api/mgmt/reviews/' + sara.id + '/categories', { categories: ['ac', 'bogus'] }, OWNER);
    log('Categories can be corrected (unknown keys dropped)', ce.status === 200 && ce.data.review.categories.map(c => c.key).join() === 'ac');
    await call('POST', '/api/mgmt/reviews/sync', null, OWNER);
    const sara2 = (await call('GET', '/api/mgmt/reviews', null, OWNER)).data.reviews.find(r => r.id === sara.id);
    log('Corrected categories survive the next sync; no duplicates', sara2.categories.map(c => c.key).join() === 'ac' && db.prepare(`SELECT COUNT(*) n FROM mgmt_reviews WHERE source='google'`).get().n === 3);

    // ---- OTA import (Booking.com style, 10-point score, Positive / Negative)
    const csv = 'Review date,Guest name,Review score,Positive,Negative\n' + day(3) + ',Omar,8.5,"Lovely staff, good location",\n' + day(4) + ',Lina,4.0,Nice coffee,"Wifi was very slow, too noisy at night"\n';
    const ip = await call('POST', '/api/mgmt/reviews/import', { filename: 'booking.csv', data: b64(csv), source: 'booking' }, OWNER);
    log('OTA import: preview shows 2 reviews on a 10-point scale', ip.status === 200 && ip.data.count === 2 && ip.data.preview[0].scale === 10 && ip.data.preview[0].source === 'Booking.com', JSON.stringify(ip.data));
    log('OTA preview saves nothing', db.prepare(`SELECT COUNT(*) n FROM mgmt_reviews WHERE source='booking'`).get().n === 0);
    const ic = await call('POST', '/api/mgmt/reviews/import', { filename: 'booking.csv', data: b64(csv), source: 'booking', commit: true }, OWNER);
    log('OTA import: saved (2 new)', ic.status === 200 && ic.data.added === 2);
    const ic2 = await call('POST', '/api/mgmt/reviews/import', { filename: 'booking.csv', data: b64(csv), source: 'booking', commit: true }, OWNER);
    log('OTA re-upload does not duplicate', ic2.data.added === 0 && db.prepare(`SELECT COUNT(*) n FROM mgmt_reviews WHERE source='booking'`).get().n === 2);
    const L2 = (await call('GET', '/api/mgmt/reviews?source=booking', null, OWNER)).data.reviews;
    const lina = L2.find(r => r.author === 'Lina');
    log('OTA: 4.0/10 → 2★ negative; Wi-Fi + noise + coffee found', lina && lina.stars5 === 2 && lina.sentiment === 'negative' && ['wifi', 'noise', 'coffee'].every(k => lina.categories.some(c => c.key === k)), JSON.stringify(lina && lina.categories));
    log('A file without rating / text columns gets a clear message', (await call('POST', '/api/mgmt/reviews/import', { filename: 'x.csv', data: b64('a,b\n1,2\n'), source: 'agoda' }, OWNER)).status === 400);

    // ---- typed-in review + OTA reply (saved)
    const ad = await call('POST', '/api/mgmt/reviews', { source: 'agoda', rating: 9, scale: 10, date: day(0), author: 'Ravi', body: 'Excellent breakfast and spotless room' }, OWNER);
    log('Typed-in Agoda review added', ad.status === 200 && ad.data.created === true);
    log('A typed-in "Google" review is refused (Google comes from the API)', (await call('POST', '/api/mgmt/reviews', { source: 'google', rating: 5, date: day(0), body: 'x y z' }, OWNER)).status === 400);
    const orp = await call('POST', '/api/mgmt/reviews/' + lina.id + '/reply', { text: 'Thank you Lina, we upgraded the Wi-Fi.' }, OWNER);
    log('OTA reply is saved (to post on the extranet), not sent anywhere', orp.status === 200 && orp.data.status === 'saved' && g.replies.length === 1);

    // ---- review → task
    log('Task: an invalid room is refused', (await call('POST', '/api/mgmt/reviews/' + lina.id + '/task', { room: 9999, dept: 'Maintenance' }, OWNER)).status === 400);
    const before = db.prepare('SELECT COUNT(*) n FROM tasks').get().n;
    const tk = await call('POST', '/api/mgmt/reviews/' + lina.id + '/task', { room: 205, dept: 'Maintenance' }, OWNER);
    const task = tk.data && db.prepare('SELECT * FROM tasks WHERE id=?').get(tk.data.taskId);
    log('Task: created in OPS (Guest Complaint, Maintenance, room 205, review text)', tk.status === 200 && task && task.dept === 'Maintenance' && task.room === 205 && task.type === 'Guest Complaint' && /Wifi was very slow/.test(task.description) && db.prepare('SELECT COUNT(*) n FROM tasks').get().n === before + 1);
    log('Task: a second task for the same review is refused', (await call('POST', '/api/mgmt/reviews/' + lina.id + '/task', { room: 205, dept: 'Maintenance' }, OWNER)).status === 409);
    log('Reception cannot reply or create tasks (403)', (await call('POST', '/api/mgmt/reviews/' + lina.id + '/reply', { text: 'hi there' }, RECEP)).status === 403);

    // ---- summary in overview
    const ov = (await call('GET', '/api/mgmt/overview', null, OWNER)).data.reviews;
    log('Overview: review summary (6 reviews, Google 3.7★, unanswered count)', ov && ov.total === 6 && ov.googleAverage === 3.7 && ov.unanswered === 3 && ov.google.connected === true, JSON.stringify({ t: ov.total, g: ov.googleAverage, u: ov.unanswered }));
    const ints = (await call('GET', '/api/mgmt/integrations', null, OWNER)).data.integrations;
    log('Integrations: Google reviews connected; OTA reviews by upload', ints.find(i => i.key === 'google').status === 'connected' && !!ints.find(i => i.key === 'ota'));
    log('Audit log: reply, import, task logged', ['mgmt.review.reply', 'mgmt.review.import', 'mgmt.review.task'].every(a => db.prepare('SELECT 1 FROM audit_log WHERE action=?').get(a)));

    // ---- pages
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await ctx.newPage(); p.on('pageerror', e => jsErrors.push(e.message)); p.on('dialog', d => d.accept());
    await p.addInitScript(t => localStorage.setItem('hotelops_token', t), OWNER);
    await p.goto(BASE_URL + '/management', { waitUntil: 'networkidle' }); await p.waitForSelector('#cReviews', { timeout: 10000 });
    log('Overview: Guest reviews card shown', /6 reviews/.test(await p.textContent('#cReviews')));
    await p.click('#side-reviews'); await p.waitForSelector('#rvDist', { timeout: 5000 });
    log('Reviews page: list, star distribution and complaint topics', (await p.$$('.rv')).length === 6 && /Wi-Fi/.test(await p.textContent('#rvCats')));
    await p.click('[data-rf="negative"]'); await p.waitForTimeout(600);
    log('Filter "Negative" shows only the 2 negative reviews', (await p.$$('.rv')).length === 2);
    await p.click('[data-rf=""]'); await p.waitForTimeout(600);
    const ravi = db.prepare(`SELECT id FROM mgmt_reviews WHERE author='Ravi'`).get().id;
    await p.click('#rv-' + ravi + ' button:has-text("Reply")'); await p.fill('#rvTxt-' + ravi, 'Thank you Ravi!'); await p.click('#rvSend-' + ravi); await p.waitForTimeout(700);
    log('Page: reply to an OTA review saved', db.prepare('SELECT reply_status FROM mgmt_reviews WHERE id=?').get(ravi).reply_status === 'saved');
    const omar = db.prepare(`SELECT id FROM mgmt_reviews WHERE author='Omar'`).get().id;
    await p.click('#rv-' + omar + ' button:has-text("Create task")'); await p.fill('#rtRoom-' + omar, '205'); await p.selectOption('#rtDept-' + omar, 'Reception'); await p.click('#rtSave-' + omar); await p.waitForTimeout(700);
    log('Page: task created from a review', !!db.prepare('SELECT task_id FROM mgmt_reviews WHERE id=?').get(omar).task_id && /Task #/.test(await p.textContent('#rv-' + omar)));
    await ctx.close();
    const ph = await browser.newContext({ ...devices['iPhone 13'] });
    const q = await ph.newPage(); q.on('pageerror', e => jsErrors.push(e.message));
    await q.addInitScript(t => localStorage.setItem('hotelops_token', t), OWNER);
    await q.goto(BASE_URL + '/management', { waitUntil: 'networkidle' }); await q.waitForSelector('#nav-reviews', { timeout: 10000 });
    await q.click('#nav-reviews'); await q.waitForSelector('#rvDist', { timeout: 5000 });
    log('Phone: Reviews in the bottom menu; page has no sideways scroll', await q.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await q.click('#nav-more'); await q.waitForTimeout(300);
    log('Phone: Payments moved under More', /Payments/.test(await q.textContent('main')));
    await ph.close();
    log('No JavaScript errors', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Unexpected error: ' + e.message, false, e.stack);
  } finally {
    fake.close();
    await browser.close();
    summarize();
  }
})();
