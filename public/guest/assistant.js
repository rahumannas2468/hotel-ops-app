/* NAS guest assistant (2026-12): "Ask NAS" on the room QR page.
   Shown only when the server says it is switched on (GUEST_ASSISTANT=1).
   Voice: the phone's own speech recognition / speech synthesis (browser);
   no audio is sent to or stored by the NAS server — only the text. */
(function(){
  'use strict';
  var m = /^\/g\/([A-Za-z0-9_-]{16,64})\/?$/.exec(location.pathname);
  if(!m) return;
  var TOKEN = m[1], API = '/api/guest/' + encodeURIComponent(TOKEN) + '/assistant';
  var L = {
    en: { title: 'Ask NAS', sub: 'Requests and hotel questions', ph: 'Type your request…', send: 'Send', talk: 'Tap to speak', listening: 'Listening…',
      hello: 'Hello! How can I help? For example: "two extra towels" or "a cappuccino to my room".',
      notice: 'The text of this chat is kept for {d} days so the hotel can check requests. Voice is turned into text by your phone\'s speech service; the hotel never receives or keeps recordings.',
      ok: 'OK', sent: 'Sent', err: 'Something went wrong. Please try again or call Reception.', mute: 'Sound', close: 'Close' },
    ar: { title: 'اسأل ناس', sub: 'الطلبات ومعلومات الفندق', ph: 'اكتب طلبك…', send: 'إرسال', talk: 'اضغط للتحدث', listening: 'جارٍ الاستماع…',
      hello: 'أهلاً! كيف أقدر أساعدك؟ مثلاً: "منشفتين زيادة" أو "كابتشينو للغرفة".',
      notice: 'نحتفظ بنص هذه المحادثة لمدة {d} يوماً لمراجعة الطلبات. الصوت يتحول إلى نص عبر خدمة الكلام في جوالك، والفندق لا يستلم التسجيلات ولا يحتفظ بها.',
      ok: 'حسناً', sent: 'تم الإرسال', err: 'حدث خطأ. حاول مرة أخرى أو اتصل بالاستقبال.', mute: 'الصوت', close: 'إغلاق' }
  };
  var S = { open: false, busy: false, msgs: [], keepDays: 30, speak: false, rec: null, listening: false };
  function lang(){ return document.documentElement.lang === 'ar' ? 'ar' : 'en'; }
  function t(k){ return L[lang()][k]; }
  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"]/g, function(c){ return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function store(k, v){ try{ if(v === undefined) return localStorage.getItem('nas_asst_' + k); localStorage.setItem('nas_asst_' + k, v); }catch(e){ return null; } }
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var ICON = {
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16v11H9l-5 4z"/><path d="M8 9.5h8M8 12.5h5"/></svg>',
    mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>',
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12l16-8-6 16-2-6z"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    vol: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10v4h4l5 4V6L8 10z"/><path d="M16.5 9a4 4 0 0 1 0 6"/></svg>'
  };

  function ui(){
    var fab = document.createElement('button');
    fab.className = 'asst-fab'; fab.id = 'asstFab'; fab.type = 'button';
    fab.setAttribute('aria-label', t('title'));
    fab.innerHTML = ICON.chat;
    fab.onclick = openPanel;
    document.body.appendChild(fab);
    var p = document.createElement('div');
    p.className = 'asst-panel'; p.id = 'asstPanel'; p.setAttribute('role', 'dialog');
    document.body.appendChild(p);
  }
  function render(){
    var p = document.getElementById('asstPanel'); if(!p) return;
    var fab = document.getElementById('asstFab'); if(fab) fab.setAttribute('aria-label', t('title'));
    if(!S.open){ p.className = 'asst-panel'; return; }
    p.className = 'asst-panel on';
    var notice = store('seen') ? '' : '<div class="asst-notice"><p>' + esc(t('notice').replace('{d}', S.keepDays)) + '</p><button type="button" id="asstSeen">' + esc(t('ok')) + '</button></div>';
    var list = [{ role: 'assistant', text: t('hello') }].concat(S.msgs).map(function(x){
      return '<div class="asst-msg ' + (x.role === 'user' ? 'me' : 'bot') + '">' + esc(x.text) +
        (x.created && x.created.length ? '<div class="asst-refs">' + x.created.map(function(c){ return '<span>✓ ' + esc(t('sent')) + ' · ' + esc(c.ref) + '</span>'; }).join('') + '</div>' : '') + '</div>';
    }).join('') + (S.busy ? '<div class="asst-msg bot asst-typing"><i></i><i></i><i></i></div>' : '');
    p.innerHTML = '<div class="asst-head"><span class="asst-ico">' + ICON.chat + '</span><div><b>' + esc(t('title')) + '</b><small>' + esc(t('sub')) + '</small></div>' +
      '<button type="button" class="asst-icon' + (S.speak ? ' on' : '') + '" id="asstSpeak" aria-label="' + esc(t('mute')) + '">' + ICON.vol + '</button>' +
      '<button type="button" class="asst-icon" id="asstClose" aria-label="' + esc(t('close')) + '">' + ICON.x + '</button></div>' +
      notice + '<div class="asst-list" id="asstList">' + list + '</div>' +
      '<form class="asst-in" id="asstForm">' +
      (SR ? '<button type="button" class="asst-mic' + (S.listening ? ' on' : '') + '" id="asstMic" aria-label="' + esc(t('talk')) + '">' + ICON.mic + '</button>' : '') +
      '<input id="asstText" maxlength="500" autocomplete="off" placeholder="' + esc(S.listening ? t('listening') : t('ph')) + '">' +
      '<button type="submit" class="asst-send" aria-label="' + esc(t('send')) + '"' + (S.busy ? ' disabled' : '') + '>' + ICON.send + '</button></form>';
    var l = document.getElementById('asstList'); l.scrollTop = l.scrollHeight;
    document.getElementById('asstClose').onclick = function(){ S.open = false; stopListen(); try{ speechSynthesis.cancel(); }catch(e){} render(); };
    document.getElementById('asstSpeak').onclick = function(){ S.speak = !S.speak; if(!S.speak){ try{ speechSynthesis.cancel(); }catch(e){} } render(); };
    document.getElementById('asstForm').onsubmit = function(e){ e.preventDefault(); var v = document.getElementById('asstText').value; send(v); };
    var seen = document.getElementById('asstSeen'); if(seen) seen.onclick = function(){ store('seen', '1'); render(); };
    var mic = document.getElementById('asstMic'); if(mic) mic.onclick = function(){ S.listening ? stopListen() : listen(); };
  }
  function openPanel(){ S.open = true; render(); }
  function say(text){
    if(!S.speak || !window.speechSynthesis) return;
    try{
      speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text); u.lang = /[\u0600-\u06FF]/.test(text) ? 'ar-SA' : 'en-GB';
      speechSynthesis.speak(u);
    }catch(e){}
  }
  function listen(){
    if(!SR || S.busy) return;
    try{
      var r = new SR(); S.rec = r;
      r.lang = lang() === 'ar' ? 'ar-SA' : 'en-US'; r.interimResults = false; r.maxAlternatives = 1;
      r.onresult = function(ev){ var txt = ev.results && ev.results[0] && ev.results[0][0] ? ev.results[0][0].transcript : ''; S.listening = false; S.speak = true; if(txt) send(txt); else render(); };
      r.onerror = r.onend = function(){ if(S.listening){ S.listening = false; render(); } };
      S.listening = true; render(); r.start();
    }catch(e){ S.listening = false; render(); }
  }
  function stopListen(){ try{ if(S.rec) S.rec.stop(); }catch(e){} S.listening = false; }
  function send(text){
    text = String(text || '').trim().slice(0, 500);
    if(!text || S.busy) return;
    S.msgs.push({ role: 'user', text: text }); S.busy = true; render();
    var hist = S.msgs.slice(-12).map(function(x){ return { role: x.role, text: x.text }; });
    fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', credentials: 'omit', body: JSON.stringify({ lang: lang(), messages: hist }) })
      .then(function(r){ return r.json().then(function(d){ return { ok: r.ok, d: d }; }, function(){ return { ok: false, d: null }; }); })
      .then(function(x){
        S.busy = false;
        var reply = x.ok && x.d && x.d.reply ? x.d.reply : ((x.d && x.d.error) || t('err'));
        S.msgs.push({ role: 'assistant', text: reply, created: x.ok && x.d ? x.d.created : null });
        render(); say(reply);
      }, function(){ S.busy = false; S.msgs.push({ role: 'assistant', text: t('err') }); render(); });
  }
  function start(){
    fetch(API, { cache: 'no-store', credentials: 'omit' }).then(function(r){ return r.ok ? r.json() : null; }).then(function(d){
      if(!d || !d.enabled) return;
      S.keepDays = d.keepDays || 30;
      ui();
      // Language switches on the page re-render the panel text.
      new MutationObserver(function(){ render(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    }, function(){});
  }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
