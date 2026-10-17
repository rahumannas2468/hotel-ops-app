'use strict';
// WhatsApp Guest Services (2026-10) — the guest-facing side of NAS Hotel Ops.
//
// Guests message the hotel's official WhatsApp number (Meta WhatsApp Cloud
// API). Verified requests become ordinary Hotel Ops tasks in the right
// department (Housekeeping / Maintenance / Coffee Shop / Reception), staff
// work them in the existing Tasks screens exactly like any other task, and
// the guest gets a WhatsApp update when the task starts and when it is
// completed.
//
// Trust model — no QR code, no stay code, no OTP:
//  - Anyone may: choose a language, read hotel information, message
//    Reception, browse the service menus.
//  - Room-specific services (Housekeeping, Maintenance, Coffee Shop) and the
//    request history need a WhatsApp number that RECEPTION has linked to a
//    room until a check-out time (wa_links). A room number typed by the
//    guest is never trusted on its own.
//  - Not linked yet → the guest gives a room number → the request is held
//    and a verification request appears for Reception (+ notification).
//    Reception approves (links number ↔ room) → held requests become tasks.
//    Paid Coffee Shop orders are never auto-created: the guest must confirm
//    the order again after approval.
//  - Check-out / Revoke, or the check-out time passing, unlinks the number.
//
// Additive only, like every other module: brand-new wa_* tables, no ALTER on
// any existing table. Tasks are inserted into the existing `tasks` table the
// same way recurring-tasks.js already does (created_by = 'whatsapp').
const crypto = require('crypto');
const { db } = require('./db');
const CONFIG = require('./config');
const NOTIFY = require('./notify');
const AUDIT = require('./audit');
const WA = require('./whatsapp-sender');
const { T, t, WELCOME, LANG_BUTTONS, MENU_WORDS, detectLang, langWord } = require('./whatsapp-i18n');

const SYSTEM_ACTOR = 'whatsapp';
const WINDOW_MS = 24 * 3600 * 1000;      // Meta customer-service window
const ROOM_SERVICES = ['Housekeeping', 'Maintenance', 'Coffee Shop'];
const TBC = '[TO BE CONFIRMED]';
const RIYADH_OFFSET = '+03:00';

// ---------------------------------------------------------------- schema
db.exec(`
CREATE TABLE IF NOT EXISTS wa_contacts (
  phone TEXT PRIMARY KEY,
  user_id TEXT,
  profile_name TEXT,
  lang TEXT,
  state TEXT NOT NULL DEFAULT 'new',
  state_data TEXT NOT NULL DEFAULT '{}',
  last_inbound_at INTEGER,
  created_at INTEGER NOT NULL
);
-- Reception's link between a WhatsApp number and a room, valid until checkout_at.
CREATE TABLE IF NOT EXISTS wa_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  room INTEGER NOT NULL,
  guest_name TEXT,
  checkout_at INTEGER NOT NULL,
  linked_by TEXT NOT NULL,
  linked_at INTEGER NOT NULL,
  verification_id INTEGER,
  revoked_at INTEGER,
  revoked_by TEXT,
  revoke_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_wa_links_phone ON wa_links(phone, revoked_at);
CREATE INDEX IF NOT EXISTS idx_wa_links_room ON wa_links(room, revoked_at);
CREATE TABLE IF NOT EXISTS wa_verifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  profile_name TEXT,
  lang TEXT NOT NULL,
  claimed_room INTEGER NOT NULL,
  held_requests TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  link_id INTEGER,
  decided_by TEXT,
  decision_note TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_wa_verifications_status ON wa_verifications(status, created_at);
CREATE TABLE IF NOT EXISTS wa_processed (
  wamid TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wa_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL,
  link_id INTEGER NOT NULL,
  room INTEGER NOT NULL,
  dept TEXT NOT NULL,
  item_key TEXT NOT NULL,
  details TEXT,
  media_id TEXT,
  quantity INTEGER,
  amount REAL,
  task_id INTEGER,
  verification_id INTEGER,
  last_notified_status TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wa_requests_task ON wa_requests(task_id);
CREATE INDEX IF NOT EXISTS idx_wa_requests_phone ON wa_requests(phone, created_at);
CREATE TABLE IF NOT EXISTS wa_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  room INTEGER,
  link_id INTEGER,
  direction TEXT NOT NULL,
  body TEXT NOT NULL,
  staff_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wa_messages_created ON wa_messages(created_at);
CREATE TABLE IF NOT EXISTS wa_catalog (
  key TEXT PRIMARY KEY,
  dept TEXT NOT NULL,
  title_en TEXT NOT NULL,
  title_ar TEXT NOT NULL,
  desc_en TEXT NOT NULL DEFAULT '',
  desc_ar TEXT NOT NULL DEFAULT '',
  task_type TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'Normal',
  price REAL,
  needs_note INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS wa_hotel_info (
  key TEXT PRIMARY KEY,
  title_en TEXT NOT NULL,
  title_ar TEXT NOT NULL,
  body_en TEXT NOT NULL,
  body_ar TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS wa_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- Conversations (2026-10). wa_chat itself lives in whatsapp-sender.js.
-- wa_handoff: a member of staff replied from the WhatsApp Business phone app,
-- so the bot stays quiet for free text until \`until\` (button taps still work).
CREATE TABLE IF NOT EXISTS wa_handoff (
  phone TEXT PRIMARY KEY,
  until INTEGER NOT NULL,
  source TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
-- wa_chat_seen: last conversation message opened by staff (unread counts).
CREATE TABLE IF NOT EXISTS wa_chat_seen (
  phone TEXT PRIMARY KEY,
  last_seen_id INTEGER NOT NULL,
  seen_by TEXT,
  seen_at INTEGER NOT NULL
);
`);

// Each item maps to an EXISTING Hotel Ops task type (config.js task_types), so
// the task lands in that department's normal queue with its normal SLA timer.
// Coffee Shop items/prices are MOCK values — confirm the real menu before go-live.
const CATALOG_SEED = [
  // key, dept, en, ar, desc_en, desc_ar, task_type, priority, price, needs_note
  ['hk_towels', 'Housekeeping', 'Extra towels', 'مناشف إضافية', 'Bath and hand towels', 'مناشف حمام ويد', 'Extra Towels', 'Normal', null, 0],
  ['hk_clean', 'Housekeeping', 'Room cleaning', 'تنظيف الغرفة', 'Full room service now', 'تنظيف كامل للغرفة الآن', 'Room Cleaning', 'Normal', null, 0],
  ['hk_water', 'Housekeeping', 'Drinking water', 'مياه شرب', 'Bottled water', 'مياه معبأة', 'Housekeeping', 'Normal', null, 0],
  ['hk_toiletries', 'Housekeeping', 'Toiletries', 'مستلزمات الحمام', 'Soap, shampoo, dental kit', 'صابون، شامبو، أدوات أسنان', 'Housekeeping', 'Normal', null, 0],
  ['hk_bedding', 'Housekeeping', 'Pillow / blanket', 'وسادة / بطانية', 'Extra pillow or blanket', 'وسادة أو بطانية إضافية', 'Extra Pillow', 'Normal', null, 0],
  ['hk_linen', 'Housekeeping', 'Extra linen', 'بياضات إضافية', 'Bed sheets', 'شراشف السرير', 'Extra Linen', 'Normal', null, 0],
  ['hk_laundry', 'Housekeeping', 'Laundry pickup', 'استلام الغسيل', 'We collect from your room', 'نستلم الملابس من غرفتك', 'Housekeeping', 'Normal', null, 0],
  ['hk_other', 'Housekeeping', 'Other request', 'طلب آخر', 'Describe what you need', 'اكتب ما تحتاجه', 'Housekeeping', 'Normal', null, 1],
  ['mt_ac', 'Maintenance', 'AC not cooling', 'المكيف لا يبرد', 'Air conditioning problem', 'مشكلة في التكييف', 'AC Problem', 'Urgent', null, 0],
  ['mt_power', 'Maintenance', 'Lights / power', 'الإنارة / الكهرباء', 'Lights or sockets not working', 'الإنارة أو المقابس لا تعمل', 'Electrical Problem', 'Urgent', null, 0],
  ['mt_water', 'Maintenance', 'Plumbing / water', 'السباكة / المياه', 'Leak, drain, hot water', 'تسريب، تصريف، ماء ساخن', 'Plumbing Problem', 'Normal', null, 0],
  ['mt_tv', 'Maintenance', 'TV problem', 'مشكلة التلفاز', 'No signal or remote issue', 'لا توجد إشارة أو مشكلة في الريموت', 'TV Problem', 'Normal', null, 0],
  ['mt_wifi', 'Maintenance', 'Wi-Fi problem', 'مشكلة الواي فاي', 'Cannot connect to the internet', 'لا يمكن الاتصال بالإنترنت', 'Internet / Wi-Fi Problem', 'Normal', null, 0],
  ['mt_door', 'Maintenance', 'Door / lock', 'الباب / القفل', 'Door or key card problem', 'مشكلة في الباب أو البطاقة', 'Maintenance', 'Urgent', null, 0],
  ['mt_other', 'Maintenance', 'Other issue', 'مشكلة أخرى', 'Describe the problem', 'اكتب المشكلة', 'Maintenance', 'Normal', null, 1],
  ['cf_espresso', 'Coffee Shop', 'Espresso', 'إسبريسو', '', '', 'Room Service Delivery', 'Normal', 10, 0],
  ['cf_latte', 'Coffee Shop', 'Latte', 'لاتيه', '', '', 'Room Service Delivery', 'Normal', 16, 0],
  ['cf_cappuccino', 'Coffee Shop', 'Cappuccino', 'كابتشينو', '', '', 'Room Service Delivery', 'Normal', 16, 0],
  ['cf_arabic', 'Coffee Shop', 'Arabic coffee', 'قهوة عربية', 'With dates', 'مع التمر', 'Room Service Delivery', 'Normal', 12, 0],
  ['cf_tea', 'Coffee Shop', 'Tea', 'شاي', '', '', 'Room Service Delivery', 'Normal', 8, 0],
  ['cf_juice', 'Coffee Shop', 'Fresh orange juice', 'عصير برتقال طازج', '', '', 'Room Service Delivery', 'Normal', 15, 0],
  ['cf_croissant', 'Coffee Shop', 'Croissant', 'كرواسون', '', '', 'Room Service Delivery', 'Normal', 9, 0],
  ['cf_sandwich', 'Coffee Shop', 'Club sandwich', 'كلوب ساندويتش', '', '', 'Room Service Delivery', 'Normal', 24, 0],
];
// Fallback task type per department if an item's mapped type is disabled.
const DEPT_FALLBACK_TYPE = { Housekeeping:'Housekeeping', Maintenance:'Maintenance', 'Coffee Shop':'Room Service Delivery', Reception:'Other' };

const INFO_SEED = [
  // CONFIRMED by management (Oct 2026): check-in 3:00 PM, check-out 12:00 PM
  ['info_times', 'Check-in & check-out', 'الدخول والمغادرة',
    'Check-in from 3:00 PM. Check-out until 12:00 PM. For early check-in or late check-out, please message Reception.',
    'تسجيل الدخول من الساعة 3:00 مساءً. تسجيل المغادرة حتى الساعة 12:00 ظهراً. للدخول المبكر أو المغادرة المتأخرة يرجى مراسلة الاستقبال.', 1],
  // NOT CONFIRMED: hidden until Reception/management enters the real hours and activates them
  ['info_breakfast', 'Breakfast', 'الإفطار', `Breakfast hours ${TBC}`, `مواعيد الإفطار ${TBC}`, 0],
  ['info_coffee', 'Coffee Shop hours', 'ساعات المقهى', `Coffee Shop hours ${TBC}`, `ساعات عمل المقهى ${TBC}`, 0],
  ['info_location', 'Location', 'الموقع',
    'NAS Hotel, Al Khobar, Saudi Arabia. Reception can share a map location on request.',
    'فندق ناس، الخبر، المملكة العربية السعودية. يمكن للاستقبال إرسال موقع الخريطة عند الطلب.', 1],
  ['info_contact', 'Contact Reception', 'التواصل مع الاستقبال',
    'To contact Reception, choose "Reception" in this menu or visit the front desk.',
    'للتواصل مع الاستقبال، اختر "الاستقبال" من هذه القائمة أو تفضل بزيارة مكتب الاستقبال.', 1],
];
const SETTINGS_DEFAULTS = {
  service_enabled: '1', duplicate_window_min: '10', verification_expiry_hours: '12', max_held_requests: '3',
  max_room_attempts: '3', rate_limit_per_min: '20', checkout_time: '12:00',
  phone_reply_pause_min: '30', chat_retention_days: '365',
  // Pilot (go-live safety): while pilot_mode=1 the bot only answers the numbers
  // in pilot_numbers (plus the fake simulator numbers in mock mode). Every other
  // guest keeps talking to staff in the WhatsApp Business phone app as before;
  // their messages are still shown in Conversations.
  pilot_mode: '1', pilot_numbers: '',
  // Auto language (2026-10): 1 = reply in the language the guest writes in (Arabic / English),
  // asking only when it cannot be told; 0 = always ask with the two language buttons first.
  auto_language: '1',
};
const SETTINGS_LIMITS = { service_enabled:[0,1], duplicate_window_min:[1,120], verification_expiry_hours:[1,72], max_held_requests:[1,5], max_room_attempts:[1,10], rate_limit_per_min:[5,120], phone_reply_pause_min:[0,240], chat_retention_days:[30,1095], pilot_mode:[0,1], auto_language:[0,1] };

(function seed(){
  if(!db.prepare('SELECT COUNT(*) n FROM wa_catalog').get().n){
    const ins = db.prepare(`INSERT INTO wa_catalog (key,dept,title_en,title_ar,desc_en,desc_ar,task_type,priority,price,needs_note,sort_order) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    CATALOG_SEED.forEach((c, i) => ins.run(...c, i));
  }
  if(!db.prepare('SELECT COUNT(*) n FROM wa_hotel_info').get().n){
    const ins = db.prepare('INSERT INTO wa_hotel_info (key,title_en,title_ar,body_en,body_ar,active,sort_order) VALUES (?,?,?,?,?,?,?)');
    INFO_SEED.forEach((h, i) => ins.run(...h, i));
  }
  const ins = db.prepare('INSERT OR IGNORE INTO wa_settings (key,value) VALUES (?,?)');
  for(const [k, v] of Object.entries(SETTINGS_DEFAULTS)) ins.run(k, v);
})();

// Test clock (tests move time forward); production always uses Date.now().
const clock = { offsetMs: 0, now(){ return Date.now() + this.offsetMs; } };

function setting(key){ const r = db.prepare('SELECT value FROM wa_settings WHERE key=?').get(key); return r ? r.value : SETTINGS_DEFAULTS[key]; }
function isEnabled(){ return process.env.WHATSAPP_ENABLED === '1'; }
const normDigits = (s) => s.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x6f0));
const normPhone = (p) => String(p || '').replace(/\D/g, '');
const httpErr = (code, error) => ({ error, code });

// ---------------------------------------------------------------- queries
const q = {
  dedupe: db.prepare('INSERT OR IGNORE INTO wa_processed (wamid, received_at) VALUES (?, ?)'),
  contact: db.prepare('SELECT * FROM wa_contacts WHERE phone=?'),
  newContact: db.prepare('INSERT OR IGNORE INTO wa_contacts (phone, created_at) VALUES (?, ?)'),
  item: db.prepare('SELECT * FROM wa_catalog WHERE key=? AND active=1'),
  items: db.prepare('SELECT * FROM wa_catalog WHERE dept=? AND active=1 ORDER BY sort_order LIMIT 10'),
  info: db.prepare('SELECT * FROM wa_hotel_info WHERE key=? AND active=1'),
  infos: db.prepare('SELECT * FROM wa_hotel_info WHERE active=1 ORDER BY sort_order LIMIT 10'),
  link: db.prepare('SELECT * FROM wa_links WHERE id=?'),
  openLinkForPhone: db.prepare('SELECT * FROM wa_links WHERE phone=? AND revoked_at IS NULL ORDER BY id DESC LIMIT 1'),
  pending: db.prepare(`SELECT * FROM wa_verifications WHERE phone=? AND status='pending' ORDER BY id DESC LIMIT 1`),
  verif: db.prepare('SELECT * FROM wa_verifications WHERE id=?'),
  task: db.prepare('SELECT * FROM tasks WHERE id=?'),
  reqByTask: db.prepare('SELECT * FROM wa_requests WHERE task_id=?'),
  history: db.prepare('SELECT r.*, t.status AS task_status FROM wa_requests r LEFT JOIN tasks t ON t.id=r.task_id WHERE r.phone=? AND r.link_id=? ORDER BY r.id DESC LIMIT 5'),
  insMsg: db.prepare('INSERT INTO wa_messages (phone,room,link_id,direction,body,staff_id,created_at) VALUES (?,?,?,?,?,?,?)'),
};
function update(phone, fields){
  const keys = Object.keys(fields);
  db.prepare(`UPDATE wa_contacts SET ${keys.map(k => `${k}=?`).join(', ')} WHERE phone=?`).run(...keys.map(k => fields[k]), phone);
}
const L = (c) => (c && c.lang) || 'en';
const itemTitle = (item, lang) => (lang === 'ar' ? item.title_ar : item.title_en);
const itemDesc = (item, lang) => {
  const d = lang === 'ar' ? item.desc_ar : item.desc_en;
  return item.price != null ? `${item.price} SAR${d ? ' · ' + d : ''}` : d;
};
const inWindow = (c) => !!(c && c.last_inbound_at && clock.now() - c.last_inbound_at < WINDOW_MS);
function audit(actor, action, id, detail){ try{ AUDIT.logAudit(actor || SYSTEM_ACTOR, 'whatsapp.' + action, 'whatsapp', id, detail); }catch(e){ /* never block guest flow */ } }

// Active link = not revoked and check-out time still in the future. A link whose
// check-out time has passed is closed here (lazily) so it can never be used again.
async function activeLink(phone, { notify = true } = {}){
  const l = q.openLinkForPhone.get(phone);
  if(!l) return null;
  if(l.checkout_at > clock.now()) return l;
  db.prepare(`UPDATE wa_links SET revoked_at=?, revoked_by=?, revoke_reason='checkout_time_passed' WHERE id=?`).run(clock.now(), SYSTEM_ACTOR, l.id);
  audit(SYSTEM_ACTOR, 'link.expired', l.id, `room ${l.room}`);
  const c = q.contact.get(phone);
  if(notify && inWindow(c)) await WA.text(phone, t(L(c), 'unlinked'));
  return null;
}

// Riyadh-local "YYYY-MM-DD" + checkout_time → epoch ms.
function checkoutAtFromDate(dateStr){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return null;
  const time = /^\d{2}:\d{2}$/.test(setting('checkout_time')) ? setting('checkout_time') : '12:00';
  const ms = Date.parse(`${dateStr}T${time}:00${RIYADH_OFFSET}`);
  return Number.isFinite(ms) ? ms : null;
}

// ---------------------------------------------------------------- outbound helpers
function sendMenu(c, opts = {}){
  const lang = L(c);
  const row = (id, k) => ({ id, title: t(lang, k), description: t(lang, k + '_d') });
  // Auto language: greet on first contact, and always say how to switch language.
  const body = (opts.welcome ? t(lang, 'welcome_short') + '\n' : '') + t(lang, 'menu_body')
    + (setting('auto_language') === '1' ? '\n\n' + t(lang, 'lang_hint') : '');
  return WA.list(c.phone, body, t(lang, 'menu_button'), [{
    title: t(lang, 'menu_section'),
    rows: [row('menu_hk', 'm_hk'), row('menu_mt', 'm_mt'), row('menu_cf', 'm_cf'), row('menu_rc', 'm_rc'),
      row('menu_hist', 'm_hist'), row('menu_info', 'm_info'), row('menu_lang', 'm_lang')],
  }]);
}
function sendDept(c, dept){
  const lang = L(c);
  const rows = q.items.all(dept).map(i => ({ id: 'item:' + i.key, title: itemTitle(i, lang), description: itemDesc(i, lang) || undefined }));
  if(!rows.length) return sendMenu(c);
  const body = t(lang, { Housekeeping:'hk_body', Maintenance:'mt_body', 'Coffee Shop':'cf_body' }[dept]);
  return WA.list(c.phone, body, t(lang, 'choose'), [{ title: t(lang, 'dept_' + dept).slice(0, 24), rows }]);
}
function sendInfoMenu(c){
  const lang = L(c);
  const infos = q.infos.all();
  if(!infos.length) return WA.text(c.phone, t(lang, 'rc_ask'));
  const rows = infos.map(i => ({ id: 'info:' + i.key, title: lang === 'ar' ? i.title_ar : i.title_en }));
  return WA.list(c.phone, t(lang, 'info_body'), t(lang, 'info_button'), [{ title: t(lang, 'info_section'), rows }]);
}
const sendWelcome = (c) => WA.buttons(c.phone, WELCOME, LANG_BUTTONS);

// ---------------------------------------------------------------- task bridge
// Creates the Hotel Ops task (existing `tasks` table, NEW + unassigned, so it
// appears in that department's normal queue) and the guest request record.
function createRequest(c, link, item, extra = {}){
  const lang = L(c);
  const now = clock.now();
  if(item.dept === 'Housekeeping' || item.dept === 'Maintenance'){
    const win = Number(setting('duplicate_window_min')) * 60000;
    const d = db.prepare(`SELECT r.* FROM wa_requests r JOIN tasks t ON t.id=r.task_id WHERE r.phone=? AND r.item_key=? AND t.status<>'COMPLETED' AND r.created_at>? ORDER BY r.id DESC LIMIT 1`)
      .get(c.phone, item.key, now - win);
    if(d){ WA.text(c.phone, t(lang, 'dup', { item: itemTitle(item, lang), ref: d.ref })); return { duplicate: d }; }
  }
  const typeRow = CONFIG.findEnabledTaskType(item.task_type) || CONFIG.findEnabledTaskType(DEPT_FALLBACK_TYPE[item.dept]);
  if(!typeRow){
    q.insMsg.run(c.phone, link.room, link.id, 'system', `Could not create a task for "${item.title_en}" (room ${link.room}): task type "${item.task_type}" is disabled. Please handle manually.`, null, now);
    NOTIFY.notifyRole('Reception', 'whatsapp_error', `WhatsApp request for room ${link.room} could not become a task (task type disabled).`, { severity:'high' });
    WA.text(c.phone, t(lang, 'rc_sent'));
    return { error: 'task type disabled' };
  }
  let reqId, taskId, ref;
  db.exec('BEGIN');
  try{
    reqId = Number(db.prepare(`INSERT INTO wa_requests (ref,phone,link_id,room,dept,item_key,details,media_id,quantity,amount,verification_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('tmp-' + crypto.randomBytes(8).toString('hex'), c.phone, link.id, link.room, typeRow.category, item.key,
      extra.details || null, extra.mediaId || null, extra.qty || null, extra.amount ?? null, extra.verificationId || null, now, now).lastInsertRowid);
    ref = 'WA-' + String(reqId).padStart(4, '0');
    const description = [
      `[WhatsApp ${ref}] ${extra.qty ? extra.qty + ' × ' : ''}${item.title_en}${link.guest_name ? ' · Guest: ' + link.guest_name : ''}`,
      extra.qty ? `Total ${extra.amount} SAR · charge to room (POS posting pending)` : '',
      extra.details ? `Guest note: ${extra.details}` : '',
      extra.mediaId ? 'Guest sent a photo on WhatsApp' : '',
      extra.verificationId ? 'Number verified by Reception' : '',
    ].filter(Boolean).join('\n').slice(0, 2000);
    taskId = Number(db.prepare(`INSERT INTO tasks (room,type,dept,priority,description,status,created_by,created_at,guest_request_category)
      VALUES (?,?,?,?,?,'NEW',?,?,?)`).run(link.room, typeRow.name, typeRow.category, item.priority === 'Urgent' ? 'Urgent' : 'Normal', description, SYSTEM_ACTOR, now, 'WhatsApp').lastInsertRowid);
    db.prepare('UPDATE wa_requests SET ref=?, task_id=?, last_notified_status=? WHERE id=?').run(ref, taskId, 'NEW', reqId);
    db.exec('COMMIT');
  }catch(e){ db.exec('ROLLBACK'); throw e; }
  // Same in-app notification primitive Phase 2 features use (role == department name).
  NOTIFY.notifyRole(typeRow.category, 'whatsapp_request', `WhatsApp request ${ref}: ${item.title_en} · Room ${link.room}`, { refType:'task', refId:taskId, severity: item.priority === 'Urgent' ? 'high' : 'normal' });
  if(extra.silent !== true) WA.text(c.phone, t(lang, 'created', { ref, room: link.room, item: itemTitle(item, lang), dept: t(lang, 'dept_' + typeRow.category) }));
  return { ref, reqId, taskId };
}

async function submit(c, link, item, extra = {}){
  const lang = L(c);
  update(c.phone, { state:'idle', state_data:'{}' });
  if(!item){ await sendMenu(c); return 'menu'; }
  if(link){ const r = createRequest(c, link, item, extra); return r.duplicate ? 'duplicate_request' : r.error ? 'error' : 'created'; }
  const held = { item: item.key, details: extra.details || null, mediaId: extra.mediaId || null, qty: extra.qty || null, amount: extra.amount ?? null };
  const p = q.pending.get(c.phone);
  if(p){
    const list = JSON.parse(p.held_requests);
    if(list.length >= Number(setting('max_held_requests'))){ await WA.text(c.phone, t(lang, 'verify_full')); return 'held_full'; }
    const isCoffee = (k) => { const i = q.item.get(k); return i && i.dept === 'Coffee Shop'; };
    if(item.dept === 'Coffee Shop' && list.some(h => isCoffee(h.item))){ await WA.text(c.phone, t(lang, 'cf_one_held')); return 'coffee_already_held'; }
    list.push(held);
    db.prepare('UPDATE wa_verifications SET held_requests=? WHERE id=?').run(JSON.stringify(list), p.id);
    await WA.text(c.phone, t(lang, 'verify_added', { item: itemTitle(item, lang) }));
    return 'held_added';
  }
  update(c.phone, { state:'await_room', state_data: JSON.stringify({ held, tries:0 }) });
  await WA.text(c.phone, t(lang, 'ask_room'));
  return 'ask_room';
}

async function receiveRoom(c, data, text){
  const lang = L(c);
  const m = text.match(/\d{3,4}/);
  const room = m ? Number(m[0]) : null;
  if(!room || !CONFIG.isValidRoom(room)){
    const tries = (data.tries || 0) + 1;
    if(tries >= Number(setting('max_room_attempts'))){
      update(c.phone, { state:'idle', state_data:'{}' });
      await WA.text(c.phone, t(lang, 'room_give_up')); return 'room_give_up';
    }
    update(c.phone, { state_data: JSON.stringify({ ...data, tries }) });
    await WA.text(c.phone, t(lang, 'room_not_found', { room: (m ? m[0] : text).slice(0, 12) })); return 'room_not_found';
  }
  // A room number alone is NEVER trusted — Reception must confirm the guest.
  const vid = Number(db.prepare('INSERT INTO wa_verifications (phone,profile_name,lang,claimed_room,held_requests,created_at) VALUES (?,?,?,?,?,?)')
    .run(c.phone, c.profile_name || null, lang, room, JSON.stringify([data.held]), clock.now()).lastInsertRowid);
  const item = q.item.get(data.held.item);
  const msg = `WhatsApp guest${c.profile_name ? ' "' + c.profile_name + '"' : ''} says room ${room} — please verify (waiting: ${item ? item.title_en : data.held.item}).`;
  q.insMsg.run(c.phone, room, null, 'system', msg, null, clock.now());
  NOTIFY.notifyRole('Reception', 'whatsapp_verification', msg, { refType:'whatsapp_verification', refId:vid, severity:'high' });
  NOTIFY.notifyRole('Owner / Admin', 'whatsapp_verification', msg, { refType:'whatsapp_verification', refId:vid });
  update(c.phone, { state:'idle', state_data:'{}' });
  await WA.text(c.phone, t(lang, 'verify_sent', { room, item: item ? itemTitle(item, lang) : '' }));
  return 'verification_requested';
}

// ---------------------------------------------------------------- inbound
const rate = new Map();
function rateLimited(phone){
  const now = clock.now();
  const arr = (rate.get(phone) || []).filter(x => now - x < 60000);
  arr.push(now); rate.set(phone, arr);
  return arr.length > Number(setting('rate_limit_per_min'));
}
function inputOf(m){
  if(m.type === 'text') return { kind:'text', text: normDigits(String(m.text && m.text.body || '').trim()) };
  if(m.type === 'interactive'){
    const r = m.interactive && (m.interactive.button_reply || m.interactive.list_reply);
    return r ? { kind:'reply', id:String(r.id), title:String(r.title || r.id) } : { kind:'other' };
  }
  if(m.type === 'button') return { kind:'text', text: String(m.button && m.button.text || '').trim() };
  if(m.type === 'image') return { kind:'image', mediaId: m.image && m.image.id, caption: String(m.image && m.image.caption || '').trim() };
  return { kind:'other' };
}
// What staff see in the conversation view for any incoming / echoed message.
function chatBodyOf(m){
  const cap = (o) => (o && o.caption ? ': ' + String(o.caption).trim() : '');
  switch(m.type){
    case 'text': return String(m.text && m.text.body || '');
    case 'interactive': { const r = m.interactive && (m.interactive.button_reply || m.interactive.list_reply); return r ? '[tapped] ' + (r.title || r.id) : '[interactive]'; }
    case 'button': return '[tapped] ' + String(m.button && m.button.text || '');
    case 'image': return '📷 Photo' + cap(m.image);
    case 'video': return '🎬 Video' + cap(m.video);
    case 'document': return '📄 Document' + (m.document && m.document.filename ? ': ' + m.document.filename : '') + cap(m.document);
    case 'audio': return m.audio && m.audio.voice ? '🎤 Voice message' : '🎵 Audio';
    case 'sticker': return '[sticker]';
    case 'location': { const l = m.location || {}; return '📍 Location' + (l.name ? ': ' + l.name : '') + (l.latitude != null ? ` (${l.latitude}, ${l.longitude})` : ''); }
    case 'contacts': return '👤 Contact card';
    case 'reaction': return 'Reacted ' + String(m.reaction && m.reaction.emoji || '');
    case 'edit': { const em = m.edit && m.edit.message; return '✏️ Edited: ' + (em ? chatBodyOf(em) : ''); }
    case 'revoke': return '🗑 Message deleted by the sender';
    case 'unsupported': return '[message not supported by the API — see the WhatsApp Business app]';
    default: return `[${m.type || 'message'}]`;
  }
}
function parsePilot(v){
  const list = String(v ?? '').split(/[,;\n]+/).map(x => normPhone(normDigits(x))).filter(Boolean);
  if(list.length > 20 || list.some(x => x.length < 8 || x.length > 15)) return null;
  return [...new Set(list)];
}
function botServes(phone){
  if(setting('pilot_mode') !== '1') return true;
  if(WA.sendMode() !== 'live' && /^9665000000\d\d$/.test(phone)) return true; // simulator / test numbers
  return (setting('pilot_numbers') || '').split(',').includes(phone);
}
// Message types that are recorded in Conversations but never answered by the bot.
const SILENT_TYPES = new Set(['reaction', 'edit', 'revoke', 'unsupported', 'system', 'ephemeral', 'request_welcome']);
const tsOf = (m) => (m && Number(m.timestamp) > 0 ? Number(m.timestamp) * 1000 : clock.now());
function handoffUntil(phone){ const r = db.prepare('SELECT until FROM wa_handoff WHERE phone=?').get(phone); return r && r.until > clock.now() ? r.until : null; }
function startHandoff(phone, source){
  const min = Number(setting('phone_reply_pause_min'));
  if(!(min > 0)) return;
  const until = clock.now() + min * 60000;
  db.prepare('INSERT INTO wa_handoff (phone,until,source,updated_at) VALUES (?,?,?,?) ON CONFLICT(phone) DO UPDATE SET until=excluded.until, source=excluded.source, updated_at=excluded.updated_at').run(phone, until, source, clock.now());
}

async function handleMessage(m, profile = {}){
  if(!m || !m.from || !m.id) return 'ignored';
  if(q.dedupe.run(String(m.id), clock.now()).changes === 0) return 'duplicate';
  const phone = normPhone(m.from);
  q.newContact.run(phone, clock.now());
  WA.recordChat(phone, 'in', 'guest', m.type || '?', chatBodyOf(m), { wamid: m.id, at: clock.now() });
  if(SILENT_TYPES.has(m.type)) return 'recorded';
  if(!botServes(phone)){
    // Pilot: not a pilot number — leave the conversation to staff on the phone app.
    if(profile.name) update(phone, { profile_name: String(profile.name).slice(0, 80) });
    return 'not_in_pilot';
  }
  if(rateLimited(phone)){ WA.logLine('in', phone, m.type || '?', 'rate limited', false, 'rate_limit'); return 'rate_limited'; }
  const input = inputOf(m);
  WA.logLine('in', phone, m.type || '?', input.kind === 'reply' ? `[reply] ${input.id}` : (input.text || input.caption || `[${input.kind}]`), true, null);
  const fields = { last_inbound_at: clock.now() };
  if(profile.user_id) fields.user_id = String(profile.user_id).slice(0, 80);
  if(profile.name) fields.profile_name = String(profile.name).slice(0, 80);
  update(phone, fields);
  WA.markRead(m.id);
  await expireOldVerifications();
  let c = q.contact.get(phone);

  if(setting('service_enabled') !== '1'){ await WA.text(phone, t(L(c), 'service_off')); return 'service_off'; }

  if(input.kind === 'reply' && (input.id === 'lang_ar' || input.id === 'lang_en')){
    update(phone, { lang: input.id === 'lang_ar' ? 'ar' : 'en', state:'idle', state_data:'{}' });
    await sendMenu(q.contact.get(phone)); return 'menu';
  }
  // Staff are chatting from the WhatsApp Business phone app: the bot does not
  // answer free text in that window (button taps and an ongoing bot step,
  // e.g. waiting for a room number, still work). Reception sees it in Inbox.
  if(handoffUntil(phone) && input.kind !== 'reply' && ['idle', 'choose_lang', null, ''].includes(c.state || null)){
    const link = await activeLink(phone, { notify:false });
    q.insMsg.run(phone, link ? link.room : null, link ? link.id : null, 'in', chatBodyOf(m).slice(0, 1000), null, clock.now());
    return 'handoff';
  }
  // Auto language (2026-10): follow the language the guest writes in. Only free
  // text decides — button taps, photos, digits ("305") and emoji never change it.
  // A message that is mixed, letter-less or Arabizi leaves the language as it is
  // (or, on first contact, shows the two language buttons as before).
  if(setting('auto_language') === '1' && input.kind === 'text' && input.text){
    const asked = langWord(input.text);
    if(asked){ update(phone, { lang: asked, state:'idle', state_data:'{}' }); await sendMenu(q.contact.get(phone)); return 'lang_switched'; }
    const seen = detectLang(input.text);
    if(!c.lang && seen){ update(phone, { lang: seen, state:'idle', state_data:'{}' }); await sendMenu(q.contact.get(phone), { welcome:true }); return 'menu'; }
    if(c.lang && seen && seen !== c.lang){ update(phone, { lang: seen }); c = q.contact.get(phone); }
  }
  if(!c.lang){ update(phone, { state:'choose_lang' }); await sendWelcome(c); return 'welcome'; }
  const lang = L(c);
  const link = await activeLink(phone);
  c = q.contact.get(phone);
  const data = JSON.parse(c.state_data || '{}');
  const setState = (state, d = {}) => update(phone, { state, state_data: JSON.stringify(d) });

  if(input.kind === 'reply'){
    const id = input.id;
    if(id === 'menu_hk'){ setState('idle'); await sendDept(c, 'Housekeeping'); return 'dept'; }
    if(id === 'menu_mt'){ setState('idle'); await sendDept(c, 'Maintenance'); return 'dept'; }
    if(id === 'menu_cf'){ setState('idle'); await sendDept(c, 'Coffee Shop'); return 'dept'; }
    if(id === 'menu_rc'){ setState('await_rc'); await WA.text(phone, t(lang, 'rc_ask')); return 'await_rc'; }
    if(id === 'menu_hist'){ setState('idle'); if(!link){ await WA.text(phone, t(lang, 'protected_hist')); return 'protected'; } await sendHistory(c, link); return 'history'; }
    if(id === 'menu_info'){ setState('idle'); await sendInfoMenu(c); return 'info_menu'; }
    if(id === 'menu_lang'){ setState('choose_lang'); await sendWelcome(c); return 'welcome'; }
    if(id.startsWith('info:')){
      const info = q.info.get(id.slice(5));
      if(!info){ await sendMenu(c); return 'menu'; }
      await WA.text(phone, lang === 'ar' ? info.body_ar : info.body_en); return 'info';
    }
    if(id.startsWith('item:')){
      const item = q.item.get(id.slice(5));
      if(!item){ await sendMenu(c); return 'menu'; }
      if(item.dept === 'Coffee Shop'){
        setState('cf_qty', { item: item.key });
        await WA.buttons(phone, t(lang, 'cf_qty', { item: itemTitle(item, lang) }), [1, 2, 3].map(n => ({ id:'qty:' + n, title:String(n) })));
        return 'cf_qty';
      }
      if(item.dept === 'Maintenance' || item.needs_note){
        setState('await_note', { item: item.key });
        if(item.needs_note && item.dept !== 'Maintenance') await WA.text(phone, t(lang, 'note_other'));
        else await WA.buttons(phone, t(lang, 'note_mt'), [{ id:'skip', title: t(lang, 'skip') }]);
        return 'await_note';
      }
      return submit(c, link, item);
    }
    if(id === 'skip' && c.state === 'await_note') return submit(c, link, q.item.get(data.item));
    if(id.startsWith('qty:') && c.state === 'cf_qty'){
      const qty = Math.min(3, Math.max(1, Number(id.slice(4)) || 1));
      const item = q.item.get(data.item);
      if(!item){ setState('idle'); await sendMenu(c); return 'menu'; }
      const total = Math.round(item.price * qty * 100) / 100;
      setState('cf_confirm', { item: item.key, qty, total });
      await WA.buttons(phone, t(lang, 'cf_confirm', { qty, item: itemTitle(item, lang), total }),
        [{ id:'cf_ok', title: t(lang, 'confirm_order') }, { id:'cf_cancel', title: t(lang, 'cancel') }]);
      return 'cf_confirm';
    }
    if(id === 'cf_ok' && c.state === 'cf_confirm'){
      const item = q.item.get(data.item);
      if(!item){ setState('idle'); await sendMenu(c); return 'menu'; }
      return submit(c, link, item, { qty: data.qty, amount: data.total ?? Math.round(item.price * data.qty * 100) / 100 });
    }
    if(id === 'cf_cancel' && c.state === 'cf_confirm'){ setState('idle'); await WA.text(phone, t(lang, 'cf_cancelled')); return 'cancelled'; }
    setState('idle'); await sendMenu(c); return 'menu';
  }

  if(input.kind === 'text' && MENU_WORDS.includes(input.text.toLowerCase())){ setState('idle'); await sendMenu(c); return 'menu'; }
  if(c.state === 'await_room' && input.kind === 'text' && input.text) return receiveRoom(c, data, input.text);
  if(c.state === 'await_note' && (input.kind === 'text' || input.kind === 'image')){
    return submit(c, link, q.item.get(data.item), { details: (input.text || input.caption || '').slice(0, 500) || null, mediaId: input.mediaId });
  }
  if(c.state === 'await_rc' && input.kind === 'text' && input.text){
    setState('idle');
    const body = input.text.slice(0, 1000);
    q.insMsg.run(phone, link ? link.room : null, link ? link.id : null, 'in', body, null, clock.now());
    if(link){
      createRequest(c, link, { key:'rc_message', dept:'Reception', title_en:'Guest message', title_ar: t('ar', 'rc_item'), task_type:'Other', priority:'Normal' }, { details: body, silent: true });
    } else {
      NOTIFY.notifyRole('Reception', 'whatsapp_message', `New WhatsApp message from an unverified number${c.profile_name ? ' (' + c.profile_name + ')' : ''}.`, {});
    }
    await WA.text(phone, t(lang, 'rc_sent')); return 'reception';
  }
  if(input.kind === 'other'){ await WA.text(phone, t(lang, 'unsupported')); return 'unsupported'; }
  setState('idle'); await sendMenu(c); return 'menu';
}

async function sendHistory(c, link){
  const lang = L(c);
  const rows = q.history.all(c.phone, link.id);
  if(!rows.length) return WA.text(c.phone, t(lang, 'hist_empty'));
  const statusKey = (s) => s === 'COMPLETED' ? 'status_done' : (s === 'IN_PROGRESS' || s === 'ACCEPTED') ? 'status_in_progress' : 'status_open';
  const lines = rows.map(r => {
    const item = db.prepare('SELECT * FROM wa_catalog WHERE key=?').get(r.item_key);
    const name = item ? itemTitle(item, lang) : t(lang, 'rc_item');
    return `• ${r.ref} · ${name}${r.quantity ? ' ×' + r.quantity : ''}: ${t(lang, statusKey(r.task_status))}`;
  });
  return WA.text(c.phone, t(lang, 'hist_head', { room: link.room }) + '\n' + lines.join('\n'));
}

// ---------------------------------------------------------------- task status → guest
// Called right after any route that can change a task's status (accept,
// reassign, complete, multi-staff complete, checklist, reset-timer) and from a
// scheduler sweep as a safety net. Sends at most one message per status.
async function onTaskUpdated(taskId){
  if(!isEnabled()) return null;
  const req = q.reqByTask.get(Number(taskId));
  if(!req) return null;
  const task = q.task.get(req.task_id);
  if(!task) return null;
  const status = task.status === 'COMPLETED' ? 'COMPLETED' : (task.status === 'IN_PROGRESS' || task.status === 'ACCEPTED') ? 'IN_PROGRESS' : 'NEW';
  if(status === 'NEW' || status === req.last_notified_status) return null;
  db.prepare('UPDATE wa_requests SET last_notified_status=?, updated_at=? WHERE id=?').run(status, clock.now(), req.id);
  if(req.item_key === 'rc_message') return { skipped:'reception_message' };
  const link = q.link.get(req.link_id);
  const c = q.contact.get(req.phone);
  // Never message a number that was revoked / checked out after the request.
  if(!link || link.revoked_at || link.checkout_at <= clock.now() || !c) return { skipped:'unlinked' };
  const lang = L(c);
  const item = db.prepare('SELECT * FROM wa_catalog WHERE key=?').get(req.item_key);
  const name = item ? itemTitle(item, lang) : t(lang, 'rc_item');
  const body = t(lang, status === 'COMPLETED' ? 'st_done' : 'st_in_progress', { ref: req.ref, item: name });
  if(inWindow(c)) return WA.text(c.phone, body);
  const tpl = process.env.WA_TEMPLATE_COMPLETED;
  if(status === 'COMPLETED' && tpl) return WA.template(c.phone, tpl, lang, [req.ref, name]);
  WA.logLine('out', c.phone, 'skipped', 'outside 24h window: approved template needed', false, 'template_required');
  return { ok:false, reason:'template_required' };
}
async function syncSweep(){
  const since = clock.now() - 3 * 86400000;
  const rows = db.prepare(`SELECT r.task_id FROM wa_requests r JOIN tasks t ON t.id=r.task_id
    WHERE r.created_at>? AND t.status<>'NEW' AND (r.last_notified_status IS NULL OR r.last_notified_status<>CASE WHEN t.status='COMPLETED' THEN 'COMPLETED' ELSE 'IN_PROGRESS' END)`).all(since);
  for(const r of rows) await onTaskUpdated(r.task_id);
  return rows.length;
}

// ---------------------------------------------------------------- Reception actions
async function expireOldVerifications(){
  const cutoff = clock.now() - Number(setting('verification_expiry_hours')) * 3600000;
  const old = db.prepare(`SELECT * FROM wa_verifications WHERE status='pending' AND created_at<?`).all(cutoff);
  for(const v of old){
    db.prepare(`UPDATE wa_verifications SET status='expired', decided_at=? WHERE id=?`).run(clock.now(), v.id);
    const c = q.contact.get(v.phone);
    if(inWindow(c)) await WA.text(v.phone, t(L(c), 'verify_expired'));
  }
  return old.length;
}

function createLink(phone, room, checkoutAt, actorId, { guestName, verificationId } = {}){
  // One open link per number: an older open link (e.g. room change) is closed first.
  const prev = q.openLinkForPhone.get(phone);
  if(prev) db.prepare(`UPDATE wa_links SET revoked_at=?, revoked_by=?, revoke_reason='relinked' WHERE id=?`).run(clock.now(), actorId, prev.id);
  q.newContact.run(phone, clock.now());
  const id = Number(db.prepare('INSERT INTO wa_links (phone,room,guest_name,checkout_at,linked_by,linked_at,verification_id) VALUES (?,?,?,?,?,?,?)')
    .run(phone, room, guestName ? String(guestName).slice(0, 80) : null, checkoutAt, actorId, clock.now(), verificationId || null).lastInsertRowid);
  update(phone, { state:'idle', state_data:'{}' });
  return q.link.get(id);
}
function validateLinkInput(room, checkoutDate){
  room = Number(room);
  if(!CONFIG.isValidRoom(room)) return httpErr(400, 'Room not found.');
  const checkoutAt = checkoutAtFromDate(checkoutDate);
  if(!checkoutAt) return httpErr(400, 'Check-out date is required (YYYY-MM-DD).');
  if(checkoutAt <= clock.now()) return httpErr(400, 'Check-out date must be in the future.');
  if(checkoutAt > clock.now() + 60 * 86400000) return httpErr(400, 'Check-out date is more than 60 days away.');
  return { room, checkoutAt };
}

async function approveVerification(id, actorId, { room, checkoutDate, guestName } = {}){
  await expireOldVerifications();
  const v = q.verif.get(Number(id));
  if(!v) return httpErr(404, 'Verification request not found.');
  if(v.status !== 'pending') return httpErr(409, `This request is already ${v.status}.`);
  const val = validateLinkInput(room || v.claimed_room, checkoutDate);
  if(val.error) return val;
  const link = createLink(v.phone, val.room, val.checkoutAt, actorId, { guestName, verificationId: v.id });
  db.prepare(`UPDATE wa_verifications SET status='approved', link_id=?, decided_by=?, decided_at=? WHERE id=?`).run(link.id, actorId, clock.now(), v.id);
  audit(actorId, 'verification.approve', v.id, `room ${link.room}${link.room !== v.claimed_room ? ' (guest said ' + v.claimed_room + ')' : ''}`);
  const c = q.contact.get(v.phone);
  if(inWindow(c)) await WA.text(v.phone, t(L(c), 'verify_ok', { room: link.room }));
  const created = [];
  let coffee = null;
  for(const h of JSON.parse(v.held_requests)){
    const item = q.item.get(h.item);
    if(!item) continue;
    // Paid orders are never created automatically — the guest confirms again.
    if(item.dept === 'Coffee Shop'){ coffee = coffee || { item, qty: h.qty || 1 }; continue; }
    const r = createRequest(c, link, item, { details: h.details, mediaId: h.mediaId, verificationId: v.id, silent: !inWindow(c) });
    if(r.ref) created.push(r.ref);
  }
  let coffeeReconfirm = null;
  if(coffee){
    if(inWindow(c)){
      const lang = L(c);
      const total = Math.round(coffee.item.price * coffee.qty * 100) / 100;
      update(c.phone, { state:'cf_confirm', state_data: JSON.stringify({ item: coffee.item.key, qty: coffee.qty, total }) });
      await WA.buttons(c.phone, t(lang, 'cf_reconfirm', { qty: coffee.qty, item: itemTitle(coffee.item, lang), total }),
        [{ id:'cf_ok', title: t(lang, 'confirm_order') }, { id:'cf_cancel', title: t(lang, 'cancel') }]);
      coffeeReconfirm = 'asked';
    } else {
      audit(SYSTEM_ACTOR, 'coffee_order_dropped', v.id, coffee.item.key);
      coffeeReconfirm = 'dropped_outside_24h';
    }
  }
  return { approved:true, room: link.room, linkId: link.id, created, coffeeReconfirm };
}

async function rejectVerification(id, actorId, note){
  const v = q.verif.get(Number(id));
  if(!v) return httpErr(404, 'Verification request not found.');
  if(v.status !== 'pending') return httpErr(409, `This request is already ${v.status}.`);
  db.prepare(`UPDATE wa_verifications SET status='rejected', decided_by=?, decision_note=?, decided_at=? WHERE id=?`).run(actorId, note ? String(note).slice(0, 300) : null, clock.now(), v.id);
  audit(actorId, 'verification.reject', v.id, `guest said room ${v.claimed_room}`);
  const c = q.contact.get(v.phone);
  if(inWindow(c)) await WA.text(v.phone, t(L(c), 'verify_rejected'));
  return { rejected:true };
}

// Reception links a number directly (e.g. at check-in). A pending verification
// for that number is approved with this room so its held requests are released.
async function linkNumber(phoneRaw, actorId, { room, checkoutDate, guestName } = {}){
  const phone = normPhone(phoneRaw);
  if(!/^\d{8,15}$/.test(phone)) return httpErr(400, 'WhatsApp number must be 8-15 digits including the country code (e.g. 9665XXXXXXXX).');
  const p = q.pending.get(phone);
  if(p) return approveVerification(p.id, actorId, { room, checkoutDate, guestName });
  const val = validateLinkInput(room, checkoutDate);
  if(val.error) return val;
  const link = createLink(phone, val.room, val.checkoutAt, actorId, { guestName });
  audit(actorId, 'link.create', link.id, `room ${link.room}`);
  return { linked:true, room: link.room, linkId: link.id, created: [] };
}

async function revokeLink(linkId, actorId, reason = 'revoked'){
  const l = q.link.get(Number(linkId));
  if(!l) return httpErr(404, 'Link not found.');
  if(l.revoked_at) return httpErr(409, 'Already revoked.');
  db.prepare('UPDATE wa_links SET revoked_at=?, revoked_by=?, revoke_reason=? WHERE id=?').run(clock.now(), actorId, reason, l.id);
  db.prepare(`UPDATE wa_verifications SET status='cancelled', decided_at=? WHERE phone=? AND status='pending'`).run(clock.now(), l.phone);
  update(l.phone, { state:'idle', state_data:'{}' });
  audit(actorId, 'link.' + reason, l.id, `room ${l.room}`);
  const c = q.contact.get(l.phone);
  if(inWindow(c)) await WA.text(l.phone, t(L(c), 'unlinked'));
  return { revoked:true };
}
async function checkoutRoom(room, actorId){
  room = Number(room);
  const open = db.prepare('SELECT id FROM wa_links WHERE room=? AND revoked_at IS NULL').all(room);
  for(const l of open) await revokeLink(l.id, actorId, 'checkout');
  return { unlinked: open.length };
}

async function replyToGuest(phoneRaw, actorId, text){
  const phone = normPhone(phoneRaw);
  const c = q.contact.get(phone);
  if(!c) return httpErr(404, 'Unknown WhatsApp number.');
  if(!inWindow(c)) return httpErr(409, 'More than 24 hours since the guest\'s last message — WhatsApp only allows approved templates now.');
  const body = String(text || '').trim().slice(0, 1000);
  if(!body) return httpErr(400, 'Message text is required.');
  const link = await activeLink(phone, { notify:false });
  q.insMsg.run(phone, link ? link.room : null, link ? link.id : null, 'out', body, actorId, clock.now());
  const r = await WA.text(phone, t(L(c), 'reception_reply', { text: body }), { source:'staff', staffId: actorId });
  audit(actorId, 'reply', phone.slice(-4), null);
  return { ok: r.ok };
}

// ---------------------------------------------------------------- views for the admin UI
async function listVerifications(status = 'pending'){
  await expireOldVerifications();
  const rows = db.prepare(`SELECT * FROM wa_verifications WHERE (?='all' OR status=?) ORDER BY id DESC LIMIT 100`).all(status, status);
  const titles = Object.fromEntries(db.prepare('SELECT key, title_en FROM wa_catalog').all().map(i => [i.key, i.title_en]));
  return rows.map(v => ({
    id:v.id, phone:v.phone, profileName:v.profile_name, lang:v.lang, claimedRoom:v.claimed_room, status:v.status,
    heldRequests: JSON.parse(v.held_requests).map(h => ({ item:h.item, title: titles[h.item] || h.item, qty:h.qty || null, details:h.details || null })),
    linkId:v.link_id, decidedBy:v.decided_by, decidedAt:v.decided_at, createdAt:v.created_at,
  }));
}
function listLinks(){
  return db.prepare(`SELECT l.*, c.profile_name FROM wa_links l LEFT JOIN wa_contacts c ON c.phone=l.phone
    WHERE l.revoked_at IS NULL AND l.checkout_at>? ORDER BY l.room`).all(clock.now()).map(l => ({
    id:l.id, phone:l.phone, profileName:l.profile_name, room:l.room, guestName:l.guest_name, checkoutAt:l.checkout_at, linkedBy:l.linked_by, linkedAt:l.linked_at,
  }));
}
function listInbox(){
  return db.prepare(`SELECT m.*, c.profile_name, c.last_inbound_at FROM wa_messages m LEFT JOIN wa_contacts c ON c.phone=m.phone ORDER BY m.id DESC LIMIT 150`).all().map(m => ({
    id:m.id, phone:m.phone, profileName:m.profile_name, room:m.room, verified: !!m.link_id, direction:m.direction, body:m.body, staffId:m.staff_id, createdAt:m.created_at,
    canReply: !!(m.last_inbound_at && clock.now() - m.last_inbound_at < WINDOW_MS),
  }));
}
async function overview(){
  await expireOldVerifications();
  const n = (sql, ...a) => db.prepare(sql).get(...a).n;
  const since = clock.now() - 86400000;
  return {
    enabled: isEnabled(), sendMode: WA.sendMode(), serviceOn: setting('service_enabled') === '1',
    simulator: simEnabled(),
    pilot: setting('pilot_mode') === '1', pilotCount: (setting('pilot_numbers') || '').split(',').filter(Boolean).length,
    pendingVerifications: n(`SELECT COUNT(*) n FROM wa_verifications WHERE status='pending'`),
    linkedNumbers: n('SELECT COUNT(*) n FROM wa_links WHERE revoked_at IS NULL AND checkout_at>?', clock.now()),
    requests24h: n('SELECT COUNT(*) n FROM wa_requests WHERE created_at>?', since),
    openTasks: n(`SELECT COUNT(*) n FROM wa_requests r JOIN tasks t ON t.id=r.task_id WHERE t.status<>'COMPLETED'`),
    failed24h: n('SELECT COUNT(*) n FROM wa_message_log WHERE ok=0 AND created_at>?', since),
    unreadConversations: unreadConversations(),
  };
}
// ---------------------------------------------------------------- conversations
function chatSeenId(phone){ const r = db.prepare('SELECT last_seen_id FROM wa_chat_seen WHERE phone=?').get(phone); return r ? r.last_seen_id : 0; }
function listConversations(search){
  const qs = String(search || '').trim().toLowerCase().slice(0, 40);
  const digits = qs.replace(/\D/g, '');
  const rows = db.prepare(`SELECT ch.phone, MAX(ch.id) AS last_id, COUNT(*) AS total,
      c.profile_name, c.last_inbound_at, c.lang,
      (SELECT COUNT(*) FROM wa_chat x WHERE x.phone=ch.phone AND x.direction='in' AND x.id > COALESCE((SELECT last_seen_id FROM wa_chat_seen s WHERE s.phone=ch.phone), 0)) AS unread
    FROM wa_chat ch LEFT JOIN wa_contacts c ON c.phone=ch.phone
    GROUP BY ch.phone ORDER BY last_id DESC LIMIT 300`).all();
  const now = clock.now();
  return rows.filter(r => !qs || (digits && r.phone.includes(digits)) || String(r.profile_name || '').toLowerCase().includes(qs)).slice(0, 100).map(r => {
    const last = db.prepare('SELECT * FROM wa_chat WHERE id=?').get(r.last_id);
    const link = q.openLinkForPhone.get(r.phone);
    return {
      phone: r.phone, profileName: r.profile_name, lang: r.lang,
      room: link && link.checkout_at > now ? link.room : null,
      lastMessage: { direction: last.direction, source: last.source, body: last.body.slice(0, 140), createdAt: last.created_at },
      unread: r.unread, total: r.total,
      canReply: !!(r.last_inbound_at && now - r.last_inbound_at < WINDOW_MS),
      staffOnPhoneUntil: handoffUntil(r.phone),
    };
  });
}
async function getConversation(phoneRaw, actorId, { before } = {}){
  const phone = normPhone(phoneRaw);
  const c = q.contact.get(phone);
  const lim = 200;
  const msgs = (Number(before) > 0
    ? db.prepare('SELECT * FROM wa_chat WHERE phone=? AND id<? ORDER BY id DESC LIMIT ?').all(phone, Number(before), lim)
    : db.prepare('SELECT * FROM wa_chat WHERE phone=? ORDER BY id DESC LIMIT ?').all(phone, lim)).reverse();
  if(!c && !msgs.length) return httpErr(404, 'No conversation for this number.');
  const link = await activeLink(phone, { notify:false });
  const maxId = msgs.length ? msgs[msgs.length - 1].id : 0;
  if(!before && maxId > chatSeenId(phone)){
    db.prepare('INSERT INTO wa_chat_seen (phone,last_seen_id,seen_by,seen_at) VALUES (?,?,?,?) ON CONFLICT(phone) DO UPDATE SET last_seen_id=excluded.last_seen_id, seen_by=excluded.seen_by, seen_at=excluded.seen_at').run(phone, maxId, actorId || null, clock.now());
  }
  return {
    phone, profileName: c ? c.profile_name : null, lang: c ? c.lang : null,
    room: link ? link.room : null, checkoutAt: link ? link.checkout_at : null, guestName: link ? link.guest_name : null,
    canReply: inWindow(c), staffOnPhoneUntil: handoffUntil(phone), hasMore: msgs.length === lim,
    messages: msgs.map(m => ({ id:m.id, direction:m.direction, source:m.source, kind:m.kind, body:m.body, staffId:m.staff_id, status:m.status, createdAt:m.created_at })),
  };
}
function resumeBot(phoneRaw, actorId){
  const phone = normPhone(phoneRaw);
  const changes = db.prepare('DELETE FROM wa_handoff WHERE phone=?').run(phone).changes;
  if(changes) audit(actorId, 'resume_bot', phone.slice(-4), null);
  return { ok:true, resumed: changes > 0 };
}
function unreadConversations(){
  return db.prepare(`SELECT COUNT(DISTINCT x.phone) n FROM wa_chat x LEFT JOIN wa_chat_seen s ON s.phone=x.phone WHERE x.direction='in' AND x.id > COALESCE(s.last_seen_id, 0)`).get().n;
}

function messageLog(limit){ return db.prepare('SELECT * FROM wa_message_log ORDER BY id DESC LIMIT ?').all(Math.min(Math.max(Number(limit) || 200, 1), 500)); }

// ---------------------------------------------------------------- admin config
const len = (s) => [...String(s ?? '')].length;
function listCatalog(){ return db.prepare('SELECT * FROM wa_catalog ORDER BY dept, sort_order').all(); }
function updateCatalogItem(key, body){
  const item = db.prepare('SELECT * FROM wa_catalog WHERE key=?').get(key);
  if(!item) return httpErr(404, 'Item not found.');
  const next = { ...item };
  for(const k of ['title_en', 'title_ar', 'desc_en', 'desc_ar', 'task_type', 'priority', 'price', 'active']) if(body[k] !== undefined) next[k] = body[k];
  if(len(next.title_en) < 1 || len(next.title_en) > 24 || len(next.title_ar) < 1 || len(next.title_ar) > 24) return httpErr(400, 'Titles must be 1-24 characters (WhatsApp list limit).');
  if(len(next.desc_en) > 60 || len(next.desc_ar) > 60) return httpErr(400, 'Descriptions: max 60 characters.');
  if(!['Normal', 'Urgent'].includes(next.priority)) return httpErr(400, 'Priority must be Normal or Urgent.');
  const tt = CONFIG.findEnabledTaskType(next.task_type);
  if(!tt) return httpErr(400, 'Task type not found or disabled.');
  if(item.dept === 'Coffee Shop' && !(Number(next.price) > 0)) return httpErr(400, 'Price is required for Coffee Shop items.');
  if(Number(next.active) && !Number(item.active) && db.prepare('SELECT COUNT(*) n FROM wa_catalog WHERE dept=? AND active=1').get(item.dept).n >= 10) return httpErr(400, 'Max 10 active items per department (WhatsApp list limit).');
  db.prepare('UPDATE wa_catalog SET title_en=?, title_ar=?, desc_en=?, desc_ar=?, task_type=?, priority=?, price=?, active=? WHERE key=?')
    .run(String(next.title_en), String(next.title_ar), String(next.desc_en), String(next.desc_ar), tt.name, next.priority, next.price == null ? null : Number(next.price), Number(next.active) ? 1 : 0, key);
  return { item: db.prepare('SELECT * FROM wa_catalog WHERE key=?').get(key) };
}
function listInfo(){ return db.prepare('SELECT * FROM wa_hotel_info ORDER BY sort_order').all(); }
function updateInfo(key, body){
  const info = db.prepare('SELECT * FROM wa_hotel_info WHERE key=?').get(key);
  if(!info) return httpErr(404, 'Topic not found.');
  const next = { ...info };
  for(const k of ['title_en', 'title_ar', 'body_en', 'body_ar', 'active']) if(body[k] !== undefined) next[k] = body[k];
  if(len(next.title_en) < 1 || len(next.title_en) > 24 || len(next.title_ar) < 1 || len(next.title_ar) > 24) return httpErr(400, 'Titles must be 1-24 characters.');
  if(len(next.body_en) < 1 || len(next.body_en) > 1000 || len(next.body_ar) < 1 || len(next.body_ar) > 1000) return httpErr(400, 'Text must be 1-1000 characters.');
  if(Number(next.active) && (String(next.body_en).includes(TBC) || String(next.body_ar).includes(TBC))) return httpErr(400, 'Replace [TO BE CONFIRMED] with confirmed details before activating this topic.');
  db.prepare('UPDATE wa_hotel_info SET title_en=?, title_ar=?, body_en=?, body_ar=?, active=? WHERE key=?')
    .run(String(next.title_en), String(next.title_ar), String(next.body_en), String(next.body_ar), Number(next.active) ? 1 : 0, key);
  return { info: db.prepare('SELECT * FROM wa_hotel_info WHERE key=?').get(key) };
}
function getSettings(){ return Object.fromEntries(db.prepare('SELECT key, value FROM wa_settings').all().map(r => [r.key, r.value])); }
function updateSettings(body){
  for(const [k, v] of Object.entries(body || {})){
    if(k === 'checkout_time'){ if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v))) return httpErr(400, 'checkout_time must be HH:MM.'); continue; }
    if(k === 'pilot_numbers'){ if(parsePilot(v) === null) return httpErr(400, 'pilot_numbers: up to 20 WhatsApp numbers with country code (8-15 digits), separated by commas.'); continue; }
    if(!SETTINGS_LIMITS[k]) return httpErr(400, `Unknown setting ${k}.`);
    const n = Number(v);
    if(!Number.isInteger(n) || n < SETTINGS_LIMITS[k][0] || n > SETTINGS_LIMITS[k][1]) return httpErr(400, `Bad value for ${k}.`);
  }
  for(const [k, v] of Object.entries(body || {})){
    const val = k === 'checkout_time' ? String(v) : k === 'pilot_numbers' ? parsePilot(v).join(',') : String(Number(v));
    db.prepare('UPDATE wa_settings SET value=? WHERE key=?').run(val, k);
  }
  purgeOldMessages(true);
  return { settings: getSettings() };
}

// ---------------------------------------------------------------- webhook (Meta)
// GET handshake: echo hub.challenge only when the verify token matches.
function handshake(params){
  const want = Buffer.from(process.env.WA_VERIFY_TOKEN || '');
  const given = Buffer.from(params.get('hub.verify_token') || '');
  const ok = isEnabled() && want.length > 0 && params.get('hub.mode') === 'subscribe' && given.length === want.length && crypto.timingSafeEqual(given, want);
  return ok ? { status:200, body: String(params.get('hub.challenge') || '') } : { status:403, body:'Forbidden' };
}
// X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(App Secret, RAW body). Checked
// before the JSON is parsed, so this route must read the raw request itself.
function verifySignature(raw, header){
  const secret = process.env.WA_APP_SECRET || '';
  if(!secret || typeof header !== 'string' || !header.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', secret).update(raw).digest();
  const given = Buffer.from(header.slice(7), 'hex');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}
function sign(raw){ return 'sha256=' + crypto.createHmac('sha256', process.env.WA_APP_SECRET || '').update(raw).digest('hex'); }

let chain = Promise.resolve();
function enqueue(payload){
  const p = chain.then(() => processPayload(payload)).catch(e => { console.error('[whatsapp] processing failed:', e); WA.logLine('in', '-', 'error', 'processing failed', false, e && e.message); });
  chain = p;
  return p;
}
async function processPayload(payload){
  if(!payload || payload.object !== 'whatsapp_business_account') return;
  for(const entry of payload.entry || []){
    for(const change of entry.changes || []){
      const v = change.value || {};
      if(change.field === 'smb_message_echoes'){ handleEchoes(v); continue; }
      if(change.field === 'history'){ handleHistory(v); continue; }
      if(change.field === 'account_update'){ handleAccountUpdate(v); continue; }
      if(change.field !== 'messages') continue;
      const profiles = new Map((v.contacts || []).map(c => [normPhone(c.wa_id), { name: c.profile && c.profile.name, user_id: c.user_id }]));
      for(const m of v.messages || []) await handleMessage(m, profiles.get(normPhone(m.from)) || {});
      for(const s of v.statuses || []){
        const err = s.errors && s.errors[0] ? `${s.errors[0].code} ${s.errors[0].title || ''}` : null;
        WA.logLine('status', s.recipient_id, s.status || '?', `delivery ${s.status}`, s.status !== 'failed', err);
        WA.setChatStatus(s.id, s.status);
      }
    }
  }
}
// Coexistence: a message typed by staff in the WhatsApp Business phone app on
// the hotel number. Shown in the conversation; the bot pauses for that guest.
function handleEchoes(v){
  for(const e of v.message_echoes || []){
    const phone = normPhone(e.to);
    if(!phone || !e.id) continue;
    q.newContact.run(phone, clock.now());
    const added = WA.recordChat(phone, 'out', 'phone_app', e.type || '?', chatBodyOf(e), { wamid: e.id, status:'sent', at: tsOf(e) });
    if(added){ WA.logLine('echo', phone, e.type || '?', 'reply from the WhatsApp Business app', true, null); startHandoff(phone, 'phone_app'); }
  }
}
// Coexistence onboarding: up to 6 months of earlier phone-app chats. Stored
// for the conversation view only; never triggers the bot or a task.
// Lifecycle of the hotel number (e.g. PARTNER_REMOVED when the phone app
// disconnects from the API, or the phone was not opened for 14 days).
function handleAccountUpdate(v){
  const ev = String(v.event || 'UNKNOWN');
  const why = v.disconnection_info ? ` (${v.disconnection_info.reason || ''} by ${v.disconnection_info.initiated_by || ''})` : '';
  WA.logLine('account', '-', ev, `account update: ${ev}${why}`, !/REMOVED|OFFBOARDED|DISABLED|BANNED/.test(ev), null);
  if(/REMOVED|OFFBOARDED|DISABLED|BANNED|RESTRICT/.test(ev)){
    NOTIFY.notifyRole('Owner / Admin', 'whatsapp_account', `WhatsApp: the hotel number is no longer connected to Hotel Ops (${ev}${why}). Guests still reach the WhatsApp Business app.`, { severity:'high' });
  }
  audit(SYSTEM_ACTOR, 'account_update', null, ev + why);
}
function handleHistory(v){
  let n = 0;
  for(const h of v.history || []){
    if(h.errors && h.errors.length){ WA.logLine('history', '-', 'history', `history sync not shared (${h.errors[0].code})`, false, h.errors[0].title || null); continue; }
    for(const th of h.threads || []){
      const customer = normPhone(th.id);
      if(!customer) continue;
      q.newContact.run(customer, clock.now());
      for(const m of th.messages || []){
        if(!m.id) continue;
        const inbound = normPhone(m.from) === customer;
        n += WA.recordChat(customer, inbound ? 'in' : 'out', 'history', m.type || '?', chatBodyOf(m), { wamid: m.id, at: tsOf(m), status: inbound ? null : 'sent' });
      }
    }
  }
  if(n) WA.logLine('history', '-', 'history', `imported ${n} earlier phone-app messages`, true, null);
}
function readRaw(req, max = 5 * 1024 * 1024){
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if(size > max){ reject(new Error('Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
// Returns the HTTP status; processing continues after the fast 200 reply.
function receive(raw, signatureHeader){
  if(!isEnabled()) return { status:404, done: Promise.resolve() };
  if(!verifySignature(raw, signatureHeader)){ WA.logLine('in', '-', 'rejected', 'bad or missing signature', false, 'signature'); return { status:401, done: Promise.resolve() }; }
  let payload;
  try{ payload = JSON.parse(raw.toString('utf8')); }catch(e){ return { status:400, done: Promise.resolve() }; }
  return { status:200, done: enqueue(payload) };
}

// ---------------------------------------------------------------- simulator (test only)
function simEnabled(){ return isEnabled() && process.env.WA_SIM_ENABLED === '1' && WA.sendMode() !== 'live'; }
let simSeq = 0;
async function simSend(body){
  const from = normPhone(body.phone);
  if(!/^9665000000\d\d$/.test(from)) return httpErr(400, 'Use a fake test number 9665000000XX.');
  if(body.kind === 'echo'){
    const e = { from:'966000000000', to: from, id: `wamid.SIMECHO${Date.now()}${++simSeq}`, timestamp: String(Math.floor(clock.now() / 1000)), type:'text', text:{ body:String(body.text || '').slice(0, 1000) } };
    const payload = { object:'whatsapp_business_account', entry:[{ id:'SIM', changes:[{ field:'smb_message_echoes', value:{ messaging_product:'whatsapp', metadata:{ phone_number_id:'SIM' }, message_echoes:[e] } }] }] };
    const raw = Buffer.from(JSON.stringify(payload));
    const r = receive(raw, sign(raw));
    await r.done;
    return { ok: r.status === 200, wamid: e.id };
  }
  const msg = { from, id: body.wamid || `wamid.SIM${Date.now()}${++simSeq}`, timestamp: String(Math.floor(Date.now() / 1000)) };
  if(body.kind === 'reply') Object.assign(msg, { type:'interactive', interactive:{ type:'list_reply', list_reply:{ id:String(body.id), title:String(body.title || body.id) } } });
  else if(body.kind === 'image') Object.assign(msg, { type:'image', image:{ id:'SIM-MEDIA-' + simSeq, mime_type:'image/jpeg', caption:String(body.text || '') } });
  else Object.assign(msg, { type:'text', text:{ body:String(body.text || '') } });
  const payload = { object:'whatsapp_business_account', entry:[{ id:'SIM', changes:[{ field:'messages', value:{ messaging_product:'whatsapp', metadata:{ phone_number_id:'SIM' },
    contacts:[{ wa_id: from, user_id: 'SA.SIM' + from.slice(-4), profile:{ name: String(body.name || 'Test Guest').slice(0, 40) } }], messages:[msg] } }] }] };
  const raw = Buffer.from(JSON.stringify(payload));
  const r = receive(raw, sign(raw)); // exactly the same path as a real Meta delivery
  await r.done;
  return { ok: r.status === 200, wamid: msg.id };
}
function simOutbox(phone, after){
  return db.prepare('SELECT id, kind, payload, created_at FROM wa_outbox WHERE phone=? AND id>? ORDER BY id').all(normPhone(phone), Number(after) || 0).map(r => ({ ...r, payload: JSON.parse(r.payload) }));
}

// Privacy policy: WhatsApp message content is kept for chat_retention_days
// (default 365) and then deleted. Service requests and their Hotel Ops tasks
// are hotel operational records and are NOT touched here.
let lastPurge = 0;
function purgeOldMessages(force = false){
  const now = clock.now();
  if(!force && now - lastPurge < 3600000) return 0;
  lastPurge = now;
  const cutoff = now - Number(setting('chat_retention_days')) * 86400000;
  let n = 0;
  for(const table of ['wa_chat', 'wa_messages', 'wa_message_log', 'wa_outbox']){
    n += db.prepare(`DELETE FROM ${table} WHERE created_at < ?`).run(cutoff).changes;
  }
  db.prepare('DELETE FROM wa_processed WHERE received_at < ?').run(cutoff);
  db.prepare('DELETE FROM wa_handoff WHERE until < ?').run(now);
  if(n) console.log(`[whatsapp] retention: deleted ${n} message rows older than ${setting('chat_retention_days')} days`);
  return n;
}

// Background safety net: expire stale verifications, close links whose
// check-out passed, and resend any missed status update.
function tick(){
  if(!isEnabled()) return;
  expireOldVerifications().catch(() => {});
  db.prepare('SELECT phone FROM wa_links WHERE revoked_at IS NULL AND checkout_at<=?').all(clock.now()).forEach(r => { activeLink(r.phone).catch(() => {}); });
  syncSweep().catch(() => {});
  try{ purgeOldMessages(); }catch(e){ console.error('[whatsapp] retention purge failed:', e); }
}

module.exports = {
  isEnabled, simEnabled, clock, TBC,
  handshake, verifySignature, sign, receive, readRaw, handleMessage,
  onTaskUpdated, syncSweep, tick,
  approveVerification, rejectVerification, linkNumber, revokeLink, checkoutRoom, replyToGuest,
  listVerifications, listLinks, listInbox, overview, messageLog,
  listConversations, getConversation, resumeBot, handoffUntil,
  listCatalog, updateCatalogItem, listInfo, updateInfo, getSettings, updateSettings,
  simSend, simOutbox, CATALOG_SEED, INFO_SEED, T,
};
