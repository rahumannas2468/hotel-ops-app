/* =========================================================
   Payments tab — Lite payment links (2026-11)
   List (today's totals + filters), New payment link, Link details.
   All rules are enforced server-side (payments.js); this file only draws.
========================================================= */
const PayState = { status: null, view: 'list', filter: 'ALL', data: null, detail: null, form: null, busy: false, error: null, refund: null };

(function injectPayCss(){
  const css = '.py-kpis{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin:6px 0 10px}'
    + '.py-k{background:#fff;border:1px solid var(--border);border-radius:12px;padding:9px}.py-k b{display:block;font-size:18px;font-weight:800}.py-k span{font-size:11px;color:var(--text-dim)}'
    + '.py-k.g b{color:#1E9D5B}.py-k.y b{color:#C98A12}.py-k.r b{color:#B8322B}'
    + '.py-card{background:#fff;border:1px solid var(--border);border-radius:14px;padding:11px 13px;margin-bottom:8px;cursor:pointer}'
    + '.py-ln{display:flex;justify-content:space-between;align-items:center;gap:8px}.py-nm{font-weight:700;font-size:14.5px}.py-amt{font-weight:800;font-size:14.5px;white-space:nowrap}'
    + '.py-meta{font-size:12px;color:var(--text-dim);margin-top:3px}'
    + '.py-pill{font-size:10.5px;font-weight:800;border-radius:6px;padding:3px 8px;white-space:nowrap}'
    + '.py-ACTIVE{background:#FFF4DE;color:#9a6400}.py-PAID{background:#E4F7EC;color:#1E7F52}.py-EXPIRED,.py-DISABLED,.py-CANCELLED{background:#F1F3F8;color:#6b7385}.py-REFUNDED{background:#EDE7FF;color:#4B3466}'
    + '.py-chips{display:flex;gap:6px;flex-wrap:wrap;margin:4px 0 8px}.py-chip{border:1px solid #CFD5E2;background:#fff;border-radius:16px;padding:6px 12px;font-size:13px;cursor:pointer}.py-chip.on{background:var(--nas-blue);color:#fff;border-color:var(--nas-blue)}'
    + '.py-lbl{display:block;font-size:12.5px;color:var(--text-dim);margin:10px 0 2px;font-weight:600}.py-two{display:grid;grid-template-columns:1fr 1fr;gap:9px}'
    + '.py-btn{display:block;width:100%;border:0;border-radius:13px;padding:13px;font-size:15px;font-weight:700;text-align:center;cursor:pointer;margin-top:9px}'
    + '.py-pri{background:var(--nas-blue);color:#fff}.py-wa{background:#25D366;color:#fff}.py-sec{background:#fff;color:var(--text);border:1px solid #CFD5E2}.py-red{background:#fff;color:#B8322B;border:1px solid #F0C4C0}'
    + '.py-btn[disabled]{opacity:.55}'
    + '.py-big{font-size:32px;font-weight:800;text-align:center;margin:6px 0 2px}'
    + '.py-url{background:var(--surface2);border-radius:10px;padding:9px 10px;font-size:12px;color:#2B3F8C;word-break:break-all;margin:8px 0}'
    + '.py-tl{border-left:2px solid #DCE2EE;margin:6px 0 4px 6px;padding-left:13px}.py-tl div{font-size:13px;margin:0 0 9px;position:relative}.py-tl div:before{content:"";position:absolute;left:-19px;top:3px;width:10px;height:10px;border-radius:50%;background:#1E9D5B}'
    + '.py-note{font-size:12px;color:var(--text-dim);margin-top:8px;line-height:1.4}'
    + '.py-banner{border-radius:12px;padding:10px 12px;font-size:13px;margin:6px 0}.py-info{background:#EEF1F7;color:#14213d}.py-bad{background:#FBE0DE;color:#B8322B}.py-test{background:#FFF4DE;color:#8a5a00}';
  const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s);
})();

const pyEsc = s => escapeHtml(s == null ? '' : String(s));
function pyTime(ms){ if(!ms) return ''; const d = new Date(ms + 3 * 3600000); return d.getUTCDate() + ' ' + ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getUTCMonth()] + ' ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); }
function pyLeft(ms){ const h = Math.round((ms - Date.now()) / 3600000); return h <= 0 ? 'expires soon' : h < 48 ? 'expires in ' + h + ' h' : 'expires in ' + Math.round(h / 24) + ' days'; }
function pyStatusLabel(l){ if(l.status === 'PAID' && l.refundedAmount > 0) return l.refundedAmount >= l.amount ? 'REFUNDED' : 'PART REFUNDED'; return { ACTIVE: 'WAITING', PAID: 'PAID ✓' }[l.status] || l.status; }
function pyPillCls(l){ return l.status === 'PAID' && l.refundedAmount > 0 ? 'py-REFUNDED' : 'py-' + l.status; }

async function pyLoad(force){
  try{
    if(!PayState.status || force) PayState.status = await api('GET', '/api/payments/status');
    if(PayState.view === 'list'){
      PayState.data = await api('GET', '/api/payments?filter=' + PayState.filter);
      try{ PayState.orders = await api('GET', '/api/guest-orders?filter=open'); }catch(e){ PayState.orders = null; }
    }
    if(PayState.view === 'detail' && PayState.detail) PayState.detail = await api('GET', '/api/payments/links/' + PayState.detail.link.id);
    PayState.error = null;
  }catch(e){ PayState.error = e.message; }
}
function renderPaymentsScreen(){
  const main = document.getElementById('mainArea');
  const ae = document.activeElement;
  if(PayState.view === 'new' && ae && main.contains(ae) && /INPUT|TEXTAREA|SELECT/.test(ae.tagName)) return; // don't wipe a form being typed
  if(!PayState.status){ main.innerHTML = '<div class="section-title" style="margin-top:4px;">Payments</div><div class="empty-state">Loading…</div>'; pyLoad().then(() => { if(State.activeTab === 'payments') renderPaymentsScreen(); }); return; }
  main.innerHTML = pyHtml();
}
function pyHtml(){
  const st = PayState.status;
  let h = '<div class="section-title" style="margin-top:4px;">💳 Payments</div>';
  if(!st.connected) h += '<div class="py-banner py-info" id="pyNotConnected">Lite is not connected yet. The Owner adds the Lite API key in Railway; until then no links can be created.</div>';
  else if(st.mode === 'test') h += '<div class="py-banner py-test" id="pyTestMode">TEST MODE — links use the Lite sandbox; no real money moves.</div>';
  if(PayState.error) h += '<div class="py-banner py-bad">' + pyEsc(PayState.error) + '</div>';
  if(PayState.view === 'new') return h + pyNewHtml();
  if(PayState.view === 'detail') return h + pyDetailHtml();
  const d = PayState.data;
  if(!d) return h + '<div class="empty-state">Loading…</div>';
  h += '<div class="py-kpis"><div class="py-k g"><b>' + pyEsc(d.kpis.paidTodayText) + '</b><span>Paid today · SAR</span></div><div class="py-k y"><b>' + d.kpis.waiting + '</b><span>Waiting</span></div><div class="py-k r"><b>' + d.kpis.expired + '</b><span>Expired (7 days)</span></div></div>';
  // Guest Coffee Shop orders still to settle: room charges to post in Jaras, deliveries to collect (guestpay-ui.js).
  const ord = PayState.orders;
  if(ord && ord.orders && ord.orders.length && typeof gpayRowHtml === 'function'){
    h += '<div class="gp-sec" id="pyCoffeeOrders">☕ Coffee orders to settle' + (ord.counts.toPost ? ' · ' + ord.counts.toPost + ' room charge' + (ord.counts.toPost > 1 ? 's' : '') + ' to post' : '') + (ord.counts.collect ? ' · ' + ord.counts.collect + ' to collect' : '') + '</div>';
    h += ord.orders.map(o => gpayRowHtml(o, 'list')).join('');
  }
  if(st.canCreate) h += '<button class="py-btn py-pri" id="pyNewBtn" ' + (st.connected ? '' : 'disabled') + ' onclick="App.payNew()">＋ New payment link</button>';
  h += '<div class="py-chips" style="margin-top:10px">' + [['ALL', 'All'], ['WAITING', 'Waiting'], ['PAID', 'Paid'], ['EXPIRED', 'Expired'], ['REFUNDED', 'Refunded']].map(([k, l]) => '<span class="py-chip' + (PayState.filter === k ? ' on' : '') + '" onclick="App.payFilter(\'' + k + '\')">' + l + '</span>').join('') + '</div>';
  if(!d.links.length) h += '<div class="empty-state">No payment links here yet.</div>';
  d.links.forEach(l => {
    const sub = l.status === 'ACTIVE' ? pyLeft(l.expiresAt) : l.status === 'PAID' ? 'paid ' + pyTime(l.paidAt) + (l.method ? ' · ' + pyEsc(l.method) : '') : pyTime(l.createdAt);
    h += '<div class="py-card" data-pay="' + l.id + '" onclick="App.payOpen(' + l.id + ')"><div class="py-ln"><span class="py-nm">' + pyEsc(l.guestName) + ' · ' + pyEsc(l.purposeLabel) + '</span><span class="py-pill ' + pyPillCls(l) + '">' + pyStatusLabel(l) + '</span></div>'
      + '<div class="py-ln"><span class="py-meta">' + (l.room ? 'Room ' + pyEsc(l.room) + ' · ' : '') + sub + '</span><span class="py-amt">' + pyEsc(l.amountText) + '</span></div><div class="py-meta">Sent by ' + pyEsc(l.createdByName) + '</div></div>';
  });
  return h;
}
function pyNewHtml(){
  const st = PayState.status, f = PayState.form;
  let h = '<div class="card" style="padding:14px"><b style="font-size:15px">New payment link</b>';
  h += '<span class="py-lbl">Purpose</span><div class="py-chips" id="pyPurpose">' + st.purposes.map(p => '<span class="py-chip' + (f.purpose === p.code ? ' on' : '') + '" data-code="' + p.code + '" onclick="App.paySet(\'purpose\',\'' + p.code + '\')">' + pyEsc(p.label) + '</span>').join('') + '</div>';
  h += '<span class="py-lbl">Guest name</span><input class="text-input" id="pyName" maxlength="80" value="' + pyEsc(f.guestName) + '" oninput="PayState.form.guestName=this.value" placeholder="e.g. Mohammed Ali">';
  h += '<div class="py-two"><div><span class="py-lbl">Mobile</span><input class="text-input" id="pyPhone" inputmode="tel" value="' + pyEsc(f.phone) + '" oninput="PayState.form.phone=this.value" placeholder="05XXXXXXXX"></div>'
    + '<div><span class="py-lbl">Room (optional)</span><input class="text-input" id="pyRoom" maxlength="12" value="' + pyEsc(f.room) + '" oninput="PayState.form.room=this.value"></div></div>';
  h += '<div class="py-two"><div><span class="py-lbl">Amount (SAR)</span><input class="text-input" id="pyAmount" inputmode="decimal" value="' + pyEsc(f.amount) + '" oninput="PayState.form.amount=this.value" placeholder="500.00"></div>'
    + '<div><span class="py-lbl">Link expires</span><select class="text-input" id="pyExpiry" onchange="PayState.form.expiresHours=Number(this.value)">' + st.expiryHours.map(x => '<option value="' + x + '"' + (f.expiresHours === x ? ' selected' : '') + '>' + (x < 48 ? x + ' hours' : (x / 24) + ' days') + '</option>').join('') + '</select></div></div>';
  h += '<span class="py-lbl">Description (guest sees this)</span><input class="text-input" id="pyDesc" maxlength="200" value="' + pyEsc(f.description) + '" oninput="PayState.form.description=this.value" placeholder="e.g. Booking deposit · 1 night · 28 Nov">';
  h += '<button class="py-btn py-wa" id="pyCreateWa" ' + (PayState.busy ? 'disabled' : '') + ' onclick="App.payCreate(\'whatsapp\')">' + (PayState.busy ? 'Creating…' : 'Create &amp; send on WhatsApp') + '</button>'
    + '<button class="py-btn py-sec" id="pyCreateCopy" ' + (PayState.busy ? 'disabled' : '') + ' onclick="App.payCreate(\'copy\')">Create &amp; copy link</button>'
    + '<button class="py-btn py-sec" onclick="App.payBack()">Cancel</button>'
    + '<div class="py-note">The guest pays on Lite’s secure page with mada, Visa, Mastercard or Apple Pay. Card details never come to the hotel. You get an alert the moment it is paid.</div></div>';
  return h;
}
function pyDetailHtml(){
  const d = PayState.detail; if(!d) return '<div class="empty-state">Loading…</div>';
  const l = d.link, st = PayState.status;
  let h = '<button class="py-chip" onclick="App.payBack()">‹ Payments</button>';
  h += '<div class="card" style="text-align:center;padding:16px;margin-top:8px"><span class="py-pill ' + pyPillCls(l) + '">' + pyStatusLabel(l) + '</span><div class="py-big">' + pyEsc(l.amountText) + ' ' + pyEsc(l.currency) + '</div><div class="py-meta">' + pyEsc(l.guestName) + ' · ' + pyEsc(l.purposeLabel) + (l.room ? ' · Room ' + pyEsc(l.room) : '') + '</div><div class="py-meta">' + pyEsc(l.description || '') + '</div>'
    + (l.refundedAmount ? '<div class="py-meta"><b>Refunded ' + (l.refundedAmount / 100).toFixed(2) + ' SAR</b></div>' : '') + '</div>';
  if(l.status === 'ACTIVE') h += '<div class="py-url" id="pyUrl">' + pyEsc(l.hostedUrl) + '</div>';
  const names = { created: 'Created', sent: 'Sent', paid: 'Paid', expired: 'Expired', disabled: 'Disabled', cancelled: 'Cancelled', refunded: 'Refunded' };
  h += '<div class="card" style="padding:12px"><div class="py-tl">' + d.events.map(e => '<div><b>' + (names[e.kind] || pyEsc(e.kind)) + '</b>' + (e.by ? ' by ' + pyEsc(e.by) : '') + (e.info ? ' · ' + pyEsc(e.info) : '') + ' · ' + pyTime(e.at) + '</div>').join('') + '</div>'
    + '<div class="py-meta">Mobile ' + pyEsc(l.phone || '—') + ' · Ref ' + pyEsc(l.ref) + (l.mode === 'test' ? ' · TEST' : '') + '</div></div>';
  if(l.status === 'ACTIVE' && st.canCreate){
    h += '<div class="py-two"><button class="py-btn py-wa" onclick="App.payShare(' + l.id + ',\'whatsapp\')">Send on WhatsApp</button><button class="py-btn py-sec" onclick="App.payShare(' + l.id + ',\'copy\')">Copy link</button></div>'
      + '<button class="py-btn py-sec" onclick="App.payRefresh(' + l.id + ')">↻ Check status now</button>'
      + '<button class="py-btn py-red" id="pyDisable" onclick="App.payDisable(' + l.id + ')">Disable link</button>';
  }
  if(l.canRefund){
    const r = PayState.refund;
    if(!r) h += '<button class="py-btn py-red" id="pyRefundBtn" onclick="App.payRefundOpen()">↩ Refund</button>';
    else h += '<div class="card" style="padding:12px;margin-top:9px"><b>Refund</b><span class="py-lbl">Amount (SAR) — empty = full ' + ((l.amount - l.refundedAmount) / 100).toFixed(2) + '</span><input class="text-input" id="pyRefAmt" inputmode="decimal" value="' + pyEsc(r.amount) + '" oninput="PayState.refund.amount=this.value">'
      + '<span class="py-lbl">Reason</span><input class="text-input" id="pyRefReason" maxlength="200" value="' + pyEsc(r.reason) + '" oninput="PayState.refund.reason=this.value" placeholder="e.g. Booking cancelled">'
      + '<button class="py-btn py-red" id="pyRefundGo" ' + (PayState.busy ? 'disabled' : '') + ' onclick="App.payRefund(' + l.id + ')">Confirm refund</button><button class="py-btn py-sec" onclick="App.payRefundCancel()">Cancel</button></div>';
  }
  return h;
}
function pyWaText(l){
  const exp = l.expiresAt ? ' (valid until ' + pyTime(l.expiresAt) + ')' : '';
  return 'Dear ' + l.guestName + ', please pay ' + (l.description || l.purposeLabel) + ' — ' + l.amountText + ' ' + l.currency + ' — securely here: ' + l.hostedUrl + exp + '\nNAS Hotel, Al Khobar';
}
async function pyShare(l, via){
  if(via === 'whatsapp'){
    const num = (l.phone || '').replace(/\D/g, '');
    window.open('https://wa.me/' + num + '?text=' + encodeURIComponent(pyWaText(l)), '_blank');
  } else {
    try{ await navigator.clipboard.writeText(l.hostedUrl); showToast('Link copied'); }catch(e){ showToast('Copy this link: ' + l.hostedUrl); }
  }
  try{ await api('POST', '/api/payments/links/' + l.id + '/shared', { via }); }catch(e){}
}
Object.assign(App, {
  async payFilter(f){ PayState.filter = f; await pyLoad(); renderPaymentsScreen(); },
  payNew(){ PayState.form = { purpose: 'BOOKING', guestName: '', phone: '', room: '', amount: '', expiresHours: 24, description: '' }; PayState.view = 'new'; PayState.error = null; renderPaymentsScreen(true); },
  paySet(k, v){ PayState.form[k] = v; document.querySelectorAll('#pyPurpose .py-chip').forEach(c => c.classList.toggle('on', c.dataset.code === v)); },
  async payBack(){ PayState.view = 'list'; PayState.refund = null; PayState.error = null; await pyLoad(); renderPaymentsScreen(); },
  async payOpen(id){ PayState.view = 'detail'; PayState.refund = null; PayState.detail = { link: { id } }; await pyLoad(); renderPaymentsScreen(); },
  async payCreate(via){
    if(PayState.busy) return; PayState.busy = true; PayState.error = null; document.activeElement && document.activeElement.blur(); renderPaymentsScreen();
    try{
      const r = await api('POST', '/api/payments/links', PayState.form);
      await pyShare(r.link, via);
      PayState.view = 'detail'; PayState.detail = { link: r.link }; showToast('Payment link created');
    }catch(e){ PayState.error = e.message; showToast(e.message); }
    PayState.busy = false; await pyLoad(); renderPaymentsScreen();
  },
  async payShare(id, via){ const l = PayState.detail && PayState.detail.link; if(l && l.id === id) await pyShare(l, via); await pyLoad(); renderPaymentsScreen(); },
  async payRefresh(id){ try{ const r = await api('POST', '/api/payments/links/' + id + '/refresh'); showToast(r.link.status === 'PAID' ? '✅ Paid' : 'Status: ' + pyStatusLabel(r.link)); }catch(e){ showToast(e.message); } await pyLoad(); renderPaymentsScreen(); },
  async payDisable(id){ try{ await api('POST', '/api/payments/links/' + id + '/disable'); showToast('Link disabled'); }catch(e){ PayState.error = e.message; } await pyLoad(); renderPaymentsScreen(); },
  payRefundOpen(){ PayState.refund = { amount: '', reason: '' }; renderPaymentsScreen(); },
  payRefundCancel(){ PayState.refund = null; renderPaymentsScreen(); },
  async payRefund(id){
    if(PayState.busy) return; PayState.busy = true; renderPaymentsScreen();
    try{ await api('POST', '/api/payments/links/' + id + '/refund', { amount: PayState.refund.amount, reason: PayState.refund.reason }); PayState.refund = null; showToast('Refund sent to Lite'); }catch(e){ PayState.error = e.message; }
    PayState.busy = false; await pyLoad(); renderPaymentsScreen();
  },
  async payAlertOk(id){ Incoming.list = Incoming.list.filter(x => x.payId !== id); renderIncoming(); try{ await api('POST', '/api/payments/alerts/' + id + '/ack'); }catch(e){} },
  async payAlertOpen(id){ await App.payAlertOk(id); App.switchTab('payments'); await App.payOpen(id); },
});
