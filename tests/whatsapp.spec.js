// WhatsApp Guest Services (2026-10) — end-to-end coverage.
// Same style as phase2-ops.spec.js: a real server on a fresh database (see
// run-all.js, which starts this spec's server with WHATSAPP_ENABLED=1,
// WA_SEND_MODE=mock and a test-only WA_APP_SECRET), real UI clicks for what
// Reception actually does, page.evaluate(api(...)) for RBAC, and signed fake
// Meta webhook payloads for the guest side. Nothing is sent to WhatsApp.
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');
const { BASE_URL, launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

const SECRET = process.env.WA_APP_SECRET;
const VERIFY = process.env.WA_VERIFY_TOKEN;
let seq = 0;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function payloadFor(msg, name){
  return { object:'whatsapp_business_account', entry:[{ id:'WABA', changes:[{ field:'messages', value:{ messaging_product:'whatsapp', metadata:{},
    contacts:[{ wa_id: msg.from, user_id:'SA.TEST' + msg.from.slice(-3), profile:{ name: name || 'Guest ' + msg.from.slice(-2) } }], messages:[msg] } }] }] };
}
async function post(payload, { secret = SECRET, sig } = {}){
  const raw = Buffer.from(JSON.stringify(payload));
  const res = await fetch(BASE_URL + '/api/whatsapp/webhook', { method:'POST', headers:{ 'Content-Type':'application/json',
    'X-Hub-Signature-256': sig ?? ('sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex')) }, body: raw });
  await sleep(120); // processing continues after the fast 200
  return res.status;
}
const text = (from, body, id) => post(payloadFor({ from, id: id || `wamid.T${++seq}`, timestamp:'1', type:'text', text:{ body } }));
const tap = (from, rid) => post(payloadFor({ from, id:`wamid.T${++seq}`, timestamp:'1', type:'interactive', interactive:{ type:'list_reply', list_reply:{ id:rid, title:rid } } }));
const photo = (from, mediaId, caption) => post(payloadFor({ from, id:`wamid.T${++seq}`, timestamp:'1', type:'image', image:{ id:mediaId, caption } }));
async function start(phone, lang = 'en'){ await text(phone, 'Hi'); await tap(phone, 'lang_' + lang); }

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const out = (phone, n = 1) => db.prepare('SELECT payload FROM wa_outbox WHERE phone=? ORDER BY id DESC LIMIT ?').all(phone, n).map(r => JSON.parse(r.payload)).reverse();
  const bodyOf = (p) => !p ? '' : p.type === 'text' ? p.text.body : p.type === 'interactive' ? p.interactive.body.text : (p.template ? p.template.name : '');
  const last = (phone) => bodyOf(out(phone)[0]);
  const outCount = (phone) => db.prepare('SELECT COUNT(*) n FROM wa_outbox WHERE phone=?').get(phone).n;
  const waTasks = (room, dept) => db.prepare(`SELECT * FROM tasks WHERE created_by='whatsapp' AND room=? AND dept=? ORDER BY id`).all(room, dept);

  try {
    const ctxOwner = await browser.newContext(); const pageOwner = await ctxOwner.newPage();
    await login(pageOwner, 'nasser', readSeedPassword('nasser'), 'OpsTest123');
    const ctxSaudi = await browser.newContext(); const pageSaudi = await ctxSaudi.newPage(); // Reception
    await login(pageSaudi, 'saudi', readSeedPassword('saudi'), 'OpsTest123');
    const ctxAbdul = await browser.newContext(); const pageAbdul = await ctxAbdul.newPage(); // Housekeeping
    await login(pageAbdul, 'abdulhalim', readSeedPassword('abdulhalim'), 'OpsTest123');
    const ctxRahuman = await browser.newContext(); const pageRahuman = await ctxRahuman.newPage(); // Maintenance
    await login(pageRahuman, 'rahuman', readSeedPassword('rahuman'), 'OpsTest123');
    const ctxAhmad = await browser.newContext(); const pageAhmad = await ctxAhmad.newPage(); // Accounts
    await login(pageAhmad, 'ahmad', readSeedPassword('ahmad'), 'OpsTest123');
    const apiAs = (page, method, path, body) => page.evaluate(async ([m, p, b]) => {
      try { return { ok:true, data: await api(m, p, b) }; } catch (e) { return { ok:false, status: e.status, error: e.message }; }
    }, [method, path, body]);

    // Test guests send many messages within a minute — lift the per-number rate limit for this run
    // (the limit itself is checked at the end).
    await apiAs(pageOwner, 'PUT', '/api/whatsapp/admin/settings', { rate_limit_per_min:120 });

    // ======================================================= webhook security
    const hs = await fetch(BASE_URL + `/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=4242`);
    log('Meta webhook handshake echoes the challenge with the right verify token', hs.status === 200 && (await hs.text()) === '4242');
    const hsBad = await fetch(BASE_URL + '/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1');
    log('Wrong verify token is refused (403)', hsBad.status === 403);
    const badPayload = payloadFor({ from:'966500000090', id:'wamid.BAD1', type:'text', text:{ body:'hi' } });
    const s1 = await post(badPayload, { secret:'wrong-secret' }); const s2 = await post(badPayload, { sig:'' });
    log('Bad / missing X-Hub-Signature-256 is rejected (401) and never processed',
      s1 === 401 && s2 === 401 && !db.prepare(`SELECT 1 FROM wa_processed WHERE wamid='wamid.BAD1'`).get());

    // ======================================================= welcome + menu
    const G = '966500000010';
    await text(G, 'Hi');
    const welcome = out(G)[0];
    log('Auto language: English "Hi" → English welcome + menu straight away (no language buttons)',
      welcome.interactive && welcome.interactive.type === 'list' && /^Welcome to NAS Hotel/.test(bodyOf(welcome)) && welcome.interactive.action.button !== 'الخدمات');
    await tap(G, 'lang_en');
    log('Language → 7-item menu (Housekeeping … Hotel information, Language)',
      JSON.stringify(out(G)[0].interactive.action.sections[0].rows.map(r => r.id)) === '["menu_hk","menu_mt","menu_cf","menu_rc","menu_hist","menu_info","menu_lang"]');
    await text('966500000011', 'مرحبا');
    log('Auto language: Arabic "مرحبا" → Arabic menu directly', out('966500000011')[0].interactive.action.button === 'الخدمات' && /^أهلاً بك في فندق ناس/.test(last('966500000011')));
    await text('966500000012', 'السلام عليكم');
    log('Auto language: "السلام عليكم" → Arabic menu', out('966500000012')[0].interactive.action.button === 'الخدمات');
    for (const [ph, msg] of [['966500000013', '👋'], ['966500000014', '305'], ['966500000015', 'salam'], ['966500000016', 'Hi مرحبا']]) {
      await text(ph, msg);
      const w = out(ph)[0];
      log(`Auto language: unclear first message "${msg}" → bilingual Arabic / English buttons`,
        w.interactive && w.interactive.action.buttons && JSON.stringify(w.interactive.action.buttons.map(b => b.reply.id)) === '["lang_ar","lang_en"]');
    }
    const L = '966500000017';
    await text(L, 'Hello');
    await text(L, 'مرحبا');
    log('Option B: guest switches to Arabic text → reply follows in Arabic', out(L)[0].interactive.action.button === 'الخدمات');
    await text(L, 'menu');
    log('Neutral word "menu" keeps the current language (Arabic)', out(L)[0].interactive.action.button === 'الخدمات');
    await text(L, 'Hello');
    log('Option B: back to English text → English again', out(L)[0].interactive.action.button !== 'الخدمات' && db.prepare('SELECT lang FROM wa_contacts WHERE phone=?').get(L).lang === 'en');
    await text(L, 'عربي');
    log('Typing «عربي» switches to Arabic', db.prepare('SELECT lang FROM wa_contacts WHERE phone=?').get(L).lang === 'ar' && out(L)[0].interactive.action.button === 'الخدمات');
    await tap(L, 'menu_info'); await text(L, '😊');
    log('Button taps / emoji never change the language', db.prepare('SELECT lang FROM wa_contacts WHERE phone=?').get(L).lang === 'ar');
    await text(L, 'English');
    log('Typing "English" switches back to English', db.prepare('SELECT lang FROM wa_contacts WHERE phone=?').get(L).lang === 'en');
    log('Menu shows the switch hint', /العربية؟ اكتب «عربي»/.test(last(L)));
    await apiAs(pageOwner, 'PUT', '/api/whatsapp/admin/settings', { auto_language:0 });
    await text('966500000018', 'Hi');
    const old = out('966500000018')[0];
    log('auto_language = 0 → old behaviour (bilingual buttons first)',
      old.interactive && old.interactive.action.buttons && JSON.stringify(old.interactive.action.buttons.map(b => b.reply.id)) === '["lang_ar","lang_en"]');
    await apiAs(pageOwner, 'PUT', '/api/whatsapp/admin/settings', { auto_language:1 });

    // ======================================================= open to everyone
    await tap(G, 'menu_info');
    log('Hotel information shows only confirmed topics (breakfast / coffee hours hidden)',
      JSON.stringify(out(G)[0].interactive.action.sections[0].rows.map(r => r.id)) === '["info:info_times","info:info_location","info:info_contact"]');
    await tap(G, 'info:info_times');
    log('Check-in 3:00 PM / check-out 12:00 PM text is exact', last(G) === 'Check-in from 3:00 PM. Check-out until 12:00 PM. For early check-in or late check-out, please message Reception.');
    const tasksBefore = db.prepare('SELECT COUNT(*) n FROM tasks').get().n;
    await tap(G, 'menu_rc'); await text(G, 'Do you have airport transfer?');
    const inMsg = db.prepare(`SELECT * FROM wa_messages WHERE phone=? AND direction='in'`).get(G);
    log('Unverified guest can message Reception: inbox entry, no room, no task',
      /sent to Reception/.test(last(G)) && inMsg && inMsg.room === null && db.prepare('SELECT COUNT(*) n FROM tasks').get().n === tasksBefore);
    const reply = await apiAs(pageSaudi, 'POST', '/api/whatsapp/inbox/reply', { phone:G, text:'Yes, please share your flight time.' });
    log('Reception replies from Hotel Ops → guest receives "Reception: …"', reply.ok && /^Reception: Yes/.test(last(G)));
    await tap(G, 'menu_hist');
    log('Request history is protected for an unverified number', /available after Reception confirms/.test(last(G)));

    // ======================================================= unverified room request → Reception verification
    await tap(G, 'menu_hk'); await tap(G, 'item:hk_towels');
    log('Unverified room request → bot asks for the room number', /room number/.test(last(G)));
    await text(G, '999');
    log('Unknown room is refused', /could not find room/.test(last(G)));
    await text(G, '٣٠٥'); // Arabic digits for 305 — an existing Hotel Ops room
    log('Room 305 → "Reception will confirm your stay" and NO task is created', /Reception will confirm your stay in room 305/.test(last(G)) && waTasks(305, 'Housekeeping').length === 0);
    const saudiNotifs = await apiAs(pageSaudi, 'GET', '/api/notifications');
    log('Reception gets a Hotel Ops notification for the verification', saudiNotifs.ok && saudiNotifs.data.notifications.some(n => n.type === 'whatsapp_verification'));
    await tap(G, 'item:cf_latte'); await tap(G, 'qty:2');
    log('Coffee order shows qty and total before confirming', /2 × Latte = 32 SAR/.test(last(G)));
    await tap(G, 'cf_ok');
    log('Second request while pending is added to the same verification', /still pending/.test(last(G)));
    await tap(G, 'item:cf_tea'); await tap(G, 'qty:1'); await tap(G, 'cf_ok');
    log('Only one paid Coffee Shop order may wait for verification', /One Coffee Shop order is already waiting/.test(last(G)));
    await tap(G, 'item:hk_water');
    await tap(G, 'item:hk_clean');
    log('Max 3 held requests', /already have requests waiting/.test(last(G)));

    // ======================================================= RBAC
    for (const [page, who] of [[pageAbdul, 'Housekeeping'], [pageRahuman, 'Maintenance'], [pageAhmad, 'Accounts']]) {
      const r = await apiAs(page, 'GET', '/api/whatsapp/verifications');
      log(`${who} gets 403 on the verification queue`, !r.ok && r.status === 403, 'got=' + r.status);
    }
    const rcAdmin = await apiAs(pageSaudi, 'GET', '/api/whatsapp/admin/catalog');
    log('Reception gets 403 on WhatsApp admin settings', !rcAdmin.ok && rcAdmin.status === 403);
    const anon = await fetch(BASE_URL + '/api/whatsapp/verifications');
    log('Not logged in → 401', anon.status === 401);

    // ======================================================= Reception approves in the UI
    await pageSaudi.click('[data-tab="ops"]');
    await pageSaudi.waitForTimeout(600);
    const hubText = await pageSaudi.textContent('#mainArea');
    log('Reception\'s Ops hub shows WhatsApp Guest Services', hubText.includes('WhatsApp Guest Services'));
    await pageSaudi.click('.admin-hub-card:has-text("WhatsApp Guest Services")');
    await pageSaudi.waitForTimeout(600);
    await pageSaudi.click('.admin-hub-card:has-text("Guest Verification")');
    await pageSaudi.waitForTimeout(800);
    const verText = await pageSaudi.textContent('#mainArea');
    log('Verification card shows room, phone, profile name and waiting requests',
      verText.includes('Says room 305') && verText.includes('+' + G) && verText.includes('Guest 10') && verText.includes('Extra towels') && verText.includes('Latte ×2') && verText.includes('Drinking water'));
    await pageSaudi.click('button:has-text("Approve & link")');
    await pageSaudi.waitForTimeout(1200);
    const hk305 = waTasks(305, 'Housekeeping');
    log('Approve → 2 Housekeeping tasks created in Hotel Ops for room 305 (NEW, unassigned, normal queue)',
      hk305.length === 2 && hk305.every(t => t.status === 'NEW' && t.assigned_id === null && t.guest_request_category === 'WhatsApp')
      && hk305.map(t => t.type).join(',') === 'Extra Towels,Housekeeping', JSON.stringify(hk305.map(t => [t.type, t.status])));
    log('Paid coffee order is NOT created automatically', waTasks(305, 'Coffee Shop').length === 0);
    const gm = out(G, 4).map(bodyOf);
    log('Guest gets: stay confirmed → request received → coffee re-confirmation',
      /confirmed your stay in room 305/.test(gm[0]) && /Request received \(WA-\d{4}\) for room 305: Extra towels/.test(gm[1]) && /confirm your Coffee Shop order now:\n2 × Latte = 32 SAR/.test(gm[3]));
    await tap(G, 'cf_ok');
    const cf305 = waTasks(305, 'Coffee Shop');
    log('Guest confirms → Coffee Shop task "Room Service Delivery" with total',
      cf305.length === 1 && cf305[0].type === 'Room Service Delivery' && /2 × Latte/.test(cf305[0].description) && /Total 32 SAR/.test(cf305[0].description));
    const audit = await apiAs(pageOwner, 'GET', '/api/audit-log?entityType=whatsapp');
    log('Approval is in the Hotel Ops audit log', audit.ok && audit.data.entries.some(e => e.action === 'whatsapp.verification.approve' && e.actorId === 'saudi'));

    // ======================================================= staff work it in Hotel Ops → guest updates
    const towels = hk305[0];
    const abdulTasks = await apiAs(pageAbdul, 'GET', '/api/tasks');
    log('Housekeeping staff see the WhatsApp task in their normal task list', abdulTasks.ok && abdulTasks.data.tasks.some(t => t.id === towels.id));
    const abdulNotifs = await apiAs(pageAbdul, 'GET', '/api/notifications');
    log('Housekeeping staff get a notification for the new WhatsApp request', abdulNotifs.ok && abdulNotifs.data.notifications.some(n => n.type === 'whatsapp_request'));
    await pageAbdul.reload({ waitUntil:'networkidle' });
    await pageAbdul.waitForTimeout(600);
    await pageAbdul.click('[data-tab="tasks"]').catch(() => {});
    await pageAbdul.waitForTimeout(600);
    log('Task card shows a WHATSAPP badge', (await pageAbdul.textContent('#mainArea')).includes('WHATSAPP'));
    const acc = await apiAs(pageAbdul, 'POST', `/api/tasks/${towels.id}/accept`, {});
    await sleep(150);
    log('Staff accepts → guest: "our team is now working on Extra towels"', acc.ok && /working on Extra towels/.test(last(G)));
    const before = outCount(G);
    await apiAs(pageOwner, 'POST', `/api/tasks/${towels.id}/reset-timer`, {});
    await sleep(150);
    log('No duplicate "working on" message for a second IN_PROGRESS change', outCount(G) === before);
    const done = await apiAs(pageAbdul, 'POST', `/api/tasks/${towels.id}/complete`, { note:'Delivered 2 bath towels.' });
    await sleep(150);
    log('Staff completes (note required) → guest: "Extra towels is completed"; internal note not sent',
      done.ok && /Extra towels is completed/.test(last(G)) && !/Delivered 2 bath towels/.test(last(G)));
    await tap(G, 'menu_hist');
    log('History shows room 305 and statuses', /room 305/.test(last(G)) && /Extra towels: Completed/.test(last(G)) && /Drinking water: Received/.test(last(G)));

    // ======================================================= linked number: straight to tasks
    await tap(G, 'item:hk_toiletries');
    log('Linked number → task created at once, no room question', /Request received \(WA-\d{4}\) for room 305: Toiletries/.test(last(G)));
    await tap(G, 'item:hk_toiletries');
    log('Same open request again is blocked', /already have an open request/.test(last(G)));
    await tap(G, 'item:mt_door');
    await photo(G, 'MEDIA123', 'Card does not open');
    const mt = waTasks(305, 'Maintenance')[0];
    log('Maintenance request with photo → Urgent Maintenance task with the guest note', mt && mt.priority === 'Urgent' && /Card does not open/.test(mt.description) && /photo/.test(mt.description));
    const rahumanTasks = await apiAs(pageRahuman, 'GET', '/api/tasks');
    log('Maintenance staff see it in their queue', rahumanTasks.ok && rahumanTasks.data.tasks.some(t => t.id === mt.id));
    await tap(G, 'menu_rc'); await text(G, 'Late check-out please');
    log('Verified Reception message also becomes a Reception task for the room', waTasks(305, 'Reception').length === 1 && waTasks(305, 'Reception')[0].type === 'Other');

    // ======================================================= reject
    const R = '966500000012';
    await start(R); await tap(R, 'item:mt_ac'); await tap(R, 'skip'); await text(R, '101');
    const rv = db.prepare(`SELECT * FROM wa_verifications WHERE phone=? AND status='pending'`).get(R);
    const rej = await apiAs(pageSaudi, 'POST', `/api/whatsapp/verifications/${rv.id}/reject`, { note:'not in PMS' });
    await tap(R, 'menu_hist');
    log('Reject → no task, guest told, services stay protected',
      rej.ok && waTasks(101, 'Maintenance').length === 0 && out(R, 2).map(bodyOf).some(b => /could not confirm a stay/.test(b)) && /available after Reception confirms/.test(last(R)));

    // ======================================================= Reception chooses a different room / needs a future date
    const W = '966500000013';
    await start(W); await tap(W, 'item:hk_towels'); await text(W, '102');
    const wv = db.prepare(`SELECT * FROM wa_verifications WHERE phone=? AND status='pending'`).get(W);
    const past = await apiAs(pageSaudi, 'POST', `/api/whatsapp/verifications/${wv.id}/approve`, { room:104, checkoutDate:'2020-01-01' });
    log('Check-out date in the past is refused', !past.ok && past.status === 400);
    const tomorrow = new Date(Date.now() + 86400000).toLocaleDateString('en-CA', { timeZone:'Asia/Riyadh' });
    const ok104 = await apiAs(pageSaudi, 'POST', `/api/whatsapp/verifications/${wv.id}/approve`, { room:104, checkoutDate: tomorrow });
    log('Reception can link to the room the guest is really in (104, not 102)', ok104.ok && ok104.data.room === 104 && waTasks(104, 'Housekeeping').length === 1 && waTasks(102, 'Housekeeping').length === 0);

    // ======================================================= pre-link at check-in (UI)
    const P = '966500000014';
    await pageSaudi.click('.admin-back-row:has-text("WhatsApp")'); await pageSaudi.waitForTimeout(600); // back to the WhatsApp hub
    await pageSaudi.click('.admin-hub-card:has-text("Linked WhatsApp Numbers")'); await pageSaudi.waitForTimeout(600);
    await pageSaudi.fill('#waLinkPhone', '+966 50 000 0014');
    await pageSaudi.fill('#waLinkRoom', '203');
    await pageSaudi.click('button:has-text("+ LINK NUMBER")');
    await pageSaudi.waitForTimeout(900);
    log('Reception links a number at check-in from the UI', (await pageSaudi.textContent('#mainArea')).includes('Room 203'));
    await start(P, 'ar'); await tap(P, 'item:hk_water');
    log('Pre-linked guest gets an instant task (Arabic)', /للغرفة 203/.test(last(P)) && waTasks(203, 'Housekeeping').length === 1);

    // ======================================================= revoke + check-out
    const link203 = db.prepare('SELECT * FROM wa_links WHERE phone=? AND revoked_at IS NULL').get(P);
    const rk = await apiAs(pageSaudi, 'POST', `/api/whatsapp/links/${link203.id}/revoke`, {});
    await tap(P, 'item:hk_towels');
    log('Revoke → guest told, room services need verification again', rk.ok && /رقم غرفتك/.test(last(P)));
    const t203 = waTasks(203, 'Housekeeping')[0];
    const beforeP = outCount(P);
    await apiAs(pageAbdul, 'POST', `/api/tasks/${t203.id}/accept`, {});
    await apiAs(pageAbdul, 'POST', `/api/tasks/${t203.id}/complete`, { note:'Done' });
    await sleep(200);
    log('A revoked number never receives task updates', outCount(P) === beforeP);
    const co = await apiAs(pageSaudi, 'POST', '/api/whatsapp/rooms/305/checkout', {});
    await tap(G, 'menu_hist');
    log('Check-out room 305 unlinks the number; history protected again', co.ok && co.data.unlinked === 1 && /available after Reception confirms/.test(last(G)));

    // ======================================================= 24h window + expiry (simulated by moving stored times back)
    const E = '966500000015';
    await start(E); await tap(E, 'item:hk_bedding'); await text(E, '207');
    db.prepare('UPDATE wa_verifications SET created_at=? WHERE phone=?').run(Date.now() - 13 * 3600000, E);
    const vlist = await apiAs(pageSaudi, 'GET', '/api/whatsapp/verifications');
    log('Verification requests expire after 12 hours', vlist.ok && !vlist.data.verifications.some(v => v.phone === E) && db.prepare('SELECT status FROM wa_verifications WHERE phone=?').get(E).status === 'expired');
    const mtask = waTasks(305, 'Maintenance')[0];
    // number 305 was checked out, so link a fresh guest and age their last message
    const Z = '966500000016';
    await apiAs(pageSaudi, 'POST', '/api/whatsapp/links', { phone:Z, room:309, checkoutDate: tomorrow });
    await start(Z); await tap(Z, 'item:hk_towels');
    const zt = waTasks(309, 'Housekeeping')[0];
    db.prepare('UPDATE wa_contacts SET last_inbound_at=? WHERE phone=?').run(Date.now() - 25 * 3600000, Z);
    const beforeZ = outCount(Z);
    await apiAs(pageAbdul, 'POST', `/api/tasks/${zt.id}/accept`, {});
    await sleep(200);
    log('Outside the 24h window no free-text update is sent (template needed)', outCount(Z) === beforeZ
      && db.prepare(`SELECT 1 FROM wa_message_log WHERE error='template_required'`).get());
    log('(Maintenance task still open in Hotel Ops after checkout — staff work is never lost)', mtask && mtask.status === 'NEW');

    // ======================================================= admin + privacy
    const tbc = await apiAs(pageOwner, 'PATCH', '/api/whatsapp/admin/info/info_breakfast', { active:1 });
    log('Breakfast topic cannot be activated while it says [TO BE CONFIRMED]', !tbc.ok && tbc.status === 400);
    const longTitle = await apiAs(pageOwner, 'PATCH', '/api/whatsapp/admin/catalog/hk_towels', { title_en:'x'.repeat(25) });
    log('Menu titles over 24 characters are refused', !longTitle.ok && longTitle.status === 400);
    const badType = await apiAs(pageOwner, 'PATCH', '/api/whatsapp/admin/catalog/hk_towels', { task_type:'No Such Type' });
    log('Menu item must map to an existing Hotel Ops task type', !badType.ok && badType.status === 400);
    const logRes = await apiAs(pageOwner, 'GET', '/api/whatsapp/admin/log');
    log('Message log never contains a full phone number', logRes.ok && logRes.data.entries.length > 0 && !logRes.data.entries.some(e => /9665000000\d\d/.test(JSON.stringify(e))));
    const auditAll = await apiAs(pageOwner, 'GET', '/api/audit-log?entityType=whatsapp');
    log('Audit log never contains a full phone number', auditAll.ok && !auditAll.data.entries.some(e => /9665000000\d\d/.test(JSON.stringify(e))));
    const before2 = outCount('966500000011');
    await text('966500000011', 'menu', 'wamid.RETRY1'); await text('966500000011', 'menu', 'wamid.RETRY1');
    log('The same wamid delivered twice (Meta retry) is processed once', outCount('966500000011') === before2 + 1);
    await apiAs(pageOwner, 'PUT', '/api/whatsapp/admin/settings', { service_enabled:0 });
    await text('966500000011', 'menu');
    log('Service pause → guests get a "contact Reception" reply', /غير متاحة مؤقتاً/.test(last('966500000011')));
    await apiAs(pageOwner, 'PUT', '/api/whatsapp/admin/settings', { service_enabled:1 });

    await apiAs(pageOwner, 'PUT', '/api/whatsapp/admin/settings', { rate_limit_per_min:5 });
    const F = '966500000020';
    for (let i = 0; i < 8; i++) await text(F, 'hi');
    log('Rate limit: a flood from one number is ignored after the limit', outCount(F) === 5, 'got=' + outCount(F));
    await apiAs(pageOwner, 'PUT', '/api/whatsapp/admin/settings', { rate_limit_per_min:120 });

    // ======================================================= simulator screen (mock)
    const sim = await apiAs(pageSaudi, 'POST', '/api/whatsapp/sim/send', { phone:'966500000099', kind:'text', text:'hi' });
    log('Simulator goes through the same signed webhook path', sim.ok && out('966500000099')[0].interactive.type === 'list');

    // ======================================================= conversations (every message in Hotel Ops)
    const signedPost = (field, value) => post({ object:'whatsapp_business_account', entry:[{ id:'WABA', changes:[{ field, value }] }] });
    const echo = (to, body, id) => signedPost('smb_message_echoes', { messaging_product:'whatsapp', metadata:{}, message_echoes:[{ from:'966000000000', to, id: id || `wamid.E${++seq}`, timestamp:String(Math.floor(Date.now() / 1000)), type:'text', text:{ body } }] });
    const chats = await apiAs(pageSaudi, 'GET', '/api/whatsapp/chats');
    const gRow = chats.ok && chats.data.conversations.find(c => c.phone === G);
    log('Conversations list shows the guest with profile name and unread count', !!gRow && gRow.profileName === 'Guest 10' && gRow.unread > 0);
    const gChat = await apiAs(pageSaudi, 'GET', '/api/whatsapp/chats/' + G);
    const gmsg = gChat.ok ? gChat.data.messages : [];
    log('Conversation has the guest messages, bot replies and the Reception reply in order',
      gmsg.length > 5 && gmsg[0].direction === 'in' && gmsg[0].body === 'Hi' && gmsg[1].source === 'bot'
      && gmsg.some(m => m.direction === 'in' && m.body === 'Do you have airport transfer?')
      && gmsg.some(m => m.source === 'staff' && m.staffId === 'saudi' && /^Reception: Yes/.test(m.body))
      && gmsg.some(m => m.direction === 'in' && m.body === '[tapped] menu_hk'));
    const afterOpen = await apiAs(pageSaudi, 'GET', '/api/whatsapp/chats');
    log('Opening a conversation marks it read', afterOpen.data.conversations.find(c => c.phone === G).unread === 0);
    const hkChats = await apiAs(pageAbdul, 'GET', '/api/whatsapp/chats');
    const anonChats = await fetch(BASE_URL + '/api/whatsapp/chats/' + G);
    log('Housekeeping gets 403 on conversations; not logged in → 401', !hkChats.ok && hkChats.status === 403 && anonChats.status === 401);

    // staff reply from the WhatsApp Business phone app (coexistence echo)
    const H = '966500000030';
    await start(H);
    const echoId = 'wamid.ECHO1';
    await echo(H, 'Hello, this is Sara from Reception. How can I help?', echoId);
    await echo(H, 'Hello, this is Sara from Reception. How can I help?', echoId);
    const hChat = (await apiAs(pageSaudi, 'GET', '/api/whatsapp/chats/' + H)).data;
    log('Phone-app reply appears in the conversation once (echo de-duplicated)',
      hChat.messages.filter(m => m.source === 'phone_app').length === 1 && hChat.messages.some(m => m.source === 'phone_app' && /Sara from Reception/.test(m.body)));
    log('Phone-app reply pauses the bot for this guest', !!hChat.staffOnPhoneUntil && hChat.staffOnPhoneUntil > Date.now() + 25 * 60000);
    const hBefore = outCount(H);
    await text(H, 'I need a late check-out please'); await sleep(300);
    const hInbox = db.prepare(`SELECT 1 FROM wa_messages WHERE phone=? AND direction='in' AND body='I need a late check-out please'`).get(H);
    const hThread = (await apiAs(pageSaudi, 'GET', '/api/whatsapp/chats/' + H)).data;
    log('While staff chat from the phone, guest free text gets no bot reply but reaches the Inbox',
      outCount(H) === hBefore && !!hInbox && hThread.messages.some(m => m.direction === 'in' && m.body === 'I need a late check-out please'),
      `out=${outCount(H)}/${hBefore} inbox=${!!hInbox}`);
    await tap(H, 'menu_info');
    log('Button taps still work during the pause', outCount(H) === hBefore + 1);
    const hk403 = await apiAs(pageAbdul, 'POST', `/api/whatsapp/chats/${H}/resume-bot`, {});
    const resumed = await apiAs(pageSaudi, 'POST', `/api/whatsapp/chats/${H}/resume-bot`, {});
    await text(H, 'menu');
    log('Reception can resume the bot (Housekeeping cannot)', !hk403.ok && hk403.status === 403 && resumed.ok && resumed.data.resumed && outCount(H) === hBefore + 2);
    await apiAs(pageOwner, 'PUT', '/api/whatsapp/admin/settings', { phone_reply_pause_min:0 });
    await echo(H, 'Second phone-app reply');
    log('Pause can be switched off (0 minutes) by the Admin', !(await apiAs(pageSaudi, 'GET', '/api/whatsapp/chats/' + H)).data.staffOnPhoneUntil);
    await apiAs(pageOwner, 'PUT', '/api/whatsapp/admin/settings', { phone_reply_pause_min:30 });
    const badPause = await apiAs(pageOwner, 'PUT', '/api/whatsapp/admin/settings', { phone_reply_pause_min:999 });
    log('Pause longer than 240 minutes is refused', !badPause.ok && badPause.status === 400);

    // earlier phone-app chats imported at onboarding + delivery ticks
    const Hist = '966500000031';
    await signedPost('history', { messaging_product:'whatsapp', metadata:{}, history:[{ metadata:{ phase:0, chunk_order:1, progress:100 }, threads:[{ id:Hist, messages:[
      { from:Hist, id:'wamid.H1', timestamp:'1760000000', type:'text', text:{ body:'Is breakfast included?' }, history_context:{ status:'READ' } },
      { from:'966000000000', to:Hist, id:'wamid.H2', timestamp:'1760000100', type:'text', text:{ body:'Yes, for two guests.' }, history_context:{ status:'READ' } },
    ] }] }] });
    const histChat = (await apiAs(pageSaudi, 'GET', '/api/whatsapp/chats/' + Hist)).data;
    log('Earlier phone-app chats are imported into the conversation (no bot reply, no task)',
      histChat && histChat.messages.length === 2 && histChat.messages[0].direction === 'in' && histChat.messages[1].direction === 'out'
      && histChat.messages.every(m => m.source === 'history') && histChat.messages[0].createdAt === 1760000000000 && outCount(Hist) === 0);
    const status = (id, st) => signedPost('messages', { messaging_product:'whatsapp', metadata:{}, statuses:[{ id, status:st, recipient_id:Hist, timestamp:'1' }] });
    await status('wamid.H2', 'read'); await status('wamid.H2', 'delivered');
    log('Delivery ticks: "read" is kept when a late "delivered" arrives', db.prepare(`SELECT status FROM wa_chat WHERE wamid='wamid.H2'`).get().status === 'read');

    // Reception uses the Conversations screen (UI)
    await pageSaudi.reload({ waitUntil:'networkidle' });
    await pageSaudi.click('[data-tab="ops"]'); await pageSaudi.waitForTimeout(600);
    await pageSaudi.click('.admin-hub-card:has-text("WhatsApp Guest Services")'); await pageSaudi.waitForTimeout(600);
    await pageSaudi.click('.admin-hub-card:has-text("Conversations")'); await pageSaudi.waitForTimeout(800);
    log('Conversations screen lists guests', (await pageSaudi.textContent('#mainArea')).includes('Guest 30'));
    await pageSaudi.click('.wa-chat-row[data-waphone="' + H + '"]'); await pageSaudi.waitForTimeout(800);
    const thread = await pageSaudi.textContent('#mainArea');
    log('Thread shows guest, bot and phone-app messages', thread.includes('I need a late check-out please') && thread.includes('📱 Phone app') && thread.includes('🤖 Bot'));
    await pageSaudi.fill('#waChatReply', 'Late check-out until 2 PM is fine.');
    await pageSaudi.click('button:has-text("SEND")'); await pageSaudi.waitForTimeout(800);
    log('Reception replies from the thread → guest receives it and it shows in the thread',
      last(H) === 'Reception: Late check-out until 2 PM is fine.' && (await pageSaudi.textContent('#waChatMsgs')).includes('Late check-out until 2 PM is fine.'));
    db.prepare('UPDATE wa_contacts SET last_inbound_at=? WHERE phone=?').run(Date.now() - 25 * 3600000, H);
    const late = await apiAs(pageSaudi, 'POST', `/api/whatsapp/chats/${H}/reply`, { text:'Hello again' });
    log('Thread reply is refused after 24 hours (template window)', !late.ok && late.status === 409);

    // ======================================================= pilot mode (go-live safety)
    const PR1 = '966511112222'; // a "real-looking" guest number, not a simulator number
    await text(PR1, 'Hi');
    log('Pilot on (default): a non-pilot number gets NO bot reply but is shown in Conversations',
      outCount(PR1) === 0 && db.prepare(`SELECT 1 FROM wa_chat WHERE phone=? AND body='Hi'`).get(PR1)
      && (await apiAs(pageSaudi, 'GET', '/api/whatsapp/chats')).data.conversations.some(c => c.phone === PR1));
    const badPilot = await apiAs(pageOwner, 'PUT', '/api/whatsapp/admin/settings', { pilot_numbers:'12345' });
    log('Pilot numbers must be full numbers with country code', !badPilot.ok && badPilot.status === 400);
    const okPilot = await apiAs(pageOwner, 'PUT', '/api/whatsapp/admin/settings', { pilot_numbers:'+966 51 111 2222, 966500000077' });
    log('Admin adds a pilot number (normalised)', okPilot.ok && okPilot.data.settings.pilot_numbers === '966511112222,966500000077');
    const rcPilot = await apiAs(pageSaudi, 'PUT', '/api/whatsapp/admin/settings', { pilot_numbers:'966599999999' });
    log('Reception cannot change pilot numbers', !rcPilot.ok && rcPilot.status === 403);
    await text(PR1, 'Hi');
    log('Pilot number gets the bot welcome', outCount(PR1) === 1 && out(PR1)[0].interactive.type === 'list');
    await apiAs(pageOwner, 'PUT', '/api/whatsapp/admin/settings', { pilot_numbers:'', pilot_mode:0 });
    await text('966522223333', 'Hi');
    log('Pilot off: every number gets the bot', outCount('966522223333') === 1);
    await apiAs(pageOwner, 'PUT', '/api/whatsapp/admin/settings', { pilot_mode:1 });

    // reactions / edits / deletions are recorded silently (no "unsupported" reply)
    const beforeSilent = outCount(G);
    await post(payloadFor({ from:G, id:`wamid.PR1${++seq}`, timestamp:'1', type:'reaction', reaction:{ message_id:'wamid.X', emoji:'👍' } }));
    await post(payloadFor({ from:G, id:`wamid.PR1${++seq}`, timestamp:'1', type:'edit', edit:{ original_message_id:'wamid.X', message:{ type:'text', text:{ body:'fixed typo' } } } }));
    await post(payloadFor({ from:G, id:`wamid.PR1${++seq}`, timestamp:'1', type:'revoke', revoke:{ original_message_id:'wamid.X' } }));
    log('Reaction, edit and delete are shown in the thread but never answered',
      outCount(G) === beforeSilent && ['Reacted 👍', '✏️ Edited: fixed typo', '🗑 Message deleted by the sender'].every(b => db.prepare('SELECT 1 FROM wa_chat WHERE phone=? AND body=?').get(G, b)));

    // the hotel number disconnects from the API (e.g. phone not opened for 14 days)
    await signedPost('account_update', { phone_number:'966000000000', event:'PARTNER_REMOVED', disconnection_info:{ reason:'PRIMARY_INACTIVITY', initiated_by:'SYSTEM' } });
    const ownerNotifs = await apiAs(pageOwner, 'GET', '/api/notifications');
    log('Disconnection of the hotel number alerts the Owner/Admin', ownerNotifs.ok && ownerNotifs.data.notifications.some(n => n.type === 'whatsapp_account' && /PRIMARY_INACTIVITY/.test(n.message || n.body || JSON.stringify(n))));
    await signedPost('history', { messaging_product:'whatsapp', metadata:{}, history:[{ errors:[{ code:2593109, title:'History sync is turned off by the business' }] }] });
    log('History sharing declined is logged, nothing crashes', !!db.prepare(`SELECT 1 FROM wa_message_log WHERE kind='history' AND ok=0`).get());

    // ======================================================= retention (privacy policy: 12 months)
    const oldTs = Date.now() - 400 * 86400000;
    db.prepare(`INSERT INTO wa_chat (phone,direction,source,kind,body,created_at) VALUES ('966500000040','in','guest','text','very old message',?)`).run(oldTs);
    db.prepare(`INSERT INTO wa_chat (phone,direction,source,kind,body,created_at) VALUES ('966500000040','in','guest','text','recent message',?)`).run(Date.now() - 10 * 86400000);
    const tasksBeforePurge = db.prepare('SELECT COUNT(*) n FROM tasks').get().n;
    const reqBeforePurge = db.prepare('SELECT COUNT(*) n FROM wa_requests').get().n;
    const ret = await apiAs(pageOwner, 'PUT', '/api/whatsapp/admin/settings', { chat_retention_days:365 });
    log('Retention: messages older than 365 days are deleted, newer kept; tasks and requests untouched',
      ret.ok && ret.data.settings.chat_retention_days === '365'
      && !db.prepare(`SELECT 1 FROM wa_chat WHERE body='very old message'`).get() && !!db.prepare(`SELECT 1 FROM wa_chat WHERE body='recent message'`).get()
      && db.prepare('SELECT COUNT(*) n FROM tasks').get().n === tasksBeforePurge && db.prepare('SELECT COUNT(*) n FROM wa_requests').get().n === reqBeforePurge);
    const badRet = await apiAs(pageOwner, 'PUT', '/api/whatsapp/admin/settings', { chat_retention_days:7 });
    log('Retention shorter than 30 days is refused', !badRet.ok && badRet.status === 400);
    const priv = await fetch(BASE_URL + '/privacy');
    const privText = await priv.text();
    log('Public privacy policy page is served without login (EN + AR)', priv.status === 200 && privText.includes('Privacy Policy') && privText.includes('حقوقك') && privText.includes('info@hotelnas.com.sa'));

    // ======================================================= no regressions on normal tasks
    const normal = await apiAs(pageSaudi, 'POST', '/api/tasks', { room:110, type:'Extra Towels', priority:'Normal', description:'Front desk request' });
    log('Ordinary Reception-created tasks still work exactly as before', normal.ok && normal.data.task.createdBy === 'saudi' && normal.data.task.status === 'NEW');
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    await browser.close();
    db.close();
    process.exit(summarize() ? 1 : 0);
  }
})();
