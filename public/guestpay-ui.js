/* =========================================================
   Guest Coffee Shop orders — how they are paid (2026-11)
   Shown in two places:
   - the task's detail (Coffee Shop staff): "Paid – cash" / "Paid – card"
     for pay-on-delivery orders;
   - the Payments tab (Reception / Accounts): room charges to post in Jaras
     and deliveries still to collect.
   The server (guestqr.js) checks every permission again.
========================================================= */
const GPay = { byTask: {}, busy: false };

(function injectGpayCss(){
  const css = '.gp-box{border:1.5px solid var(--border);border-radius:12px;padding:10px 12px;margin:10px 0;background:#fff}'
    + '.gp-box .gp-h{display:flex;justify-content:space-between;gap:8px;align-items:center;font-weight:800;font-size:14px}'
    + '.gp-box .gp-m{font-size:12.5px;color:var(--text-dim);margin-top:3px}'
    + '.gp-acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}.gp-acts button{flex:1;min-width:120px;border:0;border-radius:10px;padding:11px;font-weight:700;font-size:14px;cursor:pointer}'
    + '.gp-cash{background:#1E9D5B;color:#fff}.gp-card{background:var(--nas-blue);color:#fff}.gp-post{background:#4B3466;color:#fff}'
    + '.gp-pill{font-size:10.5px;font-weight:800;border-radius:6px;padding:3px 8px;white-space:nowrap}'
    + '.gp-COLLECT,.gp-TO_POST,.gp-AWAITING_PAYMENT{background:#FFF4DE;color:#9a6400}.gp-PAID,.gp-PAID_CASH,.gp-PAID_CARD,.gp-POSTED{background:#E4F7EC;color:#1E7F52}.gp-EXPIRED,.gp-FAILED{background:#F1F3F8;color:#6b7385}'
    + '.gp-sec{margin:12px 0 4px;font-weight:800;font-size:14px}';
  const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s);
})();

function gpayRowHtml(o, where){
  const icon = { ONLINE: '💳', ON_DELIVERY: '💵', ROOM: '🏨' }[o.method] || '☕';
  let h = '<div class="gp-box" id="gp-' + escapeHtml(o.ref) + '"><div class="gp-h"><span>' + icon + ' ' + escapeHtml(o.methodLabel) + ' · ' + escapeHtml(o.amountText) + ' SAR</span><span class="gp-pill gp-' + escapeHtml(o.status) + '">' + escapeHtml(o.statusLabel) + '</span></div>';
  h += '<div class="gp-m">' + (where === 'list' ? 'Room ' + o.room + ' · ' + escapeHtml(o.ref) + ' · ' : '') + escapeHtml(o.items) + '</div>';
  if(o.doneBy) h += '<div class="gp-m">' + escapeHtml(o.statusLabel) + ' by ' + escapeHtml(o.doneBy) + (o.doneAt ? ' · ' + fmtClock(new Date(o.doneAt)) : '') + '</div>';
  if(o.status === 'TO_POST') h += '<div class="gp-m">Post <b>' + escapeHtml(o.amountText) + ' SAR</b> to <b>Room ' + o.room + '</b> in Jaras (Coffee Shop), then confirm here.</div>';
  if(o.status === 'COLLECT') h += '<div class="gp-m">Collect <b>' + escapeHtml(o.amountText) + ' SAR</b> at the door (cash or card).</div>';
  const acts = [];
  if(o.canCollect) acts.push('<button class="gp-cash" id="gpCash-' + escapeHtml(o.ref) + '" onclick="event.stopPropagation();App.gpayMark(\'' + o.ref + '\',\'cash\',' + (o.taskId || 0) + ')">💵 Paid – cash</button>',
    '<button class="gp-card" id="gpCard-' + escapeHtml(o.ref) + '" onclick="event.stopPropagation();App.gpayMark(\'' + o.ref + '\',\'card\',' + (o.taskId || 0) + ')">💳 Paid – card</button>');
  if(o.canPost) acts.push('<button class="gp-post" id="gpPost-' + escapeHtml(o.ref) + '" onclick="event.stopPropagation();App.gpayMark(\'' + o.ref + '\',\'posted\',' + (o.taskId || 0) + ')">🏨 Posted in Jaras</button>');
  if(acts.length) h += '<div class="gp-acts">' + acts.join('') + '</div>';
  return h + '</div>';
}
// Task detail: a placeholder now, filled once the order's payment is known.
function gpayBlock(t){
  if(!t || t.dept !== 'Coffee Shop' || !/^\[Guest QR NAS-/.test(t.description || '')) return '';
  setTimeout(() => App.gpayLoad(t.id), 0);
  const o = GPay.byTask[t.id];
  return '<div id="gpay-' + t.id + '">' + (o ? gpayRowHtml(o, 'task') : '') + '</div>';
}

Object.assign(App, {
  async gpayLoad(taskId){
    try{
      const r = await api('GET', '/api/guest-orders/by-task/' + taskId);
      if(r.order) GPay.byTask[taskId] = r.order; else delete GPay.byTask[taskId];
      const el = document.getElementById('gpay-' + taskId);
      if(el) el.innerHTML = r.order ? gpayRowHtml(r.order, 'task') : '';
    }catch(e){ /* not a paid order, or no access: show nothing */ }
  },
  async gpayMark(ref, action, taskId){
    if(GPay.busy) return; GPay.busy = true;
    try{
      const r = await api('POST', '/api/guest-orders/' + encodeURIComponent(ref) + '/payment', { action });
      showToast(action === 'posted' ? 'Room charge marked as posted' : 'Marked ' + (action === 'cash' ? 'paid – cash' : 'paid – card'));
      if(taskId){ GPay.byTask[taskId] = r.order; const el = document.getElementById('gpay-' + taskId); if(el) el.innerHTML = gpayRowHtml(r.order, 'task'); }
    }catch(e){ showToast(e.message); }
    GPay.busy = false;
    if(State.activeTab === 'payments' && typeof pyLoad === 'function'){ await pyLoad(); renderPaymentsScreen(); }
  }
});
