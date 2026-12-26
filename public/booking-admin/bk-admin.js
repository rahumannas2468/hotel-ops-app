/* =========================================================
   Online Booking — Booking Manager page
   Same sign-in as OPS (the OPS session token in this browser).
   Display + forms only: the server (booking.js) checks every permission
   and calculates every price.
   ========================================================= */
'use strict';
const TOKEN = (() => { try{ return localStorage.getItem('hotelops_token'); }catch(e){ return null; } })();
const S = { view: 'bookings', filter: 'UPCOMING', data: null, list: null, preview: null };
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sar = h => h == null ? '—' : (h / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const when = ms => ms ? new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—';
const day = ymd => ymd ? new Date(ymd + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) : '—';
const todayYmd = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const VIEWS = [['bookings', 'Bookings'], ['calendar', 'Prices & Availability'], ['rates', 'Rooms & prices'], ['offers', 'Offers & coupons'], ['settings', 'Settings']];
const STATUS = { CONFIRMED: 'CONFIRMED', PENDING: 'WAITING FOR PAYMENT', PAID_NO_ROOM: 'PAID · NO ROOM FREE', CANCELLED: 'CANCELLED', NO_SHOW: 'NO-SHOW', EXPIRED: 'NOT PAID', FAILED: 'FAILED' };
const REASONS = { no_rate: 'no price set', closed: 'closed (stop-sell)', sold_out: 'sold out', not_sold: 'not sold online', too_many_guests: 'too many guests', min_nights: 'minimum nights', coupon_invalid: 'code not found', coupon_expired: 'code expired', coupon_not_for_stay: 'code not valid for this stay', coupon_used_up: 'code used up', coupon_already_used: 'code already used by this mobile', coupon_offer_better: 'offer is better than the code',
  dates_invalid: 'invalid dates', dates_past: 'date in the past', too_long: 'stay too long', too_far: 'too far ahead', same_day_closed: 'same-day booking closed' };

async function api(method, path, body){
  const r = await fetch(path, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}), body: body ? JSON.stringify(body) : undefined });
  let d = null; try{ d = await r.json(); }catch(e){}
  if(!r.ok){ const e = new Error((d && d.error && (REASONS[d.error] || d.error)) || ('Error ' + r.status)); e.status = r.status; throw e; }
  return d;
}
function toast(m){ const t = $('toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), 2800); }
function lock(m){ document.body.innerHTML = '<div class="lock"><img src="/logo.png" width="56" alt=""><h2>Online Booking</h2><p>' + esc(m) + '</p><p><a href="/">Open the OPS app</a></p></div>'; }
const val = id => { const e = $(id); return e ? e.value.trim() : ''; };
const checked = sel => [...document.querySelectorAll(sel + ':checked')].map(i => i.value);

let loadId=0;
async function load(){
  const request=++loadId;
  try{
    const data = await api('GET', '/api/booking/admin' + (S.view==='calendar' && S.start ? '?start='+encodeURIComponent(S.start) : ''));
    if(request!==loadId) return;
    const list=S.view==='bookings'?await api('GET','/api/booking/admin/bookings?filter='+S.filter):S.list;
    if(request!==loadId) return;
    S.data=data; S.list=list;
  }catch(e){
    if(request!==loadId) return;
    if(e.status === 401) return lock('Please sign in to the OPS app first, then open Online Booking again.');
    if(e.status === 403) return lock('Your account does not have access to Online Booking.');
    $('main').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; return;
  }
  render();
}
function render(){
  const D = S.data;
  $('who').textContent = D.user.name + ' · ' + D.user.role;
  $('main').classList.toggle('calendar',S.view==='calendar');
  $('nav').innerHTML = VIEWS.map(([k, l]) => '<button class="' + (S.view === k ? 'on' : '') + '" id="nav-' + k + '" onclick="go(\'' + k + '\')">' + l + '</button>').join('');
  let h = '';
  if(!D.liteConnected) h += '<div class="banner b-warn">Lite is not connected, so online booking cannot open. The Owner adds LITE_API_KEY in Railway.</div>';
  else if(!D.settings.open) h += '<div class="banner b-info">Online booking is <b>closed</b>. The website shows “Call to book” until the Owner opens it in Settings.</div>';
  else h += '<div class="banner b-ok">Online booking is <b>open</b> on the website.</div>';
  if(!D.allowedOrigins.length) h += '<div class="banner b-warn">BOOKING_ALLOWED_ORIGINS is not set in Railway, so no website can use the booking API yet.</div>';
  $('main').innerHTML = h + ({ bookings: vBookings, calendar: vCalendar, rates: vRates, offers: vOffers, settings: vSettings }[S.view])();
}
window.go = v => { if(!canLeaveN())return; S.view = v; window.scrollTo(0, 0); load(); };
window.setFilter = f => { S.filter = f; load(); };

/* ---------- bookings ---------- */
function typeName(code){ const t = S.data.types.find(x => x.code === code); return t ? t.nameEn : code; }
function vBookings(){
  const D = S.data, k = D.kpis;
  let h = '<h1>Bookings</h1><div class="sub">Website bookings. Enter each confirmed booking in Jaras, then tap “Entered in Jaras”.</div>';
  h += '<div class="kp"><div class="k"><b>' + k.confirmedToday + '</b><span>Confirmed today · ' + esc(k.confirmedTodayText) + ' SAR</span></div><div class="k"><b>' + k.arrivalsToday + '</b><span>Arrivals today</span></div>'
    + '<div class="k ' + (k.notInPms ? 'warn' : '') + '"><b>' + k.notInPms + '</b><span>Not yet in Jaras</span></div><div class="k ' + (k.needsReview ? 'bad' : '') + '"><b>' + k.needsReview + '</b><span>Paid · no room free</span></div>'
    + (D.settings.payAtHotel || k.toVerify ? '<div class="k ' + (k.toVerify ? 'warn' : '') + '"><b>' + k.toVerify + '</b><span>Pay at hotel · call to verify</span></div>' : '') + '</div>';
  h += '<div class="chips">' + [['UPCOMING', 'Upcoming'], ['TODO', 'To do'], ['HOTEL', 'Pay at hotel'], ['PENDING', 'Waiting for payment'], ['CANCELLED', 'Cancelled / not paid'], ['ALL', 'All']].map(([f, l]) => '<button class="chip' + (S.filter === f ? ' on' : '') + '" onclick="setFilter(\'' + f + '\')">' + l + '</button>').join('') + '</div>';
  const list = S.list ? S.list.bookings : [];
  if(!list.length) return h + '<div class="empty">No bookings here.</div>';
  for(const b of list){
    h += '<div class="bk" id="bk-' + b.id + '"><div class="row"><b>' + esc(b.guest.firstName + ' ' + b.guest.lastName) + ' · ' + esc(typeName(b.roomType)) + '</b><span>'
      + (b.payMethod === 'HOTEL' ? '<span class="pill p-HOTEL">PAY AT HOTEL</span> ' : '') + (b.status === 'CONFIRMED' && b.pmsEnteredAt ? '<span class="pill p-pms">IN JARAS</span> ' : '') + '<span class="pill p-' + b.status + '">' + (STATUS[b.status] || b.status) + '</span></span></div>'
      + '<div class="row"><span>' + day(b.checkIn) + ' → ' + day(b.checkOut) + ' · ' + b.nights + ' night' + (b.nights > 1 ? 's' : '') + ' · ' + b.adults + ' adult' + (b.adults > 1 ? 's' : '') + '</span><b>' + esc(b.totalText) + ' SAR</b></div>'
      + '<div class="meta">' + esc(b.ref) + ' · <span dir="ltr">' + esc(b.guest.phone || '') + '</span> · ' + esc(b.guest.email || '') + ' · ' + (b.lang === 'ar' ? 'Arabic' : 'English') + ' · booked ' + when(b.createdAt)
      + (b.discount ? ' · discount ' + sar(b.discount) + ' SAR (' + esc(b.discountLabel || '') + ')' : '') + '</div>'
      + (b.guest.idType ? '<div class="meta">' + esc(b.guest.idType) + ': <span dir="ltr">' + esc(b.guest.idNumber) + '</span></div>' : '')
      + (b.arrivalTime ? '<div class="meta"><b>🕒 Arrival time:</b> ' + esc(b.arrivalTime) + '</div>' : '')
      + ((b.requests || []).length ? '<div class="meta"><b>✉️ Guest requests:</b><br>' + b.requests.map(r => esc(new Date(r.at).toLocaleString('en-GB', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })) + ' · ' + esc(r.text)).join('<br>') + '</div>' : '')
      + (b.breakfast && b.breakfast.days && b.breakfast.days.length ? '<div class="meta"><b>☕ Breakfast:</b> ' + b.breakfast.persons + ' person' + (b.breakfast.persons > 1 ? 's' : '') + ' × ' + b.breakfast.days.length + ' morning' + (b.breakfast.days.length > 1 ? 's' : '') + ' (' + b.breakfast.days.map(day).join(', ') + ') · ' + sar(b.breakfastTotal) + ' SAR</div>' : '')
      + (b.notes ? '<div class="meta">Request: ' + esc(b.notes) + '</div>' : '')
      + (b.payMethod === 'HOTEL' && b.status === 'CONFIRMED' ? '<div class="banner b-warn" style="margin:8px 0 0"><b>Not paid online. Collect ' + esc(b.totalText) + ' SAR at reception.</b> ' + (b.verifiedAt ? 'Guest verified by ' + esc(b.verifiedBy) + ' · ' + when(b.verifiedAt) + '.' : 'Call the guest to verify the booking, then tap “Guest verified”. If the booking is not real, cancel it.') + '</div>' : '')
      + (b.status === 'NO_SHOW' ? '<div class="meta">Marked as no-show by ' + esc(b.noShowBy) + ' · ' + when(b.noShowAt) + '</div>' : '')
      + (b.status === 'CANCELLED' ? '<div class="meta">Cancelled by ' + esc(b.cancelledBy) + ' · ' + esc(b.cancelReason) + ' · ' + when(b.cancelledAt) + '</div>' : '')
      + (b.pmsEnteredAt ? '<div class="meta">Entered in Jaras by ' + esc(b.pmsEnteredBy) + ' · ' + when(b.pmsEnteredAt) + '</div>' : '')
      + (b.refundDue ? '<div class="banner b-bad" style="margin:8px 0 0">' + (b.cancelledByGuest ? 'The guest cancelled on the website (free cancellation). ' : '') + '<b>Refund ' + sar(b.refundDue) + ' SAR due.</b> Refund it (Payments or Lite dashboard), then tap “Refund done”.</div>' : '')
      + (b.account ? '<div class="meta">Booked with a guest account</div>' : '')
      + (b.status === 'PAID_NO_ROOM' ? '<div class="banner b-bad" style="margin:8px 0 0">The guest paid after the hold ran out and the room was taken. Call the guest: move them to another room in Jaras, or cancel and refund in Payments.</div>' : '');
    if(D.can.act && b.refundDue) h += '<div class="acts"><button class="btn sm" onclick="refundDone(' + b.id + ')">Refund done</button></div>';
    if(D.can.act && (b.status === 'CONFIRMED' || b.status === 'PAID_NO_ROOM')){
      h += '<div class="acts" id="act-' + b.id + '">' + (b.status === 'CONFIRMED' && !b.pmsEnteredAt ? '<button class="btn sm" onclick="pms(' + b.id + ')">Entered in Jaras</button>' : '')
        + (b.payMethod === 'HOTEL' && b.status === 'CONFIRMED' && !b.verifiedAt ? '<button class="btn sm" onclick="verified(' + b.id + ')">Guest verified</button>' : '')
        + (b.canNoShow ? '<button class="btn sm red" onclick="noShow(' + b.id + ')">No-show</button>' : '')
        + '<button class="btn sm red" onclick="cancelOpen(' + b.id + ')">Cancel booking</button>' + (b.payLinkId ? '<a class="btn sm sec" href="/?pay=' + b.payLinkId + '" style="text-decoration:none">Payment</a>' : '') + '</div>';
    }
    h += '</div>';
  }
  return h;
}
window.refundDone = async id => { if(!confirm('Confirm the guest has been refunded?')) return; try{ await api('POST', '/api/booking/admin/bookings/' + id + '/refunded'); toast('Marked as refunded'); load(); }catch(e){ toast(e.message); } };
window.pms = async id => { try{ await api('POST', '/api/booking/admin/bookings/' + id + '/pms'); toast('Marked as entered in Jaras'); load(); }catch(e){ toast(e.message); } };
window.verified = async id => { try{ await api('POST', '/api/booking/admin/bookings/' + id + '/verified'); toast('Marked as verified'); load(); }catch(e){ toast(e.message); } };
window.noShow = async id => { if(!confirm('Mark this guest as a no-show? The room is released and can be sold again. This cannot be undone here.')) return; try{ await api('POST', '/api/booking/admin/bookings/' + id + '/no-show'); toast('Marked as no-show. The room is free again.'); load(); }catch(e){ toast(e.message); } };
window.cancelOpen = id => { $('act-' + id).innerHTML = '<input id="cr-' + id + '" placeholder="Reason (required)" style="flex:1;min-width:200px"><button class="btn sm red" onclick="cancelGo(' + id + ')">Confirm cancel</button><button class="btn sm sec" onclick="load()">Back</button>'; };
window.cancelGo = async id => { try{ const r = await api('POST', '/api/booking/admin/bookings/' + id + '/cancel', { reason: val('cr-' + id) }); toast('Cancelled. ' + r.note); load(); }catch(e){ toast(e.message); } };

/* ---------- availability ---------- */
const shiftNight = (date,n) => new Date(Date.parse(date+'T00:00:00Z')+86400000*n).toISOString().slice(0,10);
const calName = t => ({single:'King Room',double:'Twin Room',suite:'One-Bedroom Suite'}[t.code] || t.nameEn);
const calEnd = () => shiftNight(todayYmd(),S.data.settings.maxAdvanceDays);
window.moveCal = date => {
  if(!canLeaveN()){document.querySelector('.calbar input[type=date]').value=S.data.days[0].date;return;}
  if(!date) return;
  S.start = date < todayYmd() ? todayYmd() : date > calEnd() ? calEnd() : date;
  load();
};
window.filterCal = v => { if(!canLeaveN()){document.querySelector(".calbar select").value=S.roomFilter||"";return;} S.roomFilter=v; render(); };
const draftN=new Map();
let savingN=false;
function canLeaveN(){
  if(savingN) return false;
  if(draftN.size){toast('Save or cancel calendar changes first.');return false;}
  return true;
}
if(window.addEventListener) window.addEventListener('beforeunload',e=>{
  if(draftN.size){e.preventDefault(); e.returnValue='';}
});
function nightCell(t,r,d,j,k){
  const id=t.i+'-'+j+'-'+k, title=esc(calName(t)+' · '+day(d.date)+' · '+k);
  const stop=r.left===null, count=Math.max(0,r.limit-r.sold);
  const enabled=S.data.can.rates && t.active && !(k==='stop'&&r.rangeClosed);
  const attr=' data-cell="'+id+'" '+(k==='rate'||k==='stop'?'aria-label="'+title+'" ':'')+(enabled?'':'disabled');
  let html='';
  if(k==='rate'){
    html='<input class="money" type="number" step="0.01" min="1" max="100000" placeholder="—" value="'+(r.rate?r.rate/100:'')+'" '+attr+' onfocus="this.select()" oninput="changeN(this)">';
  }else if(k==='stop'){
    html='<button class="toggle" '+attr+' aria-pressed="'+stop+'" onclick="changeN(this)">'+(r.rangeClosed?'Closed · rules':stop?'Closed':'Open')+'</button>';
  }else{
    const v=k==='min'?r.minNights||1:count;
    html='<div class="counter"><button '+attr+' aria-label="Decrease '+title+'" onclick="changeN(this,-1)">−</button><output>'+v+'</output><button '+attr+' aria-label="Increase '+title+'" onclick="changeN(this,1)">+</button></div>';
  }
  return '<td id="nc'+id+'" class="nc '+(k==='available'?(count?'left':'none'):'')+'">'+html+'</td>';
}
window.changeN=(el,delta)=>{
  if(savingN) return;
  const [i,j,k]=el.dataset.cell.split('-'),t=S.data.types[i],d=S.data.days[j],r=d.rooms.find(x=>x.type===t.code);
  const key=i+'-'+j,td=el.closest('td');
  const entry=draftN.get(key)||{code:t.code,date:d.date,before:r,values:{}};
  const orig={available:Math.max(0,r.limit-r.sold),rate:r.rate,min:r.minNights||1,stop:r.left===null}[k];
  let v=entry.values[k]??orig;
  if(k==='rate'){
    v=el.value && el.validity.valid?Math.round(Number(el.value)*100):NaN;
    el.setAttribute('aria-invalid',String(!Number.isFinite(v)));
  }else if(k==='stop'){
    v=!v;el.setAttribute('aria-pressed',String(v));el.textContent=v?'Closed':'Open';
  }else{
    const min=k==='min'?1:0,max=k==='min'?30:45-r.sold;
    v=Math.max(min,Math.min(max,v+delta));
    td.querySelector('output').textContent=v;
  }
  if(v===orig) delete entry.values[k]; else entry.values[k]=v;
  td.classList.toggle('dirty',v!==orig);
  if(Object.keys(entry.values).length) draftN.set(key,entry);else draftN.delete(key);
  const edits=[...draftN.values()];
  const extra=edits.some(e=>e.values.available!==undefined && e.values.available+e.before.sold>e.before.baseUnits);
  const invalid=edits.some(e=>Number.isNaN(e.values.rate));
  $('ncStatus').textContent=invalid?'Enter a rate of 1–100,000 SAR with up to two decimals.':edits.length?edits.length+' room/date changes'+(extra?' · Above normal allocation. Check spare rooms and OTA inventory before saving.':''):'No unsaved changes';
  $('ncSave').disabled=!edits.length||invalid;
  $('ncCancel').disabled=!edits.length;
};
window.cancelN=()=>{if(!savingN){draftN.clear();load();}};
window.saveN=async()=>{
  if(savingN||!draftN.size||$('ncSave').disabled)return;
  savingN=true;
  $('ncSave').disabled=true;$('ncCancel').disabled=true;
  $('ncStatus').textContent='Saving…';
  document.querySelector('.nightgrid').inert=true;
  try{
    await api('POST','/api/booking/admin/calendar',{changes:[...draftN.values()]});
    draftN.clear(); S.preview=null;
    await load();toast('Calendar changes saved');
  }catch(err){
    $('ncStatus').textContent=err.message;
    $('ncSave').disabled=false;$('ncCancel').disabled=false;
    document.querySelector('.nightgrid').inert=false;
  }finally{savingN=false;}
};

function vCalendar(){
  const D=S.data, end=calEnd(), first=D.days[0].date;
  const days=D.days.slice(0,10).filter(d=>d.date<=end);
  const types=D.types.map((t,i)=>({...t,i})).sort((a,b)=>calName(a).localeCompare(calName(b)));
  const dates=days.map(({date})=>{
    const w=new Date(date+'T00:00:00Z').getUTCDay();
    const today=date===todayYmd();
    return '<th scope="col" class="'+(today?'now':D.settings.weekendDays.includes(w)?'weekend':'')+'">'+(today?'Today':DOW[w])+'<b>'+Number(date.slice(-2))+'</b>'+day(date).split(' ').pop()+'</th>';
  }).join('');
  let h='<div class="calbar"><div><h1>Prices &amp; Availability</h1><div class="meta">hotelnas.com.sa · Direct bookings only</div></div>'+
    '<button class="btn" onclick="go(\'rates\')">Availability rules</button>'+
    (D.can.rates?'<button class="btn" onclick="editCal(-1,0,0)">Bulk edit</button>':'')+'</div>'+
    '<div class="calbar"><button class="step" aria-label="Previous 10 days" '+(first<=todayYmd()?'disabled':'')+' onclick="moveCal(\''+shiftNight(first,-10)+'\')">‹</button>'+
    '<input aria-label="First night" type="date" min="'+todayYmd()+'" max="'+end+'" value="'+first+'" onchange="moveCal(this.value)">'+
    '<button class="step" aria-label="Next 10 days" '+(days.at(-1).date>=end?'disabled':'')+' onclick="moveCal(\''+shiftNight(first,10)+'\')">›</button>'+
    '<button class="step" onclick="moveCal(todayYmd())">Today</button><select aria-label="Room filter" onchange="filterCal(this.value)"><option value="">All rooms</option>'+
    types.map(t=>'<option value="'+esc(t.code)+'" '+(S.roomFilter===t.code?'selected':'')+'>'+esc(calName(t))+'</option>').join('')+
    '</select><span>Nightly rates in SAR · '+(D.settings.pricesIncludeVat?'VAT included':'before VAT')+' · before offers</span></div>'+
    '<div class="nightgrid"><table><thead><tr><th>Room type</th>'+dates+'</tr></thead>';
  for(const t of types){
    if(S.roomFilter && S.roomFilter!==t.code) continue;
    h+='<tbody><tr><th colspan="'+(days.length+1)+'"><span>'+esc(calName(t))+(t.active?'':' · Offline')+'</span></th></tr>';
    for(const [k,label] of [['available','Rooms available'],['rate','Website rate (SAR)'],['min','Minimum nights'],['stop','Stop sell']]){
      h+='<tr><th scope="row">'+label+'</th>';
      days.forEach((d,j)=>{ h+=nightCell(t,d.rooms.find(x=>x.type===t.code),d,j,k); });
      h+='</tr>';
    }
    h+='</tbody>';
  }
  h+='</table></div>';
  if(D.can.rates) h+='<div class="ncBar"><span id="ncStatus" role="status">No unsaved changes</span><button class="step" disabled id="ncCancel" onclick="cancelN()">Cancel</button><button class="btn" disabled id="ncSave" onclick="saveN()">Save changes</button></div>';
  h+='<p class="meta">Available rooms exclude bookings and active holds. Closed nights cannot sell, even with rooms left. Manage range closures under Rooms &amp; prices. Price check uses saved changes only.</p><dialog id="nightEdit"></dialog>';
  h += '<div class="cd"><h2>Price check</h2><div class="form"><label>Check-in<input type="date" id="pvIn" value="' + (S.pv ? S.pv.checkIn : '') + '"></label><label>Check-out<input type="date" id="pvOut" value="' + (S.pv ? S.pv.checkOut : '') + '"></label>'
    + '<label>Adults<select id="pvAd">' + [1, 2, 3, 4].map(n => '<option' + (S.pv && S.pv.adults == n ? ' selected' : '') + '>' + n + '</option>').join('') + '</select></label><label>Coupon code<input id="pvCode" value="' + esc(S.pv ? S.pv.coupon : '') + '"></label>'
    + '<div class="full"><button class="btn" onclick="previewGo()">Show what the guest pays</button></div></div><div id="pvOutBox">' + previewHtml() + '</div></div>';
  return h;
}
window.editCal=(i,j,price)=>{
  if(!canLeaveN()) return;
  const D=S.data;
  if(!D.can.rates) return;
  const dialog=$('nightEdit'),date=D.days[j].date;
  const initial=i<0?Math.max(0,D.types.findIndex(t=>t.code===S.roomFilter)):i;
  dialog.innerHTML='<form id="nightForm"><h2>'+(i<0?'Bulk edit':'Edit night')+'</h2>'+
    '<label>Room type<select id="nightRoom">'+D.types.map((t,k)=>'<option value="'+k+'" '+(initial===k?'selected':'')+'>'+esc(calName(t))+'</option>').join('')+'</select></label>'+
    ['First night','Last night (inclusive)'].map((label,k)=>'<label>'+label+'<input id="night'+k+'" type="date" min="'+todayYmd()+'" max="'+calEnd()+'" value="'+date+'" required></label>').join('')+
    '<label>Change<select id="nightAction"><option value="limit">Online room limit</option><option value="price">Website rate</option><option value="close">Stop sell</option><option value="reset">Restore default room limit</option></select></label>'+
    '<div id="nightFields"></div><p role="alert" id="nightError"></p><button type="button" class="step" id="nightCancel">Cancel</button> <button class="btn" id="nightSave">Review changes</button></form>';
  $('nightAction').value=price?'price':'limit';
  function fields(){
    const t=D.types[Number(val('nightRoom'))], r=D.days[j].rooms.find(x=>x.type===t.code);
    const kind=val('nightAction');
    $('nightFields').innerHTML=kind==='price'?
      '<label>Nightly rate (SAR)<input required id="nightValue" type="number" min="1" step="0.01" value="'+(i>=0&&r.rate?r.rate/100:'')+'"></label><label>Minimum nights<input id="nightMin" type="number" required min="1" max="30" value="'+(r.minNights||1)+'"></label><p>Overrides rates and minimum stays for these dates.</p>':
      kind==='limit'?'<label>Online limit (0–'+t.units+')<input id="nightValue" type="number" required min="0" max="'+t.units+'" value="'+(i>=0?r.limit:'')+'"></label><p>Includes booked and held rooms. '+day(date)+': '+r.sold+' booked or held. Existing closures still apply.</p>':
      kind==='reset'?'<p>Use the default allotment ('+t.units+'). Existing closures still apply.</p>':'<p>Block new website sales only. Reopen in Rooms &amp; prices.</p>';
  }
  $('nightAction').onchange=$('nightRoom').onchange=fields;
  fields();
  $('nightCancel').onclick=()=>dialog.close();
  $('nightForm').onsubmit=async e=>{
    e.preventDefault();
    const t=D.types[Number(val('nightRoom'))], action=val('nightAction');
    const fromDate=val('night0'),toDate=val('night1'),v=val('nightValue');
    if(toDate<fromDate){$('nightError').textContent='Last night must be on or after the first night.';return;}
    const body={roomType:t.code,fromDate,toDate};
    let route='night-limits', summary='Restore default limit';
    if(action==='price'){
      route='rates'; Object.assign(body,{roomTypes:[t.code],rate:v,minNights:val('nightMin'),note:'Website calendar'});
      summary=v+' SAR per night, minimum stay '+body.minNights+' night(s)';
    }else if(action==='close'){ route='closures';body.reason='Website calendar';summary='Stop sell'; }
    else {body.limit=action==='reset'?null:Number(v);if(action==='limit') summary='Online limit: '+v;}
    if(!confirm(calName(t)+' · '+fromDate+' through '+toDate+' (inclusive)\n'+summary+'\nApply to the website?')) return;
    const save=$('nightSave');if(save.disabled)return;
    save.disabled=true; $('nightCancel').disabled=true; dialog.oncancel=e=>e.preventDefault();
    try{
      await api('POST','/api/booking/admin/'+route,body);
      dialog.close(); S.preview=null;toast('Website calendar updated');await load();
    }catch(err){$('nightError').textContent=err.message;save.disabled=false;$('nightCancel').disabled=false;dialog.oncancel=null;}
  };
  dialog.showModal();
};

function previewHtml(){
  if(!S.preview) return '';
  return '<div class="tblwrap"><table><tr><th>Room</th><th>Nights</th><th>Price</th><th>Discount</th><th>VAT</th><th>Guest pays</th></tr>' + S.preview.rooms.map(r => r.available
    ? '<tr><td>' + esc(r.name) + '</td><td>' + r.nights + '</td><td>' + sar(r.subtotal) + '</td><td>' + (r.discount ? '−' + sar(r.discount) + ' · ' + esc(r.discountLabel.en) : '—') + (r.couponError ? ' <span class="meta">(' + esc(REASONS[r.couponError] || r.couponError) + ')</span>' : '') + '</td><td>' + sar(r.tax) + (r.taxIncluded ? ' incl.' : '') + '</td><td><b>' + sar(r.total) + ' SAR</b></td></tr>'
    : '<tr><td>' + esc(r.name) + '</td><td colspan="5" class="na">Not available · ' + esc(REASONS[r.reason] || r.reason) + (r.minNights ? ' ' + r.minNights : '') + '</td></tr>').join('') + '</table></div>';
}
window.previewGo = async () => {
  S.pv = { checkIn: val('pvIn'), checkOut: val('pvOut'), adults: val('pvAd'), coupon: val('pvCode') };
  try{ S.preview = await api('POST', '/api/booking/admin/preview', S.pv); }catch(e){ S.preview = null; toast(e.message); }
  $('pvOutBox').innerHTML = previewHtml();
};

/* ---------- rooms & prices ---------- */
function vRates(){
  const D = S.data, can = D.can.rates, dis = can ? '' : ' disabled';
  let h = '<h1>Rooms &amp; prices</h1><div class="sub">Prices are per night, in SAR' + (D.settings.pricesIncludeVat ? ', including VAT' : ', before VAT') + '. A date price wins over the normal and weekend price. Weekend nights: ' + D.settings.weekendDays.map(d => DOW[d]).join(', ') + '.</div>';
  if(!can) h += '<div class="banner b-info">Only staff allowed to set prices can change this page.</div>';
  h += '<div class="cd tblwrap"><h2>Room types</h2><table><tr><th>Room type</th><th>Arabic name</th><th>Rooms for sale online</th><th>Max adults</th><th>Normal price</th><th>Weekend price</th><th>Sold online</th><th></th></tr>';
  for(const t of D.types){
    const p = 't-' + t.code + '-';
    h += '<tr><td><input id="' + p + 'en" value="' + esc(t.nameEn) + '"' + dis + '></td><td><input id="' + p + 'ar" dir="rtl" value="' + esc(t.nameAr) + '"' + dis + '></td>'
      + '<td><input id="' + p + 'units" type="number" min="0" max="500" style="width:80px" value="' + t.units + '"' + dis + '></td>'
      + '<td><input id="' + p + 'ad" type="number" min="1" max="8" style="width:64px" value="' + t.maxAdults + '"' + dis + '></td>'
      + '<td><input id="' + p + 'base" inputmode="decimal" style="width:100px" placeholder="SAR" value="' + (t.baseRate ? t.baseRate / 100 : '') + '"' + dis + '></td>'
      + '<td><input id="' + p + 'we" inputmode="decimal" style="width:100px" placeholder="same" value="' + (t.weekendRate ? t.weekendRate / 100 : '') + '"' + dis + '></td>'
      + '<td><input id="' + p + 'act" type="checkbox"' + (t.active ? ' checked' : '') + dis + '></td>'
      + '<td>' + (can ? '<button class="btn sm" onclick="saveType(\'' + t.code + '\')">Save</button>' : '') + '</td></tr>';
  }
  h += '</table><div class="note">“Rooms for sale online” is how many rooms of this type the website may sell for one night. Keep the rooms you give to OTAs (Booking.com etc.) outside this number, or close dates when the hotel is full — there is no channel manager.</div></div>';
  const typeBoxes = pfx => D.types.map(t => '<label class="inline"><input type="checkbox" class="' + pfx + '" value="' + t.code + '" checked>' + esc(t.nameEn) + '</label>').join('');
  h += '<div class="cd"><h2>Date prices (season, events, Ramadan, Eid …)</h2>';
  if(can) h += '<div class="form"><label>First night<input type="date" id="rFrom" min="' + todayYmd() + '"></label><label>Last night<input type="date" id="rTo" min="' + todayYmd() + '"></label><label>Price per night (SAR)<input id="rRate" inputmode="decimal"></label><label>Min nights (optional)<input id="rMin" type="number" min="1" max="30"></label>'
    + '<label class="half">Note<input id="rNote" maxlength="80" placeholder="e.g. Eid al-Fitr"></label><div class="half" style="display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap">' + typeBoxes('rT') + '</div><div class="full"><button class="btn" onclick="addRate()">Add date price</button></div></div>';
  h += D.rates.length ? '<div class="tblwrap" style="margin-top:10px"><table><tr><th>Room</th><th>Nights</th><th>Price</th><th>Min nights</th><th>Note</th><th></th></tr>' + D.rates.map(r => '<tr><td>' + esc(typeName(r.room_type)) + '</td><td>' + day(r.from_date) + ' → ' + day(r.to_date) + '</td><td>' + sar(r.rate) + ' SAR</td><td>' + (r.min_nights || '—') + '</td><td>' + esc(r.note || '') + '</td><td>' + (can ? '<button class="btn sm red" onclick="delRate(' + r.id + ')">Remove</button>' : '') + '</td></tr>').join('') + '</table></div>' : '<div class="empty">No date prices.</div>';
  h += '</div><div class="cd"><h2>Close dates (stop-sell)</h2>';
  if(can) h += '<div class="form"><label>First night<input type="date" id="cFrom" min="' + todayYmd() + '"></label><label>Last night<input type="date" id="cTo" min="' + todayYmd() + '"></label><label>Room<select id="cType"><option value="">All rooms</option>' + D.types.map(t => '<option value="' + t.code + '">' + esc(t.nameEn) + '</option>').join('') + '</select></label><label>Reason<input id="cReason" maxlength="80" placeholder="e.g. Full from OTAs"></label><div class="full"><button class="btn" onclick="addClosure()">Close these nights</button></div></div>';
  h += D.closures.length ? '<div class="tblwrap" style="margin-top:10px"><table><tr><th>Room</th><th>Nights</th><th>Reason</th><th></th></tr>' + D.closures.map(c => '<tr><td>' + (c.room_type ? esc(typeName(c.room_type)) : 'All rooms') + '</td><td>' + day(c.from_date) + ' → ' + day(c.to_date) + '</td><td>' + esc(c.reason || '') + '</td><td>' + (can ? '<button class="btn sm sec" onclick="delClosure(' + c.id + ')">Open again</button>' : '') + '</td></tr>').join('') + '</table></div>' : '<div class="empty">No closed dates.</div>';
  return h + '</div>';
}
window.saveType = async code => {
  const p = 't-' + code + '-';
  try{ await api('PUT', '/api/booking/admin/types/' + code, { nameEn: val(p + 'en'), nameAr: val(p + 'ar'), units: val(p + 'units'), maxAdults: val(p + 'ad'), baseRate: val(p + 'base'), weekendRate: val(p + 'we'), active: $(p + 'act').checked }); toast('Saved'); load(); }catch(e){ toast(e.message); }
};
window.addRate = async () => { try{ await api('POST', '/api/booking/admin/rates', { fromDate: val('rFrom'), toDate: val('rTo'), rate: val('rRate'), minNights: val('rMin'), note: val('rNote'), roomTypes: checked('.rT') }); toast('Date price added'); load(); }catch(e){ toast(e.message); } };
window.delRate = async id => { if(!confirm('Remove this date price?')) return; try{ await api('DELETE', '/api/booking/admin/rates/' + id); load(); }catch(e){ toast(e.message); } };
window.addClosure = async () => { try{ await api('POST', '/api/booking/admin/closures', { fromDate: val('cFrom'), toDate: val('cTo'), roomType: val('cType'), reason: val('cReason') }); toast('Nights closed'); load(); }catch(e){ toast(e.message); } };
window.delClosure = async id => { try{ await api('DELETE', '/api/booking/admin/closures/' + id); toast('Open again'); load(); }catch(e){ toast(e.message); } };

/* ---------- offers & coupons ---------- */
const discTxt = x => x.kind === 'PCT' ? x.value + '%' : sar(x.value) + ' SAR';
const range = (a, b) => (a || b) ? (a ? day(a) : '…') + ' → ' + (b ? day(b) : '…') : 'any';
const typesTxt = list => list && list.length ? list.map(typeName).join(', ') : 'all rooms';
function vOffers(){
  const D = S.data, can = D.can.offers;
  let h = '<h1>Offers &amp; coupons</h1><div class="sub">An offer applies by itself on the website. A coupon needs a code. Only one discount is used per booking: the bigger one.</div>';
  const typeBoxes = pfx => D.types.map(t => '<label class="inline"><input type="checkbox" class="' + pfx + '" value="' + t.code + '">' + esc(t.nameEn) + '</label>').join('');
  const kindSel = id => '<label>Discount type<select id="' + id + '"><option value="PCT">Percent %</option><option value="AMT">Amount SAR</option></select></label>';
  h += '<div class="cd"><h2>Offers</h2>';
  if(can) h += '<div class="form"><label class="half">Name (English)<input id="oEn" maxlength="60" placeholder="e.g. Early booking"></label><label class="half">Name (Arabic)<input id="oAr" dir="rtl" maxlength="60" placeholder="مثال: حجز مبكر"></label>'
    + kindSel('oKind') + '<label>Value<input id="oVal" inputmode="decimal" placeholder="e.g. 15"></label><label>Min nights<input id="oMin" type="number" min="1" value="1"></label><label>Book at least … days ahead<input id="oLead" type="number" min="0" value="0"></label>'
    + '<label>Stay from<input type="date" id="oSF"></label><label>Stay until<input type="date" id="oST"></label><label>Book from<input type="date" id="oBF"></label><label>Book until<input type="date" id="oBT"></label>'
    + '<div class="full" style="display:flex;gap:12px;flex-wrap:wrap"><span class="meta">Rooms (none ticked = all):</span>' + typeBoxes('oT') + '</div><div class="full"><button class="btn" onclick="addOffer()">Add offer</button></div></div>';
  h += D.offers.length ? '<div class="tblwrap" style="margin-top:10px"><table><tr><th>Offer</th><th>Discount</th><th>Stay</th><th>Booked</th><th>Rooms</th><th>Rules</th><th>Status</th><th></th></tr>' + D.offers.map(o => '<tr><td>' + esc(o.name_en) + '<br><span dir="rtl" class="meta">' + esc(o.name_ar) + '</span></td><td>' + discTxt(o) + '</td><td>' + range(o.stay_from, o.stay_to) + '</td><td>' + range(o.book_from, o.book_to) + '</td><td>' + esc(typesTxt(o.room_types)) + '</td><td>min ' + o.min_nights + ' night' + (o.min_nights > 1 ? 's' : '') + (o.min_lead_days ? ' · ' + o.min_lead_days + ' days ahead' : '') + '</td><td>' + (o.active ? '<span class="pill p-CONFIRMED">ON</span>' : '<span class="pill p-EXPIRED">OFF</span>') + '</td><td>' + (can ? '<button class="btn sm sec" onclick="offerActive(' + o.id + ',' + !o.active + ')">' + (o.active ? 'Switch off' : 'Switch on') + '</button>' : '') + '</td></tr>').join('') + '</table></div>' : '<div class="empty">No offers yet.</div>';
  h += '</div><div class="cd"><h2>Coupon codes</h2>';
  if(can) h += '<div class="form"><label>Code<input id="kCode" maxlength="20" style="text-transform:uppercase" placeholder="e.g. NAS15"></label>' + kindSel('kKind') + '<label>Value<input id="kVal" inputmode="decimal"></label><label>Max uses (empty = no limit)<input id="kMax" type="number" min="1"></label>'
    + '<label>Code valid from<input type="date" id="kVF"></label><label>Code valid until<input type="date" id="kVT"></label><label>Stay from<input type="date" id="kSF"></label><label>Stay until<input type="date" id="kST"></label>'
    + '<label>Min nights<input id="kMin" type="number" min="1" value="1"></label><label class="half">Note (staff only)<input id="kNote" maxlength="80" placeholder="e.g. Company X staff"></label><label class="inline"><input type="checkbox" id="kOnce" checked>Once per mobile number</label>'
    + '<div class="full" style="display:flex;gap:12px;flex-wrap:wrap"><span class="meta">Rooms (none ticked = all):</span>' + typeBoxes('kT') + '</div><div class="full"><button class="btn" onclick="addCoupon()">Add coupon</button></div></div>';
  h += D.coupons.length ? '<div class="tblwrap" style="margin-top:10px"><table><tr><th>Code</th><th>Discount</th><th>Valid</th><th>Stay</th><th>Rooms</th><th>Used</th><th>Status</th><th></th></tr>' + D.coupons.map(c => '<tr><td><b>' + esc(c.code) + '</b>' + (c.note ? '<br><span class="meta">' + esc(c.note) + '</span>' : '') + '</td><td>' + discTxt(c) + '</td><td>' + range(c.valid_from, c.valid_to) + '</td><td>' + range(c.stay_from, c.stay_to) + '</td><td>' + esc(typesTxt(c.room_types)) + '</td><td>' + c.uses + (c.max_uses ? ' / ' + c.max_uses : '') + (c.once_per_phone ? ' · once per mobile' : '') + '</td><td>' + (c.active ? '<span class="pill p-CONFIRMED">ON</span>' : '<span class="pill p-EXPIRED">OFF</span>') + '</td><td>' + (can ? '<button class="btn sm sec" onclick="couponActive(' + c.id + ',' + !c.active + ')">' + (c.active ? 'Switch off' : 'Switch on') + '</button> <button class="btn sm sec" onclick="couponEdit(' + c.id + ')">Change dates</button><div id="kEd' + c.id + '" hidden style="margin-top:8px"><label class="meta">Book from <input type="date" id="kEdF' + c.id + '" value="' + esc(c.valid_from || '') + '"></label> <label class="meta">to <input type="date" id="kEdT' + c.id + '" value="' + esc(c.valid_to || '') + '"></label> <button class="btn sm" onclick="couponSave(' + c.id + ')">Save</button></div>' : '') + '</td></tr>').join('') + '</table></div>' : '<div class="empty">No coupon codes yet.</div>';
  return h + '</div>';
}
window.addOffer = async () => { try{ await api('POST', '/api/booking/admin/offers', { nameEn: val('oEn'), nameAr: val('oAr'), kind: val('oKind'), value: val('oVal'), minNights: val('oMin'), minLeadDays: val('oLead'), stayFrom: val('oSF'), stayTo: val('oST'), bookFrom: val('oBF'), bookTo: val('oBT'), roomTypes: checked('.oT') }); toast('Offer added'); load(); }catch(e){ toast(e.message); } };
window.offerActive = async (id, on) => { try{ await api('POST', '/api/booking/admin/offers/' + id + '/active', { active: on }); load(); }catch(e){ toast(e.message); } };
window.addCoupon = async () => { try{ await api('POST', '/api/booking/admin/coupons', { code: val('kCode'), kind: val('kKind'), value: val('kVal'), maxUses: val('kMax'), validFrom: val('kVF'), validTo: val('kVT'), stayFrom: val('kSF'), stayTo: val('kST'), minNights: val('kMin'), note: val('kNote'), oncePerPhone: $('kOnce').checked, roomTypes: checked('.kT') }); toast('Coupon added'); load(); }catch(e){ toast(e.message); } };
window.couponEdit = id => { const e = $('kEd' + id); if(e) e.hidden = !e.hidden; };
window.couponSave = async id => { try{ await api('PUT', '/api/booking/admin/coupons/' + id, { validFrom: val('kEdF' + id), validTo: val('kEdT' + id) }); toast('Coupon dates saved'); load(); }catch(e){ toast(e.message); } };
window.couponActive = async (id, on) => { try{ await api('POST', '/api/booking/admin/coupons/' + id + '/active', { active: on }); load(); }catch(e){ toast(e.message); } };

/* ---------- settings ---------- */
function vSettings(){
  const D = S.data, st = D.settings, can = D.can.rates, dis = can ? '' : ' disabled';
  let h = '<h1>Settings</h1><div class="sub">Only staff allowed to set prices can change these. Every change is written to the audit log.</div>';
  h += '<div class="cd"><div class="switch">Online booking on the website: ' + (st.open ? '<span class="pill p-CONFIRMED">OPEN</span>' : '<span class="pill p-EXPIRED">CLOSED</span>')
    + (can ? ' <button class="btn sm ' + (st.open ? 'red' : '') + '" onclick="setOpen(' + !st.open + ')">' + (st.open ? 'Close online booking' : 'Open online booking') + '</button>' : '') + '</div>'
    + '<div class="note">To open: Lite connected, at least one room type with rooms for sale and a price, and the booking policy in English and Arabic.</div></div>';
  h += '<div class="cd"><h2>Prices &amp; taxes</h2><div class="form"><label class="inline full"><input type="checkbox" id="sInc"' + (st.pricesIncludeVat ? ' checked' : '') + dis + '>Prices I enter already include VAT (the guest pays exactly that price)</label>'
    + '<label>VAT %<input id="sVat" type="number" min="0" max="30" value="' + st.vatPercent + '"' + dis + '></label><label>Other fee % (only if prices exclude VAT)<input id="sFee" type="number" min="0" max="20" step="0.5" value="' + st.extraFeePercent + '"' + dis + '></label>'
    + '<label>Fee name (English)<input id="sFeeEn" value="' + esc(st.extraFeeLabelEn) + '"' + dis + '></label><label>Fee name (Arabic)<input id="sFeeAr" dir="rtl" value="' + esc(st.extraFeeLabelAr) + '"' + dis + '></label>'
    + '<div class="full" style="display:flex;gap:12px;flex-wrap:wrap"><span class="meta">Weekend nights:</span>' + DOW.map((d, i) => '<label class="inline"><input type="checkbox" class="sWe" value="' + i + '"' + (st.weekendDays.includes(i) ? ' checked' : '') + dis + '>' + d + '</label>').join('') + '</div>'
    + '<label>Longest stay (nights)<input id="sMaxN" type="number" min="1" max="90" value="' + st.maxNights + '"' + dis + '></label><label>Book up to … days ahead<input id="sAdv" type="number" min="1" max="730" value="' + st.maxAdvanceDays + '"' + dis + '></label>'
    + '<label>Same-day booking until (hour, 0–24)<input id="sCut" type="number" min="0" max="24" value="' + st.sameDayCutoffHour + '"' + dis + '></label></div></div>';
  h += '<div class="cd"><h2>Breakfast</h2><div class="sub">Guests can add breakfast when they book: every morning of the stay, or the mornings they choose. Same VAT rule as room prices; never discounted.</div><div class="form"><label class="inline full"><input type="checkbox" id="sBfOn"' + (st.breakfastOn ? ' checked' : '') + dis + '>Offer breakfast on the website</label>'
    + '<label>Price per person per morning (SAR)<input id="sBfPrice" type="number" min="1" max="500" step="0.5" value="' + (st.breakfastPrice / 100) + '"' + dis + '></label></div></div>';
  h += '<div class="cd"><h2>Email alerts to the team</h2><div class="sub">These addresses get an email at once for every new booking, every cancellation and every guest request. Separate with commas.</div><div class="form"><label class="full">Emails<textarea id="sNotify" rows="3"' + dis + '>' + esc((st.notifyEmails || []).join(', ')) + '</textarea></label><button type="button" class="btn" id="sTestMail" onclick="testMail()"' + dis + '>Send test emails</button><div class="sub">Sends a sample team alert and a sample guest confirmation (marked TEST) to every address above. Nothing is booked.</div></div></div>';
  h += '<div class="cd"><h2>Booking &amp; cancellation policy</h2><div class="sub">The guest sees this and must accept it before paying. Write the hotel\'s real policy.</div><div class="form"><label class="half">English<textarea id="sPolEn"' + dis + '>' + esc(st.policyEn) + '</textarea></label><label class="half">Arabic<textarea id="sPolAr" dir="rtl"' + dis + '>' + esc(st.policyAr) + '</textarea></label></div>'
    + (can ? '<button class="btn" style="margin-top:10px" onclick="saveSettings()">Save settings</button>' : '') + '</div>';
  h += '<div class="cd"><h2>Pay at hotel (reception)</h2><div class="switch">Offer “Pay at hotel” on the website: ' + (st.payAtHotel ? '<span class="pill p-CONFIRMED">ON</span>' : '<span class="pill p-EXPIRED">OFF</span>')
    + (can ? ' <button class="btn sm ' + (st.payAtHotel ? 'red' : '') + '" onclick="setHotelPay(' + !st.payAtHotel + ')">' + (st.payAtHotel ? 'Switch off' : 'Switch on') + '</button>' : '') + '</div>'
    + '<div class="note">Same price and offers as online. The booking is confirmed at once without payment and holds the room. Reception calls the guest to verify. One guest can hold at most 2 such bookings at a time.</div>'
    + '<div class="sub" style="margin-top:10px">This text is added to the policy above while the option is on.</div><div class="form"><label class="half">English<textarea id="sHpEn"' + dis + '>' + esc(st.hotelPolicyEn) + '</textarea></label><label class="half">Arabic<textarea id="sHpAr" dir="rtl"' + dis + '>' + esc(st.hotelPolicyAr) + '</textarea></label></div>'
    + (can ? '<button class="btn" style="margin-top:10px" onclick="saveSettings()">Save settings</button>' : '') + '</div>';
  h += '<div class="cd"><h2>Website connection</h2><div class="meta">Websites allowed to use the booking API (Railway variable BOOKING_ALLOWED_ORIGINS): ' + (D.allowedOrigins.length ? D.allowedOrigins.map(esc).join(', ') : '<b>none yet</b>') + '</div></div>';
  return h;
}
window.setOpen = async on => { if(on && !confirm('Open online booking on the website now? Guests will be able to book and pay.')) return; try{ await api('PUT', '/api/booking/admin/settings', { open: on }); toast(on ? 'Online booking is open' : 'Online booking is closed'); load(); }catch(e){ toast(e.message); } };
window.setHotelPay = async on => { if(on && !confirm('Offer “Pay at hotel” on the website now? These bookings are confirmed without any payment.')) return; try{ await api('PUT', '/api/booking/admin/settings', { payAtHotel: on, hotelPolicyEn: $('sHpEn').value, hotelPolicyAr: $('sHpAr').value }); toast(on ? 'Pay at hotel is on' : 'Pay at hotel is off'); load(); }catch(e){ toast(e.message); } };
window.testMail = async () => {
  const b = $('sTestMail'); if(b) b.disabled = true;
  try{ const d = await api('POST', '/api/booking/admin/test-email', {}); toast('Test emails sent to ' + d.sentTo.length + ' address(es). Check inboxes (and spam).'); }catch(e){ toast(e.message); }
  if(b) b.disabled = false;
};
window.saveSettings = async () => {
  try{ await api('PUT', '/api/booking/admin/settings', { pricesIncludeVat: $('sInc').checked, vatPercent: val('sVat'), extraFeePercent: val('sFee'), extraFeeLabelEn: val('sFeeEn'), extraFeeLabelAr: val('sFeeAr'),
    weekendDays: checked('.sWe').map(Number), maxNights: val('sMaxN'), maxAdvanceDays: val('sAdv'), sameDayCutoffHour: val('sCut'), policyEn: $('sPolEn').value, policyAr: $('sPolAr').value, hotelPolicyEn: $('sHpEn').value, hotelPolicyAr: $('sHpAr').value, breakfastOn: $('sBfOn').checked, breakfastPrice: val('sBfPrice'), notifyEmails: $('sNotify').value }); toast('Settings saved'); load(); }catch(e){ toast(e.message); }
};

if(!TOKEN) lock('Please sign in to the OPS app first, then open Online Booking again.');
else{ const q = new URLSearchParams(location.search); if(q.get('b')) S.filter = 'ALL'; load(); }
setInterval(() => { if(document.visibilityState === 'visible' && S.view === 'bookings' && !document.activeElement.matches('input,textarea,select')) load(); }, 60000);


