/* NAS Hotel Ops — Login / Splash enhancement (2026-09)
   Purely additive, visual-only layer, loaded AFTER app.js:
     1. Drives the Defaf Hospitality splash intro (fade in -> hold ->
        crossfade out) on page load. #loginScreen itself is always
        visible underneath at full opacity — the splash is a separate
        full-screen overlay (#splashScreen, z-index above everything)
        that covers it and then gets out of the way. If this whole
        script fails to load or throws, style.css's own splashAutoHide
        CSS animation still removes the overlay on its own after 3.2s,
        so the login form can never be permanently blocked by this file.
     2. Adds a show/hide toggle button next to password fields that
        app.js's renderLogin() renders into #loginCard. It only flips
        the input's `type` attribute — it never reads, stores, caches,
        or transmits the password value. submitLogin()/submitResetPassword()/
        submitForceChange() in app.js keep reading `.value` exactly as
        before; nothing here calls any API or touches State/App/AUTH_TOKEN.

   This file does not modify app.js and can be removed (delete the
   <script src="/login-enhance.js"> line in index.html) with zero effect
   on login, authentication, sessions, or any other screen. */
(function () {
  'use strict';

  /* ---------- reduced motion ---------- */
  var mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  function applyReducedMotion() {
    document.documentElement.classList.toggle('rm', mq.matches);
  }
  applyReducedMotion();
  try { mq.addEventListener('change', applyReducedMotion); } catch (e) { /* older Safari */ }

  /* ---------- splash intro ---------- */
  function playSplash() {
    var splash = document.getElementById('splashScreen');
    var login = document.getElementById('loginScreen');
    if (!splash || !login) return;
    var reduced = document.documentElement.classList.contains('rm');

    requestAnimationFrame(function () {
      setTimeout(function () { splash.classList.add('is-in'); }, 30);
    });

    var holdUntil = reduced ? 450 : 2100;
    setTimeout(function () {
      splash.classList.add('is-hidden');
    }, holdUntil);
  }

  /* ---------- password show/hide toggle ---------- */
  var EYE_ON = '<svg class="icon-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/></svg>';
  var EYE_OFF = '<svg class="icon-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a21.6 21.6 0 0 1 5.06-5.94M9.9 4.24A10.4 10.4 0 0 1 12 4c7 0 11 7 11 7a21.6 21.6 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><path d="M1 1l22 22"/></svg>';

  function addToggle(input) {
    if (!input || input.dataset.pwToggled) return;
    var wrap = input.parentElement;
    if (!wrap) return;
    input.dataset.pwToggled = '1';
    wrap.classList.add('has-pw-toggle');

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pw-toggle';
    btn.setAttribute('aria-label', 'Show password');
    btn.innerHTML = EYE_ON + EYE_OFF;
    btn.addEventListener('click', function () {
      var showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      btn.classList.toggle('is-visible', !showing);
      btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
      input.focus();
    });
    wrap.appendChild(btn);
  }

  function scanForPasswordFields() {
    var card = document.getElementById('loginCard');
    if (!card) return;
    var inputs = card.querySelectorAll('input[type="password"]');
    for (var i = 0; i < inputs.length; i++) addToggle(inputs[i]);
  }

  function init() {
    playSplash();
    scanForPasswordFields();
    var card = document.getElementById('loginCard');
    // renderLogin() (app.js) fully replaces #loginCard's innerHTML on
    // every state change (login <-> forgot <-> resetPassword <->
    // forceChange), so a MutationObserver is the reliable way to catch
    // freshly-rendered password inputs without touching renderLogin()
    // itself.
    if (card && window.MutationObserver) {
      var mo = new MutationObserver(scanForPasswordFields);
      mo.observe(card, { childList: true, subtree: true });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
