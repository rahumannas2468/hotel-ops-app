// Online Booking — "Pay at hotel (reception)" (2026-12). Fake Lite API on 127.0.0.1:18768,
// emails written to a file (helpers/fake-resend.cjs). No real money, key or email is involved.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');
const { BASE_URL, launchOpts, makeLog } = require('./helpers/login');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SITE = 'https://site.test.local';

(async () => {
  const { log, summarize } = makeLog();
  const browser = await chromium.launch(launchOpts());
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH); db.exec('PRAGMA busy_timeout = 5000;');
  const mails = () => { try { return fs.readFileSync(process.env.FAKE_RESEND_FILE, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) { return []; } };
  const waitFor = async (pred, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (pred()) return true; await sleep(150); } return false; };
  let n = 0;
  // Sign-in is required to book: every website call in this spec comes from one signed-in guest.
  const COOKIE = crypto.randomBytes(32).toString('hex');
  const gid = Number(db.prepare("INSERT INTO gx_guests (email, email_verified, first_name, last_name, created_at) VALUES ('acc@example.test',1,'Test','Guest',?)").run(Date.now()).lastInsertRowid);
  db.prepare('INSERT INTO gx_sessions (token_hash, guest_id, created_at, expires_at) VALUES (?,?,?,?)').run(crypto.createHash('sha256').update(COOKIE).digest('hex'), gid, Date.now(), Date.now() + 3600000);
  const call = async (method, path, body, bearer, type) => {
    const h = { 'Content-Type': type || 'application/json', Origin: SITE, Cookie: 'nas_guest=' + COOKIE, 'x-forwarded-for': '10.0.0.' + (++n % 250) }; if (bearer) h.Authorization = 'Bearer ' + bearer;
    const r = await fetch(BASE_URL + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch (e) {}
    return { status: r.status, data };
  };
  const sessionOf = userId => {
    const t = 'test-' + crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(t, userId, Date.now() + 3600000);
    db.prepare('UPDATE users SET must_change_password=0 WHERE id=?').run(userId);
    return t;
  };
  let links = 0;
  const lite = http.createServer((req, res) => { req.resume(); req.on('end', () => { if (req.method === 'POST') links++; const id = crypto.randomUUID();
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id, hostedUrl: 'https://pay.example.test/l/' + id, status: 'ACTIVE', paidCount: 0 })); }); });
  await new Promise(r => lite.listen(18768, '127.0.0.1', r));
  const ymd = d => new Date(Date.now() + 3 * 3600000 + d * 86400000).toISOString().slice(0, 10);
  const row = ref => db.prepare('SELECT * FROM bk_bookings WHERE ref=?').get(ref);
  const P = '/api/guest/booking', A = '/api/booking/admin';
  let g = 0;
  const book = (o = {}) => { const { guest, ...rest } = o; g++; return call('POST', P + '/bookings', Object.assign({ roomType: 'single', checkIn: ymd(30), checkOut: ymd(31), adults: 1, agree: true, lang: 'en', returnUrl: SITE + '/', payMethod: 'hotel',
    guest: Object.assign({ firstName: 'Test', lastName: 'Guest', phone: '05500000' + String(g).padStart(2, '0'), email: 'g' + g + '@example.test', idType: 'passport', idNumber: 'AB12345' }, guest) }, rest)); };

  try {
    const OWNER = sessionOf('nasser'), RECEP = sessionOf('saudi'), HK = sessionOf('juwel');
    for (const c of ['single', 'double']) await call('PUT', A + '/types/' + c, { units: c === 'single' ? 2 : 6, baseRate: 330 }, OWNER);
    const off = o => call('POST', A + '/offers', o, OWNER);
    await off({ nameEn: 'Direct 10%', nameAr: 'عرض', kind: 'PCT', value: 10 });
    await off({ nameEn: 'Long stay 18%', nameAr: 'إقامة طويلة', kind: 'PCT', value: 18, minNights: 20 });
    const op = await call('PUT', A + '/settings', { open: true, policyEn: 'BASE EN', policyAr: 'BASE AR', notifyEmails: 'team@example.test' }, OWNER);
    log('Online booking opens', op.status === 200 && op.data.settings.open === true, JSON.stringify(op.data).slice(0, 120));

    // ---- off by default
    const c0 = (await call('GET', P + '/config')).data;
    log('Off by default: website is not offered pay at hotel, policy unchanged', c0.payAtHotel === false && c0.policy.en === 'BASE EN');
    const r0 = await book();
    log('…and the server refuses it', r0.status === 409 && r0.data.error === 'pay_at_hotel_unavailable');
    log('Reception cannot switch it on (403)', (await call('PUT', A + '/settings', { payAtHotel: true }, RECEP)).status === 403);
    log('Cannot switch on with an empty policy', (await call('PUT', A + '/settings', { payAtHotel: true, hotelPolicyAr: ' ' }, OWNER)).status === 409);
    await call('PUT', A + '/settings', { payAtHotel: true }, OWNER);
    const c1 = (await call('GET', P + '/config')).data;
    log('Switched on: config says so and the policy EN + AR has the pay-at-hotel part', c1.payAtHotel === true && /^BASE EN\nPay at hotel:/.test(c1.policy.en) && /^BASE AR\nالدفع في الفندق/.test(c1.policy.ar));

    // ---- booking
    const q = (await call('POST', P + '/quote', { roomType: 'single', checkIn: ymd(30), checkOut: ymd(31), adults: 1 })).data;
    const b1 = await book({ expectedTotal: q.total }), r1 = row(b1.data.ref);
    log('Confirmed at once, same price as online with the 10% offer (297.00)', b1.status === 201 && b1.data.status === 'confirmed' && r1.status === 'CONFIRMED' && r1.pay_method === 'HOTEL' && r1.total === 29700 && q.total === 29700, JSON.stringify(b1.data));
    log('No payment link is made', links === 0 && r1.pay_link_id === null && !b1.data.paymentUrl);
    const lng = await book({ roomType: 'double', checkIn: ymd(40), checkOut: ymd(60) });
    log('20 nights: the 18% offer applies', lng.status === 201 && lng.data.total === Math.round(33000 * 20 * 0.82), JSON.stringify(lng.data));
    await waitFor(() => mails().length >= 4);
    const m = mails(), team = m.find(x => x.to[0] === 'team@example.test' && x.html.includes(r1.ref)), guest = m.find(x => x.to[0] === r1.email);
    log('Team email: PAY AT HOTEL, call the guest, not paid', !!team && /PAY AT HOTEL/.test(team.subject) && /NOT PAID, collect at reception/.test(team.html) && !/paid online/.test(team.html), team && team.subject);
    log('Guest email: to pay at the hotel, never "Total paid"', !!guest && /To pay at the hotel/.test(guest.html) && !/Total paid/.test(guest.html));
    const vt = new URL(b1.data.confirmationUrl).searchParams.get('vt');
    const v = (await call('GET', `${P}/bookings/${r1.ref}/voucher?t=${vt}`)).data;
    log('Voucher: not paid online, amount due, pay-at-hotel policy', v.paidOnline === false && v.payMethod === 'hotel' && v.amountDue === 29700 && /Pay at hotel/.test(v.policy.en));

    // ---- inventory
    const b2 = await book(), b3 = await book();
    log('The room is held: third booking of 2 rooms is sold out', b2.status === 201 && b3.status === 409 && b3.data.error === 'sold_out');
    const same = { phone: '0559999999', email: 'same@example.test' };
    const s = []; for (let i = 0; i < 3; i++) s.push(await book({ roomType: 'double', guest: same }));
    log('No limit on bookings per guest', s.every(x => x.status === 201), JSON.stringify(s.map(x => x.data)));
    log('A made-up payment method is refused', (await book({ payMethod: 'free' })).data.error === 'pay_method_invalid');

    // ---- online booking unchanged
    const on = await book({ roomType: 'double', payMethod: undefined }), ro = row(on.data.ref);
    log('Online booking still waits for Lite', on.status === 201 && /pay\.example\.test/.test(on.data.paymentUrl) && ro.status === 'PENDING' && ro.hold_until > Date.now() && ro.confirmed_at === null && links === 1, JSON.stringify(on.data));

    // ---- staff
    const act = (ref, what, tok, body) => call('POST', `${A}/bookings/${row(ref).id}/${what}`, body || {}, tok);
    log('To verify is counted; the filter lists them', (await call('GET', A, null, RECEP)).data.kpis.toVerify === 6 && (await call('GET', A + '/bookings?filter=HOTEL', null, RECEP)).data.bookings.length === 6);
    log('Housekeeping cannot act (403)', (await act(r1.ref, 'verified', HK)).status === 403 && (await act(r1.ref, 'no-show', HK)).status === 403);
    const vf = await act(r1.ref, 'verified', RECEP);
    log('Reception marks the guest verified, once', vf.status === 200 && !!vf.data.booking.verifiedAt && (await act(r1.ref, 'verified', RECEP)).status === 409);
    log('No-show is refused before arrival', (await act(r1.ref, 'no-show', RECEP)).status === 409);
    log('No-show is refused for an online booking', (await act(on.data.ref, 'no-show', RECEP)).status === 409);

    // ---- guest cancels: nothing to refund
    const gc = await call('POST', `${P}/bookings/${r1.ref}/cancel`, { t: vt });
    log('Guest cancels free of charge: no refund due, room free again', gc.status === 200 && row(r1.ref).status === 'CANCELLED' && !row(r1.ref).refund_due && (await book()).status === 201);
    await waitFor(() => mails().some(x => x.to[0] === r1.email && /cancelled/i.test(x.subject)));
    log('Cancellation email does not promise a refund', mails().some(x => x.to[0] === r1.email && /nothing to refund/.test(x.html)) && !mails().some(x => x.to[0] === r1.email && /We will refund/.test(x.html)));

    // ---- inside 24 hours: pay at hotel is still free to cancel, a paid online booking is not
    const near = Date.now() < Date.parse(ymd(0) + 'T14:59:50+03:00') ? 0 : 1; // next check-in time, always less than 24 hours away
    for (const ref of [s[0].data.ref, on.data.ref]) db.prepare("UPDATE bk_bookings SET check_in=?, check_out=?, status='CONFIRMED' WHERE ref=?").run(ymd(near), ymd(near + 1), ref);
    const cx = ref => call('POST', `${P}/bookings/${ref}/cancel`, { t: row(ref).voucher_token });
    const late = await cx(s[0].data.ref), lateOn = await cx(on.data.ref);
    log('Less than 24 hours before check-in: pay at hotel cancels free, online is refused', late.status === 200 && !row(s[0].data.ref).refund_due && lateOn.data.error === 'cancel_window_passed', JSON.stringify([late.status, lateOn.data]));

    // ---- no-show (arrival moved to yesterday)
    db.prepare('UPDATE bk_bookings SET check_in=?, check_out=? WHERE ref=?').run(ymd(-1), ymd(1), b2.data.ref);
    const url = '/booking-admin/index.html', ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } }), p = await ctx.newPage(), errs = [];
    p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
    await p.addInitScript(t => localStorage.setItem('hotelops_token', t), RECEP);
    await p.goto(BASE_URL + url); await p.waitForSelector('#bk-' + row(b2.data.ref).id);
    const card = p.locator('#bk-' + row(b2.data.ref).id);
    log('UI: PAY AT HOTEL label, amount to collect, both buttons', /PAY AT HOTEL/.test(await card.textContent()) && /Collect 297\.00 SAR/.test(await card.textContent()) && await card.locator('button:has-text("Guest verified")').isVisible() && await card.locator('button:has-text("No-show")').isVisible());
    if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + '/bookings.png' });
    await card.locator('button:has-text("No-show")').click();
    await waitFor(() => row(b2.data.ref).status === 'NO_SHOW');
    log('UI: No-show is saved with the name', row(b2.data.ref).status === 'NO_SHOW' && !!row(b2.data.ref).no_show_by);
    log('Audit log has confirm, verify and no-show', ['booking.confirmed_pay_at_hotel', 'booking.verified', 'booking.no_show'].every(a => db.prepare('SELECT 1 FROM audit_log WHERE action=?').get(a)));
    await ctx.close();
    const c2 = await browser.newContext({ viewport: { width: 1100, height: 900 } }), o = await c2.newPage();
    o.on('pageerror', e => errs.push(e.message)); o.on('dialog', d => d.accept());
    await o.addInitScript(t => localStorage.setItem('hotelops_token', t), OWNER);
    await o.goto(BASE_URL + url); await o.click('#nav-settings'); await o.waitForSelector('#sHpEn');
    if (process.env.SHOT_DIR) await o.locator('#sHpEn').scrollIntoViewIfNeeded().then(() => o.screenshot({ path: process.env.SHOT_DIR + '/settings.png' }));
    await o.click('.cd:has(#sHpEn) button:has-text("Switch off")');
    await waitFor(() => db.prepare(`SELECT value FROM bk_settings WHERE key='pay_at_hotel'`).get().value === '0');
    log('UI: the Owner switches it off again', (await call('GET', P + '/config')).data.payAtHotel === false);
    log('No JavaScript errors', errs.length === 0, errs.join(' | '));
  } catch (e) { log('Spec crashed', false, e.stack); }
  finally { lite.close(); await browser.close(); process.exit(summarize() ? 1 : 0); }
})();
