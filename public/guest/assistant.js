/* NAS guest assistant "Ask NAS" (2026-12) — voice first, on the room QR home page.
   Shown only when the server says it is switched on (GUEST_ASSISTANT=1).
   Flow: tap the Ask NAS bar → speak → NAS answers out loud and, for a request,
   asks "shall I send it?" → the mic re-opens by itself → the guest says yes / no.
   The yes is checked on the server; only then is the request created (Guest QR).
   Voice → text and text → voice use the phone's own speech service; the NAS
   server never receives or keeps audio — only the text. */
(function(){
  'use strict';
  var m = /^\/g\/([A-Za-z0-9_-]{16,64})\/?$/.exec(location.pathname);
  if(!m) return;
  var TOKEN = m[1], API = '/api/guest/' + encodeURIComponent(TOKEN) + '/assistant';
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var TTS = 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
  var L = {
    en: { ask: 'ASK NAS', tap: '“Tap and speak…”', tapType: 'Tap and type your request', listening: 'Listening…', answer: 'Listening for your answer…', sayYes: 'Say “yes” to send, or “no”',
      thinking: 'One moment…', speaking: 'NAS is speaking…', idle: 'Tap the mic to talk', title: 'Ask NAS', you: 'You', nas: 'NAS',
      hello: 'Hello! What can I do for you? For example: “two extra towels” or “a cappuccino to my room”.',
      langs: 'Speak English or Arabic — or type, or pick below', draft: 'Waiting for your “yes”', sent: 'Sent', type: 'Type instead', ph: 'Type your request…', send: 'Send',
      menu: 'Services menu', rec: 'Reception, call me', recText: 'Please ask Reception to call my room.', again: 'Say it again', close: 'Close', sound: 'Sound', wake: 'Hands-free “Hey NAS”',
      noMic: 'Voice is not available in this browser. Please type, or pick from the menu.', denied: 'Microphone access is off. Please type, or allow the microphone in your browser settings.',
      unclear: 'Sorry, I did not catch that. Say it again, type it, or I can ask Reception to call you.', askAgain: 'Shall I send it? Please say yes or no.',
      notice: 'The text of this chat is kept for {d} days so the hotel can check requests. Voice is turned into text by your phone’s speech service; the hotel never receives or keeps recordings.', ok: 'OK',
      err: 'Something went wrong. Please try again or call Reception.' },
    ar: { ask: 'اسأل ناس', tap: '«اضغط وتكلّم…»', tapType: 'اضغط واكتب طلبك', listening: 'جارٍ الاستماع…', answer: 'بانتظار ردّك…', sayYes: 'قل «نعم» للإرسال أو «لا»',
      thinking: 'لحظة من فضلك…', speaking: 'ناس يتكلم…', idle: 'اضغط على الميكروفون للتحدث', title: 'اسأل ناس', you: 'أنت', nas: 'ناس',
      hello: 'أهلاً! وش أقدر أخدمك؟ مثلاً: «منشفتين زيادة» أو «كابتشينو للغرفة».',
      langs: 'تكلّم بالعربي أو الإنجليزي — أو اكتب، أو اختر من الأسفل', draft: 'بانتظار «نعم» منك', sent: 'تم الإرسال', type: 'اكتب بدلاً من ذلك', ph: 'اكتب طلبك…', send: 'إرسال',
      menu: 'قائمة الخدمات', rec: 'الاستقبال يتصل بي', recText: 'أبي الاستقبال يتصل على غرفتي.', again: 'أعد المحاولة', close: 'إغلاق', sound: 'الصوت', wake: 'بدون لمس «يا ناس»',
      noMic: 'الصوت غير متاح في هذا المتصفح. اكتب طلبك أو اختر من القائمة.', denied: 'الميكروفون مقفل. اكتب طلبك، أو اسمح بالميكروفون من إعدادات المتصفح.',
      unclear: 'عذراً، ما وضح لي. أعد الطلب، أو اكتبه، أو أطلب من الاستقبال يتصل فيك.', askAgain: 'أرسله؟ قل نعم أو لا.',
      notice: 'نحتفظ بنص هذه المحادثة لمدة {d} يوماً لمراجعة الطلبات. الصوت يتحول إلى نص عبر خدمة الكلام في جوالك، والفندق لا يستلم التسجيلات ولا يحتفظ بها.', ok: 'حسناً',
      err: 'حدث خطأ. حاول مرة أخرى أو اتصل بالاستقبال.' }
  };
  var S = { on: false, open: false, msgs: [], keepDays: 30, wakeAllowed: false, mode: 'idle', draft: null, spoken: true, typing: false, retry: 0, rec: null, wakeRec: null, note: '', fallback: false };

  function store(k, v){ try{ if(v === undefined) return localStorage.getItem('nas_asst_' + k); localStorage.setItem('nas_asst_' + k, v); }catch(e){ return null; } }
  function pageLang(){ return document.documentElement.lang === 'ar' ? 'ar' : 'en'; }
  // Follows the language the guest picked on the page: Arabic → Saudi style (NAS answers in Fusha if the guest speaks Fusha).
  function lang(){ return pageLang() === 'ar' ? 'ar-SA' : 'en'; }
  function ui(){ return lang() === 'en' ? 'en' : 'ar'; }
  function t(k){ return L[ui()][k]; }
  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"]/g, function(c){ return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function $(id){ return document.getElementById(id); }
  var ICON = {
    mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>',
    stop: '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    vol: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10v4h4l5 4V6L8 10z"/><path d="M16.5 9a4 4 0 0 1 0 6"/></svg>',
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12l16-8-6 16-2-6z"/></svg>'
  };
  var WAVE = '<span class="asst-wv" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></span>';

  /* ---------------- the Ask NAS bar on the home page ---------------- */
  function barHtml(){
    var busy = S.open && S.mode !== 'idle';
    var label = S.mode === 'listen' ? t('listening') : S.mode === 'answer' ? t('answer') : S.mode === 'think' ? t('thinking') : S.mode === 'speak' ? t('speaking') : t('ask');
    var line = S.mode === 'answer' ? t('sayYes') : busy && S.note ? S.note : (SR ? t('tap') : t('tapType'));
    return '<button type="button" class="asst-bar' + (busy ? ' live' : '') + '" id="asstBar" aria-label="' + esc(t('title')) + '">' +
      '<span class="asst-orb">' + (S.mode === 'listen' || S.mode === 'answer' ? ICON.stop : ICON.mic) + '</span>' +
      '<span class="asst-txt"><small>' + esc(label) + '</small><b>' + esc(line) + '</b></span>' + WAVE + '</button>' +
      '<p class="asst-langs">' + esc(t('langs')) + '</p>';
  }
  function mountBar(){
    var slot = $('asstSlot'); if(!slot || !S.on) return;
    slot.innerHTML = barHtml();
    $('asstBar').onclick = onBar;
  }
  function onBar(){
    // iPhone / Safari: speech output must be unlocked inside the tap itself.
    try{ if(TTS && !S.unlocked){ var u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); S.unlocked = true; } }catch(e){}
    // Natural voice from the server: unlock one audio player inside this tap (iPhone rule).
    try{ if(S.voice && !S.audio){ S.audio = new Audio(); S.audio.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA='; var pr = S.audio.play(); if(pr && pr.catch) pr.catch(function(){}); } }catch(e){}
    if(S.mode === 'listen' || S.mode === 'answer'){ stopListen(); setMode('idle'); return; }
    openSheet();
    if(SR && !S.fallback) listen(false); else { S.typing = true; render(); var i = $('asstText'); if(i) i.focus(); }
  }

  /* ---------------- the conversation sheet ---------------- */
  function openSheet(){ S.open = true; stopWake(); render(); }
  function closeSheet(){ S.open = false; stopListen(); try{ speechSynthesis.cancel(); }catch(e){} setMode('idle'); startWake(); }
  function setMode(m){ S.mode = m; render(); }
  function render(){
    mountBar();
    var p = $('asstPanel'); if(!p) return;
    if(!S.open){ p.className = 'asst-panel'; p.innerHTML = ''; return; }
    p.className = 'asst-panel on'; p.dir = ui() === 'ar' ? 'rtl' : 'ltr'; p.lang = ui();
    var notice = store('seen') ? '' : '<div class="asst-notice"><p>' + esc(t('notice').replace('{d}', S.keepDays)) + '</p><button type="button" id="asstSeen">' + esc(t('ok')) + '</button></div>';
    var list = [{ role: 'assistant', text: t('hello') }].concat(S.msgs).map(function(x){
      return '<div class="asst-msg ' + (x.role === 'user' ? 'me' : 'bot') + '"><small>' + esc(x.role === 'user' ? t('you') : t('nas')) + '</small>' + esc(x.text) +
        (x.created && x.created.length ? '<div class="asst-refs">' + x.created.map(function(c){ return '<span>✓ ' + esc(t('sent')) + ' · ' + esc(c.ref) + '</span>'; }).join('') + '</div>' : '') + '</div>';
    }).join('') + (S.mode === 'think' ? '<div class="asst-msg bot asst-typing"><i></i><i></i><i></i></div>' : '');
    var draft = S.draft ? '<div class="asst-draft"><small>' + esc(t('draft')) + '</small><b>' + esc(ui() === 'ar' ? S.draft.ar : S.draft.en) + '</b></div>' : '';
    var live = S.mode === 'listen' || S.mode === 'answer';
    var status = S.mode === 'listen' ? t('listening') : S.mode === 'answer' ? t('sayYes') : S.mode === 'think' ? t('thinking') : S.mode === 'speak' ? t('speaking') : (SR && !S.fallback ? t('idle') : '');
    var help = S.fallback ? '<div class="asst-help"><p>' + esc(S.fallback === 'denied' ? t('denied') : S.fallback === 'nomic' ? t('noMic') : t('unclear')) + '</p>' +
      '<div class="asst-opts">' + (SR && S.fallback === 'unclear' ? '<button type="button" id="asstAgain">' + esc(t('again')) + '</button>' : '') +
      '<button type="button" id="asstMenu">' + esc(t('menu')) + '</button><button type="button" id="asstRec">' + esc(t('rec')) + '</button></div></div>' : '';
    var wake = S.wakeAllowed && SR ? '<label class="asst-wake"><input type="checkbox" id="asstWake"' + (store('wake') === '1' ? ' checked' : '') + '> ' + esc(t('wake')) + '</label>' : '';
    p.innerHTML = '<div class="asst-head"><b>' + esc(t('title')) + '</b><span style="flex:1"></span>' +
      '<button type="button" class="asst-icon' + (S.spoken ? ' on' : '') + '" id="asstSpeak" aria-label="' + esc(t('sound')) + '">' + ICON.vol + '</button>' +
      '<button type="button" class="asst-icon" id="asstClose" aria-label="' + esc(t('close')) + '">' + ICON.x + '</button></div>' +
      notice + '<div class="asst-list" id="asstList">' + list + draft + help + '</div>' +
      '<div class="asst-foot">' +
      (SR && !S.fallback ? '<button type="button" class="asst-big' + (live ? ' live' : '') + '" id="asstMic" aria-label="' + esc(live ? t('close') : t('ask')) + '">' + (live ? ICON.stop : ICON.mic) + '</button>' : '') +
      '<div class="asst-status">' + (live ? WAVE : '') + '<span>' + esc(status) + '</span></div>' +
      (S.typing || S.fallback ? '<form class="asst-in" id="asstForm"><input id="asstText" maxlength="500" autocomplete="off" placeholder="' + esc(t('ph')) + '"><button type="submit" aria-label="' + esc(t('send')) + '">' + ICON.send + '</button></form>'
        : '<button type="button" class="asst-link" id="asstType">' + esc(t('type')) + '</button>') + wake + '</div>';
    var l = $('asstList'); l.scrollTop = l.scrollHeight;
    $('asstClose').onclick = closeSheet;
    $('asstSpeak').onclick = function(){ S.spoken = !S.spoken; if(!S.spoken){ try{ speechSynthesis.cancel(); }catch(e){} } render(); };
    var mic = $('asstMic'); if(mic) mic.onclick = function(){ if(S.mode === 'listen' || S.mode === 'answer'){ stopListen(); setMode('idle'); } else listen(!!S.draft); };
    var ty = $('asstType'); if(ty) ty.onclick = function(){ stopListen(); S.typing = true; setMode('idle'); var i = $('asstText'); if(i) i.focus(); };
    var f = $('asstForm'); if(f) f.onsubmit = function(e){ e.preventDefault(); send($('asstText').value); };
    var seen = $('asstSeen'); if(seen) seen.onclick = function(){ store('seen', '1'); render(); };
    var ag = $('asstAgain'); if(ag) ag.onclick = function(){ S.fallback = false; listen(!!S.draft); };
    var mn = $('asstMenu'); if(mn) mn.onclick = function(){ closeSheet(); var s = $('asstSlot'); if(s && s.nextElementSibling) s.nextElementSibling.scrollIntoView({ behavior: 'smooth' }); };
    var rc = $('asstRec'); if(rc) rc.onclick = function(){ S.fallback = false; send(t('recText')); };
    var wk = $('asstWake'); if(wk) wk.onchange = function(){ store('wake', wk.checked ? '1' : '0'); };
  }

  /* ---------------- voice in ---------------- */
  function srLang(){ return lang() === 'en' ? 'en-US' : 'ar-SA'; }
  function listen(answer){
    if(!SR){ S.fallback = 'nomic'; S.typing = true; setMode('idle'); return; }
    stopListen(); try{ speechSynthesis.cancel(); }catch(e){}
    var r, got = false, timer;
    try{ r = new SR(); }catch(e){ S.fallback = 'nomic'; setMode('idle'); return; }
    S.rec = r; r.lang = srLang(); r.interimResults = true; r.maxAlternatives = 1; r.continuous = false;
    S.note = ''; S.fallback = false; setMode(answer ? 'answer' : 'listen');
    if(answer) timer = setTimeout(function(){ try{ r.stop(); }catch(e){} }, 8000);
    r.onresult = function(ev){
      var txt = '', fin = false;
      for(var i = ev.resultIndex; i < ev.results.length; i++){ txt += ev.results[i][0].transcript; if(ev.results[i].isFinal) fin = true; }
      S.note = '“' + txt + '”'; mountBar();
      var st = document.querySelector('.asst-status span'); if(st) st.textContent = txt;
      if(fin && txt.trim()){ got = true; clearTimeout(timer); S.retry = 0; S.rec = null; send(txt); }
    };
    r.onerror = function(ev){
      clearTimeout(timer);
      if(ev.error === 'not-allowed' || ev.error === 'service-not-allowed'){ got = true; S.fallback = 'denied'; S.typing = true; S.rec = null; setMode('idle'); }
    };
    r.onend = function(){
      clearTimeout(timer); if(got || S.rec !== r) return; S.rec = null;
      if(answer && S.draft && S.retry < 1){ S.retry++; speak(t('askAgain'), function(){ listen(true); }); return; }
      S.retry = 0;
      if(!answer){ S.fallback = 'unclear'; speak(t('unclear')); }
      setMode('idle');
    };
    try{ r.start(); }catch(e){ S.rec = null; setMode('idle'); }
  }
  function stopListen(){ var r = S.rec; S.rec = null; try{ if(r) r.abort(); }catch(e){} try{ if(S.audio && !S.audio.paused) S.audio.pause(); }catch(e){} }

  /* ---------------- voice out ---------------- */
  function pickVoice(l){
    try{ var vs = speechSynthesis.getVoices(); var want = l === 'en' ? /^en/i : /^ar/i;
      return vs.filter(function(v){ return /ar-SA/i.test(v.lang) && l !== 'en'; })[0] || vs.filter(function(v){ return want.test(v.lang); })[0] || null; }catch(e){ return null; }
  }
  // Natural hotel voice (server, Gemini TTS); falls back to the phone's own voice.
  function speak(text, then){
    if(S.spoken && S.voice && S.audio && text.trim()){
      var done = false, a = S.audio;
      var fin = function(){ if(done) return; done = true; if(S.mode === 'speak') S.mode = 'idle'; render(); if(then && S.open) then(); };
      S.mode = 'speak'; render();
      fetch(API + '/speak', { method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', credentials: 'omit', body: JSON.stringify({ text: text }) })
        .then(function(r){ if(!r.ok) throw new Error('tts'); return r.json(); })
        .then(function(d){
          if(!d || typeof d.url !== 'string' || d.url.indexOf('/api/guest/') !== 0) throw new Error('tts');
          var fallback = function(){ if(done) return; done = true; S.mode = 'idle'; deviceSpeak(text, then); };
          a.onended = fin; a.onerror = fallback;
          a.src = d.url; var pr = a.play(); if(pr && pr.catch) pr.catch(fallback);
          setTimeout(fin, 20000 + text.length * 120);
        })
        .catch(function(){ if(done) return; done = true; S.mode = 'idle'; deviceSpeak(text, then); });
      return;
    }
    deviceSpeak(text, then);
  }
  function deviceSpeak(text, then){
    if(!S.spoken || !TTS){ if(then) setTimeout(then, 300); return; }
    try{
      speechSynthesis.cancel();
      var isAr = /[\u0600-\u06FF]/.test(text), u = new SpeechSynthesisUtterance(text);
      u.lang = isAr ? 'ar-SA' : 'en-GB'; var v = pickVoice(isAr ? 'ar' : 'en'); if(v) u.voice = v;
      u.rate = 1; var done = false;
      var fin = function(){ if(done) return; done = true; if(S.mode === 'speak') S.mode = 'idle'; render(); if(then && S.open) then(); };
      u.onend = fin; u.onerror = fin; setTimeout(fin, 12000 + text.length * 90);
      S.mode = 'speak'; render(); speechSynthesis.speak(u);
    }catch(e){ if(then) then(); }
  }

  /* ---------------- talk to the server ---------------- */
  function send(text){
    text = String(text || '').trim().slice(0, 500);
    if(!text || S.mode === 'think') return;
    stopListen();
    S.msgs.push({ role: 'user', text: text }); S.note = ''; setMode('think');
    var hist = S.msgs.slice(-12).map(function(x){ return { role: x.role, text: x.text }; });
    fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', credentials: 'omit', body: JSON.stringify({ lang: lang(), messages: hist }) })
      .then(function(r){ return r.json().then(function(d){ return { ok: r.ok, d: d }; }, function(){ return { ok: false, d: null }; }); })
      .then(function(x){
        var d = x.d || {};
        var reply = x.ok && d.reply ? d.reply : (d.error || t('err'));
        S.msgs.push({ role: 'assistant', text: reply, created: x.ok ? d.created : null });
        S.draft = x.ok ? d.draft : null; S.retry = 0;
        (x.ok && d.created || []).forEach(function(c){
          try{ if(c.trackKey && window.GuestApp && window.GuestApp.remember){ window.GuestApp.remember(c.ref, c.trackKey); window.GuestApp.refresh(); } }catch(e){}
        });
        S.mode = 'idle';
        var next = x.ok && d.awaitingYes && SR && !S.fallback ? function(){ listen(true); } : null;
        speak(reply, next);
        render();
      }, function(){ S.msgs.push({ role: 'assistant', text: t('err') }); setMode('idle'); });
  }

  /* ---------------- optional wake phrase (server ASSISTANT_WAKE=1 and the guest's switch) ---------------- */
  var WAKE = /\b(hey|hi|ok)\s+nas\b|يا\s*ناس|هلا\s*ناس|اسأل\s*ناس/i;
  function startWake(){
    if(!S.wakeAllowed || !SR || store('wake') !== '1' || S.open || document.hidden || !$('asstSlot')) return;
    if(S.wakeRec) return;
    try{
      var r = new SR(); S.wakeRec = r; r.lang = srLang(); r.continuous = true; r.interimResults = true;
      r.onresult = function(ev){ for(var i = ev.resultIndex; i < ev.results.length; i++) if(WAKE.test(ev.results[i][0].transcript)){ stopWake(); openSheet(); listen(false); return; } };
      r.onend = function(){ S.wakeRec = null; setTimeout(startWake, 1500); };
      r.onerror = function(ev){ if(ev.error === 'not-allowed'){ store('wake', '0'); } };
      r.start();
    }catch(e){ S.wakeRec = null; }
  }
  function stopWake(){ var r = S.wakeRec; S.wakeRec = null; try{ if(r){ r.onend = null; r.abort(); } }catch(e){} }

  function start(){
    fetch(API, { cache: 'no-store', credentials: 'omit' }).then(function(r){ return r.ok ? r.json() : null; }).then(function(d){
      if(!d || !d.enabled) return;
      S.on = true; S.keepDays = d.keepDays || 30; S.wakeAllowed = !!d.wake; S.voice = !!d.voice;
      if(!SR) S.fallback = 'nomic';
      var p = document.createElement('div'); p.className = 'asst-panel'; p.id = 'asstPanel'; p.setAttribute('role', 'dialog');
      document.body.appendChild(p);
      // guest.js redraws the page often: put the bar back into its slot each time.
      new MutationObserver(function(){ var s = $('asstSlot'); if(s && !s.firstChild) mountBar(); }).observe(document.getElementById('app'), { childList: true, subtree: true });
      new MutationObserver(function(){ render(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
      document.addEventListener('visibilitychange', function(){ if(document.hidden){ stopWake(); stopListen(); } else startWake(); });
      if(TTS){ try{ speechSynthesis.getVoices(); speechSynthesis.onvoiceschanged = function(){}; }catch(e){} }
      mountBar(); startWake();
    }, function(){});
  }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
