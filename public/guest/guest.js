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
    tea: '<path d="M4 10h12v3a6 6 0 0 1-6 6h0a6 6 0 0 1-6-6zM16 11h1.5a2 2 0 0 1 0 4H15M9 4c-1 1 1 2 0 3M12 4c-1 1 1 2 0 3"/>',
    glass: '<path d="M6 4h12l-1.5 16h-9zM6.6 9h10.8"/>', juice: '<path d="M7 7h10l-1.3 13H8.3zM12 7l2-4h3"/><circle cx="12" cy="13" r="2"/>',
    bread: '<path d="M4 13c0-4 3.6-7 8-7s8 3 8 7v5H4zM9 9l1 4M12 8.5v4.5M15 9l-1 4"/>',
    sandwich: '<path d="M3 14l9-8 9 8zM4 14h16v2.5H4zM5 18.5h14"/>', snack: '<path d="M7 4h10l1 3-1 13H7L6 7zM6 7h12M10 12l1 1 3-3"/>',
    cart: '<path d="M3 4h2l2.2 10.5a1.5 1.5 0 0 0 1.5 1.2h8.6a1.5 1.5 0 0 0 1.5-1.2L20 8H6.2"/><circle cx="9.5" cy="19.5" r="1.3"/><circle cx="17" cy="19.5" r="1.3"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
    star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"/>',
    shirt: '<path d="M8.5 3.5L3.5 6.5l2 4 2-1V20h9V9.5l2 1 2-4-5-3a3.5 3.5 0 0 1-7 0z"/>',
    iron: '<path d="M3 17h15.5a2.5 2.5 0 0 0 2.5-2.5V9h-9.5A8.5 8.5 0 0 0 3 17zM8.5 6H18v3M7 13.5h.01M10 13.5h.01"/>',
    drop: '<path d="M12 3.5c3 4 6 7.2 6 10.8a6 6 0 0 1-12 0c0-3.6 3-6.8 6-10.8zM9.5 15a2.5 2.5 0 0 0 2.5 2.5"/>',
    bag: '<path d="M5 8.5h14l-1.2 11.5H6.2zM9 8.5V7a3 3 0 0 1 6 0v1.5"/>',
    card: '<rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h4"/>',
    cash: '<rect x="3" y="6.5" width="18" height="11" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6.5 9.5v5M17.5 9.5v5"/>',
    check: '<path d="M5 12l5 5L19 8"/>', plus: '<path d="M12 5v14M5 12h14"/>', cam: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>'
  };
  const svg = (k, cls) => `<svg class="${cls || ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${I[k]}</svg>`;

  const T = {
    en: {
      welcome: 'Welcome to', welcome2: 'Welcome', hotel: 'NAS Hotel', by: 'by Defaf Hospitality', detected: 'Room {r} detected from QR',
      tip: 'Scan, choose language, request service instantly.', gs: 'Guest Services', gsSub: "We're here to make your stay more comfortable.",
      room: 'Room {r}', lang: 'العربية',
      hk: 'Housekeeping', hkS: 'Room cleaning, extra items', mt: 'Maintenance', mtS: 'Report an issue', cf: 'Coffee Shop', cfS: 'Food & beverages to your room',
      ld: 'Laundry', ldS: 'Wash, iron & dry clean',
      ldTitle: 'Laundry', ldSub: 'Collected from your room', ldPickup: 'Laundry pickup only', ldPickupS: 'We collect your bag — our team counts the items',
      ldNote: 'Our laundry team will call your room to confirm, then collect your laundry. Pieces are counted at pickup. No payment or room charge is made now.',
      ldNotePh: 'e.g. fold, hang, light starch', demoLaundry: 'Demo price list — sample prices, not the final NAS Laundry prices.',
      ldNoList: 'Our laundry price list is coming soon. You can still ask us to collect your laundry.', ldOr: 'Prefer not to choose items?', perPiece: 'per piece',
      confirmLd: 'Send this laundry order for confirmation?', ldPickNote: 'Pickup notes (optional)',
      rc: 'Reception', rcS: 'Assistance, luggage, wake-up call', cp: 'Complaint', cpS: 'Let us know your feedback', inf: 'Hotel Information', infS: 'Facilities, timings and more',
      my: 'My Requests', myS: 'View request status', call: 'Call Reception', callS: 'Speak to our team',
      noRoom: 'No need to enter your room number.', noRoomS: 'We detected your room from the QR code.',
      back: 'Back to Services', choose: 'What do you need?', note: 'Add a note (optional)', noteReq: 'Please describe the request', time: 'Wake-up time',
      photo: 'Add a photo (optional)', photoBtn: 'Take or choose photo', photoRemove: 'Remove', send: 'Send request', sending: 'Sending…',
      cfTitle: 'Coffee Shop', cfSub: 'Delivered to your room', total: 'Total', sar: 'SAR', order: 'Confirm order request', nItems: '{n} items', less: 'Remove one', more: 'Add one', cfNotePh: 'e.g. no sugar, extra milk', cfNote: 'Our Coffee Shop team will call your room to confirm before preparing. No payment or room charge is made now.',
      all: 'All', add: 'Add to cart', added: 'In cart', unavailable: 'Unavailable', viewCart: 'View cart', cart: 'Your cart', cartEmpty: 'Your cart is empty.', browse: 'Browse the menu',
      remove: 'Remove', each: 'each', subtotal: 'Subtotal (excl. VAT)', vat: 'VAT {p}%', inclVat: 'Prices include {p}% VAT.', orderNote: 'Order notes (optional)',
      demoMenu: 'Demo menu — sample items and prices, not the final NAS Coffee Shop menu.', photoSoon: 'Photo coming soon', cartFull: 'Maximum 10 of one item.',
      cAcc: 'Confirmed', cAccD: 'The Coffee Shop confirmed your order.', cProg: 'Preparing', cProgD: 'Your order is being prepared.', cDone: 'Delivered', cDoneD: 'Your order will be delivered to your room.',
      rateQ: 'How was our service?', rateS: 'Your feedback helps us improve.', rateNote: 'Tell us about your experience (optional)', rateBtn: 'Submit rating', rateSending: 'Sending…',
      rateThanks: 'Thank you for your feedback!', rateYour: 'Your rating', rateNow: 'Rate', ratePending: 'Rate your completed request', rateLbl: ['', 'Poor', 'Fair', 'Good', 'Very good', 'Excellent'],
      rateStar: '{n} of 5 stars', rateChoose: 'Please choose 1 to 5 stars.', cpChoose: 'What is the complaint about?',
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
      payTitle: 'How would you like to pay?', payChoose: 'Please choose how you would like to pay.',
      payONLINE: 'Pay now', payONLINES: 'Apple Pay · mada · Visa · Mastercard — secure Lite page',
      payON_DELIVERY: 'Pay on delivery', payON_DELIVERYS: 'Cash or card when we bring your order',
      payROOM: 'Charge to my room', payROOMS: 'Added to your room bill',
      noteONLINE: 'You pay on Lite’s secure payment page. Your order goes to the Coffee Shop as soon as the payment is received.',
      noteON_DELIVERY: 'Our Coffee Shop team will call your room to confirm, then bring your order. Please pay on delivery (cash or card).',
      noteROOM: 'Our team will call your room to confirm. The amount is added to your room bill.',
      orderPay: 'Place order & pay', confirmPay: 'Place this order and pay now?', confirmCfPay: 'Place this order?', payment: 'Payment',
      awaitPay: 'Waiting for payment', awaitPayD: 'Complete the payment to send your order to the Coffee Shop.', payNow: 'Pay now',
      paidOnline: 'Paid online', paidOnlineD: 'Thank you — your payment was received.', payExpired: 'The payment was not completed, so this order was cancelled. You can order again any time.',
      payLeaving: 'Opening the secure payment page…', payWhen: 'Pay {t} SAR on delivery', payRoomLbl: 'Charged to Room {r}',
      paySt: { AWAITING_PAYMENT: 'Waiting for payment', PAID: 'Paid online', EXPIRED: 'Not paid', FAILED: 'Not paid', COLLECT: 'Pay on delivery', PAID_CASH: 'Paid on delivery', PAID_CARD: 'Paid on delivery', TO_POST: 'Charge to room', POSTED: 'Charged to room' },
      demo: 'Demo · sample data · nothing is sent to staff', status: { SENT: 'Sent', AWAITING_CONFIRMATION: 'Awaiting confirmation', AWAITING_PAYMENT: 'Waiting for payment', IN_PROGRESS: 'In progress', COMPLETED: 'Completed', CANCELLED: 'Cancelled' }
    },
    ar: {
      welcome: 'أهلاً بك في', welcome2: 'أهلاً وسهلاً', hotel: 'فندق ناس', by: 'ضفاف للضيافة', detected: 'تم التعرف على الغرفة {r} من رمز QR',
      tip: 'امسح الرمز، اختر اللغة، واطلب الخدمة فوراً.', gs: 'خدمات الضيوف', gsSub: 'نحن هنا لنجعل إقامتك أكثر راحة.',
      room: 'غرفة {r}', lang: 'English',
      hk: 'التدبير المنزلي', hkS: 'تنظيف الغرفة، مستلزمات إضافية', mt: 'الصيانة', mtS: 'الإبلاغ عن مشكلة', cf: 'المقهى', cfS: 'مأكولات ومشروبات إلى غرفتك',
      ld: 'المغسلة', ldS: 'غسيل، كي وتنظيف جاف',
      ldTitle: 'المغسلة', ldSub: 'نستلمها من غرفتك', ldPickup: 'استلام الغسيل فقط', ldPickupS: 'نستلم الحقيبة ويقوم فريقنا بعدّ القطع',
      ldNote: 'سيتصل فريق المغسلة بغرفتك للتأكيد ثم يستلم ملابسك. يتم عدّ القطع عند الاستلام. لا يتم أي دفع أو إضافة على الغرفة الآن.',
      ldNotePh: 'مثال: طي، تعليق، نشا خفيف', demoLaundry: 'قائمة أسعار تجريبية — أسعار نموذجية، وليست الأسعار النهائية لمغسلة ناس.',
      ldNoList: 'قائمة أسعار المغسلة قريباً. يمكنك طلب استلام الغسيل الآن.', ldOr: 'لا تريد اختيار القطع؟', perPiece: 'للقطعة',
      confirmLd: 'إرسال طلب الغسيل للتأكيد؟', ldPickNote: 'ملاحظات الاستلام (اختياري)',
      rc: 'الاستقبال', rcS: 'مساعدة، أمتعة، مكالمة إيقاظ', cp: 'شكوى', cpS: 'شاركنا ملاحظاتك', inf: 'معلومات الفندق', infS: 'المرافق والمواعيد والمزيد',
      my: 'طلباتي', myS: 'متابعة حالة الطلب', call: 'الاتصال بالاستقبال', callS: 'تحدث مع فريقنا',
      noRoom: 'لا حاجة لإدخال رقم الغرفة.', noRoomS: 'تم التعرف على غرفتك من رمز QR.',
      back: 'العودة إلى الخدمات', choose: 'ماذا تحتاج؟', note: 'أضف ملاحظة (اختياري)', noteReq: 'يرجى وصف الطلب', time: 'وقت الإيقاظ',
      photo: 'أضف صورة (اختياري)', photoBtn: 'التقط أو اختر صورة', photoRemove: 'إزالة', send: 'إرسال الطلب', sending: 'جارٍ الإرسال…',
      cfTitle: 'المقهى', cfSub: 'التوصيل إلى غرفتك', total: 'المجموع', sar: 'ريال', order: 'تأكيد طلب الشراء', nItems: '{n} عناصر', less: 'إزالة واحد', more: 'إضافة واحد', cfNotePh: 'مثال: بدون سكر، حليب إضافي', cfNote: 'سيتصل فريق المقهى بغرفتك للتأكيد قبل التحضير. لا يتم أي دفع أو إضافة على الغرفة الآن.',
      all: 'الكل', add: 'أضف إلى السلة', added: 'في السلة', unavailable: 'غير متوفر', viewCart: 'عرض السلة', cart: 'سلتك', cartEmpty: 'سلتك فارغة.', browse: 'تصفح القائمة',
      remove: 'إزالة', each: 'للقطعة', subtotal: 'المجموع الفرعي (بدون الضريبة)', vat: 'ضريبة القيمة المضافة {p}٪', inclVat: 'الأسعار شاملة ضريبة القيمة المضافة {p}٪.', orderNote: 'ملاحظات الطلب (اختياري)',
      demoMenu: 'قائمة تجريبية — أصناف وأسعار نموذجية، وليست القائمة النهائية لمقهى ناس.', photoSoon: 'الصورة قريباً', cartFull: 'الحد الأقصى 10 من الصنف الواحد.',
      cAcc: 'تم التأكيد', cAccD: 'أكد المقهى طلبك.', cProg: 'قيد التحضير', cProgD: 'يتم تحضير طلبك.', cDone: 'تم التوصيل', cDoneD: 'سيتم توصيل طلبك إلى غرفتك.',
      rateQ: 'كيف كانت خدمتنا؟', rateS: 'ملاحظاتك تساعدنا على التحسن.', rateNote: 'أخبرنا عن تجربتك (اختياري)', rateBtn: 'إرسال التقييم', rateSending: 'جارٍ الإرسال…',
      rateThanks: 'شكراً لملاحظاتك!', rateYour: 'تقييمك', rateNow: 'قيّم', ratePending: 'قيّم طلبك المكتمل', rateLbl: ['', 'ضعيف', 'مقبول', 'جيد', 'جيد جداً', 'ممتاز'],
      rateStar: '{n} من 5 نجوم', rateChoose: 'يرجى اختيار من 1 إلى 5 نجوم.', cpChoose: 'ما موضوع الشكوى؟',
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
      payTitle: 'كيف تود الدفع؟', payChoose: 'يرجى اختيار طريقة الدفع.',
      payONLINE: 'ادفع الآن', payONLINES: 'Apple Pay · مدى · فيزا · ماستركارد — صفحة دفع آمنة من لايت',
      payON_DELIVERY: 'الدفع عند الاستلام', payON_DELIVERYS: 'نقداً أو بالبطاقة عند توصيل طلبك',
      payROOM: 'أضفه على فاتورة غرفتي', payROOMS: 'يُضاف المبلغ إلى فاتورة غرفتك',
      noteONLINE: 'تدفع عبر صفحة الدفع الآمنة من لايت. يصل طلبك إلى المقهى فور استلام الدفعة.',
      noteON_DELIVERY: 'سيتصل فريق المقهى بغرفتك للتأكيد ثم يوصل طلبك. يرجى الدفع عند الاستلام (نقداً أو بالبطاقة).',
      noteROOM: 'سيتصل فريقنا بغرفتك للتأكيد. يُضاف المبلغ إلى فاتورة غرفتك.',
      orderPay: 'أرسل الطلب وادفع', confirmPay: 'إرسال الطلب والدفع الآن؟', confirmCfPay: 'إرسال هذا الطلب؟', payment: 'الدفع',
      awaitPay: 'بانتظار الدفع', awaitPayD: 'أكمل الدفع ليصل طلبك إلى المقهى.', payNow: 'ادفع الآن',
      paidOnline: 'تم الدفع إلكترونياً', paidOnlineD: 'شكراً لك — تم استلام دفعتك.', payExpired: 'لم تكتمل عملية الدفع، لذلك أُلغي هذا الطلب. يمكنك الطلب مرة أخرى في أي وقت.',
      payLeaving: 'جارٍ فتح صفحة الدفع الآمنة…', payWhen: 'ادفع {t} ريال عند الاستلام', payRoomLbl: 'أضيف على الغرفة {r}',
      paySt: { AWAITING_PAYMENT: 'بانتظار الدفع', PAID: 'مدفوع إلكترونياً', EXPIRED: 'لم يُدفع', FAILED: 'لم يُدفع', COLLECT: 'الدفع عند الاستلام', PAID_CASH: 'دُفع عند الاستلام', PAID_CARD: 'دُفع عند الاستلام', TO_POST: 'على فاتورة الغرفة', POSTED: 'أضيف على الغرفة' },
      demo: 'نسخة تجريبية · بيانات تجريبية · لا يُرسل شيء للموظفين', status: { SENT: 'تم الإرسال', AWAITING_CONFIRMATION: 'بانتظار التأكيد', AWAITING_PAYMENT: 'بانتظار الدفع', IN_PROGRESS: 'قيد التنفيذ', COMPLETED: 'مكتمل', CANCELLED: 'ملغى' }
    }
  };

  const token = (location.pathname.match(/\/g\/([A-Za-z0-9_-]{16,64})/) || [])[1] || new URLSearchParams(location.search).get('t') || (window.GUEST_DEMO_TOKEN || '');
  const S = { lang: 'en', view: 'welcome', session: null, dept: null, pick: null, note: '', cfNote: '', time: '07:00', photo: null, cart: {}, cfCat: 'all', shop: 'coffee', catSel: { coffee: 'all', laundry: 'all' }, shopNote: { coffee: '', laundry: '' }, payMethod: null, busy: false, error: null, dup: null, current: null, mine: [], sheet: null, rate: {} };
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
    ['Housekeeping', 'bed', 'hk', 'hkS'], ['Maintenance', 'tool', 'mt', 'mtS'], ['Coffee Shop', 'cup', 'cf', 'cfS'], ['Laundry', 'shirt', 'ld', 'ldS'],
    ['Reception', 'bell', 'rc', 'rcS'], ['Complaint', 'doc', 'cp', 'cpS'], ['Info', 'info', 'inf', 'infS']
  ];
  function vDash(){
    const n = S.mine.filter(r => r.status !== 'COMPLETED' && r.status !== 'CANCELLED').length;
    return header() + `<section class="dash-hero"><h1>${esc(t('gs'))}</h1><p>${esc(t('gsSub'))}</p><span class="chip" id="roomChip">${svg('bed')}${esc(t('room', { r: S.session.room }))}</span></section>
      <main class="page">
        <div id="asstSlot" class="asst-slot"></div>
        ${(() => { const r = S.mine.filter(x => x.canRate).sort((a, b) => b.createdAt - a.createdAt)[0];
          return r ? `<button class="ratebanner" data-track="${esc(r.ref)}" id="rateBanner">${starsRow(5, 'xs')}<span><b>${esc(t('ratePending'))}</b><small>${esc(S.lang === 'ar' ? r.titleAr : r.titleEn)} · ${esc(r.ref)}</small></span>${svg('chev', 'go')}</button>` : ''; })()}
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
    if(dept === 'Complaint') return cat.filter(c => c.complaint);
    if(dept === 'Reception') return cat.filter(c => c.dept === 'Reception' && !c.complaint);
    return cat.filter(c => c.dept === dept);
  }
  const deptMeta = { Housekeeping: ['bed', 'hk', 'hkS'], Maintenance: ['tool', 'mt', 'mtS'], Reception: ['bell', 'rc', 'rcS'], Complaint: ['doc', 'cp', 'cpS'] };

  function vService(){
    const [ic, k, ks] = deptMeta[S.dept];
    const items = deptItems(S.dept);
    const it = items.find(i => i.key === S.pick);
    const photoOk = S.dept === 'Maintenance' || S.dept === 'Complaint';
    const needNote = it && it.field === 'note-required';
    let h = header() + backBtn() + `<main class="page">
      <div class="head"><div class="badge">${svg(ic)}</div><div><h2>${esc(t(k))}</h2><p>${esc(t(ks))}</p></div></div>`;
    h += `<div class="field"><label>${esc(S.dept === 'Complaint' ? t('cpChoose') : t('choose'))}</label><div class="opts">` + items.map(i =>
      `<button class="opt ${S.pick === i.key ? 'on' : ''}" data-pick="${esc(i.key)}" id="opt-${esc(i.key)}" aria-pressed="${S.pick === i.key}"><span><b>${esc(nm(i))}</b><small>${esc(desc(i))}</small></span><span class="radio"></span></button>`).join('') + `</div></div>`;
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

  /* ---------------- Coffee Shop: digital menu + cart
     Photos: /guest/menu/<key>.jpg (same origin, CSP-safe). An item without a
     photo shows a branded category placeholder; a photo that fails to load
     swaps to the same placeholder (no broken-image icons). Prices are
     VAT-inclusive; the server recomputes every total. */
  const CAT_ICON = { hot: 'cup', cold: 'glass', breakfast: 'bread', coffee: 'cup', tea: 'tea', drinks: 'glass', juice: 'juice', bakery: 'bread', sandwiches: 'sandwich', snacks: 'snack', wash_iron: 'shirt', iron: 'iron', dry_clean: 'drop' };
  // Two price lists share one model: the Coffee Shop menu and the Laundry price list.
  const SHOP = {
    coffee: { dept: 'Coffee Shop', icon: 'cup', title: 'cfTitle', sub: 'cfSub', note: 'cfNote', notePh: 'cfNotePh', noteLbl: 'orderNote', demo: 'demoMenu', kind: 'coffee_order', confirm: 'confirmCf', info: () => S.session.menu },
    laundry: { dept: 'Laundry', icon: 'shirt', title: 'ldTitle', sub: 'ldSub', note: 'ldNote', notePh: 'ldNotePh', noteLbl: 'orderNote', demo: 'demoLaundry', kind: 'laundry_order', confirm: 'confirmLd', info: () => S.session.laundry },
  };
  const shopOfItem = c => c.shop || (c.dept === 'Coffee Shop' ? 'coffee' : null);
  const menu = (shop = S.shop) => SHOP[shop].info() || { demo: false, vatRate: 0.15, categories: [] };
  const shopItems = (shop = S.shop) => S.session.catalog.filter(c => shopOfItem(c) === shop);
  const cfItems = () => shopItems(S.shop);
  const ph = i => `<span class="ph">${svg(CAT_ICON[i.cat] || SHOP[shopOfItem(i) || 'coffee'].icon)}<small>${esc(t('photoSoon'))}</small></span>`;
  // Server gives an absolute same-origin path ("/guest/menu/…" or "/api/guest/<token>/menu-photo/…");
  // the browser preview gives a relative one. Anything else is ignored.
  const photoSrc = u => typeof u !== 'string' ? null : /^\/(guest\/menu|api\/guest)\//.test(u) ? u : /^(\.\/)?guest\/menu\/[a-z0-9_]+\.jpg$/.test(u) ? u : /^data:image\/(jpeg|png|webp);base64,/.test(u) ? u : null;
  const menuPhoto = i => photoSrc(i.photoUrl)
    ? `<img src="${esc(photoSrc(i.photoUrl))}" alt="" loading="lazy" decoding="async" width="400" height="260" data-fallback="${esc(CAT_ICON[i.cat] || SHOP[shopOfItem(i) || 'coffee'].icon)}">`
    : ph(i);
  const money = n => (Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, '');
  const pct = () => Math.round(menu().vatRate * 100);
  function cartTotals(shop = S.shop){
    const items = shopItems(shop), lines = [];
    for(const [key, qty] of Object.entries(S.cart)){ const c = items.find(x => x.key === key); if(c && c.available !== false && qty > 0) lines.push({ c, qty, line: Math.round(c.price * qty * 100) / 100 }); }
    const total = Math.round(lines.reduce((s, l) => s + l.line, 0) * 100) / 100;
    const r = menu(shop).vatRate, vat = Math.round(total * r / (1 + r) * 100) / 100;
    return { lines, total, vat, subtotal: Math.round((total - vat) * 100) / 100, count: lines.reduce((s, l) => s + l.qty, 0) };
  }
  // Payment choice (Coffee Shop, once the real menu is published): the server lists what is on offer.
  const payMethods = (shop = S.shop) => shop === 'coffee' ? ((menu(shop).payMethods) || []) : [];
  const PAY_ICON = { ONLINE: 'card', ON_DELIVERY: 'cash', ROOM: 'bed' };
  function saveCart(){ const st = store.get(); st.cart = S.cart; store.set(st); }
  const stepper = (i, q) => `<span class="step"><button data-qty="-1" data-key="${esc(i.key)}" aria-label="${esc(t('less'))} ${esc(nm(i))}" id="minus-${esc(i.key)}">−</button><span id="qty-${esc(i.key)}" aria-live="polite">${q}</span><button data-qty="1" data-key="${esc(i.key)}" aria-label="${esc(t('more'))} ${esc(nm(i))}" id="plus-${esc(i.key)}"${q >= 10 ? ' disabled' : ''}>+</button></span>`;
  function productCard(i){
    const q = S.cart[i.key] || 0, k = esc(i.key), off = i.available === false;
    return `<article class="pc${q ? ' sel' : ''}${off ? ' off' : ''}" id="card-${k}" data-cat="${esc(i.cat || '')}"><div class="pimg">${menuPhoto(i)}${off ? `<span class="na">${esc(t('unavailable'))}</span>` : ''}<span class="qbadge" id="qb-${k}"${q ? '' : ' hidden'}>${q}</span></div>
      <div class="pbody"><b class="pname">${esc(nm(i))}</b>${desc(i) ? `<small class="pdesc">${esc(desc(i))}</small>` : ''}
      <div class="price">${money(i.price)} <small>${esc(t('sar'))}${shopOfItem(i) === 'laundry' ? ' · ' + esc(t('perPiece')) : ''}</small></div>
      <div class="pact" id="act-${k}">${off ? `<button class="addb" disabled id="add-${k}">${esc(t('unavailable'))}</button>` : q ? stepper(i, q) : `<button class="addb" data-add="${k}" id="add-${k}">${svg('plus')}${esc(t('add'))}</button>`}</div></div></article>`;
  }
  const catName = (shop, key) => { const c = (menu(shop).categories || []).find(x => x.key === key); return c ? nm(c) : ''; };
  function cartBar(){
    const { total, count } = cartTotals();
    return `<div class="orderbar" id="cartBar"${count ? '' : ' hidden'}><div class="ob-sum"><small id="cartCount">${esc(t('nItems', { n: count }))}</small><b><span id="total">${money(total)} ${esc(t('sar'))}</span></b></div>
      <button class="cta" data-go="cart" id="viewCartBtn">${svg('cart')}${esc(t('viewCart'))}</button></div>`;
  }
  const pickupItem = () => S.session.catalog.find(c => c.key === 'hk_laundry');
  function vShop(shop){
    S.shop = shop;
    const cfg = SHOP[shop], m = menu(shop), items = shopItems(shop), cur = S.catSel[shop] || 'all';
    let h = header() + backBtn() + `<main class="page coffee ${shop}"><div class="head"><div class="badge">${svg(cfg.icon)}</div><div><h2>${esc(t(cfg.title))}</h2><p>${esc(t(cfg.sub))}</p></div>
      ${items.length ? `<button class="cartbtn" data-go="cart" id="cartIcon" aria-label="${esc(t('viewCart'))}">${svg('cart')}<span id="cartIconN"${cartTotals(shop).count ? '' : ' hidden'}>${cartTotals(shop).count}</span></button>` : ''}</div>`;
    if(shop === 'laundry'){
      const p = pickupItem();
      if(!items.length) h += `<div class="info-note" id="ldNoList">${svg('info')}<span>${esc(t('ldNoList'))}</span></div>`;
      if(p) h += `<div class="pickup" id="ldPickup">${items.length ? `<small>${esc(t('ldOr'))}</small>` : ''}<button class="opt" data-pickup="${esc(p.key)}" id="pickupBtn"><span class="pk">${svg('bag')}</span><span><b>${esc(nm(p))}</b><small>${esc(desc(p))}</small></span>${svg('chev', 'go')}</button></div>`;
      if(!items.length) return h + `</main>`;
    }
    if(m.demo) h += `<div class="demo-tag" id="demoMenuTag">${svg('info')}<span>${esc(t(cfg.demo))}</span></div>`;
    if(m.categories.length > 1) h += `<nav class="cats" id="catBar" aria-label="Menu">` + [{ key: 'all', en: T.en.all, ar: T.ar.all }].concat(m.categories)
      .map(c => `<button class="cat${cur === c.key ? ' on' : ''}" data-cat="${esc(c.key)}" id="cat-${esc(c.key)}" aria-pressed="${cur === c.key}">${c.key !== 'all' ? svg(CAT_ICON[c.key] || cfg.icon) : ''}${esc(nm(c))}</button>`).join('') + `</nav>`;
    const shown = cur === 'all' ? m.categories.map(c => c.key) : [cur];
    for(const ck of (m.categories.length ? shown : [null])){
      const list = items.filter(i => !ck || i.cat === ck); if(!list.length) continue;
      const c = m.categories.find(x => x.key === ck);
      if(c && cur === 'all') h += `<h3 class="cat-h">${esc(nm(c))}</h3>`;
      h += `<div class="pgrid" data-section="${esc(ck || '')}">${list.map(productCard).join('')}</div>`;
    }
    h += `<p class="vatnote">${esc(t('inclVat', { p: pct() }))}</p></main>` + cartBar();
    return h;
  }
  const vCoffee = () => vShop('coffee');
  // Quantity changes update the cards in place (no re-render: photos stay put, no flicker).
  function updCoffee(k){
    const i = cfItems().find(x => x.key === k); if(!i) return render();
    const q = S.cart[k] || 0, { total, count } = cartTotals();
    const set = (id, fn) => { const el = document.getElementById(id); if(el) fn(el); };
    set('qb-' + k, el => { el.textContent = q; el.hidden = !q; });
    set('card-' + k, el => el.classList.toggle('sel', !!q));
    set('act-' + k, el => { el.innerHTML = q ? stepper(i, q) : `<button class="addb" data-add="${esc(k)}" id="add-${esc(k)}">${svg('plus')}${esc(t('add'))}</button>`; });
    set('total', el => { el.textContent = money(total) + ' ' + t('sar'); });
    set('cartCount', el => { el.textContent = t('nItems', { n: count }); });
    set('cartBar', el => { el.hidden = !count; });
    set('cartIconN', el => { el.textContent = count; el.hidden = !count; });
  }
  function vCart(){
    const shop = S.shop, cfg = SHOP[shop], c = cartTotals(shop);
    let h = header() + backBtn(shop).replace(esc(t('back')), esc(t(cfg.title))) + `<main class="page"><div class="head"><div class="badge">${svg('cart')}</div><div><h2>${esc(t('cart'))}</h2><p>${esc(t(cfg.sub))}</p></div></div>`;
    if(!c.lines.length) return h + `<div class="empty" id="cartEmpty">${esc(t('cartEmpty'))}</div><button class="cta" data-go="${shop}">${esc(t('browse'))}</button></main>`;
    h += `<div class="cartlist" id="cartList">` + c.lines.map(({ c: i, qty, line }) => `<div class="cl" id="line-${esc(i.key)}"><div class="climg">${menuPhoto(i)}</div>
      <div class="clb"><b>${esc(nm(i))}</b><small>${shop === 'laundry' && i.cat ? esc(catName('laundry', i.cat)) + ' · ' : ''}${money(i.price)} ${esc(t('sar'))} ${esc(t('each'))}</small>
      <div class="clrow">${stepper(i, qty)}<span class="clt" id="lt-${esc(i.key)}">${money(line)} ${esc(t('sar'))}</span></div></div>
      <button class="rm" data-remove="${esc(i.key)}" id="rm-${esc(i.key)}" aria-label="${esc(t('remove'))} ${esc(nm(i))}">${svg('trash')}</button></div>`).join('') + `</div>`;
    h += `<div class="field"><label for="cfNoteIn">${esc(t(cfg.noteLbl))}</label><textarea id="cfNoteIn" maxlength="500" placeholder="${esc(t(cfg.notePh))}">${esc(S.shopNote[shop])}</textarea></div>
      <div class="sum" id="cartSum"><span>${esc(t('subtotal'))}</span><b id="subOut">${money(c.subtotal)} ${esc(t('sar'))}</b>
      <span>${esc(t('vat', { p: pct() }))}</span><b id="vatOut">${money(c.vat)} ${esc(t('sar'))}</b>
      <span class="tot">${esc(t('total'))}</span><b class="tot" id="totOut">${money(c.total)} ${esc(t('sar'))}</b></div>`;
    const pm = payMethods(shop);
    if(pm.length){
      if(S.payMethod && !pm.includes(S.payMethod)) S.payMethod = null;
      h += `<div class="field"><label>${esc(t('payTitle'))}</label><div class="opts" id="payOpts" role="radiogroup">` + pm.map(m =>
        `<button class="opt ${S.payMethod === m ? 'on' : ''}" data-pay="${m}" id="pay-${m}" role="radio" aria-checked="${S.payMethod === m}"><span class="pk">${svg(PAY_ICON[m])}</span><span><b>${esc(t('pay' + m))}</b><small>${esc(t('pay' + m + 'S'))}</small></span><span class="radio"></span></button>`).join('') + `</div></div>`;
      if(S.payMethod) h += `<div class="warn" id="payNote">${esc(t('note' + S.payMethod))}</div>`;
    } else h += `<div class="warn">${esc(t(cfg.note))}</div>`;
    if(menu(shop).demo) h += `<div class="demo-tag">${svg('info')}<span>${esc(t(cfg.demo))}</span></div>`;
    if(S.error) h += `<div class="err" id="err">${esc(S.error)}</div>`;
    const ready = c.count && !S.busy && (!pm.length || S.payMethod);
    h += `<button class="cta" id="orderBtn" ${ready ? '' : 'disabled'}>${esc(S.busy ? (S.leaving ? t('payLeaving') : t('sending')) : (S.payMethod === 'ONLINE' && pm.length ? t('orderPay') : t('order')))}</button></main>`;
    return h;
  }

  /* ---------------- tracking + rating */
  function timeline(r){
    const s = r.status, st = [], cf = r.kind === 'coffee_order', online = r.pay && r.pay.method === 'ONLINE';
    if(online) st.push(s === 'AWAITING_PAYMENT' ? ['awaitPay', 'awaitPayD', 'now', r.createdAt] : r.pay.status === 'PAID' ? ['paidOnline', 'paidOnlineD', 'done', r.pay.paidAt] : ['awaitPay', 'payExpired', '', r.createdAt]);
    else if(r.needsConfirm) st.push(['sWait', 'sWaitD', s === 'AWAITING_CONFIRMATION' ? 'now' : 'done', r.createdAt]);
    else st.push(['sSent', 'sSentD', 'done', r.createdAt]);
    const accepted = s === 'IN_PROGRESS' || s === 'COMPLETED';
    st.push([cf ? 'cAcc' : 'sAcc', cf ? 'cAccD' : 'sAccD', accepted ? 'done' : '', r.acceptedAt]);
    st.push([cf ? 'cProg' : 'sProg', cf ? 'cProgD' : 'sProgD', s === 'COMPLETED' ? 'done' : s === 'IN_PROGRESS' ? 'now' : '', null]);
    st.push([cf ? 'cDone' : 'sDone', s === 'COMPLETED' ? 'sDoneY' : (cf ? 'cDoneD' : 'sDoneD'), s === 'COMPLETED' ? 'done' : '', r.completedAt]);
    return `<ol class="tl" id="timeline">` + st.map(([k, d, c, at]) => `<li class="${c}"><span class="dot">${c === 'done' ? svg('check') : ''}</span><span><b>${esc(t(k))}${at ? `<time>${esc(fmtClock(at))}</time>` : ''}</b><small>${esc(t(d))}</small></span></li>`).join('') + `</ol>`;
  }
  const starsRow = (n, cls) => `<span class="stars ${cls || ''}" role="img" aria-label="${esc(t('rateStar', { n }))}">${[1, 2, 3, 4, 5].map(i => `<span class="${i <= n ? 'on' : ''}">${svg('star')}</span>`).join('')}</span>`;
  function rateCard(r){
    if(r.rating) return `<div class="rate done" id="rateDone">${svg('check', 'rk')}<div><b>${esc(t('rateThanks'))}</b><small>${esc(t('rateYour'))}</small>${starsRow(r.rating.stars, 'sm')}</div></div>`;
    if(!r.canRate) return '';
    const cur = S.rate[r.ref] || { stars: 0, comment: '' };
    return `<section class="rate" id="rateCard" aria-labelledby="rateQ"><h3 id="rateQ">${esc(t('rateQ'))}</h3><p>${esc(t('rateS'))}</p>
      <div class="starpick" role="radiogroup" aria-label="${esc(t('rateQ'))}">${[1, 2, 3, 4, 5].map(i => `<button role="radio" aria-checked="${cur.stars === i}" class="${i <= cur.stars ? 'on' : ''}" data-star="${i}" id="star-${i}" aria-label="${esc(t('rateStar', { n: i }))}">${svg('star')}</button>`).join('')}</div>
      <div class="starlbl" id="starLbl">${cur.stars ? esc(T[S.lang].rateLbl[cur.stars]) : '&nbsp;'}</div>
      <label class="sr" for="rateNote">${esc(t('rateNote'))}</label><textarea id="rateNote" maxlength="500" placeholder="${esc(t('rateNote'))}">${esc(cur.comment)}</textarea>
      ${S.rateErr ? `<div class="err" id="rateErr">${esc(S.rateErr)}</div>` : ''}
      <button class="cta" id="rateBtn" ${cur.stars && !S.busy ? '' : 'disabled'}>${svg('star')}${esc(S.busy ? t('rateSending') : t('rateBtn'))}</button></section>`;
  }
  function vTrack(){
    const r = S.mine.find(x => x.ref === S.current);
    if(!r) return header() + backBtn() + `<main class="page"><div class="empty">${esc(t('none'))}</div></main>`;
    const title = S.lang === 'ar' ? r.titleAr : r.titleEn;
    const cpx = /^cp_/.test(r.kind);
    const deptName = { Housekeeping: t('hk'), Maintenance: t('mt'), 'Coffee Shop': t('cf'), Laundry: t('ld'), Reception: cpx ? t('cp') : t('rc') }[r.dept] || r.dept;
    const icon = { Housekeeping: 'bed', Maintenance: 'tool', 'Coffee Shop': 'cup', Laundry: 'shirt', Reception: cpx ? 'doc' : 'bell' }[r.dept] || 'bell';
    let items = '';
    if(r.items && Array.isArray(r.items)) items = `<div class="kv" style="margin-top:8px" id="orderLines">${r.items.map(l => `<span>${l.qty} ×</span><b>${esc(S.lang === 'ar' ? l.ar : l.en)}${l.cat && r.kind === 'laundry_order' ? ' <small>(' + esc(catName('laundry', l.cat)) + ')</small>' : ''} <small class="lt">${money(l.line != null ? l.line : l.price * l.qty)} ${esc(t('sar'))}</small></b>`).join('')}
      ${r.subtotal != null ? `<span>${esc(t('subtotal'))}</span><b>${money(r.subtotal)} ${esc(t('sar'))}</b><span>${esc(t('vat', { p: pct() }))}</span><b>${money(r.vat)} ${esc(t('sar'))}</b>` : ''}
      <span>${esc(t('total'))}</span><b id="orderTotal">${money(r.amount)} ${esc(t('sar'))}</b>
      ${r.pay ? `<span>${esc(t('payment'))}</span><b id="payStatus">${esc(T[S.lang].paySt[r.pay.status] || r.pay.status)}</b>` : ''}</div>`;
    let payBox = '';
    if(r.pay && r.pay.status === 'AWAITING_PAYMENT') payBox = `<div class="warn" id="payBox"><b>${esc(t('awaitPay'))}</b><br>${esc(t('awaitPayD'))}</div>` + (r.pay.url ? `<a class="cta" id="payNowBtn" href="${esc(r.pay.url)}" rel="noopener noreferrer">${svg('card')}${esc(t('payNow'))} · ${money(r.amount)} ${esc(t('sar'))}</a>` : '');
    else if(r.pay && (r.pay.status === 'EXPIRED' || r.pay.status === 'FAILED')) payBox = `<div class="warn" id="payBox">${esc(t('payExpired'))}</div>`;
    else if(r.pay && r.pay.status === 'COLLECT') payBox = `<div class="info-note" id="payBox">${svg('cash')}<span>${esc(t('payWhen', { t: money(r.amount) }))}</span></div>`;
    else if(r.pay && (r.pay.status === 'TO_POST' || r.pay.status === 'POSTED')) payBox = `<div class="info-note" id="payBox">${svg('bed')}<span>${esc(t('payRoomLbl', { r: r.room }))}</span></div>`;
    return header() + backBtn() + `<main class="page"><div class="card">
      <div class="head"><div class="badge">${svg(icon)}</div><div><h2>${esc(deptName)}</h2><p style="font-size:17px;color:var(--navy)">${esc(title)}</p></div></div>
      <div class="kv" style="margin-top:12px"><span>${esc(t('reqId'))}</span><b id="refOut">${esc(r.ref)}</b><span>${esc(t('roomN'))}</span><b>${esc(t('room', { r: r.room }))}</b><span>${esc(t('requested'))}</span><b>${esc(fmtTime(r.createdAt))}</b></div>
      ${items}${payBox}${timeline(r)}
      ${r.status === 'COMPLETED' || r.status === 'AWAITING_PAYMENT' || r.status === 'CANCELLED' ? '' : `<div class="ok">${svg('check')}<span><b>${esc(t('okBox'))}</b><br>${esc(r.needsConfirm && r.status === 'AWAITING_CONFIRMATION' ? (r.pay ? t('note' + r.pay.method) : t(r.kind === 'laundry_order' ? 'ldNote' : 'cfNote')) : t('okBoxS'))}</span></div>`}</div>
      ${rateCard(r)}
      <button class="cta" data-go="dash" id="newReqBtn">${svg('plus')}${esc(t('newReq'))}</button>
      <button class="cta ghost" data-go="dash">${svg('back')}${esc(t('back'))}</button></main>`;
  }
  function vMine(){
    const list = S.mine.slice().sort((a, b) => b.createdAt - a.createdAt);
    return header() + backBtn() + `<main class="page"><div class="head"><div class="badge">${svg('list')}</div><div><h2>${esc(t('my'))}</h2><p>${esc(t('privacy'))}</p></div></div>
      <div class="reqs" id="reqList">${list.length ? list.map(r => `<button class="req" data-track="${esc(r.ref)}" id="req-${esc(r.ref)}"><span><b>${esc(S.lang === 'ar' ? r.titleAr : r.titleEn)}</b><small>${esc(r.ref)} · ${esc(fmtTime(r.createdAt))}${r.canRate ? ' · ' + esc(T[S.lang].status.COMPLETED) : ''}</small>${r.rating ? starsRow(r.rating.stars, 'xs') : ''}</span>${r.canRate ? `<span class="pill p-RATE">${svg('star')}${esc(t('rateNow'))}</span>` : `<span class="pill p-${r.status}">${esc(T[S.lang].status[r.status] || r.status)}</span>`}</button>`).join('') : `<div class="empty">${esc(t('none'))}</div>`}</div></main>`;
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
    const title = S.sheet.pay ? t(S.sheet.pay === 'ONLINE' ? 'confirmPay' : 'confirmCfPay') : S.sheet.coffee ? t(SHOP[S.sheet.shop || 'coffee'].confirm) : t('confirmT');
    return `<div class="sheet-bg" data-sheet="no"></div><div class="sheet" role="dialog" aria-modal="true"><h3>${esc(title)}</h3>
      <p style="margin:0;color:var(--muted)">${esc(S.sheet.summary)}</p>
      <button class="cta" id="yesBtn">${esc(t('yes'))}</button><button class="cta ghost" data-sheet="no">${esc(t('cancel'))}</button></div>`;
  }

  function render(){
    const v = S.view;
    let h = v === 'welcome' ? vWelcome() : v === 'dash' ? vDash() : v === 'svc' ? vService() : v === 'coffee' ? vShop('coffee') : v === 'laundry' ? vShop('laundry') : v === 'cart' ? vCart()
      : v === 'track' ? vTrack() : v === 'mine' ? vMine() : v === 'info' ? vInfo() : v === 'call' ? vCall() : vError(S.fatal);
    $('#app').innerHTML = `<div class="wrap">${h}</div>` + vSheet();
    const ta = $('#noteIn'); if(ta && S._focusNote){ ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  }
  function go(view, extra){ Object.assign(S, { view, error: null, dup: null, sheet: null, rateErr: null }, extra || {}); render(); window.scrollTo(0, 0); if(view === 'mine' || view === 'track' || view === 'dash') refresh(); }

  // ---------------------------------------------------------------- data
  async function refresh(){
    const st = store.get(); const list = (st.reqs || []).slice(-30);
    if(!list.length){ S.mine = []; return; }
    try{
      const r = await API.track(token, list);
      S.mine = r.requests || [];
      // forget keys the server no longer returns (older than 3 days)
      const keep = new Set(S.mine.map(x => x.ref)); st.reqs = list.filter(x => keep.has(x.ref)); store.set(st);
      const typing = document.activeElement && /^(rateNote|noteIn|cfNoteIn)$/.test(document.activeElement.id);
      if(['mine', 'track', 'dash'].includes(S.view) && !S.sheet && !typing && !S.busy) render();
    }catch(e){ /* offline: keep last view */ }
  }
  async function sendRating(ref){
    const cur = S.rate[ref] || {}; const k = ((store.get().reqs || []).find(x => x.ref === ref) || {}).key;
    if(!cur.stars){ S.rateErr = t('rateChoose'); return render(); }
    S.busy = true; S.rateErr = null; render();
    try{
      const r = await API.rate(token, { ref, key: k, stars: cur.stars, comment: cur.comment || '' });
      const i = S.mine.findIndex(x => x.ref === ref); if(i >= 0 && r.request) S.mine[i] = r.request;
      delete S.rate[ref];
    }catch(e){
      if(e.status === 409 && e.data && e.data.alreadyRated){ refresh(); }
      S.rateErr = (e.data && e.data.error) || t('err');
    }
    S.busy = false; render();
  }
  function remember(ref, key){ const st = store.get(); st.reqs = (st.reqs || []).concat([{ ref, key }]).slice(-30); store.set(st); }

  async function submit(body){
    S.busy = true; S.error = null; S.dup = null; S.sheet = null; render();
    body.clientKey = S.pendingKey || (S.pendingKey = uid());
    try{
      const r = await API.create(token, body);
      if(r.trackKey) remember(r.request.ref, r.trackKey);
      if(r.payUrl && /^https?:\/\//.test(r.payUrl)){
        // Online payment: keep the order for tracking, then go to Lite's secure page; Lite sends the guest back here.
        const st = store.get(); st.payRef = r.request.ref; store.set(st);
        for(const i of shopItems('coffee')) delete S.cart[i.key]; S.shopNote.coffee = ''; S.payMethod = null; saveCart();
        if(!S.mine.some(x => x.ref === r.request.ref)) S.mine.push(r.request);
        S.pendingKey = null; S.leaving = true; render();
        window.location.assign(r.payUrl);
        return;
      }
      S.pendingKey = null; S.note = ''; S.photo = null; S.pick = null;
      const doneShop = body.kind === 'coffee_order' ? 'coffee' : body.kind === 'laundry_order' ? 'laundry' : null;
      if(doneShop){ for(const i of shopItems(doneShop)) delete S.cart[i.key]; S.shopNote[doneShop] = ''; if(doneShop === 'coffee') S.payMethod = null; saveCart(); }
      if(body.kind === 'hk_laundry') S.shopNote.laundry = '';
      if(!S.mine.some(x => x.ref === r.request.ref)) S.mine.push(r.request);
      S.busy = false; go('track', { current: r.request.ref });
    }catch(e){
      S.busy = false;
      if(e.status === 409 && e.data && e.data.duplicateRef){ S.dup = e.data.duplicateRef; S.pendingKey = null; }
      else if(e.status === 409 && e.data && e.data.unavailable){ delete S.cart[e.data.unavailable]; saveCart(); S.error = (e.data && e.data.error) || t('err'); }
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
      if(d === 'Laundry') return go('laundry');
      if(d === 'Info') return go('info');
      return go('svc', { dept: d, pick: null, note: '', photo: null });
    }
    if(b.dataset.pick){ S.pick = b.dataset.pick; S.error = null; S.dup = null; return render(); }
    if(b.dataset.pay){ S.payMethod = b.dataset.pay; S.error = null; return render(); }
    if(b.dataset.cat){ S.catSel[S.shop] = b.dataset.cat; S.cfCat = S.catSel.coffee; render(); const c = $('#cat-' + S.cfCat); if(c && c.scrollIntoView) c.scrollIntoView({ block: 'nearest', inline: 'center' }); return; }
    if(b.dataset.add){ S.cart[b.dataset.add] = 1; saveCart(); return S.view === 'coffee' || S.view === 'laundry' ? updCoffee(b.dataset.add) : render(); }
    if(b.dataset.remove){ delete S.cart[b.dataset.remove]; saveCart(); return render(); }
    if(b.dataset.qty){ const k = b.dataset.key; S.cart[k] = Math.max(0, Math.min(10, (S.cart[k] || 0) + Number(b.dataset.qty))); if(!S.cart[k]) delete S.cart[k]; saveCart(); return (S.view === 'coffee' || S.view === 'laundry') && $('#card-' + k) ? updCoffee(k) : render(); }
    if(b.dataset.star){ const r = S.current; S.rate[r] = Object.assign(S.rate[r] || {}, { stars: Number(b.dataset.star) }); S.rateErr = null; render(); const f = $('#star-' + b.dataset.star); if(f) f.focus(); return; }
    if(b.id === 'rateBtn') return sendRating(S.current);
    if(b.id === 'photoBtn'){ $('#photoIn').click(); return; }
    if(b.id === 'photoDel'){ S.photo = null; return render(); }
    if(b.dataset.sheet === 'no'){ S.sheet = null; return render(); }
    if(b.id === 'sendBtn'){
      const it = deptItems(S.dept).find(i => i.key === S.pick);
      S.sheet = { summary: nm(it) + (S.note ? ' · ' + S.note : ''), body: { kind: it.key, note: S.note, time: it.field === 'time' ? ($('#timeIn') || {}).value || S.time : undefined, photo: S.photo || undefined } };
      return render();
    }
    if(b.id === 'orderBtn'){
      const shop = S.shop, c = cartTotals(shop), pm = payMethods(shop);
      if(pm.length && !pm.includes(S.payMethod)){ S.error = t('payChoose'); return render(); }
      S.sheet = { coffee: true, shop, pay: pm.length ? S.payMethod : null, summary: c.lines.map(l => l.qty + ' × ' + nm(l.c) + (shop === 'laundry' && l.c.cat ? ' (' + catName('laundry', l.c.cat) + ')' : '')).join(', ') + ' · ' + t('total') + ' ' + money(c.total) + ' ' + t('sar') + (pm.length ? ' · ' + t('pay' + S.payMethod) : ''),
        body: Object.assign({ kind: SHOP[shop].kind, items: c.lines.map(l => ({ key: l.c.key, qty: l.qty })), note: S.shopNote[shop] }, pm.length ? { payMethod: S.payMethod } : {}) };
      return render();
    }
    if(b.dataset.pickup){ const p = pickupItem(); if(p){ S.sheet = { summary: nm(p), body: { kind: p.key, note: '' } }; return render(); } }
    if(b.id === 'callMeBtn'){ S.sheet = { summary: t('callMe'), body: { kind: 'rc_call' } }; return render(); }
    if(b.id === 'yesBtn' && S.sheet){ const body = S.sheet.body; return submit(body); }
  });
  document.addEventListener('input', e => {
    if(e.target.id === 'noteIn'){
      S.note = e.target.value;
      const btn = $('#sendBtn'); if(btn){ const it = deptItems(S.dept).find(i => i.key === S.pick); btn.disabled = !it || S.busy || (it.field === 'note-required' && S.note.trim().length < 3); }
    }
    if(e.target.id === 'timeIn') S.time = e.target.value;
    if(e.target.id === 'cfNoteIn'){ S.shopNote[S.shop] = e.target.value; if(S.shop === 'coffee') S.cfNote = e.target.value; }
    if(e.target.id === 'rateNote'){ const r = S.current; S.rate[r] = Object.assign(S.rate[r] || { stars: 0 }, { comment: e.target.value }); }
  });
  // A menu photo that fails to load becomes the branded placeholder (never a broken image).
  document.addEventListener('error', e => {
    const img = e.target; if(!img || img.tagName !== 'IMG' || !img.dataset || !img.dataset.fallback) return;
    const span = document.createElement('span'); span.className = 'ph'; span.innerHTML = svg(img.dataset.fallback) + '<small>' + esc(t('photoSoon')) + '</small>';
    img.replaceWith(span);
  }, true);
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
      if(st.cart && typeof st.cart === 'object') for(const [k, q] of Object.entries(st.cart)){ const c = S.session.catalog.find(x => x.key === k && shopOfItem(x) && x.available !== false); if(c && Number.isInteger(q) && q > 0 && q <= 10) S.cart[k] = q; }
      // Back from Lite's payment page: show that order (its status updates as soon as Lite confirms).
      if(st.payRef && (st.reqs || []).some(x => x.ref === st.payRef)){ S.view = 'track'; S.current = st.payRef; delete st.payRef; store.set(st); }
      render(); refresh();
      setInterval(() => { if(document.visibilityState === 'visible' && !S.busy) refresh(); }, 10000);
    }catch(e){ S.view = 'error'; S.fatal = e.data && e.data.error; render(); }
  }
  window.GuestApp = { state: S, render, refresh, go, remember };
  start();
})();
