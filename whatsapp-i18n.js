'use strict';
// WhatsApp Guest Services (2026-10) — bilingual (Arabic / English) guest texts.
// Bilingual guest texts. WhatsApp limits: reply button title <= 20, list button <= 20,
// list row title <= 24, row description <= 72, section title <= 24 (checked by tests).

const T = {
  en: {
    // Auto language (2026-10): first-contact greeting + how to switch language
    welcome_short: 'Welcome to NAS Hotel 👋',
    lang_hint: 'العربية؟ اكتب «عربي»',
    menu_body: 'How can we help you today?',
    menu_button: 'Services',
    menu_section: 'NAS Hotel services',
    m_hk: 'Housekeeping', m_hk_d: 'Towels, cleaning, water, laundry',
    m_mt: 'Maintenance', m_mt_d: 'Report a problem in your room',
    m_cf: 'Coffee Shop', m_cf_d: 'Order drinks and snacks to your room',
    m_rc: 'Reception', m_rc_d: 'Send a message to the front desk',
    m_hist: 'My requests', m_hist_d: 'Status of your recent requests',
    m_info: 'Hotel information', m_info_d: 'Times, breakfast, location, contact',
    m_lang: 'Language / اللغة', m_lang_d: 'Switch between Arabic and English',
    choose: 'Choose',
    hk_body: 'Housekeeping: what do you need?',
    mt_body: 'Maintenance: what is the problem?',
    cf_body: 'Coffee Shop menu (SAR, charged to your room). Choose an item:',
    info_body: 'Hotel information: choose a topic.',
    info_button: 'Topics',
    info_section: 'NAS Hotel',
    note_mt: 'Please describe the problem or send a photo. Or tap Skip.',
    note_other: 'Please type your request in one message.',
    skip: 'Skip',
    cf_qty: '{item}: how many?',
    cf_confirm: 'Order: {qty} × {item} = {total} SAR, charged to your room. Confirm?',
    confirm_order: 'Confirm order',
    cancel: 'Cancel',
    cf_cancelled: 'Order cancelled. Reply "menu" anytime.',
    cf_reconfirm: 'Your stay is confirmed. Please confirm your Coffee Shop order now:\n{qty} × {item} = {total} SAR, charged to your room.',
    cf_one_held: 'One Coffee Shop order is already waiting for Reception confirmation. You can order more after confirmation.',
    ask_room: 'Please send your room number (for example: 305).',
    room_not_found: 'We could not find room "{room}". Please check the number on your key card and send it again.',
    room_give_up: 'We could not match the room number. Please choose "Reception" in the menu or visit the front desk.',
    verify_sent: '🔒 For your security, Reception will confirm your stay in room {room}.\nYour request ({item}) will be sent to our team automatically once confirmed.',
    verify_added: 'Your confirmation is still pending with Reception. We have added {item} to it.',
    verify_full: 'You already have requests waiting for Reception confirmation. Please wait, or message Reception.',
    verify_ok: '✅ Reception has confirmed your stay in room {room}. This WhatsApp number is linked to your room until check-out.',
    verify_rejected: 'We could not confirm a stay for this WhatsApp number. Please contact Reception or visit the front desk. You can still message Reception and view hotel information here.',
    verify_expired: 'Your confirmation request has expired. Please send your request again, or message Reception.',
    protected_hist: 'Your request history is available after Reception confirms your stay. Choose a service to start, or message Reception.',
    rc_ask: 'Please type your message for Reception.',
    rc_sent: 'Your message was sent to Reception. They will reply here.',
    created: '✅ Request received ({ref}) for room {room}: {item}.\nOur {dept} team has been notified. We will update you here.',
    dup: 'You already have an open request for {item} ({ref}). Our team is on it.',
    st_in_progress: '🔄 {ref}: our team is now working on {item}.',
    st_done: '✅ {ref}: {item} is completed. Anything else? Reply "menu".',
    st_cancelled: '{ref}: your request for {item} was closed. Please contact Reception if you still need help.',
    hist_empty: 'You have no requests yet. Reply "menu" to start.',
    hist_head: 'Your recent requests (room {room}):',
    status_open: 'Received', status_in_progress: 'In progress', status_done: 'Completed', status_cancelled: 'Closed',
    unlinked: 'Thank you for staying with NAS Hotel! This WhatsApp number is no longer linked to a room. You can still message Reception and view hotel information.',
    unsupported: 'Sorry, I can read text, buttons and photos only. Reply "menu" to see the services.',
    service_off: 'WhatsApp guest services are temporarily unavailable. Please contact Reception directly.',
    reception_reply: 'Reception: {text}',
    'dept_Housekeeping': 'Housekeeping', 'dept_Maintenance': 'Maintenance', 'dept_Coffee Shop': 'Coffee Shop', 'dept_Reception': 'Reception',
    rc_item: 'Message to Reception',
  },
  ar: {
    welcome_short: 'أهلاً بك في فندق ناس 👋',
    lang_hint: 'English? Type "English"',
    menu_body: 'كيف يمكننا خدمتك اليوم؟',
    menu_button: 'الخدمات',
    menu_section: 'خدمات فندق ناس',
    m_hk: 'النظافة والترتيب', m_hk_d: 'مناشف، تنظيف، مياه، غسيل',
    m_mt: 'الصيانة', m_mt_d: 'الإبلاغ عن مشكلة في غرفتك',
    m_cf: 'المقهى', m_cf_d: 'اطلب المشروبات والوجبات الخفيفة إلى غرفتك',
    m_rc: 'الاستقبال', m_rc_d: 'أرسل رسالة إلى مكتب الاستقبال',
    m_hist: 'طلباتي', m_hist_d: 'حالة طلباتك الأخيرة',
    m_info: 'معلومات الفندق', m_info_d: 'المواعيد، الإفطار، الموقع، التواصل',
    m_lang: 'اللغة / Language', m_lang_d: 'التبديل بين العربية والإنجليزية',
    choose: 'اختر',
    hk_body: 'النظافة والترتيب: ماذا تحتاج؟',
    mt_body: 'الصيانة: ما هي المشكلة؟',
    cf_body: 'قائمة المقهى (بالريال، تضاف إلى حساب غرفتك). اختر صنفاً:',
    info_body: 'معلومات الفندق: اختر موضوعاً.',
    info_button: 'المواضيع',
    info_section: 'فندق ناس',
    note_mt: 'يرجى وصف المشكلة أو إرسال صورة. أو اضغط تخطي.',
    note_other: 'يرجى كتابة طلبك في رسالة واحدة.',
    skip: 'تخطي',
    cf_qty: '{item}: كم العدد؟',
    cf_confirm: 'الطلب: {qty} × {item} = {total} ريال، يضاف إلى حساب غرفتك. هل تؤكد؟',
    confirm_order: 'تأكيد الطلب',
    cancel: 'إلغاء',
    cf_cancelled: 'تم إلغاء الطلب. أرسل "القائمة" في أي وقت.',
    cf_reconfirm: 'تم تأكيد إقامتك. يرجى تأكيد طلب المقهى الآن:\n{qty} × {item} = {total} ريال، يضاف إلى حساب غرفتك.',
    cf_one_held: 'هناك طلب مقهى بانتظار تأكيد الاستقبال. يمكنك طلب المزيد بعد التأكيد.',
    ask_room: 'يرجى إرسال رقم غرفتك (مثال: 305).',
    room_not_found: 'لم نجد الغرفة "{room}". يرجى التأكد من الرقم على بطاقة المفتاح وإرساله مرة أخرى.',
    room_give_up: 'لم نتمكن من مطابقة رقم الغرفة. يرجى اختيار "الاستقبال" من القائمة أو زيارة مكتب الاستقبال.',
    verify_sent: '🔒 حفاظاً على أمانك، سيقوم موظف الاستقبال بتأكيد إقامتك في الغرفة {room}.\nسيتم إرسال طلبك ({item}) إلى فريقنا تلقائياً بعد التأكيد.',
    verify_added: 'طلب التأكيد لا يزال قيد المراجعة لدى الاستقبال. تمت إضافة {item} إليه.',
    verify_full: 'لديك طلبات بانتظار تأكيد الاستقبال. يرجى الانتظار أو مراسلة الاستقبال.',
    verify_ok: '✅ قام الاستقبال بتأكيد إقامتك في الغرفة {room}. تم ربط رقم الواتساب هذا بغرفتك حتى تسجيل المغادرة.',
    verify_rejected: 'لم نتمكن من تأكيد إقامة لهذا الرقم. يرجى التواصل مع الاستقبال أو زيارة مكتب الاستقبال. لا يزال بإمكانك مراسلة الاستقبال والاطلاع على معلومات الفندق هنا.',
    verify_expired: 'انتهت صلاحية طلب التأكيد. يرجى إرسال طلبك مرة أخرى أو مراسلة الاستقبال.',
    protected_hist: 'يمكنك الاطلاع على سجل طلباتك بعد أن يؤكد الاستقبال إقامتك. اختر خدمة للبدء أو راسل الاستقبال.',
    rc_ask: 'يرجى كتابة رسالتك إلى الاستقبال.',
    rc_sent: 'تم إرسال رسالتك إلى الاستقبال. سيتم الرد عليك هنا.',
    created: '✅ تم استلام الطلب ({ref}) للغرفة {room}: {item}.\nتم إبلاغ فريق {dept}. سنوافيك بالتحديثات هنا.',
    dup: 'لديك طلب مفتوح بالفعل لـ {item} ({ref}). فريقنا يعمل عليه.',
    st_in_progress: '🔄 {ref}: فريقنا يعمل الآن على {item}.',
    st_done: '✅ {ref}: تم إنجاز {item}. هل تحتاج شيئاً آخر؟ أرسل "القائمة".',
    st_cancelled: '{ref}: تم إغلاق طلبك لـ {item}. يرجى التواصل مع الاستقبال إذا كنت لا تزال بحاجة للمساعدة.',
    hist_empty: 'لا توجد لديك طلبات بعد. أرسل "القائمة" للبدء.',
    hist_head: 'طلباتك الأخيرة (الغرفة {room}):',
    status_open: 'تم الاستلام', status_in_progress: 'قيد التنفيذ', status_done: 'مكتمل', status_cancelled: 'مغلق',
    unlinked: 'شكراً لإقامتك في فندق ناس! لم يعد رقم الواتساب هذا مرتبطاً بغرفة. لا يزال بإمكانك مراسلة الاستقبال والاطلاع على معلومات الفندق.',
    unsupported: 'عذراً، يمكنني قراءة النصوص والأزرار والصور فقط. أرسل "القائمة" لعرض الخدمات.',
    service_off: 'خدمات الضيوف عبر واتساب غير متاحة مؤقتاً. يرجى التواصل مع الاستقبال مباشرة.',
    reception_reply: 'الاستقبال: {text}',
    'dept_Housekeeping': 'النظافة والترتيب', 'dept_Maintenance': 'الصيانة', 'dept_Coffee Shop': 'المقهى', 'dept_Reception': 'الاستقبال',
    rc_item: 'رسالة إلى الاستقبال',
  },
};

// Sent before we know the language, so it is bilingual.
const WELCOME = 'أهلاً بك في فندق ناس 👋\nيرجى اختيار اللغة.\n\nWelcome to NAS Hotel 👋\nPlease choose your language.';
const LANG_BUTTONS = [{ id: 'lang_ar', title: 'العربية' }, { id: 'lang_en', title: 'English' }];
// Auto language (2026-10). Typed on their own, these switch the conversation language.
const LANG_WORDS = { en: ['english', 'eng', 'انجليزي', 'إنجليزي', 'الانجليزية', 'الإنجليزية'], ar: ['arabic', 'عربي', 'العربية', 'عربية', 'arabi'] };
// Arabic written in Latin letters ("Arabizi"): not treated as English — the guest is asked instead.
const ARABIZI = /\b(salam|salaam|slm|assalam\w*|as-?salam\w*|marhaba\w*|mar7aba|ahlan|ahla|hala|shukran|shokran|habibi|inshallah|yalla)\b/i;
const MENU_WORDS = ['menu', 'hi', 'hello', 'hey', 'start', 'help', 'القائمة', 'قائمة', 'مرحبا', 'مرحباً', 'السلام عليكم', 'هلا', 'ابدأ'];

function t(lang, key, vars = {}) {
  const s = (T[lang] && T[lang][key]) ?? T.en[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));
}

// 'ar' if the text has Arabic letters and no Latin letters, 'en' for the reverse,
// null when it is mixed, has no letters (emoji, digits) or looks like Arabizi.
// Words Arabic-speaking guests also type in Latin letters — they never decide the language.
const NEUTRAL = ['menu', 'ok', 'okay', 'k', 'yes', 'no'];
function detectLang(text) {
  const s = String(text || '');
  const ar = (s.match(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g) || []).length;
  const en = (s.match(/[A-Za-z]/g) || []).length;
  if (ar > 0 && en === 0) return 'ar';
  if (en > 0 && ar === 0) return (ARABIZI.test(s) || NEUTRAL.includes(s.trim().toLowerCase().replace(/[.!?]+$/g, ''))) ? null : 'en';
  return null;
}
function langWord(text) {
  const w = String(text || '').trim().toLowerCase().replace(/[.!؟?،,]+$/g, '');
  if (LANG_WORDS.en.includes(w)) return 'en';
  if (LANG_WORDS.ar.includes(w)) return 'ar';
  return null;
}

module.exports = { T, t, WELCOME, LANG_BUTTONS, MENU_WORDS, detectLang, langWord };
