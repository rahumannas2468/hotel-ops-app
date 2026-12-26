// Online Booking — sign-in required (Owner decision, 26 Dec 2026). Fake Lite API on 127.0.0.1:18769,
// emails written to a file and a throw-away Google key (helpers/fake-resend.cjs). Nothing real is contacted.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const { BASE_URL, makeLog } = require('./helpers/login');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SITE = 'https://site.test.local', P = '/api/guest/booking', ACC = '/api/guest/account', PW = 'Passw0rd-test';

(async () => {
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH); db.exec('PRAGMA busy_timeout = 5000;');
  const mails = () => { try { return fs.readFileSync(process.env.FAKE_RESEND_FILE, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) { return []; } };
  let n = 0;
  const call = async (method, path, body, cookie, extra) => {
    const h = Object.assign({ 'Content-Type': 'text/plain', Origin: SITE, 'x-forwarded-for': '10.1.0.' + (++n % 250) }, extra); if (cookie) h.Cookie = cookie;
    const r = await fetch(BASE_URL + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch (e) {}
    return { status: r.status, data, cookie: (r.headers.get('set-cookie') || '').split(';')[0], headers: r.headers };
  };
  const signedOut = r => r.status === 401 && r.data.error === 'signed_out';
  const lite = http.createServer((req, res) => { req.resume(); req.on('end', () => { const id = crypto.randomUUID();
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id, hostedUrl: 'https://pay.example.test/l/' + id, status: 'ACTIVE', paidCount: 0 })); }); });
  await new Promise(r => lite.listen(18769, '127.0.0.1', r));
  const ymd = d => new Date(Date.now() + 3 * 3600000 + d * 86400000).toISOString().slice(0, 10);
  const row = ref => db.prepare('SELECT * FROM bk_bookings WHERE ref=?').get(ref);
  const count = () => db.prepare('SELECT COUNT(*) n FROM bk_bookings').get().n;
  const stay = { roomType: 'double', checkIn: ymd(30), checkOut: ymd(31), adults: 1 };
  const book = (cookie, o = {}, extra) => call('POST', P + '/bookings', Object.assign({ agree: true, lang: 'en', returnUrl: SITE + '/', payMethod: 'hotel',
    guest: { firstName: 'Test', lastName: 'Guest', phone: '0550000001', email: 'typed@example.test', idType: 'passport', idNumber: 'AB12345' } }, stay, o), cookie, extra);
  const register = (email, password) => call('POST', ACC + '/register', { email, password: password || PW, firstName: 'Test', lastName: 'Guest', lang: 'en' });
  const confirmEmail = email => { const m = mails().filter(x => x.to[0] === email && /account=verify/.test(x.html)).pop(); return call('POST', ACC + '/verify', { token: /token=([a-f0-9]{48})/.exec(m.html)[1] }); };
  const google = (email, sub) => {
    const b = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    const s = b({ alg: 'RS256', kid: 'ci' }) + '.' + b({ iss: 'https://accounts.google.com', aud: 'ci-client', exp: Math.floor(Date.now() / 1000) + 600, sub, email, email_verified: true, given_name: 'Goo', family_name: 'Gle' });
    return call('POST', ACC + '/google', { credential: s + '.' + crypto.createSign('RSA-SHA256').update(s).sign(process.env.FAKE_GOOGLE_KEY).toString('base64url') });
  };
  const mine = async (cookie, lang) => (await call('GET', ACC + '/bookings?lang=' + (lang || 'en'), null, cookie)).data.bookings;
  const near = Date.now() < Date.parse(ymd(0) + 'T14:59:50+03:00') ? 0 : 1; // next check-in time, always less than 24 hours away

  try {
    const OWNER = 'test-' + crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(OWNER, 'nasser', Date.now() + 3600000);
    db.prepare("UPDATE users SET must_change_password=0 WHERE id='nasser'").run();
    const staff = { Authorization: 'Bearer ' + OWNER };
    await call('PUT', '/api/booking/admin/types/double', { units: 30, baseRate: 330 }, null, staff);
    await call('PUT', '/api/booking/admin/settings', { open: true, policyEn: 'EN', policyAr: 'AR', notifyEmails: '' }, null, staff);
    const on = await call('PUT', '/api/booking/admin/settings', { payAtHotel: true }, null, staff);
    log('Setup: online booking open with pay at hotel', on.status === 200 && on.data.settings.open && on.data.settings.payAtHotel, JSON.stringify(on.data).slice(0, 150));

    // ---- accounts: A and B by email, G by Google
    await register('a@example.test'); await register('b@example.test');
    log('An unconfirmed email cannot sign in', (await call('POST', ACC + '/login', { email: 'a@example.test', password: PW })).status === 403);
    const A = (await confirmEmail('a@example.test')).cookie, B = (await confirmEmail('b@example.test')).cookie;
    const idA = db.prepare("SELECT id FROM gx_guests WHERE email='a@example.test'").get().id;
    log('Two guests signed in', /^nas_guest=[a-f0-9]{64}$/.test(A) && /^nas_guest=[a-f0-9]{64}$/.test(B) && A !== B);

    // ---- (1) booking and quote
    log('Website config says sign-in is required', (await call('GET', P + '/config')).data.signInRequired === true);
    log('Availability and prices stay public', (await call('GET', `${P}/availability?checkIn=${ymd(30)}&checkOut=${ymd(31)}&adults=1`)).data.rooms.some(r => r.available));
    const before = count(), out = await book(null), outOnline = await book(null, { payMethod: 'online' });
    log('Booking without a session is refused and nothing is saved', signedOut(out) && signedOut(outOnline) && /sign in/i.test(out.data.message) && !!out.data.messageAr && count() === before, JSON.stringify(out.data));
    log('The website can read the refusal (CORS with credentials)', out.headers.get('access-control-allow-origin') === SITE && out.headers.get('access-control-allow-credentials') === 'true');
    log('Quote without a session is refused; with one it works', signedOut(await call('POST', P + '/quote', stay)) && (await call('POST', P + '/quote', stay, A)).data.total === 33000);
    log('A made-up session is refused', signedOut(await book('nas_guest=' + 'a'.repeat(64))));
    log('Another website cannot book with the guest session (403)', (await book(A, {}, { Origin: 'https://evil.test' })).status === 403 && count() === before);
    const h = await book(A), o = await book(A, { payMethod: 'online' }), H = h.data.ref, O = o.data.ref;
    log('Signed in: both payment methods book and save the account', h.status === 201 && o.status === 201 && row(H).guest_id === idA && row(O).guest_id === idA && row(O).status === 'PENDING', JSON.stringify([h.data, o.data]));
    log('A broken cookie from another tool does not break the session', (await call('GET', ACC + '/bookings', null, 'x=%E0%A4%A; ' + A)).status === 200);

    // ---- (2) old links and other people's bookings
    const vt = new URL(h.data.confirmationUrl).searchParams.get('vt');
    const doors = [['GET', `${P}/bookings/${H}/voucher?t=${vt}`], ['GET', `${P}/bookings/${H}/status`], ['POST', `${P}/bookings/${H}/cancel`, { t: vt }], ['POST', `${P}/bookings/${H}/request`, { t: vt, kind: 'special', message: 'hello' }],
      ['POST', `${P}/bookings/${H}/resend`, { t: vt }], ['POST', P + '/manage-link', { ref: H, email: 'typed@example.test' }], ['POST', ACC + '/lookup', { ref: H, email: 'typed@example.test' }], ['POST', `${ACC}/bookings/${H}/cancel`, {}]];
    for (const [m, path, body] of doors) {
      const none = await call(m, path, body), other = await call(m, path, body, B);
      log(`${m} ${path.split('?')[0].replace(H, 'REF')}: "Please sign in" without a session, not found for another account`, signedOut(none) && other.status === 404 && other.data.error === 'not_found' && !JSON.stringify(other.data).includes('Test'), JSON.stringify([none.status, other.status]));
    }
    log('…and the booking is untouched', row(H).status === 'CONFIRMED' && !row(H).guest_requests);
    log('The owner opens the old link and does not need its token', (await call('GET', `${P}/bookings/${H}/voucher?t=${vt}`, null, A)).data.guest.idNumber === 'AB12345' && (await call('GET', `${P}/bookings/${H}/voucher`, null, A)).data.ref === H);
    log('The owner finds the booking by reference', (await call('POST', ACC + '/lookup', { ref: H.toLowerCase() }, A)).data.booking.ref === H);
    log('Payment status works for the owner', (await call('GET', `${P}/bookings/${O}/status`, null, A)).data.status === 'pending');

    // ---- (3) My bookings
    db.prepare("UPDATE bk_bookings SET status='CONFIRMED', confirmed_at=? WHERE ref=?").run(Date.now(), O);
    const list = await mine(A), ar = await mine(A, 'ar'), of = (l, ref) => l.find(x => x.ref === ref);
    log('My bookings: "Pay at hotel" / "Paid online" label, EN and AR', of(list, H).payLabel === 'Pay at hotel' && of(list, O).payLabel === 'Paid online' && of(ar, H).payLabel === 'الدفع في الفندق' && of(ar, O).payLabel === 'مدفوع عبر الإنترنت');
    log('Another account sees none of them', (await mine(B)).length === 0);
    const rq = b => call('POST', `${P}/bookings/${H}/request`, b, A);
    const rs = [await rq({ kind: 'arrival', arrivalTime: '18:30' }), await rq({ kind: 'special', message: 'High floor' }), await rq({ kind: 'breakfast', message: 'For one' }), await rq({ kind: 'dates', checkIn: ymd(33), checkOut: ymd(34) })];
    const after = of(await mine(A), H);
    log('Arrival time, special, breakfast and change-date requests are sent and shown', rs.every(r => r.status === 200) && after.arrivalTime === '18:30' && after.requests.map(r => r.kind).join() === 'arrival,special,breakfast,dates' && row(H).check_in === ymd(30));
    db.prepare('UPDATE bk_bookings SET check_in=?, check_out=? WHERE ref IN (?,?)').run(ymd(near), ymd(near + 1), H, O);
    const soon = await mine(A);
    log('Free window: pay at hotel until 3 PM on arrival day, online closed 24 hours before', of(soon, H).canCancel && of(soon, H).freeCancelUntil === Date.parse(ymd(near) + 'T15:00:00+03:00') && !of(soon, O).canCancel && of(soon, O).freeCancelUntil === Date.parse(ymd(near) + 'T15:00:00+03:00') - 86400000);
    const co = await call('POST', `${ACC}/bookings/${O}/cancel`, {}, A), ch = await call('POST', `${ACC}/bookings/${H}/cancel`, {}, A);
    log('Cancel follows the window', co.data.error === 'cancel_window_passed' && row(O).status === 'CONFIRMED' && ch.status === 200 && row(H).status === 'CANCELLED' && !row(H).refund_due, JSON.stringify([co.data, ch.status]));
    const past = (await book(A)).data.ref; db.prepare('UPDATE bk_bookings SET check_in=?, check_out=? WHERE ref=?').run(ymd(-1), ymd(1), past);
    log('After 3 PM on arrival day a pay-at-hotel booking cannot be cancelled online', (await call('POST', `${P}/bookings/${past}/cancel`, {}, A)).data.error === 'cancel_window_passed' && row(past).status === 'CONFIRMED');

    // ---- (4) older bookings, made without an account
    const older = async email => { const ref = (await book(A)).data.ref; db.prepare('UPDATE bk_bookings SET guest_id=NULL, email=? WHERE ref=?').run(email, ref); return ref; };
    const oldC = await older('C@Example.test'), oldG = await older('g@example.test'), oldX = await older('nobody@example.test'), own = row(past).guest_id;
    await register('c@example.test');
    log('Not linked while the email is unconfirmed', row(oldC).guest_id === null);
    const C = (await confirmEmail('c@example.test')).cookie;
    log('Linked once the email is confirmed (capital letters do not matter)', (await mine(C)).map(x => x.ref).join() === oldC && row(oldC).guest_id > 0);
    // Even a session cannot link while the account email is unverified.
    db.prepare('UPDATE bk_bookings SET guest_id=NULL WHERE ref=?').run(oldC); db.prepare("UPDATE gx_guests SET email_verified=0 WHERE email='c@example.test'").run();
    log('Unverified account: older booking is neither linked nor opened', (await mine(C)).length === 0 && (await call('GET', `${P}/bookings/${oldC}/voucher`, null, C)).status === 404 && row(oldC).guest_id === null);
    // A stranger registers the guest's email first (never confirmed), then the guest signs in with Google.
    await register('g@example.test', 'Stranger-pass1');
    const G = await google('g@example.test', 'sub-g');
    log('Google: old link opens and the older booking is linked', G.status === 200 && (await call('GET', `${P}/bookings/${oldG}/voucher`, null, G.cookie)).status === 200 && row(oldG).guest_id > 0, JSON.stringify(G.data));
    log('…and the stranger\'s password does not work', (await call('POST', ACC + '/login', { email: 'g@example.test', password: 'Stranger-pass1' })).status === 401);
    await register('d@example.test', 'Stranger-pass1'); await register('d@example.test'); await confirmEmail('d@example.test');
    log('Registering again before confirming replaces an earlier password', (await call('POST', ACC + '/login', { email: 'd@example.test', password: 'Stranger-pass1' })).status === 401 && (await call('POST', ACC + '/login', { email: 'd@example.test', password: PW })).status === 200);
    log('A booking with another email stays unlinked; owned bookings never move', row(oldX).guest_id === null && row(past).guest_id === own);

    // ---- signing out closes everything
    await call('POST', ACC + '/logout', {}, A);
    log('After sign-out the same browser is refused', signedOut(await book(A)) && signedOut(await call('GET', `${P}/bookings/${past}/voucher`, null, A)));
    await sleep(300);
  } catch (e) { log('Spec crashed', false, e.stack); }
  finally { lite.close(); process.exit(summarize() ? 1 : 0); }
})();
