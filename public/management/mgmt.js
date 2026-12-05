/* =========================================================
   Management Dashboard — page script (2026-12, Phase 1)
   Same sign-in as OPS (the OPS session token in this browser).
   Display + simple forms only; the server checks every permission.
========================================================= */
'use strict';
const TOKEN = (() => { try{ return localStorage.getItem('hotelops_token'); }catch(e){ return null; } })();
const S = { view: 'overview', period: 'today', ov: null, rev: null, comp: null, pay: null, ints: null, busy: false };
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sarW = t => t == null ? '—' : Number(t).toLocaleString('en-US', { maximumFractionDigits: 0 });
const sar2 = t => t == null ? '—' : Number(t).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const when = ms => ms ? new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—';
const dayLbl = ymd => { const d = new Date(ymd + 'T00:00:00Z'); return ymd.length === 7 ? d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' }) : d.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' }); };
const fullDay = ymd => new Date(ymd + 'T00:00:00Z').toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const todayYmd = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
const PERIODS = [['today', 'Today'], ['week', 'Week'], ['month', 'Month'], ['year', 'Year']];
const PREV = { today: 'yesterday', week: 'previous 7 days', month: 'previous period', year: 'previous period' };
const ic = p => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + p + '</svg>';
const I = {
  overview: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  revenue: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  rates: '<path d="M3 17l6-6 4 4 8-8M14 7h7v7"/>',
  payments: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3 10h18"/>',
  tasks: '<path d="M9 11l3 3 8-8M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9"/>',
  integrations: '<path d="M9 7V3M15 7V3M7 7h10v4a5 5 0 0 1-10 0zM12 16v5"/>',
  more: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
};
const VIEWS = [['overview', 'Overview'], ['revenue', 'Revenue'], ['rates', 'Competitor rates'], ['payments', 'Payments'], ['tasks', 'Tasks'], ['integrations', 'Integrations']];
const NAV_PHONE = [['overview', 'Overview'], ['revenue', 'Revenue'], ['rates', 'Rates'], ['payments', 'Payments'], ['more', 'More']];

async function api(method, path, body){
  const r = await fetch(path, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}), body: body ? JSON.stringify(body) : undefined });
  let d = null; try{ d = await r.json(); }catch(e){}
  if(!r.ok){ const e = new Error((d && d.error) || ('Error ' + r.status)); e.status = r.status; throw e; }
  return d;
}
function toast(msg){ const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), 2600); }
function lock(msg){
  document.body.innerHTML = '<div class="lock"><img src="/logo.png" width="56" alt=""><h2>Management Dashboard</h2><p>' + esc(msg) + '</p><p><a href="/">Open the OPS app</a></p></div>';
}
const pct = (cur, prev) => prev ? Math.round((cur - prev) / prev * 100) : null;
const cmp = (cur, prev, word) => { const p = pct(cur, prev); return p == null ? '' : '<span class="' + (p >= 0 ? 'up' : 'dn') + '">' + (p >= 0 ? '▲ ' : '▼ ') + Math.abs(p) + '%</span> vs ' + word; };
const badge = (kind, text) => kind ? '<span class="badge ' + kind + '">' + esc(text) + '</span>' : '';  // no badge when not connected: the card says so
function bars(list, valKey, lblKey){
  if(!list || !list.length) return '<div class="empty">No data yet.</div>';
  const mx = Math.max(1, ...list.map(x => x[valKey]));
  return '<div class="bars">' + list.map((x, i) => '<div class="' + (i === list.length - 1 ? 't' : '') + '" title="' + esc(x[lblKey]) + '"><i style="height:' + Math.round(x[valKey] / mx * 100) + '%"></i>' + esc(dayLbl(x[lblKey])) + '</div>').join('') + '</div>';
}

/* ---------- shell ---------- */
function renderShell(){
  const side = $('side');
  side.innerHTML = '<div class="br"><img src="/logo.png" alt=""><div><b>NAS Management</b><small>' + esc(S.ov ? S.ov.user.role : '') + '</small></div></div>'
    + VIEWS.map(([k, l]) => '<button id="side-' + k + '" class="' + (S.view === k ? 'on' : '') + '" onclick="go(\'' + k + '\')">' + ic(I[k]) + esc(l) + '</button>').join('')
    + '<a class="ft" href="/">← Back to OPS app</a>';
  const isMore = ['tasks', 'integrations', 'more'].includes(S.view);
  $('nav').innerHTML = NAV_PHONE.map(([k, l]) => '<button id="nav-' + k + '" class="' + (S.view === k || (k === 'more' && isMore) ? 'on' : '') + '" onclick="go(\'' + k + '\')">' + ic(I[k]) + esc(l) + '</button>').join('');
  const showPer = ['overview', 'revenue', 'payments', 'tasks'].includes(S.view);
  const per = showPer ? PERIODS.map(([k, l]) => '<button class="chip' + (S.period === k ? ' on' : '') + '" data-period="' + k + '" onclick="setPeriod(\'' + k + '\')">' + l + '</button>').join('') : '';
  $('perTop').innerHTML = per; $('perPhone').innerHTML = per; $('perPhone').style.display = per ? '' : 'none';
  if(S.ov) $('who').textContent = 'NAS Hotel · ' + S.ov.user.name;
}
window.go = v => { S.view = v; window.scrollTo(0, 0); load(); };
window.setPeriod = p => { S.period = p; load(); };

async function load(){
  renderShell();
  const main = $('main');
  try{
    if(S.view === 'overview' || !S.ov) S.ov = await api('GET', '/api/mgmt/overview?period=' + S.period);
    if(S.view === 'revenue') S.rev = await api('GET', '/api/mgmt/revenue?period=' + S.period);
    if(S.view === 'rates') S.comp = await api('GET', '/api/mgmt/competitors' + (S.compDate ? '?date=' + S.compDate : ''));
    if(S.view === 'payments') S.pay = await api('GET', '/api/mgmt/payments?period=' + S.period);
    if(S.view === 'tasks' && S.ov.period !== S.period) S.ov = await api('GET', '/api/mgmt/overview?period=' + S.period);
    if(S.view === 'integrations') S.ints = await api('GET', '/api/mgmt/integrations');
  }catch(e){
    if(e.status === 401) return lock('Please sign in to the OPS app first, then open the dashboard again.');
    if(e.status === 403 && !S.ov) return lock('Your account does not have access to the Management Dashboard.');
    if(e.status === 404 && !S.ov) return lock(e.message);
    main.innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; return;
  }
  renderShell();
  main.innerHTML = ({ overview: vOverview, revenue: vRevenue, rates: vRates, payments: vPayments, tasks: vTasks, integrations: vIntegrations, more: vMore }[S.view] || vOverview)();
}

/* ---------- views ---------- */
function vOverview(){
  const o = S.ov, r = o.revenue, p = o.payments, t = o.tasks, c = o.competitors, w = PREV[o.period];
  let h = '<h1>Overview</h1><div class="sub">' + esc(o.from === o.to ? fullDay(o.from) : fullDay(o.from) + ' → ' + fullDay(o.to)) + ' · updated ' + esc(when(o.generatedAt)) + '</div><div class="kp five">';
  // Revenue
  if(r){
    const cur = r.current;
    const srcLbl = r.source === 'upload' ? 'UPLOADED' : 'MANUAL';
    h += '<div class="k" id="kRevenue" onclick="go(\'revenue\')">' + badge(cur ? 'man' : '', cur ? srcLbl : 'NOT CONNECTED') + '<div class="l">Revenue</div>'
      + (cur ? '<div class="v">' + sarW(cur.totalRevenueText) + ' <small>SAR</small></div><div class="d">' + (r.previous ? cmp(cur.totalRevenue, r.previous.totalRevenue, w) : 'Room ' + sarW(cur.roomRevenueText) + ' SAR') + '</div>'
        : '<div class="v">—</div><div class="d">Jaras not connected · enter Night Audit figures</div>') + '</div>';
    h += '<div class="k" id="kOcc" onclick="go(\'revenue\')">' + badge(cur ? 'man' : '', cur ? srcLbl : 'NOT CONNECTED') + '<div class="l">Occupancy</div>'
      + (cur && cur.occupancy != null ? '<div class="v">' + cur.occupancy + '<small>%</small></div><div class="d">ADR ' + sarW(cur.adrText) + ' · RevPAR ' + sarW(cur.revparText) + ' SAR</div>'
        : '<div class="v">—</div><div class="d">ADR · RevPAR after Night Audit</div>') + '</div>';
  }
  // Payments
  if(p) h += '<div class="k" id="kPay" onclick="go(\'payments\')">' + badge(p.connected ? 'live' : '', p.connected ? 'LITE' : 'NOT CONNECTED') + '<div class="l">Online payments</div><div class="v">' + sarW(p.totalText) + ' <small>SAR</small></div><div class="d">' + (p.connected ? '' : 'Lite not connected · ') + p.count + ' paid' + (p.prevTotal ? ' · ' + cmp(p.total, p.prevTotal, w) : '') + '</div></div>';
  // Competitor rate
  h += '<div class="k" id="kRates" onclick="go(\'rates\')">' + badge(c.rows.length ? 'man' : '', c.rows.length ? 'MANUAL' : 'NOT CONNECTED') + '<div class="l">Competitor rates</div>'
    + (c.avgText ? '<div class="v">' + sarW(c.avgText) + ' <small>SAR avg</small></div><div class="d">NAS ' + (c.own ? sarW(c.own.priceText) + ' SAR' + (c.diffPct != null ? ' · <span class="' + (c.diffPct <= 0 ? 'up' : 'dn') + '">' + (c.diffPct > 0 ? '+' : '') + c.diffPct + '%</span>' : '') : 'rate not entered') + ' · ' + esc(dayLbl(c.stayDate)) + '</div>'
      : '<div class="v">—</div><div class="d">No rates entered yet</div>') + '</div>';
  // Tasks
  h += '<div class="k" id="kTasks" onclick="go(\'tasks\')"><div class="l">Open tasks</div><div class="v">' + t.open + '</div><div class="d"><span class="' + (t.overdue ? 'dn' : '') + '">' + t.overdue + ' overdue</span> · ' + t.completed + ' done</div></div>';
  h += '</div><div class="grid"><div>';
  if(p) h += '<div class="cd" id="cPayChart"><div class="ch">Online payments<span class="r">Lite · SAR per ' + (p.bars.length && p.bars[0].label.length === 7 ? 'month' : 'day') + '</span></div>' + bars(p.bars, 'total', 'label') + '</div>';
  h += ratesCard(c, true);
  h += '</div><div>';
  h += '<div class="cd" id="cDepts"><div class="ch">Open tasks by department<span class="r">OPS · live</span></div>'
    + (t.byDept.length ? t.byDept.map(d => '<div class="row"><span class="dot" style="background:' + deptColor(d.dept) + '"></span>' + esc(d.dept) + '<span class="r">' + d.open + '</span></div>').join('') : '<div class="empty">No open tasks.</div>') + '</div>';
  h += intsCard(o.integrations);
  return h + '</div></div>';
}
function deptColor(d){ return { Housekeeping: '#002E6D', Maintenance: '#EA580C', 'Coffee Shop': '#B45309', Reception: '#0F4C9B', Laundry: '#0F766E', Accounts: '#7C3AED' }[d] || '#94A3B8'; }
function ratesCard(c, short){
  let h = '<div class="cd" id="cRates"><div class="ch">Competitor rates · ' + esc(dayLbl(c.stayDate)) + '<span class="r">' + (c.lastUpdated ? 'Entered by hand · ' + esc(when(c.lastUpdated)) : 'Not connected') + '</span></div>';
  if(!c.rows.length) return h + '<div class="empty">No rates entered for this date yet.' + (short ? ' <a href="#" onclick="go(\'rates\');return false">Add rates</a>' : '') + '</div></div>';
  h += c.rows.map(x => '<div class="row' + (x.own ? ' own' : '') + '">' + (x.own ? '<b>NAS Hotel</b>' : esc(x.hotel)) + '<span style="color:var(--dim);font-size:11.5px">' + esc(x.source) + (x.mealPlan ? ' · ' + esc(x.mealPlan) : '') + '</span><span class="r">' + sar2(x.priceText) + ' SAR</span></div>').join('');
  if(c.avgText) h += '<div class="row"><span style="color:var(--dim)">Market: low ' + sarW(c.minText) + ' · average ' + sarW(c.avgText) + ' · high ' + sarW(c.maxText) + ' SAR</span></div>';
  return h + '</div>';
}
function intsCard(list){
  return '<div class="cd" id="cInts"><div class="ch">Integrations</div>' + list.map(i => '<div class="row" data-int="' + i.key + '">' + esc(i.name) + '<span class="r"><span class="pill ' + (i.status === 'connected' ? 'ok' : 'no') + '">' + (i.status === 'connected' ? 'Connected' : 'Not connected') + '</span></span></div>').join('') + '</div>';
}

function vRevenue(){
  if(!S.ov.can.revenue) return '<div class="empty">Your account cannot see revenue.</div>';
  const R = S.rev, cur = R.summary.current;
  let h = '<h1>Revenue</h1><div class="sub">Jaras PMS is not connected yet (Phase 2). Until then, enter the Night Audit figures each day.</div>';
  h += '<div class="kp">'
    + '<div class="k"><div class="l">Total revenue</div><div class="v">' + (cur ? sarW(cur.totalRevenueText) + ' <small>SAR</small>' : '—') + '</div><div class="d">' + (cur ? cur.days + ' day' + (cur.days > 1 ? 's' : '') + ' entered' : 'No days entered') + '</div></div>'
    + '<div class="k"><div class="l">Occupancy</div><div class="v">' + (cur && cur.occupancy != null ? cur.occupancy + '<small>%</small>' : '—') + '</div><div class="d">' + (cur ? cur.occupied + ' room-nights of ' + cur.available : '') + '</div></div>'
    + '<div class="k"><div class="l">ADR</div><div class="v">' + (cur && cur.adrText ? sarW(cur.adrText) + ' <small>SAR</small>' : '—') + '</div><div class="d">room revenue ÷ occupied rooms</div></div>'
    + '<div class="k"><div class="l">RevPAR</div><div class="v">' + (cur && cur.revparText ? sarW(cur.revparText) + ' <small>SAR</small>' : '—') + '</div><div class="d">room revenue ÷ available rooms</div></div></div>';
  const yday = new Date(Date.now() + 3 * 3600000 - 86400000).toISOString().slice(0, 10);
  h += '<div class="cd" id="upCard"><div class="ch">Upload the Night Audit report<span class="r"><a href="#" onclick="downloadTemplate();return false">CSV template</a></span></div><div class="form">'
    + '<label class="full">Night Audit file from Jaras (.csv or .xlsx)<input type="file" id="fFile" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label>'
    + '<label>Business date (if the file has none)<input type="date" id="fFileDate" value="' + yday + '" max="' + todayYmd() + '"></label>'
    + '<div style="display:flex;align-items:flex-end"><button class="btn" id="fRead" onclick="readNightAudit()">Read file</button></div></div>'
    + '<div id="upPreview"></div><div class="note">Nothing is saved until you check the figures and press Save. A day that is already entered is replaced.</div></div>';
  h += '<div class="cd" id="revForm"><div class="ch">Enter Night Audit figures<span class="r">Saving the same date again replaces it</span></div><div class="form">'
    + '<label>Business date<input type="date" id="fDate" value="' + todayYmd() + '" max="' + todayYmd() + '"></label>'
    + '<label>Total rooms<input type="number" id="fRt" min="1" inputmode="numeric"></label>'
    + '<label>Occupied rooms<input type="number" id="fRo" min="0" inputmode="numeric"></label>'
    + '<label>Out of order<input type="number" id="fOoo" min="0" value="0" inputmode="numeric"></label>'
    + '<label>Room revenue (SAR)<input type="number" id="fRr" min="0" step="0.01" inputmode="decimal"></label>'
    + '<label>Total revenue (SAR)<input type="number" id="fTr" min="0" step="0.01" inputmode="decimal"></label>'
    + '<label>Arrivals<input type="number" id="fArr" min="0" value="0" inputmode="numeric"></label>'
    + '<label>Departures<input type="number" id="fDep" min="0" value="0" inputmode="numeric"></label>'
    + '<div class="full"><button class="btn" id="fSave" onclick="saveRevenue()">Save figures</button></div></div></div>';
  h += '<div class="cd"><div class="ch">Days entered</div>' + (R.days.length ? '<div class="tblwrap"><table class="tbl"><tr><th>Date</th><th>Occupancy</th><th>Rooms</th><th>ADR</th><th>Room revenue</th><th>Total revenue</th><th>Arr / Dep</th></tr>'
    + R.days.map(d => '<tr><td>' + esc(d.date) + '</td><td>' + (d.occupancy != null ? d.occupancy + '%' : '—') + '</td><td>' + d.roomsOccupied + ' / ' + d.roomsTotal + (d.roomsOoo ? ' (' + d.roomsOoo + ' OOO)' : '') + '</td><td>' + sar2(d.adrText) + '</td><td>' + sar2(d.roomRevenueText) + '</td><td>' + sar2(d.totalRevenueText) + '</td><td>' + d.arrivals + ' / ' + d.departures + '</td></tr>').join('')
    + '</table></div>' : '<div class="empty">No days entered for this period.</div>') + '</div>';
  return h;
}
S.up = null;
const fileB64 = f => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = () => no(new Error('Could not read the file.')); r.readAsDataURL(f); });
window.readNightAudit = async () => {
  const f = $('fFile').files[0]; if(!f) return toast('Choose the Night Audit file first.');
  if(f.size > 5 * 1024 * 1024) return toast('The file is larger than 5 MB.');
  try{
    S.up = { filename: f.name, data: await fileB64(f), date: $('fFileDate').value };
    const r = await api('POST', '/api/mgmt/revenue/import', S.up);
    const good = r.rows.filter(x => x.ok).length;
    $('upPreview').innerHTML = '<div class="tblwrap"><table class="tbl" id="upTable"><tr><th>Date</th><th>Rooms</th><th>Occupied</th><th>OOO</th><th>Room revenue</th><th>Total revenue</th><th>Arr / Dep</th><th>Check</th></tr>'
      + r.rows.map(x => '<tr><td>' + esc(x.date || '—') + '</td><td>' + (x.roomsTotal ?? '—') + '</td><td>' + (x.roomsOccupied ?? '—') + '</td><td>' + x.roomsOoo + '</td><td>' + sar2(x.roomRevenue) + '</td><td>' + sar2(x.totalRevenue) + (x.totalFromFile ? '' : ' <small style="color:var(--dim)">(= room)</small>') + '</td><td>' + x.arrivals + ' / ' + x.departures + '</td><td>'
        + (x.ok ? '<span class="pill ok">' + (x.exists ? 'OK · replaces' : 'OK') + '</span>' : '<span class="pill warn">' + esc(x.errors.join(' ')) + '</span>') + '</td></tr>').join('')
      + '</table></div><div class="form"><div class="full"><button class="btn" id="fCommit" ' + (good ? '' : 'disabled') + ' onclick="saveNightAudit()">Save ' + good + ' day' + (good === 1 ? '' : 's') + '</button></div></div>';
  }catch(e){ $('upPreview').innerHTML = '<div class="empty" id="upError">' + esc(e.message) + '</div>'; }
};
window.saveNightAudit = async () => {
  if(!S.up || S.busy) return; S.busy = true;
  try{ const r = await api('POST', '/api/mgmt/revenue/import', Object.assign({ commit: true }, S.up)); toast(r.saved + ' day' + (r.saved === 1 ? '' : 's') + ' saved from the Night Audit file'); S.up = null; S.ov = null; await load(); }
  catch(e){ toast(e.message); }
  S.busy = false;
};
window.downloadTemplate = () => {
  const csv = '\ufeffBusiness Date,Total Rooms,Occupied Rooms,Out of Order,Room Revenue,Total Revenue,Arrivals,Departures\r\n' + new Date(Date.now() + 3 * 3600000 - 86400000).toISOString().slice(0, 10) + ',60,45,0,13500.00,15000.00,12,9\r\n';
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'night-audit-template.csv'; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
};
window.saveRevenue = async () => {
  if(S.busy) return; S.busy = true;
  const v = id => $(id).value;
  try{
    await api('POST', '/api/mgmt/revenue', { date: v('fDate'), roomsTotal: Number(v('fRt')), roomsOccupied: Number(v('fRo')), roomsOoo: Number(v('fOoo') || 0), roomRevenue: v('fRr'), totalRevenue: v('fTr'), arrivals: Number(v('fArr') || 0), departures: Number(v('fDep') || 0) });
    toast('Night Audit figures saved'); S.ov = null; await load();
  }catch(e){ toast(e.message); }
  S.busy = false;
};

function vRates(){
  const C = S.comp, s = C.summary;
  let h = '<h1>Competitor rates</h1><div class="sub">No rate-shopping service is connected yet (Phase 4). Enter the prices you see on Booking.com, Agoda and other sites; they are compared like for like where possible.</div>';
  h += '<div class="cd"><div class="ch">Stay date<span class="r"><input type="date" id="cDate" value="' + esc(s.stayDate) + '" onchange="S.compDate=this.value;load()" style="border:1px solid var(--line);border-radius:8px;padding:5px 8px"></span></div></div>';
  h += ratesCard(s, false);
  if(C.canEdit){
    h += '<div class="cd" id="rateForm"><div class="ch">Add a rate</div><div class="form">'
      + '<label>Hotel<select id="rHotel"><option value="own">NAS Hotel (our rate)</option>' + C.hotels.map(x => '<option value="' + x.id + '">' + esc(x.name) + '</option>').join('') + '</select></label>'
      + '<label>Stay date<input type="date" id="rDate" value="' + esc(s.stayDate) + '"></label>'
      + '<label>Seen on<select id="rSource">' + C.sources.map(x => '<option>' + esc(x) + '</option>').join('') + '</select></label>'
      + '<label>Price per night (SAR)<input type="number" id="rPrice" min="1" step="0.01" inputmode="decimal"></label>'
      + '<label>Room type<input id="rRoom" maxlength="60" placeholder="e.g. Standard double"></label>'
      + '<label>Meal plan<select id="rMeal"><option value="">—</option>' + C.meals.map(x => '<option>' + esc(x) + '</option>').join('') + '</select></label>'
      + '<label>Cancellation<select id="rRef"><option value="">—</option><option value="1">Free cancellation</option><option value="0">Non-refundable</option></select></label>'
      + '<div style="display:flex;align-items:flex-end"><button class="btn" id="rSave" onclick="saveRate()">Save rate</button></div></div></div>';
    h += '<div class="cd" id="hotelList"><div class="ch">Competitor hotels<span class="r">' + C.hotels.length + '</span></div>'
      + C.hotels.map(x => '<div class="row">' + esc(x.name) + '<span class="r"><button class="btn sec sm" onclick="removeHotel(' + x.id + ')">Remove</button></span></div>').join('')
      + '<div class="form"><label class="full">Add a hotel<input id="hName" maxlength="80" placeholder="Hotel name"></label><div><button class="btn" id="hAdd" onclick="addHotel()">Add hotel</button></div></div></div>';
  }
  h += '<div class="cd"><div class="ch">Price history<span class="r">latest 60</span></div>' + (C.history.length ? '<div class="tblwrap"><table class="tbl"><tr><th>Entered</th><th>Hotel</th><th>Stay date</th><th>Source</th><th>Room / meal</th><th>Price</th></tr>'
    + C.history.map(x => '<tr><td>' + esc(when(x.enteredAt)) + '</td><td>' + esc(x.hotel) + '</td><td>' + esc(x.stayDate) + '</td><td>' + esc(x.source) + '</td><td>' + esc([x.roomType, x.mealPlan, x.refundable == null ? '' : (x.refundable ? 'Free cancellation' : 'Non-refundable')].filter(Boolean).join(' · ') || '—') + '</td><td>' + sar2(x.priceText) + '</td></tr>').join('')
    + '</table></div>' : '<div class="empty">No rates yet.</div>') + '</div>';
  return h;
}
window.addHotel = async () => { try{ await api('POST', '/api/mgmt/competitors/hotels', { name: $('hName').value }); toast('Hotel added'); load(); }catch(e){ toast(e.message); } };
window.removeHotel = async id => { if(!confirm('Remove this hotel from the list? Its price history is kept.')) return; try{ await api('POST', '/api/mgmt/competitors/hotels/' + id + '/remove'); toast('Hotel removed'); load(); }catch(e){ toast(e.message); } };
window.saveRate = async () => {
  if(S.busy) return; S.busy = true;
  const hv = $('rHotel').value, ref = $('rRef').value;
  try{
    await api('POST', '/api/mgmt/competitors/rates', { own: hv === 'own', hotelId: hv === 'own' ? null : Number(hv), stayDate: $('rDate').value, source: $('rSource').value, price: $('rPrice').value, roomType: $('rRoom').value, mealPlan: $('rMeal').value, refundable: ref === '' ? null : ref === '1' });
    toast('Rate saved'); S.compDate = $('rDate').value; S.ov = null; await load();
  }catch(e){ toast(e.message); }
  S.busy = false;
};

function vPayments(){
  if(!S.ov.can.payments) return '<div class="empty">Your account cannot see payment reports.</div>';
  const P = S.pay, s = P.summary, w = PREV[P.period];
  let h = '<h1>Payments</h1><div class="sub">Online payments through Lite. Card details are never stored in OPS.</div>';
  h += '<div class="kp"><div class="k"><div class="l">Collected</div><div class="v">' + sarW(s.totalText) + ' <small>SAR</small></div><div class="d">' + (s.prevTotal ? cmp(s.total, s.prevTotal, w) : 'after refunds') + '</div></div>'
    + '<div class="k"><div class="l">Paid links</div><div class="v">' + s.count + '</div><div class="d">in this period</div></div>'
    + '<div class="k"><div class="l">Waiting</div><div class="v">' + s.waiting + '</div><div class="d">links not paid yet</div></div>'
    + '<div class="k"><div class="l">Lite</div><div class="v" style="font-size:16px;margin-top:10px"><span class="pill ' + (s.connected ? 'ok' : 'no') + '">' + (s.connected ? 'Connected' : 'Not connected') + '</span></div></div></div>';
  h += '<div class="cd"><div class="ch">Collections<span class="r">SAR</span></div>' + bars(s.bars, 'total', 'label') + '</div>';
  h += '<div class="cd"><div class="ch">Transactions<span class="r"><button class="btn sec sm" id="csvBtn" onclick="downloadCsv()">Download CSV</button></span></div>' + (P.rows.length ? '<div class="tblwrap"><table class="tbl"><tr><th>Reference</th><th>Guest</th><th>Room</th><th>Amount</th><th>Status</th><th>Paid</th></tr>'
    + P.rows.map(x => '<tr><td>' + esc(x.ref) + '</td><td>' + esc(x.guest) + '</td><td>' + esc(x.room || '—') + '</td><td>' + sar2(x.amountText) + (Number(x.refundedText) ? '<br><small class="dn">−' + sar2(x.refundedText) + ' refunded</small>' : '') + '</td><td><span class="pill ' + (x.status === 'PAID' ? 'ok' : x.status === 'ACTIVE' ? 'warn' : 'no') + '">' + esc(x.status === 'ACTIVE' ? 'WAITING' : x.status) + '</span></td><td>' + esc(when(x.paidAt)) + '</td></tr>').join('')
    + '</table></div>' : '<div class="empty">No payments in this period.</div>') + '</div>';
  return h;
}
window.downloadCsv = async () => {
  try{
    const r = await fetch('/api/mgmt/payments?format=csv&period=' + S.period, { headers: { Authorization: 'Bearer ' + TOKEN } });
    if(!r.ok) throw new Error('Download failed (' + r.status + ')');
    const blob = await r.blob(), name = ((r.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/) || [])[1] || 'nas-payments.csv';
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }catch(e){ toast(e.message); }
};

function vTasks(){
  const t = S.ov.tasks, w = PREV[S.ov.period];
  let h = '<h1>Tasks</h1><div class="sub">Live from OPS.</div><div class="kp">'
    + '<div class="k"><div class="l">Open now</div><div class="v">' + t.open + '</div><div class="d">' + t.unassigned + ' unassigned</div></div>'
    + '<div class="k"><div class="l">Overdue now</div><div class="v ' + (t.overdue ? 'dn' : '') + '">' + t.overdue + '</div><div class="d">past their time limit</div></div>'
    + '<div class="k"><div class="l">Completed</div><div class="v">' + t.completed + '</div><div class="d">' + (t.prevCompleted ? cmp(t.completed, t.prevCompleted, w) : 'in this period') + '</div></div>'
    + '<div class="k"><div class="l">Average time</div><div class="v">' + (t.avgMinutes != null ? t.avgMinutes + ' <small>min</small>' : '—') + '</div><div class="d">created → completed</div></div></div>';
  h += '<div class="cd"><div class="ch">Open tasks by department</div>' + (t.byDept.length ? t.byDept.map(d => '<div class="row"><span class="dot" style="background:' + deptColor(d.dept) + '"></span>' + esc(d.dept) + '<span class="r">' + d.open + '</span></div>').join('') : '<div class="empty">No open tasks.</div>') + '</div>';
  return h + '<div class="note">To act on a task, open the OPS app.</div>';
}
function vIntegrations(){
  const L = S.ints.integrations;
  return '<h1>Integrations</h1><div class="sub">Connection status for each outside service. Secret keys are kept on the server (Railway) and are never shown here.</div>'
    + '<div class="cd">' + L.map(i => '<div class="row" data-int="' + i.key + '"><div><b>' + esc(i.name) + '</b><div style="font-size:11.5px;color:var(--dim);margin-top:2px">' + esc(i.note) + '</div></div><span class="r"><span class="pill ' + (i.status === 'connected' ? 'ok' : 'no') + '">' + (i.status === 'connected' ? 'Connected' : 'Not connected') + '</span></span></div>').join('') + '</div>';
}
function vMore(){
  return '<h1>More</h1><div class="cd more"><a onclick="go(\'tasks\')">Tasks</a><a onclick="go(\'integrations\')">Integrations</a><a href="/">Back to OPS app</a></div>';
}

if(!TOKEN) lock('Please sign in to the OPS app first, then open the dashboard again.');
else load();
setInterval(() => { if(document.visibilityState === 'visible' && S.view === 'overview' && !S.busy) load(); }, 120000);
