'use strict';
/* =========================================================
   Guest QR Services (2026-10, prototype)

   A guest scans the QR sticker in the room -> https://<host>/g/<token>
   -> the guest page (public/guest/) shows that room, no login, no app.
   Every request becomes a normal Hotel Ops task (tasks table, NEW,
   unassigned) in the department's existing queue — the same task system
   WhatsApp Guest Services uses — and the guest can follow its status.

   Trust model: a scan proves only that someone saw the sticker, never that
   they are the guest of that room. Therefore:
   - The page shows NO guest name, booking, folio or earlier requests.
   - "My requests" lists only requests made from this browser, each read
     with its own random tracking key (only its hash is stored).
   - Anything that costs money (Coffee Shop) is created as "awaiting staff
     confirmation": staff call the room before preparing or charging.
   - Per-token and per-IP rate limits, duplicate and replay protection,
     server-side validation of every field, small image-only uploads.
   - Tokens are random, per room, can be disabled and regenerated (the old
     sticker stops working immediately).

   Safety: purely additive tables. All public routes answer 404 unless the
   server runs with GUEST_QR_ENABLED=1, so deploying this file changes
   nothing until that is switched on deliberately.
========================================================= */
const crypto = require('crypto');
const { db } = require('./db');
const CONFIG = require('./config');
const NOTIFY = require('./notify');
const AUDIT = require('./audit');
const PERMS = require('./permissions'); // role x permission matrix (2026-11)
const PAYMENTS = require('./payments');   // Lite payment links (2026-11) — online payment of Coffee Shop orders

db.exec(`
CREATE TABLE IF NOT EXISTS guest_qr (
  room INTEGER PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  version INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  scans INTEGER NOT NULL DEFAULT 0,
  last_scan_at INTEGER,
  created_at INTEGER NOT NULL,
  rotated_at INTEGER,
  rotated_by TEXT
);
CREATE TABLE IF NOT EXISTS guest_qr_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT UNIQUE,
  room INTEGER NOT NULL,
  qr_version INTEGER NOT NULL,
  dept TEXT NOT NULL,
  kind TEXT NOT NULL,
  title_en TEXT NOT NULL,
  title_ar TEXT NOT NULL,
  items TEXT,
  amount REAL,
  note TEXT,
  has_photo INTEGER NOT NULL DEFAULT 0,
  needs_confirm INTEGER NOT NULL DEFAULT 0,
  track_hash TEXT NOT NULL,
  client_key TEXT,
  ip_hash TEXT,
  task_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gqr_req_room ON guest_qr_requests(room, kind, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_gqr_req_client ON guest_qr_requests(room, client_key);
CREATE TABLE IF NOT EXISTS guest_qr_photos (
  request_id INTEGER PRIMARY KEY,
  mime TEXT NOT NULL,
  data_uri TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
-- Guest ratings (1-5 stars + optional text), one per completed request.
-- PRIVATE: read only through the management functions below (Owner / Admin
-- and Manager). No task, notification, audit or staff screen copies the
-- stars or the text.
CREATE TABLE IF NOT EXISTS guest_qr_ratings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL UNIQUE,
  task_id INTEGER,
  room INTEGER NOT NULL,
  dept TEXT NOT NULL,
  grp TEXT NOT NULL,
  kind TEXT NOT NULL,
  stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment TEXT,
  ip_hash TEXT,
  created_at INTEGER NOT NULL,
  ack_by TEXT,
  ack_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_gqr_rating_time ON guest_qr_ratings(created_at);
CREATE TABLE IF NOT EXISTS guest_qr_scans (
  room INTEGER NOT NULL,
  day TEXT NOT NULL,
  scans INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (room, day)
);
`);

// Coffee Shop order payment (2026-11), guarded ALTERs — older rows have none (confirm-by-phone orders).
//   pay_method: ONLINE (Lite, paid before the order reaches the Coffee Shop) | ON_DELIVERY (cash / card at the door) | ROOM (charge to room)
//   pay_status: ONLINE → AWAITING_PAYMENT, PAID, EXPIRED · ON_DELIVERY → COLLECT, PAID_CASH, PAID_CARD · ROOM → TO_POST, POSTED
for(const [col, type] of [['pay_method', 'TEXT'], ['pay_status', 'TEXT'], ['pay_link_id', 'INTEGER'], ['pay_done_by', 'TEXT'], ['pay_done_at', 'INTEGER']]){
  if(!db.prepare('PRAGMA table_info(guest_qr_requests)').all().some(c => c.name === col)) db.exec(`ALTER TABLE guest_qr_requests ADD COLUMN ${col} ${type}`);
}

const ACTOR = 'guest-qr';
const clock = { offsetMs: 0, now(){ return Date.now() + this.offsetMs; } };
const enabled = () => process.env.GUEST_QR_ENABLED === '1';
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const genToken = () => crypto.randomBytes(18).toString('base64url');           // 24 chars, 144 bits
const dayRiyadh = (t) => new Date(t + 3 * 3600000).toISOString().slice(0, 10);
const fail = (code, error, extra) => Object.assign({ error, code }, extra || {});

/* ---------------------------------------------------------------- catalog
   Guest-facing services, built from the Hotel Ops task types guests can
   actually ask for (shared-data.js TASK_TYPES: Room Cleaning, Extra Towels,
   Extra Pillow, Extra Linen, Housekeeping, Lost & Found, AC / Electrical /
   Plumbing / Water / TV / Internet problems, Maintenance, Guest Complaint,
   Other). Each item lands in that task type's normal department queue with
   its normal SLA. Internal types (Room Check, Checkout Check, deliveries,
   recurring work) and anything HR / leave / roster / payroll are NOT here.
   Complaints carry the Guest Complaint Log category (complaints.js).
   This list is QR-only: the WhatsApp catalog (wa_catalog, max 10 rows per
   WhatsApp list) is left untouched. */
const SERVICES = [
  // key, dept, en, ar, desc_en, desc_ar, task_type, priority, field, complaint_category
  ['hk_clean', 'Housekeeping', 'Room cleaning', 'تنظيف الغرفة', 'Full room service', 'تنظيف كامل للغرفة', 'Room Cleaning', 'Normal', 'note'],
  ['hk_towels', 'Housekeeping', 'Extra towels', 'مناشف إضافية', 'Bath and hand towels', 'مناشف حمام ويد', 'Extra Towels', 'Normal', 'note'],
  ['hk_pillow', 'Housekeeping', 'Extra pillows', 'وسائد إضافية', 'Soft or firm pillow', 'وسادة ناعمة أو صلبة', 'Extra Pillow', 'Normal', 'note'],
  ['hk_blanket', 'Housekeeping', 'Extra blanket', 'بطانية إضافية', 'Warm blanket', 'بطانية دافئة', 'Extra Linen', 'Normal', 'note'],
  ['hk_linen', 'Housekeeping', 'Change bed linen', 'تغيير البياضات', 'Fresh bed sheets', 'شراشف سرير نظيفة', 'Extra Linen', 'Normal', 'note'],
  ['hk_water', 'Housekeeping', 'Drinking water', 'مياه شرب', 'Bottled water', 'مياه معبأة', 'Housekeeping', 'Normal', 'note'],
  ['hk_tissue', 'Housekeeping', 'Bathroom tissue', 'مناديل الحمام', 'Toilet and facial tissue', 'ورق الحمام والمناديل', 'Housekeeping', 'Normal', 'note'],
  ['hk_toiletries', 'Housekeeping', 'Bathroom amenities', 'مستلزمات الحمام', 'Soap, shampoo, dental kit', 'صابون، شامبو، أدوات أسنان', 'Housekeeping', 'Normal', 'note'],
  ['hk_trash', 'Housekeeping', 'Trash collection', 'جمع النفايات', 'We empty the bins', 'إفراغ سلال النفايات', 'Housekeeping', 'Normal', 'note'],
  ['hk_laundry', 'Laundry', 'Laundry pickup only', 'استلام الغسيل فقط', 'We collect your bag; staff count the items', 'نستلم الحقيبة ويقوم الموظف بعدّ القطع', 'Laundry Service', 'Normal', 'note'],
  ['hk_lost', 'Housekeeping', 'Report a lost item', 'الإبلاغ عن غرض مفقود', 'Tell us what you lost', 'أخبرنا بما فقدته', 'Lost & Found', 'Normal', 'note-required'],
  ['hk_other', 'Housekeeping', 'Other housekeeping request', 'طلب آخر للتدبير المنزلي', 'Describe what you need', 'اكتب ما تحتاجه', 'Housekeeping', 'Normal', 'note-required'],
  ['mt_ac', 'Maintenance', 'Air conditioner', 'المكيف', 'Not cooling, noisy or leaking', 'لا يبرد، صوت مرتفع أو تسريب', 'AC Problem', 'Urgent', 'note'],
  ['mt_tv', 'Maintenance', 'Television', 'التلفاز', 'No signal or remote issue', 'لا توجد إشارة أو مشكلة في الريموت', 'TV Problem', 'Normal', 'note'],
  ['mt_wifi', 'Maintenance', 'Wi-Fi', 'الواي فاي', 'Cannot connect or slow', 'لا يمكن الاتصال أو بطيء', 'Internet / Wi-Fi Problem', 'Normal', 'note'],
  ['mt_light', 'Maintenance', 'Lighting', 'الإنارة', 'A light is not working', 'إنارة لا تعمل', 'Electrical Problem', 'Normal', 'note'],
  ['mt_power', 'Maintenance', 'Electrical / sockets', 'الكهرباء / المقابس', 'No power or a socket not working', 'انقطاع الكهرباء أو مقبس لا يعمل', 'Electrical Problem', 'Urgent', 'note'],
  ['mt_water', 'Maintenance', 'Bathroom / plumbing', 'الحمام / السباكة', 'Toilet, drain, shower, hot water', 'المرحاض، التصريف، الدش، الماء الساخن', 'Plumbing Problem', 'Normal', 'note'],
  ['mt_leak', 'Maintenance', 'Water leakage', 'تسريب مياه', 'Water leaking in the room', 'تسريب مياه في الغرفة', 'Water Problem', 'Urgent', 'note'],
  ['mt_door', 'Maintenance', 'Door lock / key card', 'قفل الباب / البطاقة', 'Door or key card problem', 'مشكلة في الباب أو البطاقة', 'Maintenance', 'Urgent', 'note'],
  ['mt_furniture', 'Maintenance', 'Furniture', 'الأثاث', 'Broken chair, table, wardrobe…', 'كرسي أو طاولة أو خزانة تالفة…', 'Maintenance', 'Normal', 'note'],
  ['mt_other', 'Maintenance', 'Other maintenance issue', 'مشكلة صيانة أخرى', 'Describe the problem', 'اكتب المشكلة', 'Maintenance', 'Normal', 'note-required'],
  ['rc_desk', 'Reception', 'Front desk assistance', 'مساعدة مكتب الاستقبال', 'A receptionist will help you', 'سيساعدك موظف الاستقبال', 'Other', 'Normal', 'note'],
  ['rc_luggage', 'Reception', 'Luggage assistance', 'المساعدة بالأمتعة', 'Porter to your room', 'حمل الأمتعة من غرفتك', 'Other', 'Normal', 'note'],
  ['rc_wakeup', 'Reception', 'Wake-up call', 'مكالمة إيقاظ', 'Choose a time', 'اختر الوقت', 'Other', 'Normal', 'time'],
  ['rc_taxi', 'Reception', 'Taxi assistance', 'المساعدة في طلب سيارة أجرة', 'Tell us the time and destination', 'أخبرنا بالوقت والوجهة', 'Other', 'Normal', 'note-required'],
  ['rc_room', 'Reception', 'Room enquiry', 'استفسار عن الغرفة', 'Extend stay, room change, billing', 'تمديد الإقامة، تغيير الغرفة، الفاتورة', 'Other', 'Normal', 'note-required'],
  ['rc_late', 'Reception', 'Late check-out request', 'طلب مغادرة متأخرة', 'Subject to availability', 'حسب التوفر', 'Other', 'Normal', 'note'],
  ['rc_general', 'Reception', 'General assistance', 'مساعدة عامة', 'Ask Reception anything', 'اسأل الاستقبال عن أي شيء', 'Other', 'Normal', 'note'],
  ['rc_call', 'Reception', 'Please call my room', 'يرجى الاتصال بغرفتي', 'Reception will phone you', 'سيتصل بك الاستقبال', 'Other', 'Normal', null],
  ['cp_cleanliness', 'Reception', 'Room cleanliness', 'نظافة الغرفة', 'The room was not clean', 'الغرفة لم تكن نظيفة', 'Guest Complaint', 'Urgent', 'note', 'Cleanliness'],
  ['cp_staff', 'Reception', 'Staff service', 'خدمة الموظفين', 'Service or behaviour', 'الخدمة أو التعامل', 'Guest Complaint', 'Urgent', 'note', 'Staff Behavior'],
  ['cp_noise', 'Reception', 'Noise', 'الإزعاج', 'Noise in or near the room', 'ضوضاء في الغرفة أو بالقرب منها', 'Guest Complaint', 'Urgent', 'note', 'Noise'],
  ['cp_ac', 'Reception', 'Air conditioning', 'التكييف', 'Room too hot or too cold', 'الغرفة حارة أو باردة جداً', 'Guest Complaint', 'Urgent', 'note', 'Air Conditioning'],
  ['cp_mt_delay', 'Reception', 'Maintenance delay', 'تأخر الصيانة', 'A repair is taking too long', 'إصلاح يستغرق وقتاً طويلاً', 'Guest Complaint', 'Urgent', 'note', 'Maintenance Delay'],
  ['cp_hk_delay', 'Reception', 'Housekeeping delay', 'تأخر التدبير المنزلي', 'A housekeeping request is late', 'طلب التدبير المنزلي متأخر', 'Guest Complaint', 'Urgent', 'note', 'Housekeeping Delay'],
  ['cp_complaint', 'Reception', 'Other complaint', 'شكوى أخرى', 'Tell us what went wrong', 'أخبرنا بما حدث', 'Guest Complaint', 'Urgent', 'note-required', 'Other'],
];
const isComplaint = (key) => /^cp_/.test(key);
const DEPT_FALLBACK = { Housekeeping: 'Housekeeping', Maintenance: 'Maintenance', 'Coffee Shop': 'Room Service Delivery', Laundry: 'Housekeeping', Reception: 'Other' };

/* ---------------------------------------------------------------- Coffee Shop menu
   DEMO MENU — sample items, prices and availability for the prototype only.
   The real NAS Coffee Shop menu, prices and availability are NOT confirmed,
   so this list is used only when the server runs with GUEST_QR_DEMO_MENU=1
   (tests / browser preview). Without it the guest page keeps the existing
   Coffee Shop items from the Hotel Ops catalog (wa_catalog) — nothing here
   reaches production by itself.
   Prices are VAT-inclusive (Saudi VAT 15 %, to be confirmed by Accounts). */
const VAT_RATE = 0.15;
// The NAS Coffee Shop's own categories (as in the POS): Hot, Cold, Breakfast,
// Sandwiches, Snacks. The older demo categories stay (4th field = legacy) so earlier rows and the WhatsApp
// fallback items keep working; they are not offered for new items.
const MENU_CATS = [
  ['hot', 'Hot Drinks', 'المشروبات الساخنة'], ['cold', 'Cold Drinks', 'المشروبات الباردة'], ['breakfast', 'Breakfast', 'الإفطار'],
  ['coffee', 'Coffee', 'القهوة', 1], ['tea', 'Tea', 'الشاي', 1], ['drinks', 'Drinks', 'المشروبات', 1], ['juice', 'Juice', 'العصائر', 1], ['bakery', 'Bakery', 'المخبوزات', 1],
  ['sandwiches', 'Sandwiches', 'السندويشات'], ['snacks', 'Snacks', 'الوجبات الخفيفة'],
];
/* The real NAS Coffee Shop menu, exactly as in the hotel POS (Jaras · Coffee
   Shop, Nov 2026): name and VAT-inclusive price. Loaded into the menu manager
   only when the Owner presses "Load NAS Coffee Shop menu" (menuLoadPos) —
   never automatically. Photos: public/guest/menu/<key>.jpg (Unsplash License,
   see CREDITS.md there). */
const POS_MENU = [
  // key, cat, en, ar, price (SAR incl. VAT)
  ['cfm_espresso', 'hot', 'Espresso', 'إسبريسو', 10],
  ['cfm_americano', 'hot', 'Americano', 'أمريكانو', 12],
  ['cfm_hot_v60', 'hot', 'Hot V60', 'في 60 حار', 16],
  ['cfm_cappuccino', 'hot', 'Cappuccino', 'كابتشينو', 16],
  ['cfm_latte', 'hot', 'Latte', 'لاتيه', 16],
  ['cfm_spanish_latte', 'hot', 'Spanish Latte', 'سبانش لاتيه', 18],
  ['cfm_flat_white', 'hot', 'Flat White', 'فلات وايت', 16],
  ['cfm_macchiato', 'hot', 'Macchiato', 'ماكياتو', 12],
  ['cfm_cortado', 'hot', 'Cortado', 'كورتادو', 12],
  ['cfm_turkish_coffee', 'hot', 'Turkish Coffee', 'قهوة تركية', 10],
  ['cfm_english_tea', 'hot', 'English Tea', 'شاي إنجليزي', 8],
  ['cfm_green_tea', 'hot', 'Green Tea', 'شاي أخضر', 8],
  ['cfm_ginger_tea', 'hot', 'Ginger Tea', 'شاي بالزنجبيل', 8],
  ['cfm_hot_milk', 'hot', 'Hot Milk', 'حليب ساخن', 8],
  ['cfm_tea_milk', 'hot', 'Tea with Milk', 'شاي بالحليب', 10],
  ['cfm_english_tea_dallah', 'hot', 'English Tea Dallah', 'دلة شاي إنجليزي', 15],
  ['cfm_saudi_coffee_dallah', 'hot', 'Saudi Coffee Dallah', 'دلة قهوة سعودية', 20],
  ['cfm_large_saudi_coffee', 'hot', 'Large Saudi Coffee', 'قهوة سعودية كبيرة', 30],
  ['cfm_iced_v60', 'cold', 'Iced V60', 'في 60 مثلج', 16],
  ['cfm_iced_latte', 'cold', 'Iced Latte', 'آيس لاتيه', 16],
  ['cfm_iced_spanish_latte', 'cold', 'Iced Spanish Latte', 'آيس سبانش لاتيه', 16],
  ['cfm_iced_americano', 'cold', 'Iced Americano', 'آيس أمريكانو', 12],
  ['cfm_iced_macchiato', 'cold', 'Iced Macchiato', 'آيس ماكياتو', 16],
  ['cfm_iced_mocha', 'cold', 'Iced Mocha', 'آيس موكا', 18],
  ['cfm_iced_chocolate', 'cold', 'Iced Chocolate', 'شوكولاتة مثلجة', 18],
  ['cfm_iced_hibiscus', 'cold', 'Iced Hibiscus Tea', 'شاي الكركديه المثلج', 18],
  ['cfm_mojito', 'cold', 'Mojito', 'موهيتو', 18],
  ['cfm_orange_juice', 'cold', 'Orange Juice', 'عصير برتقال', 18],
  ['cfm_red_bull', 'cold', 'Red Bull', 'ريد بُل', 15],
  ['cfm_code_red', 'cold', 'Code Red', 'كود ريد', 10],
  ['cfm_moussy', 'cold', 'Moussy', 'موسي', 8],
  ['cfm_barbican', 'cold', 'Barbican', 'باربيكان', 8],
  ['cfm_perrier', 'cold', 'Perrier Water', 'مياه بيرييه', 10],
  ['cfm_pepsi', 'cold', 'Pepsi', 'بيبسي', 5],
  ['cfm_7up', 'cold', '7 Up', 'سفن أب', 5],
  ['cfm_mirinda', 'cold', 'Mirinda', 'ميرندا', 5],
  ['cfm_iced_tea', 'cold', 'Iced Tea', 'شاي مثلج', 5],
  ['cfm_nova_water', 'cold', 'Nova Water', 'مياه نوفا', 5],
  ['cfm_small_water', 'cold', 'Small Water', 'مياه صغيرة', 2],
  ['cfm_pancake', 'breakfast', 'Pancake', 'بان كيك', 8],
  ['cfm_waffles', 'breakfast', 'Waffles', 'وافل', 8],
  ['cfm_breakfast_package', 'breakfast', 'Breakfast Package', 'باقة الإفطار', 30],
  ['cfm_corn_flakes', 'breakfast', 'Corn Flakes with Milk', 'كورن فليكس بالحليب', 15],
  ['cfm_boiled_egg', 'breakfast', 'Boiled Egg', 'بيض مسلوق', 10],
  ['cfm_tandoori_chicken', 'sandwiches', 'Tandoori Chicken Sandwich', 'ساندويتش دجاج تندوري', 16],
  ['cfm_three_cheese', 'sandwiches', 'Three Cheese', 'ساندويتش ثلاثة أجبان', 16],
  ['cfm_tuna', 'sandwiches', 'Tuna', 'ساندويتش تونة', 16],
  ['cfm_halloumi', 'sandwiches', 'Halloumi', 'ساندويتش حلومي', 16],
  ['cfm_smoked_turkey', 'sandwiches', 'Smoked Turkey', 'ساندويتش تيركي مدخن', 16],
  ['cfm_mexican', 'sandwiches', 'Mexican', 'ساندويتش مكسيكي', 16],
  ['cfm_chicken_shawarma', 'sandwiches', 'Chicken Shawarma', 'شاورما دجاج', 16],
  ['cfm_falafel', 'sandwiches', 'Falafel', 'ساندويتش فلافل', 16],
  ['cfm_pringles', 'snacks', 'Pringles', 'برينجلز', 8],
  ['cfm_sunflower_seeds', 'snacks', 'Sunflower Seeds', 'بذور دوار الشمس', 12],
  ['cfm_croissant', 'snacks', 'Croissant', 'كرواسون', 5],
  ['cfm_cookies', 'snacks', 'Cookies', 'كوكيز', 8],
  ['cfm_snickers', 'snacks', 'Snickers', 'سنيكرز', 4],
  ['cfm_bounty', 'snacks', 'Bounty', 'باونتي', 5],
  ['cfm_mms', 'snacks', 'M&M’s', 'إم آند إمز', 5],
  ['cfm_kitkat', 'snacks', 'KitKat', 'كيت كات', 4],
  ['cfm_maltesers', 'snacks', 'Maltesers', 'مالتيزرز', 4],
  ['cfm_twix', 'snacks', 'Twix', 'تويكس', 4],
  ['cfm_fitness_bar', 'snacks', 'Fitness Bar', 'فيتنس بار', 5],
  ['cfm_baja_mix', 'snacks', 'Baja Mix', 'باجة مكس', 18],
  ['cfm_mini_cookies', 'snacks', 'Mini Cookies', 'ميني كوكيز', 6],
];
const DEMO_MENU = [
  // key, cat, en, ar, desc_en, desc_ar, price, available, photo
  ['cf_espresso', 'coffee', 'Espresso', 'إسبريسو', 'Rich single shot', 'جرعة مركّزة غنية', 10, 1, 1],
  ['cf_americano', 'coffee', 'Americano', 'أمريكانو', 'Espresso with hot water', 'إسبريسو مع ماء ساخن', 12, 1, 0],
  ['cf_cappuccino', 'coffee', 'Cappuccino', 'كابتشينو', 'Espresso, steamed milk, deep foam', 'إسبريسو مع حليب ورغوة كثيفة', 16, 1, 1],
  ['cf_latte', 'coffee', 'Latte', 'لاتيه', 'Smooth espresso with milk', 'إسبريسو ناعم مع الحليب', 16, 1, 1],
  ['cf_spanish', 'coffee', 'Spanish latte', 'سبانش لاتيه', 'Latte with sweetened condensed milk', 'لاتيه مع الحليب المكثف المحلى', 18, 1, 0],
  ['cf_mocha', 'coffee', 'Mocha', 'موكا', 'Espresso, chocolate and milk', 'إسبريسو مع الشوكولاتة والحليب', 18, 1, 0],
  ['cf_arabic', 'coffee', 'Arabic coffee', 'قهوة عربية', 'With cardamom, served with dates', 'بالهيل، تقدم مع التمر', 12, 1, 1],
  ['cf_karak', 'tea', 'Karak tea', 'شاي كرك', 'Spiced milk tea', 'شاي بالحليب والبهارات', 9, 1, 0],
  ['cf_tea', 'tea', 'Black tea', 'شاي أسود', 'Classic tea, fresh mint on request', 'شاي كلاسيكي، نعناع عند الطلب', 8, 1, 1],
  ['cf_green', 'tea', 'Green tea', 'شاي أخضر', 'Light and refreshing', 'خفيف ومنعش', 9, 1, 0],
  ['cf_hotchoc', 'drinks', 'Hot chocolate', 'شوكولاتة ساخنة', 'Creamy cocoa with milk', 'كاكاو كريمي بالحليب', 16, 1, 0],
  ['cf_iced_latte', 'drinks', 'Iced latte', 'لاتيه مثلج', 'Espresso and cold milk over ice', 'إسبريسو وحليب بارد مع الثلج', 18, 1, 0],
  ['cf_soft', 'drinks', 'Soft drink', 'مشروب غازي', 'Can — flavour confirmed by phone', 'علبة — يتم تأكيد النكهة هاتفياً', 6, 1, 0],
  ['cf_juice', 'juice', 'Fresh orange juice', 'عصير برتقال طازج', 'Freshly squeezed', 'معصور طازجاً', 15, 1, 1],
  ['cf_lemonmint', 'juice', 'Lemon mint', 'ليمون بالنعناع', 'Fresh lemon blended with mint', 'ليمون طازج مع النعناع', 14, 1, 0],
  ['cf_mango', 'juice', 'Mango juice', 'عصير مانجو', 'Fresh mango', 'مانجو طازجة', 15, 0, 0],
  ['cf_croissant', 'bakery', 'Croissant', 'كرواسون', 'Butter croissant', 'كرواسون بالزبدة', 9, 1, 1],
  ['cf_choc_croissant', 'bakery', 'Chocolate croissant', 'كرواسون بالشوكولاتة', 'Filled with chocolate', 'محشو بالشوكولاتة', 11, 1, 0],
  ['cf_muffin', 'bakery', 'Blueberry muffin', 'مافن التوت الأزرق', 'Baked daily', 'يخبز يومياً', 10, 0, 0],
  ['cf_cookies', 'bakery', 'Cookies (2 pcs)', 'كوكيز (قطعتان)', 'Chocolate chip', 'برقائق الشوكولاتة', 8, 1, 0],
  ['cf_sandwich', 'sandwiches', 'Club sandwich', 'كلوب ساندويتش', 'Chicken, egg, lettuce, tomato, fries', 'دجاج، بيض، خس، طماطم، بطاطس', 24, 1, 1],
  ['cf_chicken', 'sandwiches', 'Chicken sandwich', 'ساندويتش دجاج', 'Grilled chicken, garlic sauce', 'دجاج مشوي مع صوص الثوم', 22, 1, 0],
  ['cf_cheese', 'sandwiches', 'Cheese sandwich', 'ساندويتش جبن', 'Toasted, mixed cheese', 'محمص بالأجبان المشكلة', 16, 1, 0],
  ['cf_halloumi', 'sandwiches', 'Halloumi sandwich', 'ساندويتش حلومي', 'Grilled halloumi, tomato, rocket', 'حلومي مشوي، طماطم، جرجير', 18, 1, 0],
  ['cf_fruit', 'snacks', 'Fresh fruit cup', 'كوب فواكه طازجة', 'Seasonal fruit', 'فواكه موسمية', 14, 1, 0],
  ['cf_nuts', 'snacks', 'Mixed nuts', 'مكسرات مشكلة', 'Roasted, lightly salted', 'محمصة وقليلة الملح', 10, 1, 0],
  ['cf_chips', 'snacks', 'Potato chips', 'رقائق البطاطس', 'Classic salted', 'مملحة كلاسيكية', 5, 1, 0],
];
const demoMenuOn = () => process.env.GUEST_QR_DEMO_MENU === '1';
// Existing Hotel Ops coffee items (wa_catalog) mapped to a menu category.
const WA_CAT = { cf_espresso: 'coffee', cf_latte: 'coffee', cf_cappuccino: 'coffee', cf_arabic: 'coffee', cf_tea: 'tea', cf_juice: 'juice', cf_croissant: 'bakery', cf_sandwich: 'sandwiches' };
const PHOTO_KEYS = new Set(DEMO_MENU.filter(m => m[8]).map(m => m[0]).concat(POS_MENU.map(m => m[0])));

/* ---------------------------------------------------------------- Laundry price list
   Same model as the Coffee Shop menu (guest_menu, shop='laundry'): Owner /
   Admin edits items and prices and publishes; Manager and Laundry staff mark
   items available / unavailable. DEMO prices only — guests see the price list
   only once the Owner publishes it (or with GUEST_QR_DEMO_MENU=1 in tests /
   preview). Until then the guest app offers "Laundry pickup only".
   Prices are VAT-inclusive, per piece. Orders are confirmed by phone; staff
   count the items at pickup. */
const LAUNDRY_CATS = [
  ['wash_iron', 'Wash & Iron', 'غسيل وكي'], ['iron', 'Iron only', 'كي فقط'], ['dry_clean', 'Dry Clean', 'تنظيف جاف'],
];
const LAUNDRY_GARMENTS = [
  // key, en, ar, wash&iron, iron, dry clean (demo SAR, VAT incl.; null = not offered)
  ['tshirt', 'T-shirt', 'تي شيرت', 8, 4, null],
  ['shirt', 'Shirt', 'قميص', 10, 5, 14],
  ['trousers', 'Trousers', 'بنطلون', 10, 5, 14],
  ['jeans', 'Jeans', 'جينز', 12, 6, null],
  ['thobe', 'Thobe', 'ثوب', 14, 7, 20],
  ['shemagh', 'Shemagh / Ghutra', 'شماغ / غترة', 8, 5, 12],
  ['abaya', 'Abaya', 'عباية', 16, 8, 22],
  ['dress', 'Dress', 'فستان', 16, 8, 25],
  ['jacket', 'Jacket / Blazer', 'جاكيت / بليزر', null, 10, 28],
  ['suit', 'Suit (2 pieces)', 'بدلة (قطعتان)', null, 15, 40],
  ['shorts', 'Shorts', 'شورت', 7, 4, null],
  ['underwear', 'Underwear', 'ملابس داخلية', 4, null, null],
  ['socks', 'Socks (pair)', 'جوارب (زوج)', 4, null, null],
  ['pyjamas', 'Pyjamas (set)', 'بيجامة (طقم)', 12, 6, null],
];
const DEMO_LAUNDRY = [];
LAUNDRY_GARMENTS.forEach(g => [['wash_iron', 3, 'wi'], ['iron', 4, 'ir'], ['dry_clean', 5, 'dc']].forEach(([cat, i, sfx]) => {
  if(g[i] != null) DEMO_LAUNDRY.push(['ld_' + g[0] + '_' + sfx, cat, g[1], g[2], '', '', g[i], 1, 0]);
}));
const SHOPS = {
  coffee: { dept: 'Coffee Shop', cats: MENU_CATS, demo: DEMO_MENU, pub: 'menu_published', perm: 'menu.coffee', prefix: 'cf_', taskType: 'Room Service Delivery', order: 'coffee_order' },
  laundry: { dept: 'Laundry', cats: LAUNDRY_CATS, demo: DEMO_LAUNDRY, pub: 'laundry_published', perm: 'menu.laundry', prefix: 'ld_', taskType: 'Laundry Service', order: 'laundry_order' },
};
const shopOf = (s) => SHOPS[s] ? s : 'coffee';
const ORDER_SHOP = { coffee_order: 'coffee', laundry_order: 'laundry' };

/* Coffee Shop menu manager (Ops → Coffee Shop Menu). The menu lives in
   guest_menu, seeded once from DEMO_MENU (every row flagged demo=1).
   What guests see:
   - menu PUBLISHED by the Owner  → this table (real menu, no demo banner);
   - not published + GUEST_QR_DEMO_MENU=1 (tests / preview) → this table, labelled DEMO;
   - otherwise → the existing Hotel Ops coffee items (wa_catalog), unchanged.
   Owner / Admin edits items, prices, photos and publishes; Owner / Admin,
   Manager and Coffee Shop staff can mark items available / sold out.
   Nothing is ever hard-deleted — items are hidden (active=0). */
db.exec(`
CREATE TABLE IF NOT EXISTS guest_menu (
  key TEXT PRIMARY KEY,
  cat TEXT NOT NULL,
  title_en TEXT NOT NULL,
  title_ar TEXT NOT NULL,
  desc_en TEXT NOT NULL DEFAULT '',
  desc_ar TEXT NOT NULL DEFAULT '',
  price REAL NOT NULL,
  available INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  photo_mime TEXT,
  photo_data TEXT,
  photo_ver INTEGER NOT NULL DEFAULT 0,
  demo INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER,
  updated_by TEXT
);
CREATE TABLE IF NOT EXISTS guest_qr_settings (key TEXT PRIMARY KEY, value TEXT);
`);
// guest_menu.shop: added via guarded ALTER (Laundry, 2026-10). Existing rows are the Coffee Shop menu.
if(!db.prepare('PRAGMA table_info(guest_menu)').all().some(c => c.name === 'shop')){
  db.exec("ALTER TABLE guest_menu ADD COLUMN shop TEXT NOT NULL DEFAULT 'coffee'");
}
(function seedMenu(){
  const ins = db.prepare('INSERT OR IGNORE INTO guest_menu (key,cat,title_en,title_ar,desc_en,desc_ar,price,available,active,sort_order,demo,shop) VALUES (?,?,?,?,?,?,?,?,1,?,1,?)');
  for(const [shop, cfg] of Object.entries(SHOPS)){
    if(db.prepare('SELECT COUNT(*) n FROM guest_menu WHERE shop=?').get(shop).n) continue;
    cfg.demo.forEach((m, i) => ins.run(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], i * 10, shop));
  }
})();
const getSetting = (k) => { const r = db.prepare('SELECT value FROM guest_qr_settings WHERE key=?').get(k); return r ? r.value : null; };
const setSetting = (k, v) => db.prepare('INSERT INTO guest_qr_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v == null ? null : String(v));
const menuPublished = (shop) => getSetting(SHOPS[shopOf(shop)].pub) === '1';
const menuFromDb = (shop) => menuPublished(shop) || demoMenuOn();

function waCoffee(){
  try{ return db.prepare("SELECT * FROM wa_catalog WHERE active=1 AND dept='Coffee Shop' ORDER BY sort_order").all(); }
  catch(e){ return []; }   // WhatsApp module not loaded (e.g. isolated test)
}
// photoUrl needs the room token (uploaded photos are served under /api/guest/<token>/…).
function menuItems(token, shop = 'coffee'){
  const dept = SHOPS[shop].dept;
  if(menuFromDb(shop)){
    const demo = !menuPublished(shop);
    return db.prepare('SELECT * FROM guest_menu WHERE active=1 AND shop=? ORDER BY sort_order, key').all(shop).map(r => ({
      key: r.key, dept, shop, cat: r.cat, en: r.title_en, ar: r.title_ar, descEn: r.desc_en, descAr: r.desc_ar, price: r.price, available: !!r.available,
      photoUrl: r.photo_data ? (token ? `/api/guest/${token}/menu-photo/${r.key}?v=${r.photo_ver}` : null) : (PHOTO_KEYS.has(r.key) ? `/guest/menu/${r.key}.jpg` : null), demo }));
  }
  if(shop !== 'coffee') return [];
  return waCoffee().map(r => ({ key: r.key, dept: 'Coffee Shop', shop: 'coffee', cat: WA_CAT[r.key] || 'drinks', en: r.title_en, ar: r.title_ar,
    descEn: r.desc_en || '', descAr: r.desc_ar || '', price: r.price, available: true, photoUrl: PHOTO_KEYS.has(r.key) ? `/guest/menu/${r.key}.jpg` : null, demo: false }));
}
function catalog(token){
  const items = SERVICES.map(e => ({ key: e[0], dept: e[1], en: e[2], ar: e[3], descEn: e[4], descAr: e[5], taskType: e[6], priority: e[7],
    price: null, field: e[8], complaint: isComplaint(e[0]), complaintCategory: e[9] || null }));
  for(const shop of Object.keys(SHOPS))
    for(const m of menuItems(token, shop)) items.push(Object.assign({ taskType: SHOPS[shop].taskType, priority: 'Normal', field: 'note', complaint: false }, m));
  return items;
}
const round2 = (n) => Math.round(n * 100) / 100;
function vatSplit(total){ const vat = round2(total * VAT_RATE / (1 + VAT_RATE)); return { subtotal: round2(total - vat), vat, total: round2(total) }; }
function hotelInfo(){
  try{
    return db.prepare('SELECT key, title_en, title_ar, body_en, body_ar FROM wa_hotel_info WHERE active=1 ORDER BY sort_order').all()
      .map(r => ({ key: r.key, en: r.title_en, ar: r.title_ar, bodyEn: r.body_en, bodyAr: r.body_ar }));
  }catch(e){ return []; }
}

/* ---------------------------------------------------------------- tokens */
function ensureTokens(){
  const rooms = db.prepare('SELECT number FROM rooms ORDER BY number').all();
  const ins = db.prepare('INSERT OR IGNORE INTO guest_qr (room, token, created_at) VALUES (?,?,?)');
  for(const r of rooms) ins.run(r.number, genToken(), clock.now());
}
ensureTokens();

function resolve(token){
  if(typeof token !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(token)) return fail(404, 'This QR code is not recognised. Please contact Reception.');
  const q = db.prepare('SELECT * FROM guest_qr WHERE token=?').get(token);
  if(!q) return fail(404, 'This QR code is not recognised. Please contact Reception.');
  if(!q.enabled) return fail(410, 'This QR code is currently switched off. Please contact Reception.');
  const room = db.prepare('SELECT enabled FROM rooms WHERE number=?').get(q.room);
  if(!room || !room.enabled) return fail(410, 'This room is not currently active. Please contact Reception.');
  return { qr: q };
}

/* ---------------------------------------------------------------- limits */
const hits = new Map();   // key -> [timestamps]
function over(key, max, windowMs){
  const now = clock.now();
  const arr = (hits.get(key) || []).filter(t => now - t < windowMs);
  hits.set(key, arr);
  return arr.length >= max;
}
function record(key){ const arr = hits.get(key) || []; arr.push(clock.now()); hits.set(key, arr); }
function limited(key, max, windowMs){ if(over(key, max, windowMs)) return true; record(key); return false; }
// Hotel Wi-Fi puts every guest behind ONE public address, so the per-address
// limits are generous; the per-room limit (one QR token) is the real guard.
const LIMITS = { perRoom: [6, 10 * 60000], perIp: [60, 10 * 60000], scansPerIp: [300, 10 * 60000], dupWindowMs: 15 * 60000 };
// Forget idle limiter keys so the map cannot grow without bound (every
// address / room ever seen would otherwise stay in memory forever).
const HITS_TTL_MS = 60 * 60000;
function sweepHits(){
  const now = clock.now();
  for(const [k, arr] of hits){ if(!arr.length || now - arr[arr.length - 1] > HITS_TTL_MS) hits.delete(k); }
}
setInterval(sweepHits, 10 * 60000).unref();
// Guest photos are stored in the database, so cap them: a leaked room QR must
// never be able to fill the disk that Hotel Ops itself runs on (the
// production volume is 500 MB). Per room per day, per day for the hotel, and
// a hard total for all guest photos ever stored.
const mbEnv = (name, dflt) => Math.round((Number(process.env[name]) > 0 ? Number(process.env[name]) : dflt) * 1024 * 1024);
const PHOTO_CAPS = { perRoomPerDay: 5, bytesPerDay: mbEnv('GUEST_QR_PHOTO_BUDGET_MB', 25), bytesTotal: mbEnv('GUEST_QR_PHOTO_TOTAL_MB', 100) };
function photoBudgetOk(room, size, now){
  const since = now - 86400000;
  const roomN = db.prepare('SELECT COUNT(*) n FROM guest_qr_photos p JOIN guest_qr_requests g ON g.id=p.request_id WHERE g.room=? AND p.created_at>?').get(room, since).n;
  if(roomN >= PHOTO_CAPS.perRoomPerDay) return false;
  const day = db.prepare('SELECT COALESCE(SUM(LENGTH(data_uri)),0) b FROM guest_qr_photos WHERE created_at>?').get(since).b;
  if(day + size > PHOTO_CAPS.bytesPerDay) return false;
  const total = db.prepare('SELECT COALESCE(SUM(LENGTH(data_uri)),0) b FROM guest_qr_photos').get().b;
  return total + size <= PHOTO_CAPS.bytesTotal;
}

/* ---------------------------------------------------------------- status */
function statusOf(r, task){
  if(!task){
    if(r.pay_status === 'AWAITING_PAYMENT') return { code: 'AWAITING_PAYMENT' };
    if(r.pay_status === 'EXPIRED' || r.pay_status === 'FAILED') return { code: 'CANCELLED' };
    return { code: 'SENT' };
  }
  if(task.status === 'COMPLETED') return { code: 'COMPLETED', at: task.completed_at };
  if(task.status === 'CANCELLED') return { code: 'CANCELLED' };
  if(task.status === 'IN_PROGRESS' || task.status === 'ACCEPTED') return { code: 'IN_PROGRESS', at: task.accepted_at || task.started_at };
  return { code: r.needs_confirm ? 'AWAITING_CONFIRMATION' : 'SENT' };
}
// Guest-side view of ONE request (only ever returned to the browser holding
// its tracking key). Includes that guest's own star rating, never anyone else's.
function publicReq(r){
  const task = r.task_id ? db.prepare('SELECT status, accepted_at, started_at, completed_at FROM tasks WHERE id=?').get(r.task_id) : null;
  const s = statusOf(r, task);
  const rt = db.prepare('SELECT stars, created_at FROM guest_qr_ratings WHERE request_id=?').get(r.id);
  return Object.assign({
    ref: r.ref, room: r.room, dept: r.dept, kind: r.kind, titleEn: r.title_en, titleAr: r.title_ar,
    items: r.items ? JSON.parse(r.items) : null, amount: r.amount, note: r.note, hasPhoto: !!r.has_photo,
    needsConfirm: !!r.needs_confirm, status: s.code, createdAt: r.created_at,
    acceptedAt: task ? (task.accepted_at || task.started_at || null) : null, completedAt: task ? task.completed_at : null,
    rating: rt ? { stars: rt.stars, at: rt.created_at } : null,
    canRate: !rt && s.code === 'COMPLETED' && clock.now() - r.created_at <= TRACK_DAYS * 86400000,
    pay: payInfo(r)
  }, r.amount != null && ORDER_SHOP[r.kind] ? vatSplit(r.amount) : {});
}
// The guest's own view of how the order is paid. The Lite page link is only
// given while the order is still waiting for payment.
function payInfo(r){
  if(!r.pay_method) return null;
  const l = r.pay_link_id ? PAYMENTS.getLink(r.pay_link_id) : null;
  return { method: r.pay_method, status: r.pay_status, paidAt: r.pay_status === 'PAID' || r.pay_status === 'PAID_CASH' || r.pay_status === 'PAID_CARD' || r.pay_status === 'POSTED' ? r.pay_done_at : null,
    url: r.pay_status === 'AWAITING_PAYMENT' && l && l.status === 'ACTIVE' ? l.hosted_url : null, expiresAt: l && r.pay_status === 'AWAITING_PAYMENT' ? l.expires_at : null };
}

/* ---------------------------------------------------------------- ratings */
const TRACK_DAYS = 3;
const LOW_STARS = 2;
const GROUPS = ['Housekeeping', 'Maintenance', 'Coffee Shop', 'Laundry', 'Reception', 'Complaints'];
const groupOf = (r) => isComplaint(r.kind) ? 'Complaints' : (GROUPS.includes(r.dept) ? r.dept : 'Reception');

function rate(token, body, ip){
  const r0 = resolve(token); if(r0.error) return r0;
  const ipHash = sha('ip:' + ip).slice(0, 24);
  if(limited('rate:' + ipHash, 30, 10 * 60000)) return fail(429, 'Please wait a few minutes.');
  const ref = typeof body.ref === 'string' ? body.ref : '', key = typeof body.key === 'string' ? body.key : '';
  const r = db.prepare('SELECT * FROM guest_qr_requests WHERE ref=? AND room=?').get(ref, r0.qr.room);
  // Same answer for "no such request", "other room" and "wrong key": nothing leaks.
  if(!r || r.track_hash !== sha(key) || clock.now() - r.created_at > TRACK_DAYS * 86400000) return fail(404, 'Request not found.');
  const stars = Number(body.stars);
  if(!Number.isInteger(stars) || stars < 1 || stars > 5) return fail(400, 'Please choose 1 to 5 stars.');
  const task = r.task_id ? db.prepare('SELECT status FROM tasks WHERE id=?').get(r.task_id) : null;
  if(!task || task.status !== 'COMPLETED') return fail(409, 'You can rate this request once it is completed.');
  const comment = cleanText(body.comment, 500) || null;
  const now = clock.now();
  let id;
  try{
    id = Number(db.prepare(`INSERT INTO guest_qr_ratings (request_id,task_id,room,dept,grp,kind,stars,comment,ip_hash,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(r.id, r.task_id, r.room, r.dept, groupOf(r), r.kind, stars, comment, ipHash, now).lastInsertRowid);
  }catch(e){
    if(/UNIQUE/i.test(String(e.message))) return fail(409, 'This request has already been rated. Thank you!', { alreadyRated: true });
    throw e;
  }
  if(stars <= LOW_STARS){
    // Management only; the message names the request, never the guest's text.
    const msg = `Low guest rating ${stars}★ · ${r.ref} · Room ${r.room} · ${groupOf(r)}`;
    for(const role of PERMS.rolesWith('guest_feedback.view')) NOTIFY.notifyRole(role, 'guest_low_rating', msg, { refType: 'guest_feedback', refId: id, severity: 'high' });
  }
  return { ok: true, request: publicReq(r) };
}

/* ---------------------------------------------------------------- management feedback
   Every read of guest_qr_ratings goes through feedback()/ackRating(), which
   refuse any user whose role lacks guest_feedback.view (Owner / Admin and
   Manager by default) — the rule lives in the data layer, not only in the
   screen or the route. Low-rating alerts go to the same roles. */
const isMgmt = (u) => PERMS.can(u, 'guest_feedback.view');
function feedback(user, q = {}){
  if(!isMgmt(user)) return fail(403, 'Guest feedback is visible to Owner / Admin and Manager only.');
  const now = clock.now();
  const to = Number(q.to) > 0 ? Number(q.to) : now;
  const from = Number(q.from) > 0 ? Number(q.from) : to - 30 * 86400000;
  if(from > to) return fail(400, 'Invalid date range.');
  const grp = GROUPS.includes(q.dept) ? q.dept : null;
  const room = Number(q.room) > 0 ? Number(q.room) : null;
  let where = 'x.created_at>=? AND x.created_at<=?'; const args = [from, to];
  if(grp){ where += ' AND x.grp=?'; args.push(grp); }
  if(room){ where += ' AND x.room=?'; args.push(room); }
  const rows = db.prepare(`SELECT x.*, g.ref, g.title_en, t.completed_at FROM guest_qr_ratings x JOIN guest_qr_requests g ON g.id=x.request_id
    LEFT JOIN tasks t ON t.id=x.task_id WHERE ${where} ORDER BY x.created_at DESC`).all(...args);
  const avg = (list) => list.length ? round2(list.reduce((s, r) => s + r.stars, 0) / list.length) : null;
  const breakdown = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }; rows.forEach(r => breakdown[r.stars]++);
  // Completed Guest QR tasks in the same range (by completion time) vs. how many were rated.
  let cw = `g.task_id=t.id AND t.status='COMPLETED' AND t.completed_at>=? AND t.completed_at<=?`; const cargs = [from, to];
  if(room){ cw += ' AND g.room=?'; cargs.push(room); }
  const completedRows = db.prepare(`SELECT g.id, g.kind, g.dept FROM guest_qr_requests g JOIN tasks t ON ${cw}`).all(...cargs)
    .filter(r => !grp || groupOf(r) === grp);
  const ratedIds = new Set(db.prepare('SELECT request_id FROM guest_qr_ratings').all().map(r => r.request_id));
  const ratedOfCompleted = completedRows.filter(r => ratedIds.has(r.id)).length;
  const byDept = GROUPS.map(d => { const l = rows.filter(r => r.grp === d);
    return { dept: d, avg: avg(l), count: l.length, low: l.filter(r => r.stars <= LOW_STARS).length,
      completed: completedRows.filter(r => groupOf(r) === d).length }; });
  const roomMap = new Map();
  rows.forEach(r => { const m = roomMap.get(r.room) || []; m.push(r); roomMap.set(r.room, m); });
  const rooms = [...roomMap.entries()].map(([rm, l]) => ({ room: rm, avg: avg(l), count: l.length, low: l.filter(r => r.stars <= LOW_STARS).length, last: l[0].created_at }))
    .sort((a, b) => (a.avg - b.avg) || (b.count - a.count) || (a.room - b.room));
  const dayMap = new Map();
  rows.forEach(r => { const d = dayRiyadh(r.created_at); const m = dayMap.get(d) || []; m.push(r); dayMap.set(d, m); });
  const daily = [...dayMap.entries()].map(([day, l]) => ({ day, avg: avg(l), count: l.length })).sort((a, b) => a.day < b.day ? -1 : 1);
  const item = (r) => ({ id: r.id, ref: r.ref, taskId: r.task_id, room: r.room, dept: r.grp, service: r.title_en, stars: r.stars, comment: r.comment,
    createdAt: r.created_at, completedAt: r.completed_at, ackBy: r.ack_by, ackAt: r.ack_at });
  return {
    range: { from, to }, filter: { dept: grp, room },
    summary: { avg: avg(rows), total: rows.length, withComment: rows.filter(r => r.comment).length, low: rows.filter(r => r.stars <= LOW_STARS).length,
      lowOpen: rows.filter(r => r.stars <= LOW_STARS && !r.ack_at).length, completed: completedRows.length, ratedOfCompleted,
      rateRate: completedRows.length ? round2(ratedOfCompleted / completedRows.length * 100) : null },
    byDept, breakdown, rooms, daily,
    low: rows.filter(r => r.stars <= LOW_STARS).map(item),
    comments: rows.filter(r => r.comment).map(item),
    history: rows.slice(0, 300).map(item),
  };
}
function ackRating(user, id){
  if(!isMgmt(user)) return fail(403, 'Guest feedback is visible to Owner / Admin and Manager only.');
  const r = db.prepare('UPDATE guest_qr_ratings SET ack_by=?, ack_at=? WHERE id=? AND ack_at IS NULL').run(user.id, clock.now(), Number(id));
  if(!r.changes) return fail(404, 'Not found or already followed up.');
  try{ AUDIT.logAudit(user.id, 'guest_feedback.follow_up', 'guest_feedback', String(id), null); }catch(e){}
  return { ok: true };
}

/* ---------------------------------------------------------------- create */
function cleanText(s, max){ return String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max); }
const PHOTO_MIME = ['image/jpeg', 'image/png', 'image/webp'];
const PHOTO_MAX = Math.round(2.5 * 1024 * 1024 * 4 / 3);   // ~2.5 MB file as a data URI

function createRequest(token, body, ip){
  const r0 = resolve(token); if(r0.error) return r0;
  const qr = r0.qr, room = qr.room, now = clock.now();
  const ipHash = sha('ip:' + ip).slice(0, 24);
  // Only requests that are actually created count towards the limits.
  if(over('room:' + room, ...LIMITS.perRoom) || over('ip:' + ipHash, ...LIMITS.perIp))
    return fail(429, 'Too many requests from this room. Please wait a few minutes or call Reception.');
  // Cheap guard against scripted floods of invalid calls from one address.
  if(limited('bad:' + ipHash, 200, 10 * 60000)) return fail(429, 'Please wait a few minutes.');

  const clientKey = cleanText(body.clientKey, 64);
  if(!/^[A-Za-z0-9_-]{8,64}$/.test(clientKey)) return fail(400, 'Invalid request.');
  // Replay / double-tap: the same clientKey returns the original request.
  const again = db.prepare('SELECT * FROM guest_qr_requests WHERE room=? AND client_key=?').get(room, clientKey);
  if(again) return { request: publicReq(again), duplicate: true, replay: true };

  const cat = catalog();
  let kind, dept, titleEn, titleAr, items = null, amount = null, taskTypeName, priority, needsConfirm = 0, complaintCategory = null, payMethod = null, payStatus = null;
  const note = cleanText(body.note, 500);

  const orderShop = ORDER_SHOP[body.kind];
  if(orderShop){
    const shopCfg = SHOPS[orderShop];
    if(!Array.isArray(body.items) || !body.items.length || body.items.length > 20) return fail(400, 'Choose at least one item.');
    const lines = [];
    for(const it of body.items){
      const c = cat.find(x => x.key === (it && it.key) && x.shop === orderShop);
      const qty = Number(it && it.qty);
      if(!c || !Number.isInteger(qty) || qty < 1 || qty > 10) return fail(400, 'Invalid menu item or quantity.');
      if(!c.available) return fail(409, `${c.en} is not available right now.`, { unavailable: c.key });
      if(lines.some(l => l.key === c.key)) return fail(400, 'Invalid menu item or quantity.');
      lines.push({ key: c.key, en: c.en, ar: c.ar, qty, price: c.price, line: round2((c.price || 0) * qty), cat: orderShop === 'laundry' ? c.cat : undefined });
    }
    const total = lines.reduce((s, l) => s + l.line, 0);
    const maxPieces = orderShop === 'laundry' ? 40 : 20;
    if(lines.reduce((s, l) => s + l.qty, 0) > maxPieces) return fail(400, orderShop === 'laundry' ? 'That is a large laundry order — please call Reception.' : 'That is a large order — please call the Coffee Shop.');
    kind = shopCfg.order; dept = shopCfg.dept; items = lines; amount = Math.round(total * 100) / 100;
    if(orderShop === 'laundry'){ titleEn = 'Laundry order'; titleAr = 'طلب غسيل'; }
    else { titleEn = 'Coffee Shop order'; titleAr = 'طلب من المقهى'; }
    taskTypeName = shopCfg.taskType; priority = 'Normal'; needsConfirm = 1;
    // How the guest pays (Coffee Shop only, and only once the real menu is published):
    // ONLINE (Lite) · ON_DELIVERY (cash / card) · ROOM (charge to room, posted in Jaras by Reception / Accounts).
    if(orderShop === 'coffee' && body.payMethod !== undefined && body.payMethod !== null){
      if(!menuPublished('coffee')) return fail(409, 'Payment options are not available yet. Please call the Coffee Shop.');
      if(!PAY_METHODS.includes(body.payMethod)) return fail(400, 'Choose how you would like to pay.');
      if(body.payMethod === 'ONLINE' && !onlinePayOk()) return fail(409, 'Online payment is not available right now. Please choose another option.', { payUnavailable: true });
      payMethod = body.payMethod; payStatus = PAY_START[payMethod];
      if(payMethod === 'ONLINE') needsConfirm = 0;   // prepaid: no phone call needed before preparing
    }
  } else {
    const c = cat.find(x => x.key === body.kind && !x.shop);
    if(!c) return fail(400, 'Unknown service.');
    if(c.field === 'note-required' && note.length < 3) return fail(400, 'Please describe the request.');
    if(c.field === 'time' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.time || ''))) return fail(400, 'Please choose a wake-up time.');
    kind = c.key; dept = c.dept; titleEn = c.en; titleAr = c.ar; taskTypeName = c.taskType; priority = c.priority;
    if(c.complaint){ titleEn = 'Complaint: ' + c.en; titleAr = 'شكوى: ' + c.ar; complaintCategory = c.complaintCategory; }
    if(c.field === 'time') items = { time: body.time };
  }

  // Photo (complaints and maintenance only)
  let photo = null;
  if(body.photo){
    if(!(isComplaint(kind) || dept === 'Maintenance')) return fail(400, 'A photo can only be added to a complaint or maintenance request.');
    const m = /^data:(image\/(?:jpeg|png|webp));base64,[A-Za-z0-9+/=]+$/.exec(String(body.photo));
    if(!m || !PHOTO_MIME.includes(m[1])) return fail(400, 'The photo must be a JPG, PNG or WEBP image.');
    if(body.photo.length > PHOTO_MAX) return fail(413, 'The photo is too large (max 2.5 MB).');
    if(!photoBudgetOk(room, body.photo.length, now)) return fail(429, 'Photo limit reached for today. Please send the request without a photo or call Reception.', { photoLimit: true });
    photo = { mime: m[1], data: body.photo };
  }

  // Duplicate: same room + same service still open in the last 15 minutes.
  if(!orderShop){
    const d = db.prepare(`SELECT g.* FROM guest_qr_requests g LEFT JOIN tasks t ON t.id=g.task_id
      WHERE g.room=? AND g.kind=? AND g.created_at>? AND (t.status IS NULL OR t.status NOT IN ('COMPLETED','CANCELLED')) ORDER BY g.id DESC LIMIT 1`)
      .get(room, kind, now - LIMITS.dupWindowMs);
    if(d) return fail(409, 'This request was already sent and our team is on it.', { duplicateRef: d.ref });
  }

  const typeRow = CONFIG.findEnabledTaskType(taskTypeName) || CONFIG.findEnabledTaskType(DEPT_FALLBACK[dept]);
  if(!typeRow) return fail(503, 'This service is not available right now. Please call Reception.');

  const trackKey = crypto.randomBytes(18).toString('base64url');
  let id, taskId = null, ref;
  db.exec('BEGIN');
  try{
    id = Number(db.prepare(`INSERT INTO guest_qr_requests (room,qr_version,dept,kind,title_en,title_ar,items,amount,note,has_photo,needs_confirm,track_hash,client_key,ip_hash,created_at,pay_method,pay_status)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(room, qr.version, typeRow.category, kind, titleEn, titleAr, items ? JSON.stringify(items) : null, amount, note || null,
      photo ? 1 : 0, needsConfirm, sha(trackKey), clientKey, ipHash, now, payMethod, payStatus).lastInsertRowid);
    ref = `NAS-${room}-${String(id).padStart(4, '0')}`;
    db.prepare('UPDATE guest_qr_requests SET ref=? WHERE id=?').run(ref, id);
    // An order paid online reaches the Coffee Shop only once Lite says it is paid (onPayLink).
    if(payMethod !== 'ONLINE') taskId = insertTask(reqById(id), typeRow, priority, complaintCategory, now);
    if(photo) db.prepare('INSERT INTO guest_qr_photos (request_id,mime,data_uri,created_at) VALUES (?,?,?,?)').run(id, photo.mime, photo.data, now);
    db.prepare(`INSERT INTO guest_qr_scans (room,day,scans,requests) VALUES (?,?,0,1) ON CONFLICT(room,day) DO UPDATE SET requests=requests+1`).run(room, dayRiyadh(now));
    db.exec('COMMIT');
  }catch(e){ db.exec('ROLLBACK'); throw e; }
  if(taskId) notifyTask(reqById(id), typeRow, taskId, priority);
  record('room:' + room); record('ip:' + ipHash);
  const row = reqById(id);
  return { request: publicReq(row), trackKey };
}
const reqById = (id) => db.prepare('SELECT * FROM guest_qr_requests WHERE id=?').get(id);
const PAY_METHODS = ['ONLINE', 'ON_DELIVERY', 'ROOM'];
const PAY_START = { ONLINE: 'AWAITING_PAYMENT', ON_DELIVERY: 'COLLECT', ROOM: 'TO_POST' };
// Online payment needs Lite connected; GUEST_PAY_ONLINE=0 switches only this option off.
const onlinePayOk = () => PAYMENTS.isConnected() && process.env.GUEST_PAY_ONLINE !== '0';

// The staff task text for a request (built from the stored row, so a task
// created later — after an online payment — reads exactly the same).
function taskLines(r, extra){
  const orderShop = ORDER_SHOP[r.kind];
  const items = r.items ? JSON.parse(r.items) : null;
  const lines = [`[Guest QR ${r.ref}] ${r.title_en}`];
  if(orderShop){
    const catName = (k) => { const c = SHOPS[orderShop].cats.find(x => x[0] === k); return c ? c[1] : ''; };
    items.forEach(l => lines.push(`${l.qty} × ${l.en}${orderShop === 'laundry' && l.cat ? ' (' + catName(l.cat) + ')' : ''}${l.price != null ? ' @ ' + l.price + ' = ' + l.line + ' SAR' : ''}`));
    const v = vatSplit(r.amount);
    lines.push(`Total ${v.total} SAR incl. VAT ${v.vat} SAR (subtotal ${v.subtotal} SAR)${menuPublished(orderShop) ? '' : (menuFromDb(orderShop) ? (orderShop === 'coffee' ? ' — DEMO MENU PRICES' : ' — DEMO PRICES') : (orderShop === 'coffee' ? ' — menu prices not yet confirmed' : ' — prices not yet confirmed'))}.`);
    if(r.pay_method === 'ONLINE') lines.push(`PAID ONLINE ✓ ${v.total} SAR via Lite${extra && extra.linkRef ? ' (' + extra.linkRef + ')' : ''}. Prepare and deliver to Room ${r.room} — nothing to collect.`);
    else if(r.pay_method === 'ON_DELIVERY') lines.push(`PAY ON DELIVERY: collect ${v.total} SAR (cash or card). Call Room ${r.room} to confirm before preparing, then tap "Paid – cash" or "Paid – card" in this task.`);
    else if(r.pay_method === 'ROOM') lines.push(`CHARGE TO ROOM ${r.room}: call the room to confirm before preparing. Reception / Accounts post ${v.total} SAR to Room ${r.room} in Jaras and tap "Posted in Jaras".`);
    else if(orderShop === 'laundry') lines.push(`STAFF: call Room ${r.room} to confirm, collect the laundry and count the pieces. No payment or room charge has been made.`);
    else lines.push(`STAFF CONFIRMATION REQUIRED: call Room ${r.room} to confirm before preparing. No payment or room charge has been made.`);
  }
  if(items && items.time) lines.push(`Wake-up time: ${items.time}`);
  if(r.note) lines.push(`Guest note: ${r.note}`);
  if(r.has_photo) lines.push('Guest attached a photo (Guest QR request).');
  lines.push('Source: room QR code — the guest identity is NOT verified.');
  return lines;
}
// Inside the caller's transaction.
function insertTask(r, typeRow, priority, complaintCategory, now, extra){
  const taskId = Number(db.prepare(`INSERT INTO tasks (room,type,dept,priority,description,status,created_by,created_at,guest_request_category)
    VALUES (?,?,?,?,?,'NEW',?,?,?)`).run(r.room, typeRow.name, typeRow.category, priority === 'Urgent' ? 'Urgent' : 'Normal', taskLines(r, extra).join('\n').slice(0, 2000), ACTOR, now, 'Guest QR').lastInsertRowid);
  // Guest Complaint Log category (complaints.js) — column exists once that module has loaded.
  if(complaintCategory){ try{ db.prepare('UPDATE tasks SET complaint_category=? WHERE id=?').run(complaintCategory, taskId); }catch(e){} }
  db.prepare('UPDATE guest_qr_requests SET task_id=? WHERE id=?').run(taskId, r.id);
  return taskId;
}
function notifyTask(r, typeRow, taskId, priority){
  NOTIFY.notifyRole(typeRow.category, 'guest_qr_request', `Guest QR ${r.ref}: ${r.title_en} · Room ${r.room}${r.pay_method === 'ONLINE' ? ' · PAID online' : r.needs_confirm ? ' · confirm by phone' : ''}`,
    { refType: 'task', refId: taskId, severity: priority === 'Urgent' ? 'high' : 'normal' });
  if(isComplaint(r.kind)) NOTIFY.notifyRole('Owner / Admin', 'guest_qr_request', `Guest complaint ${r.ref} · Room ${r.room}`, { refType: 'task', refId: taskId, severity: 'high' });
  if(r.pay_method === 'ROOM') for(const role of PERMS.rolesWith('payments.room_charge')) if(role !== 'Owner / Admin')
    NOTIFY.notifyRole(role, 'guest_room_charge', `Room charge to post in Jaras: ${r.ref} · Room ${r.room} · ${vatSplit(r.amount).total} SAR`, { refType: 'task', refId: taskId, severity: 'normal' });
  try{ AUDIT.logAudit(ACTOR, 'guest_qr.request', 'task', String(taskId), `${r.ref} room ${r.room} ${r.kind}${r.pay_method ? ' ' + r.pay_method : ''}`); }catch(e){}
}

/* ---------------------------------------------------------------- online payment (Lite)
   createOrder: the HTTP route's wrapper — an ONLINE order also gets its Lite
   payment link (1 hour). Ops never takes the guest's word for "paid": the
   Payments module asks Lite, then onPayLink() sends the order to the Coffee
   Shop. If Lite cannot be reached the order is cancelled and the guest is
   asked to pick another option (its clientKey is freed so a retry is new). */
async function createOrder(token, body, ip, baseUrl){
  const r = createRequest(token, body, ip);
  if(r.error || r.replay) return r;
  const row = db.prepare('SELECT * FROM guest_qr_requests WHERE ref=?').get(r.request.ref);
  if(!row || row.pay_method !== 'ONLINE') return r;
  try{
    const link = await PAYMENTS.createInternal({ purpose: 'COFFEE_SHOP', amount: Math.round(row.amount * 100), guestName: `Room ${row.room} · Guest QR`, room: row.room,
      description: `NAS Coffee Shop · ${row.ref}`, expiresHours: 1, source: 'guest-qr', sourceId: row.id, redirectUrl: baseUrl ? baseUrl.replace(/\/+$/, '') + '/g/' + token : null });
    db.prepare('UPDATE guest_qr_requests SET pay_link_id=? WHERE id=?').run(link.id, row.id);
    return { request: publicReq(reqById(row.id)), trackKey: r.trackKey, payUrl: link.hosted_url };
  }catch(e){
    db.prepare(`UPDATE guest_qr_requests SET pay_status='FAILED', client_key=NULL WHERE id=?`).run(row.id);
    return fail(502, 'Online payment is not available right now. Please choose "Pay on delivery" or "Charge to my room".', { payUnavailable: true });
  }
}
async function onPayLink(l){
  if(!l || l.source !== 'guest-qr' || !l.source_id) return;
  const r = reqById(Number(l.source_id));
  if(!r || r.pay_method !== 'ONLINE' || r.pay_status !== 'AWAITING_PAYMENT' || r.pay_link_id !== l.id) return;
  const now = clock.now();
  if(l.status === 'PAID'){
    const typeRow = CONFIG.findEnabledTaskType(SHOPS.coffee.taskType) || CONFIG.findEnabledTaskType(DEPT_FALLBACK['Coffee Shop']) || { name: SHOPS.coffee.taskType, category: 'Coffee Shop' };
    let taskId = null;
    db.exec('BEGIN');
    try{
      if(db.prepare(`UPDATE guest_qr_requests SET pay_status='PAID', pay_done_at=? WHERE id=? AND pay_status='AWAITING_PAYMENT'`).run(l.paid_at || now, r.id).changes)
        taskId = insertTask(reqById(r.id), typeRow, 'Normal', null, now, { linkRef: l.ref });
      db.exec('COMMIT');
    }catch(e){ db.exec('ROLLBACK'); throw e; }
    if(taskId) notifyTask(reqById(r.id), typeRow, taskId, 'Normal');
  } else if(['EXPIRED', 'DISABLED', 'CANCELLED'].includes(l.status)){
    db.prepare(`UPDATE guest_qr_requests SET pay_status='EXPIRED', pay_done_at=? WHERE id=? AND pay_status='AWAITING_PAYMENT'`).run(now, r.id);
  }
}
PAYMENTS.onLinkChange(onPayLink);
// When the guest comes back from Lite's page, ask Lite at once (at most every 8 s per link).
async function refreshPending(token, list){
  const r0 = resolve(token); if(r0.error || !Array.isArray(list)) return;
  for(const x of list.slice(0, 30)){
    if(!x || typeof x.ref !== 'string' || typeof x.key !== 'string') continue;
    const r = db.prepare('SELECT * FROM guest_qr_requests WHERE ref=? AND room=?').get(x.ref, r0.qr.room);
    if(!r || r.track_hash !== sha(x.key) || r.pay_status !== 'AWAITING_PAYMENT' || !r.pay_link_id) continue;
    const l = PAYMENTS.getLink(r.pay_link_id);
    if(l && l.status === 'ACTIVE' && clock.now() - (l.last_checked_at || 0) > 8000){ try{ await PAYMENTS.refresh(l); }catch(e){} }
  }
}

/* ---------------------------------------------------------------- staff: how guest orders are paid
   Coffee Shop staff (payments.collect) mark cash / card taken at the door;
   Reception / Accounts (payments.room_charge) mark a room charge as posted in
   Jaras. Owner / Admin can do both. Every step is audited. */
const PAY_LABEL = { AWAITING_PAYMENT: 'Waiting for online payment', PAID: 'Paid online', EXPIRED: 'Online payment not completed', FAILED: 'Online payment failed',
  COLLECT: 'Collect on delivery', PAID_CASH: 'Paid – cash', PAID_CARD: 'Paid – card', TO_POST: 'Post to room in Jaras', POSTED: 'Posted in Jaras' };
const METHOD_LABEL = { ONLINE: 'Paid online (Lite)', ON_DELIVERY: 'Pay on delivery', ROOM: 'Charge to room' };
const canCollectPay = (u) => PERMS.can(u, 'payments.collect');
const canPostRoom = (u) => PERMS.can(u, 'payments.room_charge');
const canSeeOrders = (u) => canCollectPay(u) || canPostRoom(u) || PERMS.can(u, 'payments.view');
function isAssignee(u, taskId){
  if(!taskId) return false;
  const t = db.prepare('SELECT assigned_id FROM tasks WHERE id=?').get(taskId);
  if(t && t.assigned_id === u.id) return true;
  try{ return !!db.prepare('SELECT 1 FROM task_assignees WHERE task_id=? AND user_id=?').get(taskId, u.id); }catch(e){ return false; }
}
function staffOrder(r, u){
  const task = r.task_id ? db.prepare('SELECT status, assigned_id FROM tasks WHERE id=?').get(r.task_id) : null;
  const l = r.pay_link_id ? PAYMENTS.getLink(r.pay_link_id) : null;
  const by = r.pay_done_by ? db.prepare('SELECT name FROM users WHERE id=?').get(r.pay_done_by) : null;
  const items = r.items ? JSON.parse(r.items) : [];
  return { ref: r.ref, room: r.room, amount: r.amount, amountText: vatSplit(r.amount).total.toFixed(2), items: items.map(i => `${i.qty} × ${i.en}`).join(', '),
    method: r.pay_method, methodLabel: METHOD_LABEL[r.pay_method] || r.pay_method, status: r.pay_status, statusLabel: PAY_LABEL[r.pay_status] || r.pay_status,
    createdAt: r.created_at, taskId: r.task_id, taskStatus: task ? task.status : null, doneBy: by ? by.name : (r.pay_done_by || null), doneAt: r.pay_done_at,
    payLinkId: l ? l.id : null, payRef: l ? l.ref : null,
    canCollect: r.pay_status === 'COLLECT' && (canCollectPay(u) || isAssignee(u, r.task_id)), canPost: r.pay_status === 'TO_POST' && canPostRoom(u) };
}
function staffOrders(u, filter){
  if(!canSeeOrders(u)) return fail(403, 'Guest order payments are for Coffee Shop, Reception, Accounts and management.');
  const now = clock.now();
  const rows = filter === 'open'
    ? db.prepare(`SELECT * FROM guest_qr_requests WHERE kind='coffee_order' AND pay_status IN ('COLLECT','TO_POST') AND created_at > ? ORDER BY id DESC LIMIT 200`).all(now - 14 * 86400000)
    : db.prepare(`SELECT * FROM guest_qr_requests WHERE kind='coffee_order' AND pay_method IS NOT NULL AND pay_status != 'FAILED' AND created_at > ? ORDER BY id DESC LIMIT 200`).all(now - 3 * 86400000);
  const all = rows.map(r => staffOrder(r, u));
  return { orders: all, counts: { toPost: all.filter(o => o.status === 'TO_POST').length, collect: all.filter(o => o.status === 'COLLECT').length }, canPost: canPostRoom(u), canCollect: canCollectPay(u) };
}
function staffOrderForTask(u, taskId){
  const r = db.prepare(`SELECT * FROM guest_qr_requests WHERE task_id=? AND kind='coffee_order'`).get(Number(taskId));
  if(!r || !r.pay_method) return { order: null };
  if(!canSeeOrders(u) && !isAssignee(u, r.task_id) && u.department !== 'Coffee Shop') return { order: null };
  return { order: staffOrder(r, u) };
}
function staffMarkPaid(u, ref, action){
  const r = db.prepare(`SELECT * FROM guest_qr_requests WHERE ref=? AND kind='coffee_order'`).get(String(ref || ''));
  if(!r || !r.pay_method) return fail(404, 'Order not found.');
  const now = clock.now();
  let to;
  if(action === 'cash' || action === 'card'){
    if(!(canCollectPay(u) || isAssignee(u, r.task_id))) return fail(403, 'Only Coffee Shop, Reception or Accounts staff can mark a delivery payment.');
    if(r.pay_status !== 'COLLECT') return fail(409, 'This order is not waiting for payment on delivery.');
    to = action === 'cash' ? 'PAID_CASH' : 'PAID_CARD';
  } else if(action === 'posted'){
    if(!canPostRoom(u)) return fail(403, 'Only Reception or Accounts can confirm a room charge.');
    if(r.pay_status !== 'TO_POST') return fail(409, 'This order is not waiting to be posted to the room.');
    to = 'POSTED';
  } else return fail(400, 'Unknown action.');
  const ch = db.prepare('UPDATE guest_qr_requests SET pay_status=?, pay_done_by=?, pay_done_at=? WHERE id=? AND pay_status=?').run(to, u.id, now, r.id, r.pay_status).changes;
  if(!ch) return fail(409, 'Already updated by someone else.');
  try{ AUDIT.logAudit(u.id, to === 'POSTED' ? 'guest_order.room_charge_posted' : 'guest_order.paid_on_delivery', 'guest_order', r.ref, `${vatSplit(r.amount).total} SAR · Room ${r.room} · ${PAY_LABEL[to]}`); }catch(e){}
  return { order: staffOrder(reqById(r.id), u) };
}

function track(token, list){
  const r0 = resolve(token); if(r0.error) return r0;
  if(!Array.isArray(list) || list.length > 30) return fail(400, 'Invalid request.');
  const out = [];
  for(const x of list){
    if(!x || typeof x.ref !== 'string' || typeof x.key !== 'string') continue;
    const r = db.prepare('SELECT * FROM guest_qr_requests WHERE ref=? AND room=?').get(x.ref, r0.qr.room);
    // Wrong key, other room, or a request older than 3 days: simply not returned.
    if(!r || r.track_hash !== sha(x.key) || clock.now() - r.created_at > TRACK_DAYS * 86400000) continue;
    out.push(publicReq(r));
  }
  return { requests: out };
}

function session(token, ip){
  if(limited('scan:' + sha('ip:' + ip).slice(0, 24), ...LIMITS.scansPerIp)) return fail(429, 'Please wait a moment and try again.');
  const r0 = resolve(token); if(r0.error) return r0;
  const now = clock.now();
  db.prepare('UPDATE guest_qr SET scans=scans+1, last_scan_at=? WHERE room=?').run(now, r0.qr.room);
  db.prepare(`INSERT INTO guest_qr_scans (room,day,scans,requests) VALUES (?,?,1,0) ON CONFLICT(room,day) DO UPDATE SET scans=scans+1`).run(r0.qr.room, dayRiyadh(now));
  const cat = catalog(token).map(c => {
    const o = { key: c.key, dept: c.dept, en: c.en, ar: c.ar, descEn: c.descEn, descAr: c.descAr, price: c.price, field: c.field };
    if(c.complaint) o.complaint = true;
    if(c.shop) Object.assign(o, { shop: c.shop, cat: c.cat, available: c.available, photoUrl: c.photoUrl });
    return o;
  });
  const shopInfo = (shop) => ({ demo: !menuPublished(shop), vatRate: VAT_RATE, pricesIncludeVat: true,
    payMethods: shop === 'coffee' && menuPublished('coffee') ? PAY_METHODS.filter(m => m !== 'ONLINE' || onlinePayOk()) : [],
    categories: SHOPS[shop].cats.filter(m => cat.some(c => c.shop === shop && c.cat === m[0])).map(m => ({ key: m[0], en: m[1], ar: m[2] })) });
  return { room: r0.qr.room, catalog: cat, menu: shopInfo('coffee'), laundry: shopInfo('laundry'), info: hotelInfo(), hotel: { en: 'NAS Hotel', ar: 'فندق ناس', by: 'Defaf Hospitality' } };
}

/* ---------------------------------------------------------------- menu manager (Coffee Shop menu + Laundry price list)
   One set of rules for both lists (guest_menu.shop), now permissions
   (permissions.js) per list: menu.<shop>.edit (add, edit, photos),
   menu.<shop>.publish, menu.<shop>.availability. Defaults: Owner / Admin
   everything; Manager and the list's own staff (Coffee Shop / Laundry)
   availability only. */
const SHOP_LABEL = { coffee: 'Coffee Shop menu', laundry: 'Laundry price list' };
const canEditMenu = (u, shop = 'coffee') => PERMS.can(u, SHOPS[shopOf(shop)].perm + '.edit');
const canPublishMenu = (u, shop = 'coffee') => PERMS.can(u, SHOPS[shopOf(shop)].perm + '.publish');
const canToggleMenu = (u, shop = 'coffee') => PERMS.can(u, SHOPS[shopOf(shop)].perm + '.availability');
const canOpenMenu = (u, shop = 'coffee') => canToggleMenu(u, shop) || canEditMenu(u, shop) || canPublishMenu(u, shop);
const MENU_PHOTO_MAX = Math.round(1.5 * 1024 * 1024 * 4 / 3);   // ~1.5 MB file as a data URI (the screen shrinks photos first)
const menuRowByKey = (key) => db.prepare('SELECT * FROM guest_menu WHERE key=?').get(key);
function menuRow(r, withPhoto){
  return { key: r.key, shop: r.shop || 'coffee', cat: r.cat, en: r.title_en, ar: r.title_ar, descEn: r.desc_en, descAr: r.desc_ar, price: r.price, available: !!r.available, active: !!r.active,
    sort: r.sort_order, demo: !!r.demo, hasPhoto: !!r.photo_data, builtInPhoto: !r.photo_data && PHOTO_KEYS.has(r.key),
    photo: withPhoto ? (r.photo_data || null) : undefined, updatedAt: r.updated_at, updatedBy: r.updated_by };
}
function menuAdminList(user, shop = 'coffee'){
  shop = shopOf(shop); const cfg = SHOPS[shop];
  if(!canOpenMenu(user, shop)) return fail(403, shop === 'coffee' ? 'Coffee Shop menu is for Owner / Admin, Manager and Coffee Shop staff.' : 'The Laundry price list is for Owner / Admin, Manager and Laundry staff.');
  const pk = cfg.pub;
  const rows = db.prepare('SELECT * FROM guest_menu WHERE shop=? ORDER BY sort_order, key').all(shop);
  return { shop, published: menuPublished(shop), posMenu: shop === 'coffee' ? { items: POS_MENU.length, loaded: POS_MENU.every(m => rows.some(r => r.key === m[0])) } : undefined, publishedAt: Number(getSetting(pk + '_at')) || null, publishedBy: getSetting(pk + '_by'),
    demoPreview: demoMenuOn(), vatRate: VAT_RATE, categories: cfg.cats.filter(m => !m[3] || rows.some(r => r.cat === m[0] && r.active)).map(m => ({ key: m[0], en: m[1], ar: m[2] })),
    canEdit: canEditMenu(user, shop), canPublish: canPublishMenu(user, shop), canToggle: canToggleMenu(user, shop),
    items: rows.map(r => menuRow(r, true)) };
}
function validItem(b, partial, shop){
  const out = {};
  const txt = (v, min, max, label) => { const t = cleanText(v, max); if(t.length < min) throw fail(400, `${label} is required.`); return t; };
  try{
    if(!partial || b.en !== undefined) out.title_en = txt(b.en, 2, 60, 'English name');
    if(!partial || b.ar !== undefined){ out.title_ar = txt(b.ar, 2, 60, 'Arabic name'); if(!/[\u0600-\u06FF]/.test(out.title_ar)) throw fail(400, 'Arabic name must be in Arabic.'); }
    if(!partial || b.descEn !== undefined) out.desc_en = cleanText(b.descEn, 120);
    if(!partial || b.descAr !== undefined) out.desc_ar = cleanText(b.descAr, 120);
    if(!partial || b.price !== undefined){ const p = Number(b.price); if(!(p >= 0.5 && p <= 1000) || Math.abs(Math.round(p * 100) - p * 100) > 1e-6) throw fail(400, 'Price must be between 0.50 and 1000 SAR.'); out.price = p; }
    if(!partial || b.cat !== undefined){ if(!SHOPS[shop].cats.some(m => m[0] === b.cat)) throw fail(400, 'Unknown category.'); out.cat = b.cat; }
    if(b.active !== undefined) out.active = b.active ? 1 : 0;
    if(b.sort !== undefined){ const n = Number(b.sort); if(!Number.isInteger(n) || n < 0 || n > 100000) throw fail(400, 'Invalid order.'); out.sort_order = n; }
  }catch(e){ if(e && e.code) return e; throw e; }
  return { fields: out };
}
function menuSave(user, key, body){
  const row = menuRowByKey(key);
  const shop = row ? shopOf(row.shop) : 'coffee';
  if(!canEditMenu(user, shop)) return fail(403, `Only Owner / Admin can edit the ${SHOP_LABEL[shop]}.`);
  if(!row) return fail(404, 'Menu item not found.');
  const v = validItem(body || {}, true, shop); if(v.error) return v;
  const f = v.fields; if(!Object.keys(f).length) return fail(400, 'Nothing to change.');
  f.updated_at = clock.now(); f.updated_by = user.id;
  db.prepare(`UPDATE guest_menu SET ${Object.keys(f).map(k => k + '=?').join(',')} WHERE key=?`).run(...Object.values(f), key);
  const changes = Object.keys(v.fields).filter(k => !/^updated_/.test(k)).map(k => k === 'price' ? `price ${row.price}→${f.price}` : k).join(', ');
  try{ AUDIT.logAudit(user.id, 'guest_menu.edit', 'guest_menu', key, changes); }catch(e){}
  return { item: menuRow(menuRowByKey(key), true) };
}
function menuAdd(user, body){
  const shop = shopOf(body && body.shop);
  if(!canEditMenu(user, shop)) return fail(403, `Only Owner / Admin can edit the ${SHOP_LABEL[shop]}.`);
  const v = validItem(body || {}, false, shop); if(v.error) return v;
  const base = SHOPS[shop].prefix + (v.fields.title_en.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || 'item');
  let key = base, n = 2; while(menuRowByKey(key)) key = base + '_' + n++;
  const sort = (db.prepare('SELECT COALESCE(MAX(sort_order),0) m FROM guest_menu WHERE shop=? AND cat=?').get(shop, v.fields.cat).m || 0) + 1;
  db.prepare(`INSERT INTO guest_menu (key,cat,title_en,title_ar,desc_en,desc_ar,price,available,active,sort_order,demo,updated_at,updated_by,shop) VALUES (?,?,?,?,?,?,?,1,1,?,0,?,?,?)`)
    .run(key, v.fields.cat, v.fields.title_en, v.fields.title_ar, v.fields.desc_en, v.fields.desc_ar, v.fields.price, sort, clock.now(), user.id, shop);
  try{ AUDIT.logAudit(user.id, 'guest_menu.add', 'guest_menu', key, `${v.fields.title_en} ${v.fields.price} SAR`); }catch(e){}
  return { item: menuRow(menuRowByKey(key), true) };
}
function menuAvailability(user, key, available){
  const row = menuRowByKey(key);
  const shop = row ? shopOf(row.shop) : 'coffee';
  if(!canToggleMenu(user, shop)) return fail(403, shop === 'coffee' ? 'Only Owner / Admin, Manager or Coffee Shop staff can change availability.' : 'Only Owner / Admin, Manager or Laundry staff can change availability.');
  if(!row) return fail(404, 'Menu item not found.');
  db.prepare('UPDATE guest_menu SET available=?, updated_at=?, updated_by=? WHERE key=?').run(available ? 1 : 0, clock.now(), user.id, key);
  try{ AUDIT.logAudit(user.id, available ? 'guest_menu.available' : 'guest_menu.sold_out', 'guest_menu', key, null); }catch(e){}
  return { ok: true, available: !!available };
}
function menuPhoto(user, key, photo){
  const prow = menuRowByKey(key);
  if(!canEditMenu(user, prow ? prow.shop || 'coffee' : 'coffee')) return fail(403, 'Only Owner / Admin can change menu photos.');
  if(!prow) return fail(404, 'Menu item not found.');
  if(photo === null){
    db.prepare('UPDATE guest_menu SET photo_mime=NULL, photo_data=NULL, photo_ver=photo_ver+1, updated_at=?, updated_by=? WHERE key=?').run(clock.now(), user.id, key);
    try{ AUDIT.logAudit(user.id, 'guest_menu.photo_remove', 'guest_menu', key, null); }catch(e){}
    return { ok: true };
  }
  const m = /^data:(image\/(?:jpeg|png|webp));base64,[A-Za-z0-9+/=]+$/.exec(String(photo || ''));
  if(!m) return fail(400, 'The photo must be a JPG, PNG or WEBP image.');
  if(photo.length > MENU_PHOTO_MAX) return fail(413, 'The photo is too large (max 1.5 MB).');
  db.prepare('UPDATE guest_menu SET photo_mime=?, photo_data=?, photo_ver=photo_ver+1, updated_at=?, updated_by=? WHERE key=?').run(m[1], photo, clock.now(), user.id, key);
  try{ AUDIT.logAudit(user.id, 'guest_menu.photo', 'guest_menu', key, null); }catch(e){}
  return { ok: true };
}
// Publishing makes the edited list the real one for guests (no DEMO label).
// Owner / Admin only, with an explicit confirmation, and every visible item
// must have English + Arabic names and a price.
function menuPublish(user, on, confirm, shop = 'coffee'){
  shop = shopOf(shop); const pk = SHOPS[shop].pub;
  if(!canPublishMenu(user, shop)) return fail(403, `Only Owner / Admin can publish the ${SHOP_LABEL[shop]}.`);
  if(on){
    if(confirm !== 'PUBLISH') return fail(400, `Type PUBLISH to confirm the ${shop === 'coffee' ? 'menu' : 'price list'} and prices are final.`);
    const rows = db.prepare('SELECT * FROM guest_menu WHERE active=1 AND shop=?').all(shop);
    if(!rows.length) return fail(409, `The ${shop === 'coffee' ? 'menu' : 'price list'} has no visible items.`);
    if(rows.some(r => !(r.price > 0) || !r.title_en || !r.title_ar)) return fail(409, 'Every visible item needs English and Arabic names and a price.');
    db.prepare('UPDATE guest_menu SET demo=0 WHERE shop=?').run(shop);
    setSetting(pk, '1'); setSetting(pk + '_at', clock.now()); setSetting(pk + '_by', user.id);
  } else {
    setSetting(pk, '0');
  }
  try{ AUDIT.logAudit(user.id, on ? 'guest_menu.publish' : 'guest_menu.unpublish', 'guest_menu', shop === 'coffee' ? 'menu' : shop, null); }catch(e){}
  return { ok: true, published: menuPublished(shop) };
}
// "Load NAS Coffee Shop menu" (Owner / Admin, typed confirmation): adds the 65
// POS items (POS_MENU) with their prices and photos. While the menu is not yet
// published, every other Coffee Shop item is hidden from guests (active=0 —
// nothing is deleted; it can be shown again). On a published menu the new
// items are added hidden, so nothing changes for guests until the Owner shows
// them. Running it again adds only missing items and never overwrites edits.
function menuLoadPos(user, confirm){
  if(!canEditMenu(user, 'coffee') || !canPublishMenu(user, 'coffee')) return fail(403, 'Only Owner / Admin can load the NAS Coffee Shop menu.');
  if(confirm !== 'LOAD') return fail(400, `Type LOAD to add the ${POS_MENU.length} NAS Coffee Shop items.`);
  const published = menuPublished('coffee'), now = clock.now();
  const ins = db.prepare(`INSERT OR IGNORE INTO guest_menu (key,cat,title_en,title_ar,desc_en,desc_ar,price,available,active,sort_order,demo,updated_at,updated_by,shop)
    VALUES (?,?,?,?,'','',?,1,?,?,0,?,?,'coffee')`);
  let added = 0, hidden = 0;
  db.exec('BEGIN');
  try{
    POS_MENU.forEach((m, i) => { added += ins.run(m[0], m[1], m[2], m[3], m[4], published ? 0 : 1, 1000 + i * 10, now, user.id).changes; });
    if(!published) hidden = db.prepare(`UPDATE guest_menu SET active=0, updated_at=?, updated_by=? WHERE shop='coffee' AND active=1 AND substr(key,1,4) != 'cfm_'`).run(now, user.id).changes;
    db.exec('COMMIT');
  }catch(e){ db.exec('ROLLBACK'); throw e; }
  try{ AUDIT.logAudit(user.id, 'guest_menu.load_pos', 'guest_menu', 'menu', `${added} added, ${hidden} hidden${published ? ' (menu published: new items hidden)' : ''}`); }catch(e){}
  return { ok: true, added, hidden, published };
}
function menuPhotoFile(token, key){
  const r0 = resolve(token); if(r0.error) return r0;
  const r = db.prepare('SELECT photo_mime, photo_data, shop FROM guest_menu WHERE key=? AND active=1').get(key);
  if(!r || !menuFromDb(r.shop)) return fail(404, 'Not found.');
  if(!r.photo_data) return fail(404, 'Not found.');
  return { mime: r.photo_mime, buf: Buffer.from(r.photo_data.split(',')[1], 'base64') };
}

/* ---------------------------------------------------------------- admin */
function adminList(baseUrl){
  ensureTokens();
  const since = dayRiyadh(clock.now() - 29 * 86400000);
  return db.prepare('SELECT * FROM guest_qr ORDER BY room').all().map(q => {
    const s = db.prepare('SELECT COALESCE(SUM(scans),0) scans, COALESCE(SUM(requests),0) requests FROM guest_qr_scans WHERE room=? AND day>=?').get(q.room, since);
    return { room: q.room, url: baseUrl + '/g/' + q.token, enabled: !!q.enabled, version: q.version, scansTotal: q.scans, lastScanAt: q.last_scan_at,
      scans30: s.scans, requests30: s.requests, rotatedAt: q.rotated_at };
  });
}
function adminSetEnabled(actor, room, on){
  const r = db.prepare('UPDATE guest_qr SET enabled=? WHERE room=?').run(on ? 1 : 0, room);
  if(!r.changes) return fail(404, 'Room not found.');
  AUDIT.logAudit(actor, on ? 'guest_qr.enable' : 'guest_qr.disable', 'room', String(room), null);
  return { ok: true };
}
function adminRegenerate(actor, room){
  const r = db.prepare('UPDATE guest_qr SET token=?, version=version+1, rotated_at=?, rotated_by=? WHERE room=?').run(genToken(), clock.now(), actor, room);
  if(!r.changes) return fail(404, 'Room not found.');
  AUDIT.logAudit(actor, 'guest_qr.regenerate', 'room', String(room), null);
  return { ok: true };
}
// Same rule as the staff task list (GET /api/tasks): Owner / Admin, Manager
// and Reception see every task; department staff only their own department's
// unassigned tasks or tasks assigned to them; Accounts / others see none.
function canSeeTaskPhoto(u, taskId){
  if(!u) return false;
  if(PERMS.can(u, 'tasks.supervise') || PERMS.can(u, 'guest_qr.task_photos_all') || u.department === 'Reception') return true;
  if(!['Housekeeping', 'Maintenance', 'Coffee Shop', 'Laundry'].includes(u.department)) return false;
  const t = db.prepare('SELECT assigned_id, dept FROM tasks WHERE id=?').get(taskId);
  if(!t) return false;
  if(t.assigned_id === u.id) return true;
  let multi = false;
  try{ multi = !!db.prepare('SELECT 1 FROM task_assignees WHERE task_id=? LIMIT 1').get(taskId);
       if(db.prepare('SELECT 1 FROM task_assignees WHERE task_id=? AND user_id=?').get(taskId, u.id)) return true; }catch(e){}
  return !t.assigned_id && !multi && t.dept === u.department;
}
function photoFor(taskId){
  return db.prepare('SELECT p.mime, p.data_uri FROM guest_qr_photos p JOIN guest_qr_requests g ON g.id=p.request_id WHERE g.task_id=?').get(taskId) || null;
}

/* ---------------------------------------------------------------- routes */
// Client address for the guest limits. With TRUST_PROXY=1 the server's own
// clientIp() is used (unchanged). Without it — the production default — the
// socket address is Railway's edge proxy, i.e. ONE address for every guest,
// which would turn the per-address limits into hotel-wide limits. In that case
// take the LAST X-Forwarded-For entry: it is the one appended by the proxy in
// front of the app, so a guest cannot forge it by sending their own header.
function guestIpFrom(req, clientIp){
  if(process.env.TRUST_PROXY === '1') return clientIp(req);
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',').map(x => x.trim()).filter(Boolean);
  return fwd.length ? fwd[fwd.length - 1] : (req.socket && req.socket.remoteAddress) || 'unknown';
}

function register({ route, authenticate, sendJSON, readBody, clientIp: serverClientIp }){
  const clientIp = (req) => guestIpFrom(req, serverClientIp);
  const off = (res) => sendJSON(res, 404, { error: 'Not found.' });
  const send = (res, r, ok = 200) => r.error ? sendJSON(res, r.code || 400, r) : sendJSON(res, ok, r);
  const noStore = (res) => { try{ res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer'); }catch(e){} };

  // Where Lite sends the guest back after paying: the room page itself.
  const guestBase = (req) => process.env.GUEST_QR_BASE_URL || (process.env.GUEST_HOST ? 'https://' + process.env.GUEST_HOST : ((req.headers['x-forwarded-proto'] || 'http') + '://' + req.headers.host));
  route('GET', /^\/api\/guest\/([A-Za-z0-9_-]{16,64})\/session$/, async (req, res, p) => {
    if(!enabled()) return off(res);
    noStore(res); send(res, session(p[0], clientIp(req)));
  });
  route('POST', /^\/api\/guest\/([A-Za-z0-9_-]{16,64})\/requests$/, async (req, res, p) => {
    if(!enabled()) return off(res);
    noStore(res);
    const r = await createOrder(p[0], await readBody(req), clientIp(req), guestBase(req));
    send(res, r, r.replay ? 200 : 201);
  });
  route('POST', /^\/api\/guest\/([A-Za-z0-9_-]{16,64})\/track$/, async (req, res, p) => {
    if(!enabled()) return off(res);
    noStore(res);
    if(limited('track:' + sha('ip:' + clientIp(req)).slice(0, 24), 120, 10 * 60000)) return sendJSON(res, 429, { error: 'Please wait a moment.' });
    const b = await readBody(req);
    await refreshPending(p[0], b.requests);
    send(res, track(p[0], b.requests));
  });

  route('POST', /^\/api\/guest\/([A-Za-z0-9_-]{16,64})\/rate$/, async (req, res, p) => {
    if(!enabled()) return off(res);
    noStore(res);
    send(res, rate(p[0], await readBody(req), clientIp(req)), 201);
  });

  route('GET', /^\/api\/guest\/([A-Za-z0-9_-]{16,64})\/menu-photo\/([a-z0-9_]{2,40})$/, async (req, res, p) => {
    if(!enabled()) return off(res);
    const f = menuPhotoFile(p[0], p[1]);
    if(f.error) return sendJSON(res, f.code || 404, { error: f.error });
    res.writeHead(200, { 'Content-Type': f.mime, 'Content-Length': f.buf.length, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'", 'Referrer-Policy': 'no-referrer' });
    res.end(f.buf);
  });

  // ---- Coffee Shop menu manager (Owner / Admin edit; + Manager / Coffee Shop availability)
  const staff = (req, res) => { const a = authenticate(req); if(!a){ sendJSON(res, 401, { error: 'Not authenticated.' }); return null; } return a.user; };
  route('GET', /^\/api\/admin\/guest-menu$/, async (req, res) => { const u = staff(req, res); if(!u) return; noStore(res); send(res, menuAdminList(u, new URL(req.url, 'http://x').searchParams.get('shop') || 'coffee')); });
  route('POST', /^\/api\/admin\/guest-menu\/items$/, async (req, res) => { const u = staff(req, res); if(!u) return; send(res, menuAdd(u, await readBody(req)), 201); });
  route('PUT', /^\/api\/admin\/guest-menu\/items\/([a-z0-9_]{2,40})$/, async (req, res, p) => { const u = staff(req, res); if(!u) return; send(res, menuSave(u, p[0], await readBody(req))); });
  route('POST', /^\/api\/admin\/guest-menu\/items\/([a-z0-9_]{2,40})\/availability$/, async (req, res, p) => { const u = staff(req, res); if(!u) return; const b = await readBody(req); send(res, menuAvailability(u, p[0], !!b.available)); });
  route('POST', /^\/api\/admin\/guest-menu\/items\/([a-z0-9_]{2,40})\/photo$/, async (req, res, p) => { const u = staff(req, res); if(!u) return; const b = await readBody(req); send(res, menuPhoto(u, p[0], b.remove ? null : b.photo)); });
  // ---- Guest order payments (Coffee Shop): collect on delivery / room charge posted
  route('GET', /^\/api\/guest-orders$/, async (req, res) => { const u = staff(req, res); if(!u) return; noStore(res); send(res, staffOrders(u, new URL(req.url, 'http://x').searchParams.get('filter') || 'all')); });
  route('GET', /^\/api\/guest-orders\/by-task\/(\d+)$/, async (req, res, p) => { const u = staff(req, res); if(!u) return; noStore(res); send(res, staffOrderForTask(u, p[0])); });
  route('POST', /^\/api\/guest-orders\/(NAS-\d+-\d{4,})\/payment$/, async (req, res, p) => { const u = staff(req, res); if(!u) return; const b = await readBody(req); send(res, staffMarkPaid(u, p[0], b.action)); });
  route('POST', /^\/api\/admin\/guest-menu\/load-pos$/, async (req, res) => { const u = staff(req, res); if(!u) return; const b = await readBody(req); send(res, menuLoadPos(u, b.confirm)); });
  route('POST', /^\/api\/admin\/guest-menu\/publish$/, async (req, res) => { const u = staff(req, res); if(!u) return; const b = await readBody(req); send(res, menuPublish(u, !!b.publish, b.confirm, b.shop || 'coffee')); });

  // ---- Guest feedback: Owner / Admin and Manager only (enforced again in feedback()).
  route('GET', /^\/api\/admin\/guest-feedback$/, async (req, res) => {
    const a = authenticate(req); if(!a) return sendJSON(res, 401, { error: 'Not authenticated.' });
    noStore(res);
    const u = new URL(req.url, 'http://x');
    send(res, feedback(a.user, Object.fromEntries(u.searchParams)));
  });
  route('POST', /^\/api\/admin\/guest-feedback\/(\d+)\/ack$/, async (req, res, p) => {
    const a = authenticate(req); if(!a) return sendJSON(res, 401, { error: 'Not authenticated.' });
    send(res, ackRating(a.user, p[0]));
  });

  // ---- Admin (Owner / Admin), works even while the public side is off
  const admin = (req, res) => {
    const a = authenticate(req);
    if(!a){ sendJSON(res, 401, { error: 'Not authenticated.' }); return null; }
    if(a.user.role !== 'Owner / Admin'){ sendJSON(res, 403, { error: 'Admin access required.' }); return null; }
    return a.user;
  };
  const base = (req) => process.env.GUEST_QR_BASE_URL || ((req.headers['x-forwarded-proto'] || 'http') + '://' + req.headers.host);
  route('GET', /^\/api\/admin\/guest-qr$/, async (req, res) => {
    const u = admin(req, res); if(!u) return;
    sendJSON(res, 200, { enabled: enabled(), rooms: adminList(base(req)) });
  });
  route('POST', /^\/api\/admin\/guest-qr\/(\d+)\/(enable|disable|regenerate)$/, async (req, res, p) => {
    const u = admin(req, res); if(!u) return;
    const room = Number(p[0]);
    send(res, p[1] === 'regenerate' ? adminRegenerate(u.id, room) : adminSetEnabled(u.id, room, p[1] === 'enable'));
  });
  route('GET', /^\/api\/tasks\/(\d+)\/guest-photo$/, async (req, res, p) => {
    const a = authenticate(req); if(!a) return sendJSON(res, 401, { error: 'Not authenticated.' });
    if(!canSeeTaskPhoto(a.user, Number(p[0]))) return sendJSON(res, 404, { error: 'No photo.' });
    const ph = photoFor(Number(p[0]));
    if(!ph) return sendJSON(res, 404, { error: 'No photo.' });
    sendJSON(res, 200, { photo: ph.data_uri });
  });
}

module.exports = { menuPublished, MENU_CATS, menuLoadPos, POS_MENU, createOrder, onPayLink, staffOrders, staffMarkPaid, staffOrderForTask, PAY_METHODS, menuAdminList, menuSave, menuAdd, menuAvailability, menuPhoto, menuPublish, register, enabled, resolve, createRequest, track, session, catalog, rate, feedback, ackRating, vatSplit, VAT_RATE, adminList, adminRegenerate, adminSetEnabled, clock, LIMITS, hits, sweepHits, PHOTO_CAPS, canSeeTaskPhoto, guestIpFrom };
