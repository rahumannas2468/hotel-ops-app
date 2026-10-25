/* NAS Hotel · Guest Services (room QR) — single-page guest app.
   Talks only to window.GuestAPI (guest-api.js for the real server,
   guest-mock.js for the browser demo). No login; the room comes from the QR
   token in the URL. Tracking keys for "My requests" stay in this browser. */
(function(){
  'use strict';
  const API = window.GuestAPI;
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));

  const I = {
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/>',
    ar: '<path d="M7 7c3 0 5 2 5 5M14 15c0 2-1 3-3 3"/><circle cx="16" cy="7" r="1"/>',
    chev: '<path d="M9 6l6 6-6 6"/>', back: '<path d="M15 6l-6 6 6 6M9 12h11"/>',
    bed: '<path d="M3 18V7M3 13h18v5M21 13v-1.5A2.5 2.5 0 0 0 18.5 9H11v4M7 11.2a1.4 1.4 0 1 0 0-.01"/>',
    tool: '<path d="M14.5 5.5a4 4 0 0 0 4.9 4.9L11 18.8a2 2 0 1 1-2.8-2.8l8.4-8.4M14.5 5.5l2-2"/>',
    cup: '<path d="M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5zM16 10h1.5a2.5 2.5 0 0 1 0 5H16M8 3v3M11 3v3"/>',
    bell: '<path d="M4 18h16M6 18a6 6 0 0 1 12 0M12 9V7M10 7h4"/>',
    doc: '<path d="M7 3h7l4 4v14H7zM14 3v4h4M9.5 12h6M9.5 15.5h6"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.6v.4"/>',
    list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
    phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',
    shield: '<path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-4.5"/>',
    qr: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2z"/>',
    check: '<path d="M5 12l5 5L19 8"/>', plus: '<path d="M12 5v14M5 12h14"/>', cam: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>'
  };
  const svg = (k, cls) => `<svg class="${cls || ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${I[k]}</svg>`;

  const T = {
    en: {
      welcome: 'Welcome to', welcome2: 'Welcome', hotel: 'NAS Hotel', by: 'by Defaf Hospitality', detected: 'Room {r} detected from QR',
      tip: 'Scan, choose language, request service instantly.', gs: 'Guest Services', gsSub: "We're here to make your stay more comfortable.",
      room: 'Room {r}', lang: 'العربية',
      hk: 'Housekeeping', hkS: 'Room cleaning, extra items', mt: 'Maintenance', mtS: 'Report an issue', cf: 'Coffee Shop', cfS: 'Food & beverages to your room',
      rc: 'Reception', rcS: 'Assistance, luggage, wake-up call', cp: 'Complaint', cpS: 'Let us know your feedback', inf: 'Hotel Information', infS: 'Facilities, timings and more',
      my: 'My Requests', myS: 'View request status', call: 'Call Reception', callS: 'Speak to our team',
      noRoom: 'No need to enter your room number.', noRoomS: 'We detected your room from the QR code.',
      back: 'Back to Services', choose: 'What do you need?', note: 'Add a note (optional)', noteReq: 'Please describe the request', time: 'Wake-up time',
      photo: 'Add a photo (optional)', photoBtn: 'Take or choose photo', photoRemove: 'Remove', send: 'Send request', sending: 'Sending…',
      cfTitle: 'Coffee Shop', cfSub: 'Delivered to your room', total: 'Total', sar: 'SAR', order: 'Send order', nItems: '{n} items selected', less: 'Remove one', more: 'Add one', cfNotePh: 'e.g. no sugar, extra milk', cfNote: 'Our team will call your room to confirm before preparing. Payment is settled after confirmation.',
      confirmT: 'Send this request?', confirmCf: 'Send this order for confirmation?', yes: 'Yes, send', cancel: 'Cancel',
      reqId: 'Request ID', roomN: 'Room Number', requested: 'Requested', newReq: 'New Request',
      sSent: 'Sent', sSentD: 'Your request has been sent to our team.', sAcc: 'Accepted', sAccD: 'Our team has accepted your request.',
      sProg: 'In Progress', sProgD: 'Our team is working on your request.', sDone: 'Completed', sDoneD: 'You will be notified here once it is done.', sDoneY: 'Your request is complete.',
      sWait: 'Awaiting confirmation', sWaitD: 'We will call your room to confirm your order.', sCanc: 'Cancelled',
      okBox: 'Your request has been sent to our team.', okBoxS: "We'll update you here as it progresses.",
      dup: 'This request was already sent ({ref}) and our team is on it.', openDup: 'View request',
      none: 'No requests from this phone yet.', privacy: 'Only requests made on this phone are shown here.',
      callT: 'Call Reception', callP: 'From your room phone, dial', callExt: '0', callOr: 'Or we can call you:', callMe: 'Please call my room',
      err: 'Something went wrong. Please try again or call Reception.', bad: 'This QR code is not active.', badS: 'Please contact Reception.',
      demo: 'Demo · sample data · nothing is sent to staff', status: { SENT: 'Sent', AWAITING_CONFIRMATION: 'Awaiting confirmation', IN_PROGRESS: 'In progress', COMPLETED: 'Completed', CANCELLED: 'Cancelled' }
    },
    ar: {
      welcome: 'أهلاً بك في', welcome2: 'أهلاً وسهلاً', hotel: 'فندق ناس', by: 'ضفاف للضيافة', detected: 'تم التعرف على الغرفة {r} من رمز QR',
      tip: 'امسح الرمز، اختر اللغة، واطلب الخدمة فوراً.', gs: 'خدمات الضيوف', gsSub: 'نحن هنا لنجعل إقامتك أكثر راحة.',
      room: 'غرفة {r}', lang: 'English',
      hk: 'التدبير المنزلي', hkS: 'تنظيف الغرفة، مستلزمات إضافية', mt: 'الصيانة', mtS: 'الإبلاغ عن مشكلة', cf: 'المقهى', cfS: 'مأكولات ومشروبات إلى غرفتك',
      rc: 'الاستقبال', rcS: 'مساعدة، أمتعة، مكالمة إيقاظ', cp: 'شكوى', cpS: 'شاركنا ملاحظاتك', inf: 'معلومات الفندق', infS: 'المرافق والمواعيد والمزيد',
      my: 'طلباتي', myS: 'متابعة حالة الطلب', call: 'الاتصال بالاستقبال', callS: 'تحدث مع فريقنا',
      noRoom: 'لا حاجة لإدخال رقم الغرفة.', noRoomS: 'تم التعرف على غرفتك من رمز QR.',
      back: 'العودة إلى الخدمات', choose: 'ماذا تحتاج؟', note: 'أضف ملاحظة (اختياري)', noteReq: 'يرجى وصف الطلب', time: 'وقت الإيقاظ',
      photo: 'أضف صورة (اختياري)', photoBtn: 'التقط أو اختر صورة', photoRemove: 'إزالة', send: 'إرسال الطلب', sending: 'جارٍ الإرسال…',
      cfTitle: 'المقهى', cfSub: 'التوصيل إلى غرفتك', total: 'المجموع', sar: 'ريال', order: 'إرسال الطلب', nItems: 'العناصر المختارة: {n}', less: 'إزالة واحد', more: 'إضافة واحد', cfNotePh: 'مثال: بدون سكر، حليب إضافي', cfNote: 'سيتصل فريقنا بغرفتك للتأكيد قبل التحضير. يتم الدفع بعد التأكيد.',
      confirmT: 'إرسال هذا الطلب؟', confirmCf: 'إرسال الطلب للتأكيد؟', yes: 'نعم، أرسل', cancel: 'إلغاء',
      reqId: 'رقم الطلب', roomN: 'رقم الغرفة', requested: 'وقت الطلب', newReq: 'طلب جديد',
      sSent: 'تم الإرسال', sSentD: 'تم إرسال طلبك إلى فريقنا.', sAcc: 'تم القبول', sAccD: 'قبل فريقنا طلبك.',
      sProg: 'قيد التنفيذ', sProgD: 'فريقنا يعمل على طلبك.', sDone: 'مكتمل', sDoneD: 'سنبلغك هنا عند الانتهاء.', sDoneY: 'تم إكمال طلبك.',
      sWait: 'بانتظار التأكيد', sWaitD: 'سنتصل بغرفتك لتأكيد طلبك.', sCanc: 'ملغى',
      okBox: 'تم إرسال طلبك إلى فريقنا.', okBoxS: 'سنحدّث الحالة هنا أولاً بأول.',
      dup: 'تم إرسال هذا الطلب مسبقاً ({ref}) وفريقنا يعمل عليه.', openDup: 'عرض الطلب',
      none: 'لا توجد طلبات من هذا الهاتف بعد.', privacy: 'تظهر هنا فقط الطلبات المرسلة من هذا الهاتف.',
      callT: 'الاتصال بالاستقبال', callP: 'من هاتف الغرفة اطلب الرقم', callExt: '0', callOr: 'أو نتصل بك نحن:', callMe: 'يرجى الاتصال بغرفتي',
      err: 'حدث خطأ. حاول مرة أخرى أو اتصل بالاستقبال.', bad: 'رمز QR هذا غير مفعّل.', badS: 'يرجى التواصل مع الاستقبال.',
      demo: 'نسخة تجريبية · بيانات تجريبية · لا يُرسل شيء للموظفين', status: { SENT: 'تم الإرسال', AWAITING_CONFIRMATION: 'بانتظار التأكيد', IN_PROGRESS: 'قيد التنفيذ', COMPLETED: 'مكتمل', CANCELLED: 'ملغى' }
    }
  };

  const token = (location.pathname.match(/\/g\/([A-Za-z0-9_-]{16,64})/) || [])[1] || new URLSearchParams(location.search).get('t') || (window.GUEST_DEMO_TOKEN || '');
  const S = { lang: 'en', view: 'welcome', session: null, dept: null, pick: null, note: '', time: '07:00', photo: null, cart: {}, busy: false, error: null, dup: null, current: null, mine: [], sheet: null };
  const store = {
    key: 'nasgqr:' + token,
    get(){ try{ return JSON.parse(localStorage.getItem(this.key) || '{}'); }catch(e){ return {}; } },
    set(v){ try{ localStorage.setItem(this.key, JSON.stringify(v)); }catch(e){} }
  };
  const t = (k, v) => { let s = T[S.lang][k]; if(v) for(const x in v) s = s.replace('{' + x + '}', v[x]); return s; };
  const nm = o => S.lang === 'ar' ? o.ar : o.en;
  const desc = o => (S.lang === 'ar' ? o.descAr : o.descEn) || '';
  const fmtTime = ms => ms ? new Date(ms).toLocaleString(S.lang === 'ar' ? 'ar-SA-u-nu-latn' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  const fmtClock = ms => ms ? new Date(ms).toLocaleTimeString(S.lang === 'ar' ? 'ar-SA-u-nu-latn' : 'en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
  const uid = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : Math.random().toString(36).slice(2) + Date.now().toString(36));

  function setLang(l){
    S.lang = l; const st = store.get(); st.lang = l; store.set(st);
    document.documentElement.lang = l; document.documentElement.dir = l === 'ar' ? 'rtl' : 'ltr';
  }

  // ---------------------------------------------------------------- views
  // Official NAS Hotel logo files only (brand kit) — never typed text.
  const BRAND = () => (window.GUEST_ASSET_BASE || '/') + 'guest/brand/';
  const header = () => `<header class="bar"><div class="mark"><img src="${BRAND()}${S.lang === 'ar' ? 'logo-white-ar' : 'logo-white-en'}.png" alt="${esc(t('hotel'))}"></div>
    <button class="lang" id="langBtn">${esc(t('lang'))}</button></header>`;
  const backBtn = (to = 'dash') => `<button class="back" data-go="${to}">${svg('back')}${esc(t('back'))}</button>`;

  function vWelcome(){
    const r = S.session.room;
    return `<div class="hero-img"><div><img src="${BRAND()}logo-white-full.png" alt="NAS Hotel · فندق ناس"></div></div>
      <section class="welcome">
        <h1>${esc(T.en.welcome2)}<small dir="rtl">${esc(T.ar.welcome2)}</small></h1>
        <div class="roomline">${svg('bed', 'ic')}<span id="roomDetected">${esc(T.en.detected.replace('{r}', r))}</span></div>
        <div class="rule"></div>
        <button class="big navy" id="goEn">${svg('globe', 'ic')}<span>English</span>${svg('chev', 'go')}</button>
        <button class="big beige ar" id="goAr" dir="rtl">${svg('ar', 'ic')}<span>العربية</span>${svg('chev', 'go')}</button>
        <div class="tip">${svg('qr')}<span>${esc(T.en.tip)}<br><span dir="rtl">${esc(T.ar.tip)}</span></span></div>
      </section>`;
  }

  const TILES = [
    ['Housekeeping', 'bed', 'hk', 'hkS'], ['Maintenance', 'tool', 'mt', 'mtS'], ['Coffee Shop', 'cup', 'cf', 'cfS'],
    ['Reception', 'bell', 'rc', 'rcS'], ['Complaint', 'doc', 'cp', 'cpS'], ['Info', 'info', 'inf', 'infS']
  ];
  function vDash(){
    const n = S.mine.filter(r => r.status !== 'COMPLETED' && r.status !== 'CANCELLED').length;
    return header() + `<section class="dash-hero"><h1>${esc(t('gs'))}</h1><p>${esc(t('gsSub'))}</p><span class="chip" id="roomChip">${svg('bed')}${esc(t('room', { r: S.session.room }))}</span></section>
      <main class="page">
        <div class="tiles">${TILES.map(([d, ic, k, ks]) => `<button class="tile" data-dept="${d}" id="tile-${k}">${svg(ic)}<b>${esc(t(k))}</b><small>${esc(t(ks))}</small></button>`).join('')}</div>
        <div class="duo">
          <button class="mini" data-go="mine" id="myBtn">${svg('list')}<span><b>${esc(t('my'))}</b><small>${esc(t('myS'))}</small></span>${n ? `<span class="count">${n}</span>` : ''}</button>
          <button class="mini" data-go="call" id="callBtn">${svg('phone')}<span><b>${esc(t('call'))}</b><small>${esc(t('callS'))}</small></span></button>
        </div>
        <div class="info-note">${svg('shield')}<span><b>${esc(t('noRoom'))}</b><br>${esc(t('noRoomS'))}</span></div>
        ${window.GUEST_DEMO ? `<div class="foot">${esc(t('demo'))}</div>` : ''}
      </main>`;
  }

  function deptItems(dept){
    const cat = S.session.catalog;
    if(dept === 'Complaint') return cat.filter(c => c.key === 'cp_complaint');
    if(dept === 'Reception') return cat.filter(c => c.dept === 'Reception' && c.key.startsWith('rc_'));
    return cat.filter(c => c.dept === dept);
  }
  const deptMeta = { Housekeeping: ['bed', 'hk', 'hkS'], Maintenance: ['tool', 'mt', 'mtS'], Reception: ['bell', 'rc', 'rcS'], Complaint: ['doc', 'cp', 'cpS'] };

  function vService(){
    const [ic, k, ks] = deptMeta[S.dept];
    const items = deptItems(S.dept);
    if(S.dept === 'Complaint' && !S.pick) S.pick = items[0] && items[0].key;
    const it = items.find(i => i.key === S.pick);
    const photoOk = S.dept === 'Maintenance' || S.dept === 'Complaint';
    const needNote = it && it.field === 'note-required';
    let h = header() + backBtn() + `<main class="page">
      <div class="head"><div class="badge">${svg(ic)}</div><div><h2>${esc(t(k))}</h2><p>${esc(t(ks))}</p></div></div>`;
    if(S.dept !== 'Complaint'){
      h += `<div class="field"><label>${esc(t('choose'))}</label><div class="opts">` + items.map(i =>
        `<button class="opt ${S.pick === i.key ? 'on' : ''}" data-pick="${esc(i.key)}" id="opt-${esc(i.key)}"><span><b>${esc(nm(i))}</b><small>${esc(S.lang === 'ar' ? i.descAr : i.descEn)}</small></span><span class="radio"></span></button>`).join('') + `</div></div>`;
    }
    if(it){
      if(it.field === 'time') h += `<div class="field"><label for="timeIn">${esc(t('time'))}</label><input type="time" id="timeIn" value="${esc(S.time)}"></div>`;
      h += `<div class="field"><label for="noteIn">${esc(needNote ? t('noteReq') : t('note'))}</label><textarea id="noteIn" maxlength="500">${esc(S.note)}</textarea></div>`;
      if(photoOk) h += `<div class="field"><label>${esc(t('photo'))}</label><div class="photo">${S.photo ? `<img src="${S.photo}" alt="">` : svg('cam')}
        <input type="file" id="photoIn" accept="image/*" capture="environment"><button id="photoBtn">${esc(t('photoBtn'))}</button>${S.photo ? `<button id="photoDel">${esc(t('photoRemove'))}</button>` : ''}</div></div>`;
    }
    if(S.error) h += `<div class="err" id="err">${esc(S.error)}</div>`;
    if(S.dup) h += `<div class="warn" id="dup">${esc(t('dup', { ref: S.dup }))} <button class="lang" style="color:var(--warn);border-color:var(--warn)" data-track="${esc(S.dup)}">${esc(t('openDup'))}</button></div>`;
    const can = it && !S.busy && (!needNote || S.note.trim().length >= 3);
    h += `<button class="cta" id="sendBtn" ${can ? '' : 'disabled'}>${esc(S.busy ? t('sending') : t('send'))}</button></main>`;
    return h;
  }

  // Coffee Shop — photo menu cards (2-column grid on phones). Photos live in
  // /guest/menu/<item key>.jpg (same origin, CSP-safe); an item without a photo
  // (e.g. one added later in the WhatsApp catalog) shows a branded placeholder.
  const MENU_PHOTOS = ['cf_espresso', 'cf_latte', 'cf_cappuccino', 'cf_arabic', 'cf_tea', 'cf_juice', 'cf_croissant', 'cf_sandwich'];
  const menuPhoto = i => MENU_PHOTOS.includes(i.key)
    ? `<img src="${BRAND().replace(/brand\/$/, 'menu/')}${esc(i.key)}.jpg" alt="" loading="lazy" decoding="async" width="400" height="260">`
    : `<span class="ph">${svg('cup')}</span>`;
  function cartTotals(){
    const items = deptItems('Coffee Shop');
    return { items, total: items.reduce((s, i) => s + (S.cart[i.key] || 0) * (i.price || 0), 0), count: Object.values(S.cart).reduce((a, b) => a + b, 0) };
  }
  function vCoffee(){
    const { items, total, count } = cartTotals();
    let h = header() + backBtn() + `<main class="page coffee"><div class="head"><div class="badge">${svg('cup')}</div><div><h2>${esc(t('cfTitle'))}</h2><p>${esc(t('cfSub'))}</p></div></div><div class="pgrid" id="menuGrid">`;
    h += items.map(i => { const q = S.cart[i.key] || 0, k = esc(i.key);
      return `<article class="pc${q ? ' sel' : ''}" id="card-${k}"><div class="pimg">${menuPhoto(i)}<span class="qbadge" id="qb-${k}"${q ? '' : ' hidden'}>${q}</span></div>
      <div class="pbody"><b class="pname">${esc(nm(i))}</b>${desc(i) ? `<small class="pdesc">${esc(desc(i))}</small>` : ''}
      <div class="prow"><span class="price">${i.price != null ? `${i.price} <small>${esc(t('sar'))}</small>` : ''}</span>
      <span class="step"><button data-qty="-1" data-key="${k}" aria-label="${esc(t('less'))} ${esc(nm(i))}" id="minus-${k}"${q ? '' : ' disabled'}>−</button><span id="qty-${k}" aria-live="polite">${q}</span><button data-qty="1" data-key="${k}" aria-label="${esc(t('more'))} ${esc(nm(i))}" id="plus-${k}"${q >= 10 ? ' disabled' : ''}>+</button></span></div></div></article>`; }).join('');
    h += `</div><div class="field"><label for="noteIn">${esc(t('note'))}</label><textarea id="noteIn" maxlength="500" placeholder="${esc(t('cfNotePh'))}">${esc(S.note)}</textarea></div>
      <div class="warn">${esc(t('cfNote'))}</div>`;
    if(S.error) h += `<div class="err" id="err">${esc(S.error)}</div>`;
    h += `</main><div class="orderbar"><div class="ob-sum"><small id="cartCount">${esc(t('nItems', { n: count }))}</small><b><span id="total">${total} ${esc(t('sar'))}</span></b></div>
      <button class="cta" id="orderBtn" ${count && !S.busy ? '' : 'disabled'}>${esc(S.busy ? t('sending') : t('order'))}</button></div>`;
    return h;
  }
  // Quantity changes update the cards in place (no re-render: photos stay put, no flicker).
  function updCoffee(k){
    const q = S.cart[k] || 0, { total, count } = cartTotals();
    const set = (id, fn) => { const el = document.getElementById(id); if(el) fn(el); };
    set('qty-' + k, el => { el.textContent = q; });
    set('qb-' + k, el => { el.textContent = q; el.hidden = !q; });
    set('card-' + k, el => el.classList.toggle('sel', !!q));
    set('minus-' + k, el => { el.disabled = !q; });
    set('plus-' + k, el => { el.disabled = q >= 10; });
    set('total', el => { el.textContent = total + ' ' + t('sar'); });
    set('cartCount', el => { el.textContent = t('nItems', { n: count }); });
    set('orderBtn', el => { el.disabled = !count || S.busy; });
  }

  function timeline(r){
    const s = r.status, st = [];
    if(r.needsConfirm) st.push(['sWait', 'sWaitD', s === 'AWAITING_CONFIRMATION' ? 'now' : 'done', r.createdAt]);
    else st.push(['sSent', 'sSentD', 'done', r.createdAt]);
    const accepted = s === 'IN_PROGRESS' || s === 'COMPLETED';
    st.push(['sAcc', 'sAccD', accepted ? 'done' : '', r.acceptedAt]);
    st.push(['sProg', 'sProgD', s === 'COMPLETED' ? 'done' : s === 'IN_PROGRESS' ? 'now' : '', null]);
    st.push(['sDone', s === 'COMPLETED' ? 'sDoneY' : 'sDoneD', s === 'COMPLETED' ? 'done' : '', r.completedAt]);
    return `<ol class="tl" id="timeline">` + st.map(([k, d, c, at]) => `<li class="${c}"><span class="dot">${c === 'done' ? svg('check') : ''}</span><span><b>${esc(t(k))}${at ? `<time>${esc(fmtClock(at))}</time>` : ''}</b><small>${esc(t(d))}</small></span></li>`).join('') + `</ol>`;
  }
  function vTrack(){
    const r = S.mine.find(x => x.ref === S.current);
    if(!r) return header() + backBtn() + `<main class="page"><div class="empty">${esc(t('none'))}</div></main>`;
    const title = S.lang === 'ar' ? r.titleAr : r.titleEn;
    const deptName = { Housekeeping: t('hk'), Maintenance: t('mt'), 'Coffee Shop': t('cf'), Reception: r.kind === 'cp_complaint' ? t('cp') : t('rc') }[r.dept] || r.dept;
    const icon = { Housekeeping: 'bed', Maintenance: 'tool', 'Coffee Shop': 'cup', Reception: r.kind === 'cp_complaint' ? 'doc' : 'bell' }[r.dept] || 'bell';
    let items = '';
    if(r.items && Array.isArray(r.items)) items = `<div class="kv" style="margin-top:8px">${r.items.map(l => `<span>${l.qty} ×</span><b>${esc(S.lang === 'ar' ? l.ar : l.en)}</b>`).join('')}<span>${esc(t('total'))}</span><b>${r.amount} ${esc(t('sar'))}</b></div>`;
    return header() + backBtn() + `<main class="page"><div class="card">
      <div class="head"><div class="badge">${svg(icon)}</div><div><h2>${esc(deptName)}</h2><p style="font-family:var(--f-display);font-size:17px;color:var(--navy)">${esc(title)}</p></div></div>
      <div class="kv" style="margin-top:12px"><span>${esc(t('reqId'))}</span><b id="refOut">${esc(r.ref)}</b><span>${esc(t('roomN'))}</span><b>${esc(t('room', { r: r.room }))}</b><span>${esc(t('requested'))}</span><b>${esc(fmtTime(r.createdAt))}</b></div>
      ${items}${timeline(r)}
      <div class="ok">${svg('check')}<span><b>${esc(t('okBox'))}</b><br>${esc(t('okBoxS'))}</span></div></div>
      <button class="cta" data-go="dash" id="newReqBtn">${svg('plus')}${esc(t('newReq'))}</button>
      <button class="cta ghost" data-go="dash">${svg('back')}${esc(t('back'))}</button></main>`;
  }
  function vMine(){
    const list = S.mine.slice().sort((a, b) => b.createdAt - a.createdAt);
    return header() + backBtn() + `<main class="page"><div class="head"><div class="badge">${svg('list')}</div><div><h2>${esc(t('my'))}</h2><p>${esc(t('privacy'))}</p></div></div>
      <div class="reqs" id="reqList">${list.length ? list.map(r => `<button class="req" data-track="${esc(r.ref)}"><span><b>${esc(S.lang === 'ar' ? r.titleAr : r.titleEn)}</b><small>${esc(r.ref)} · ${esc(fmtTime(r.createdAt))}</small></span><span class="pill p-${r.status}">${esc(T[S.lang].status[r.status] || r.status)}</span></button>`).join('') : `<div class="empty">${esc(t('none'))}</div>`}</div></main>`;
  }
  function vInfo(){
    const list = S.session.info || [];
    return header() + backBtn() + `<main class="page"><div class="head"><div class="badge">${svg('info')}</div><div><h2>${esc(t('inf'))}</h2><p>${esc(t('infS'))}</p></div></div>
      <div class="acc" id="infoList">${list.map((x, i) => `<details ${i === 0 ? 'open' : ''}><summary>${esc(nm(x))}</summary><p>${esc(S.lang === 'ar' ? x.bodyAr : x.bodyEn)}</p></details>`).join('')}</div></main>`;
  }
  function vCall(){
    return header() + backBtn() + `<main class="page"><div class="head"><div class="badge">${svg('phone')}</div><div><h2>${esc(t('callT'))}</h2><p>${esc(t('callS'))}</p></div></div>
      <div class="card" style="text-align:center"><p style="margin:0;color:var(--muted)">${esc(t('callP'))}</p><div style="font-family:var(--f-display);font-size:56px;color:var(--navy);line-height:1.2">${esc(t('callExt'))}</div></div>
      <p style="margin:0;color:var(--muted)">${esc(t('callOr'))}</p>
      ${S.error ? `<div class="err" id="err">${esc(S.error)}</div>` : ''}${S.dup ? `<div class="warn" id="dup">${esc(t('dup', { ref: S.dup }))}</div>` : ''}
      <button class="cta" id="callMeBtn" ${S.busy ? 'disabled' : ''}>${svg('phone')}${esc(t('callMe'))}</button></main>`;
  }
  function vError(msg){
    return `<div class="hero-img"><div><img src="${BRAND()}logo-white-full.png" alt="NAS Hotel · فندق ناس"></div></div><section class="welcome"><h1 style="font-size:26px">${esc(T.en.bad)}<br><span dir="rtl">${esc(T.ar.bad)}</span></h1><p>${esc(msg || T.en.badS)}<br><span dir="rtl">${esc(T.ar.badS)}</span></p></section>`;
  }
  function vSheet(){
    if(!S.sheet) return '';
    return `<div class="sheet-bg" data-sheet="no"></div><div class="sheet" role="dialog" aria-modal="true"><h3>${esc(S.sheet.coffee ? t('confirmCf') : t('confirmT'))}</h3>
      <p style="margin:0;color:var(--muted)">${esc(S.sheet.summary)}</p>
      <button class="cta" id="yesBtn">${esc(t('yes'))}</button><button class="cta ghost" data-sheet="no">${esc(t('cancel'))}</button></div>`;
  }

  function render(){
    const v = S.view;
    let h = v === 'welcome' ? vWelcome() : v === 'dash' ? vDash() : v === 'svc' ? vService() : v === 'coffee' ? vCoffee()
      : v === 'track' ? vTrack() : v === 'mine' ? vMine() : v === 'info' ? vInfo() : v === 'call' ? vCall() : vError(S.fatal);
    $('#app').innerHTML = `<div class="wrap">${h}</div>` + vSheet();
    const ta = $('#noteIn'); if(ta && S._focusNote){ ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  }
  function go(view, extra){ Object.assign(S, { view, error: null, dup: null, sheet: null }, extra || {}); render(); window.scrollTo(0, 0); if(view === 'mine' || view === 'track' || view === 'dash') refresh(); }

  // ---------------------------------------------------------------- data
  async function refresh(){
    const st = store.get(); const list = (st.reqs || []).slice(-30);
    if(!list.length){ S.mine = []; return; }
    try{
      const r = await API.track(token, list);
      S.mine = r.requests || [];
      // forget keys the server no longer returns (older than 3 days)
      const keep = new Set(S.mine.map(x => x.ref)); st.reqs = list.filter(x => keep.has(x.ref)); store.set(st);
      if(['mine', 'track', 'dash'].includes(S.view) && !S.sheet) render();
    }catch(e){ /* offline: keep last view */ }
  }
  function remember(ref, key){ const st = store.get(); st.reqs = (st.reqs || []).concat([{ ref, key }]).slice(-30); store.set(st); }

  async function submit(body){
    S.busy = true; S.error = null; S.dup = null; S.sheet = null; render();
    body.clientKey = S.pendingKey || (S.pendingKey = uid());
    try{
      const r = await API.create(token, body);
      if(r.trackKey) remember(r.request.ref, r.trackKey);
      S.pendingKey = null; S.note = ''; S.photo = null; S.cart = {}; S.pick = null;
      if(!S.mine.some(x => x.ref === r.request.ref)) S.mine.push(r.request);
      S.busy = false; go('track', { current: r.request.ref });
    }catch(e){
      S.busy = false;
      if(e.status === 409 && e.data && e.data.duplicateRef){ S.dup = e.data.duplicateRef; S.pendingKey = null; }
      else S.error = (e.data && e.data.error) || t('err');
      if(e.status && e.status < 500 && e.status !== 429) S.pendingKey = null;
      render();
    }
  }

  // Read as a data: URL (the page's CSP allows data: images, not blob:), then
  // downscale to max 1280 px JPEG so uploads stay small on mobile data.
  async function shrink(file){
    if(!/^image\//.test(file.type)) throw new Error('not an image');
    const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const k = Math.min(1, 1280 / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.8);
  }

  // ---------------------------------------------------------------- events
  document.addEventListener('click', async e => {
    const b = e.target.closest('button,[data-sheet]'); if(!b) return;
    if(b.id === 'goEn' || b.id === 'goAr'){ setLang(b.id === 'goAr' ? 'ar' : 'en'); return go('dash'); }
    if(b.id === 'langBtn'){ setLang(S.lang === 'en' ? 'ar' : 'en'); return render(); }
    if(b.dataset.go){ if(b.dataset.go === 'dash'){ S.note = ''; S.photo = null; S.pick = null; } return go(b.dataset.go); }
    if(b.dataset.track) return go('track', { current: b.dataset.track });
    if(b.dataset.dept){
      const d = b.dataset.dept;
      if(d === 'Coffee Shop') return go('coffee');
      if(d === 'Info') return go('info');
      return go('svc', { dept: d, pick: null, note: '', photo: null });
    }
    if(b.dataset.pick){ S.pick = b.dataset.pick; S.error = null; S.dup = null; return render(); }
    if(b.dataset.qty){ const k = b.dataset.key; S.cart[k] = Math.max(0, Math.min(10, (S.cart[k] || 0) + Number(b.dataset.qty))); if(!S.cart[k]) delete S.cart[k]; return S.view === 'coffee' && $('#card-' + k) ? updCoffee(k) : render(); }
    if(b.id === 'photoBtn'){ $('#photoIn').click(); return; }
    if(b.id === 'photoDel'){ S.photo = null; return render(); }
    if(b.dataset.sheet === 'no'){ S.sheet = null; return render(); }
    if(b.id === 'sendBtn'){
      const it = deptItems(S.dept).find(i => i.key === S.pick);
      S.sheet = { summary: nm(it) + (S.note ? ' · ' + S.note : ''), body: { kind: it.key, note: S.note, time: it.field === 'time' ? ($('#timeIn') || {}).value || S.time : undefined, photo: S.photo || undefined } };
      return render();
    }
    if(b.id === 'orderBtn'){
      const items = Object.entries(S.cart).map(([key, qty]) => ({ key, qty }));
      const cat = deptItems('Coffee Shop');
      S.sheet = { coffee: true, summary: items.map(i => i.qty + ' × ' + nm(cat.find(c => c.key === i.key))).join(', '), body: { kind: 'coffee_order', items, note: S.note } };
      return render();
    }
    if(b.id === 'callMeBtn'){ S.sheet = { summary: t('callMe'), body: { kind: 'rc_call' } }; return render(); }
    if(b.id === 'yesBtn' && S.sheet){ const body = S.sheet.body; return submit(body); }
  });
  document.addEventListener('input', e => {
    if(e.target.id === 'noteIn'){
      S.note = e.target.value;
      const btn = $('#sendBtn'); if(btn){ const it = deptItems(S.dept).find(i => i.key === S.pick); btn.disabled = !it || S.busy || (it.field === 'note-required' && S.note.trim().length < 3); }
    }
    if(e.target.id === 'timeIn') S.time = e.target.value;
  });
  document.addEventListener('change', async e => {
    if(e.target.id === 'photoIn' && e.target.files[0]){
      try{ S.photo = await shrink(e.target.files[0]); S.error = null; }catch(err){ S.error = t('err'); }
      render();
    }
  });

  // ---------------------------------------------------------------- start
  async function start(){
    try{
      S.session = await API.session(token);
      const st = store.get();
      if(st.lang){ setLang(st.lang); S.view = 'dash'; } else setLang('en');
      render(); refresh();
      setInterval(() => { if(document.visibilityState === 'visible' && !S.busy) refresh(); }, 10000);
    }catch(e){ S.view = 'error'; S.fatal = e.data && e.data.error; render(); }
  }
  window.GuestApp = { state: S, render, refresh, go };
  start();
})();
