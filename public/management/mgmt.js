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
  reviews: '<path d="M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
  social: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/>',
  more: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
};
const VIEWS = [['overview', 'Overview'], ['revenue', 'Revenue'], ['rates', 'Competitor rates'], ['reviews', 'Guest reviews'], ['social', 'Social media'], ['payments', 'Payments'], ['tasks', 'Tasks'], ['integrations', 'Integrations']];
const NAV_PHONE = [['overview', 'Overview'], ['revenue', 'Revenue'], ['rates', 'Rates'], ['reviews', 'Reviews'], ['more', 'More']];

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
  const isMore = ['social', 'payments', 'tasks', 'integrations', 'more'].includes(S.view);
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
    if(S.view === 'reviews') S.rev2 = await api('GET', '/api/mgmt/reviews' + (S.rvq || ''));
    if(S.view === 'social') S.soc = await api('GET', '/api/mgmt/social');
  }catch(e){
    if(e.status === 401) return lock('Please sign in to the OPS app first, then open the dashboard again.');
    if(e.status === 403 && !S.ov) return lock('Your account does not have access to the Management Dashboard.');
    if(e.status === 404 && !S.ov) return lock(e.message);
    main.innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; return;
  }
  renderShell();
  main.innerHTML = ({ overview: vOverview, revenue: vRevenue, rates: vRates, reviews: vReviews, social: vSocial, payments: vPayments, tasks: vTasks, integrations: vIntegrations, more: vMore }[S.view] || vOverview)();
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
  if(o.reviews) h += reviewsCard(o.reviews);
  if(o.social) h += socialCard(o.social);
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
const pillOf = st => '<span class="pill ' + (st === 'connected' ? 'ok' : st === 'error' ? 'warn' : 'no') + '">' + (st === 'connected' ? 'Connected' : st === 'error' ? 'Sync error' : 'Not connected') + '</span>';
function intsCard(list){
  return '<div class="cd" id="cInts"><div class="ch">Integrations</div>' + list.map(i => '<div class="row" data-int="' + i.key + '">' + esc(i.name) + '<span class="r">' + pillOf(i.status) + '</span></div>').join('') + '</div>';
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
    + '<div class="cd">' + L.map(i => '<div class="row" data-int="' + i.key + '"><div><b>' + esc(i.name) + '</b><div style="font-size:11.5px;color:var(--dim);margin-top:2px">' + esc(i.note) + '</div></div><span class="r">' + pillOf(i.status) + '</span></div>').join('') + '</div>';
}
function vMore(){
  return '<h1>More</h1><div class="cd more"><a onclick="go(\'social\')">Social media</a><a onclick="go(\'payments\')">Payments</a><a onclick="go(\'tasks\')">Tasks</a><a onclick="go(\'integrations\')">Integrations</a><a href="/">Back to OPS app</a></div>';
}


/* ---------- guest reviews (Google + OTAs) ---------- */
const stars = v => v == null ? '—' : '★'.repeat(Math.round(v)) + '<span style="color:#CBD5E1">' + '★'.repeat(5 - Math.round(v)) + '</span>';
function reviewsCard(R){
  let h = '<div class="cd" id="cReviews"><div class="ch">Guest reviews<span class="r">' + (R.google.connected ? 'Google connected' : 'Google not connected') + '</span></div>';
  if(!R.total) return h + '<div class="empty">No reviews yet. <a href="#" onclick="go(\'reviews\');return false">Add or upload reviews</a></div></div>';
  h += '<div class="row"><b style="font-size:20px">' + R.average + '</b><span style="color:#F59E0B">' + stars(R.average) + '</span><span class="r" style="font-weight:600;color:var(--dim)">' + R.total + ' reviews · ' + R.unanswered + ' unanswered</span></div>';
  h += R.latest.map(x => '<div class="row" style="align-items:flex-start"><span class="pill ' + (x.sentiment === 'negative' ? 'warn' : x.sentiment === 'positive' ? 'ok' : 'no') + '">' + esc(x.sourceLabel) + '</span><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc((x.title ? x.title + ' — ' : '') + x.body) + '</span><span class="r">' + (x.stars5 ?? '—') + '★</span></div>').join('');
  return h + '</div>';
}
function vReviews(){
  const D = S.rev2, R = D.summary, filt = (new URLSearchParams(S.rvq || '')).get('filter') || '', src = (new URLSearchParams(S.rvq || '')).get('source') || '';
  let h = '<h1>Guest reviews</h1><div class="sub">Google reviews come in automatically once the Google Business Profile API is connected. OTA reviews (Booking.com, Agoda, Expedia, Trip.com) are uploaded from each extranet export.</div>';
  h += '<div class="kp five">'
    + '<div class="k"><div class="l">Average rating</div><div class="v">' + (R.average ?? '—') + ' <small>/ 5</small></div><div class="d" style="color:#F59E0B">' + stars(R.average) + '</div></div>'
    + '<div class="k"><div class="l">Google rating</div><div class="v">' + (R.googleAverage ?? '—') + ' <small>/ 5</small></div><div class="d">' + (R.google.connected ? (R.google.lastError ? '<span class="dn">Sync error</span>' : 'synced ' + esc(when(R.google.lastSync))) : 'Google not connected') + '</div></div>'
    + '<div class="k"><div class="l">New (30 days)</div><div class="v">' + R.newCount + '</div><div class="d"><span class="up">' + R.positive + ' positive</span> · <span class="dn">' + R.negative + ' negative</span></div></div>'
    + '<div class="k"><div class="l">Unanswered</div><div class="v ' + (R.unanswered ? 'dn' : '') + '">' + R.unanswered + '</div><div class="d">of ' + R.total + ' reviews</div></div>'
    + '<div class="k"><div class="l">By source</div><div class="d" style="margin-top:8px">' + (R.bySource.map(x => esc(x.label) + ' ' + (x.average ?? '—') + '★ (' + x.count + ')').join('<br>') || '—') + '</div></div></div>';
  h += '<div class="grid"><div>';
  // list
  h += '<div class="cd"><div class="ch">Reviews<span class="r">'
    + [['', 'All'], ['unanswered', 'Unanswered'], ['negative', 'Negative']].map(([k, l]) => '<button class="chip' + (filt === k ? ' on' : '') + '" data-rf="' + k + '" onclick="rvFilter(\'' + k + '\')">' + l + '</button>').join(' ')
    + ' <select id="rvSrc" onchange="rvFilter(null,this.value)" style="border:1px solid var(--line);border-radius:8px;padding:5px"><option value="">All sources</option>' + Object.entries(D.sources).map(([k, l]) => '<option value="' + k + '"' + (src === k ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select></span></div>';
  if(!D.reviews.length) h += '<div class="empty">No reviews here yet.</div>';
  h += D.reviews.map(x => '<div class="row rv" id="rv-' + x.id + '" style="display:block">'
    + '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="pill ' + (x.sentiment === 'negative' ? 'warn' : x.sentiment === 'positive' ? 'ok' : 'no') + '">' + esc(x.sourceLabel) + '</span><b>' + esc(x.author) + '</b><span style="color:#F59E0B">' + stars(x.stars5) + '</span>'
    + (x.scale === 10 && x.rating != null ? '<small style="color:var(--dim)">' + x.rating + '/10</small>' : '') + '<span class="r" style="font-weight:500;color:var(--dim)">' + esc(x.date) + '</span></div>'
    + (x.title ? '<div style="font-weight:700;margin-top:6px">' + esc(x.title) + '</div>' : '') + '<div style="margin-top:4px;white-space:pre-wrap">' + esc(x.body) + '</div>'
    + '<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">' + x.categories.map(c => '<span class="pill no">' + esc(c.label) + '</span>').join('') + (D.canEdit ? '<a href="#" onclick="rvEditCats(' + x.id + ');return false" style="font-size:11.5px">edit categories</a>' : '') + '</div>'
    + (x.reply ? '<div style="margin-top:8px;padding:8px 10px;background:#F3F7FF;border-radius:8px;font-size:12.5px"><b>Our reply</b> · ' + (x.replyStatus === 'posted' ? 'posted' : 'saved — post it on the ' + esc(x.sourceLabel) + ' extranet') + '<div style="white-space:pre-wrap;margin-top:3px">' + esc(x.reply) + '</div></div>' : '')
    + (D.canEdit ? '<div id="rvAct-' + x.id + '" style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap">'
      + (!x.reply ? '<button class="btn sec sm" onclick="rvReplyOpen(' + x.id + ')">Reply</button>' : '')
      + (x.taskId ? '<span class="pill ok">Task #' + x.taskId + '</span>' : '<button class="btn sec sm" onclick="rvTaskOpen(' + x.id + ')">Create task</button>') + '</div>' : '')
    + '</div>').join('');
  h += '</div></div><div>';
  // distribution, complaints, trend
  const mx = Math.max(1, ...R.distribution.map(d => d.count));
  h += '<div class="cd" id="rvDist"><div class="ch">Star distribution</div>' + R.distribution.map(d => '<div class="row"><span style="width:28px">' + d.stars + '★</span><span style="flex:1;background:#EEF1F6;border-radius:5px;height:10px"><span style="display:block;height:10px;border-radius:5px;background:' + (d.stars >= 4 ? '#15803D' : d.stars === 3 ? '#F59E0B' : '#B91C1C') + ';width:' + Math.round(d.count / mx * 100) + '%"></span></span><span class="r" style="width:30px">' + d.count + '</span></div>').join('') + '</div>';
  h += '<div class="cd" id="rvCats"><div class="ch">Complaint topics (30 days)<span class="r">neutral + negative reviews</span></div>' + (R.complaints.length ? R.complaints.map(c => '<div class="row">' + esc(c.label) + '<span class="r">' + c.count + '</span></div>').join('') : '<div class="empty">No complaints in the last 30 days.</div>') + '</div>';
  h += '<div class="cd"><div class="ch">Average rating by month</div>' + bars(R.months.map(m => ({ label: m.month, total: m.avg || 0 })), 'total', 'label') + '</div>';
  if(D.canEdit){
    h += '<div class="cd" id="rvImport"><div class="ch">Upload OTA reviews</div><div class="form">'
      + '<label>Source<select id="riSrc">' + Object.entries(D.sources).filter(([k]) => k !== 'google').map(([k, l]) => '<option value="' + k + '">' + esc(l) + '</option>').join('') + '</select></label>'
      + '<label>Export file (.csv / .xlsx)<input type="file" id="riFile" accept=".csv,.xlsx"></label>'
      + '<div class="full"><button class="btn" id="riRead" onclick="rvImport(false)">Read file</button></div></div><div id="riOut"></div></div>';
    h += '<div class="cd" id="rvAdd"><div class="ch">Type in a review</div><div class="form">'
      + '<label>Source<select id="raSrc">' + Object.entries(D.sources).filter(([k]) => k !== 'google').map(([k, l]) => '<option value="' + k + '">' + esc(l) + '</option>').join('') + '</select></label>'
      + '<label>Rating<input type="number" id="raRating" min="1" max="10" step="0.1"></label>'
      + '<label>Out of<select id="raScale"><option value="5">5</option><option value="10">10</option></select></label>'
      + '<label>Date<input type="date" id="raDate" value="' + todayYmd() + '"></label>'
      + '<label>Guest name<input id="raAuthor" maxlength="80"></label>'
      + '<label class="full">Review<input id="raBody" maxlength="4000"></label>'
      + '<div class="full"><button class="btn" id="raSave" onclick="rvAdd()">Add review</button></div></div></div>';
    if(R.google.connected) h += '<div class="cd"><div class="row">Google<span class="r"><button class="btn sec sm" onclick="rvSync()">Check Google now</button></span></div></div>';
  }
  return h + '</div></div>';
}
window.rvFilter = (f, src) => { const q = new URLSearchParams(S.rvq || ''); if(f !== null) (f ? q.set('filter', f) : q.delete('filter')); if(src !== undefined) (src ? q.set('source', src) : q.delete('source')); S.rvq = q.toString() ? '?' + q.toString() : ''; load(); };
window.rvReplyOpen = id => { const x = S.rev2.reviews.find(r => r.id === id); $('rvAct-' + id).innerHTML = '<textarea id="rvTxt-' + id + '" rows="3" style="width:100%;border:1px solid var(--line);border-radius:8px;padding:8px;font:inherit" placeholder="Write the reply"></textarea><button class="btn sm" id="rvSend-' + id + '" onclick="rvReply(' + id + ')">' + (x.source === 'google' ? 'Post reply to Google' : 'Save reply') + '</button>'; };
window.rvReply = async id => { try{ const r = await api('POST', '/api/mgmt/reviews/' + id + '/reply', { text: $('rvTxt-' + id).value }); toast(r.status === 'posted' ? 'Reply posted' : 'Reply saved — post it on the OTA extranet'); load(); }catch(e){ toast(e.message); } };
window.rvTaskOpen = id => {
  const x = S.rev2.reviews.find(r => r.id === id), cat = S.rev2.categories.find(c => x.categories.some(k => k.key === c.key));
  $('rvAct-' + id).innerHTML = '<input id="rtRoom-' + id + '" placeholder="Room no." inputmode="numeric" style="width:90px;border:1px solid var(--line);border-radius:8px;padding:6px">'
    + '<select id="rtDept-' + id + '" style="border:1px solid var(--line);border-radius:8px;padding:6px">' + S.rev2.departments.map(d => '<option' + (cat && cat.dept === d ? ' selected' : '') + '>' + d + '</option>').join('') + '</select>'
    + '<button class="btn sm" id="rtSave-' + id + '" onclick="rvTask(' + id + ')">Create task</button>';
};
window.rvTask = async id => { try{ const r = await api('POST', '/api/mgmt/reviews/' + id + '/task', { room: $('rtRoom-' + id).value, dept: $('rtDept-' + id).value }); toast('Task #' + r.taskId + ' created in OPS'); load(); }catch(e){ toast(e.message); } };
window.rvEditCats = id => {
  const x = S.rev2.reviews.find(r => r.id === id), on = new Set(x.categories.map(c => c.key));
  $('rvAct-' + id).innerHTML = S.rev2.categories.map(c => '<label style="font-size:12px;display:inline-flex;gap:4px;align-items:center;margin-right:8px"><input type="checkbox" value="' + c.key + '"' + (on.has(c.key) ? ' checked' : '') + '>' + esc(c.label) + '</label>').join('') + '<button class="btn sm" onclick="rvSaveCats(' + id + ')">Save</button>';
};
window.rvSaveCats = async id => { const list = [...document.querySelectorAll('#rvAct-' + id + ' input:checked')].map(i => i.value); try{ await api('POST', '/api/mgmt/reviews/' + id + '/categories', { categories: list }); toast('Categories saved'); load(); }catch(e){ toast(e.message); } };
window.rvImport = async commit => {
  const f = $('riFile').files[0]; if(!f) return toast('Choose the export file first.');
  try{
    if(!commit) S.ri = { filename: f.name, data: await fileB64(f), source: $('riSrc').value };
    const r = await api('POST', '/api/mgmt/reviews/import', Object.assign({ commit }, S.ri));
    if(commit){ toast(r.added + ' new review' + (r.added === 1 ? '' : 's') + ' added'); S.ri = null; return load(); }
    $('riOut').innerHTML = '<div class="tblwrap"><table class="tbl" id="riTable"><tr><th>Source</th><th>Date</th><th>Guest</th><th>Rating</th><th>Review</th></tr>' + r.preview.map(x => '<tr><td>' + esc(x.source) + '</td><td>' + esc(x.date) + '</td><td>' + esc(x.author) + '</td><td>' + (x.rating ?? '—') + '/' + x.scale + '</td><td>' + esc(x.text) + '</td></tr>').join('') + '</table></div>'
      + '<div class="form"><div class="full"><button class="btn" id="riSave" onclick="rvImport(true)">Save ' + r.count + ' review' + (r.count === 1 ? '' : 's') + '</button></div></div>';
  }catch(e){ $('riOut').innerHTML = '<div class="empty" id="riError">' + esc(e.message) + '</div>'; }
};
window.rvAdd = async () => { try{ await api('POST', '/api/mgmt/reviews', { source: $('raSrc').value, rating: $('raRating').value, scale: $('raScale').value, date: $('raDate').value, author: $('raAuthor').value, body: $('raBody').value }); toast('Review added'); load(); }catch(e){ toast(e.message); } };
window.rvSync = async () => { try{ const r = await api('POST', '/api/mgmt/reviews/sync'); toast((r.added || 0) + ' new Google review' + (r.added === 1 ? '' : 's')); load(); }catch(e){ toast(e.message); } };

/* ---------- social media ---------- */
const nf = n => n == null ? '—' : Number(n).toLocaleString('en-US');
const chg = n => n == null ? '' : '<span class="' + (n >= 0 ? 'up' : 'dn') + '">' + (n >= 0 ? '▲ ' : '▼ ') + nf(Math.abs(n)) + '</span> in 30 days';
function socialCard(Sx){
  let h = '<div class="cd" id="cSocial"><div class="ch">Social media<span class="r">' + (Sx.meta.connected ? 'Meta connected' : 'Meta not connected') + '</span></div>';
  if(!Sx.platforms.length) return h + '<div class="empty">No figures yet. <a href="#" onclick="go(\'social\');return false">Add social media figures</a></div></div>';
  h += '<div class="row"><b style="font-size:20px">' + nf(Sx.totalFollowers) + '</b> followers<span class="r" style="font-weight:600">' + chg(Sx.change30) + '</span></div>';
  return h + Sx.platforms.map(p => '<div class="row">' + esc(p.label) + (p.mode === 'manual' ? ' <span class="pill warn">typed in</span>' : '') + '<span class="r">' + nf(p.followers) + '</span></div>').join('') + '</div>';
}
function vSocial(){
  const D = S.soc, Sx = D.summary;
  let h = '<h1>Social media</h1><div class="sub">Instagram and Facebook come in daily once the Meta Graph API is connected. TikTok, Snapchat, X and YouTube figures are typed in from each app\'s insights. OPS never posts to any account.</div>';
  h += '<div class="kp">'
    + '<div class="k"><div class="l">Total followers</div><div class="v">' + nf(Sx.totalFollowers) + '</div><div class="d">' + (chg(Sx.change30) || 'all accounts') + '</div></div>'
    + Sx.platforms.slice(0, 3).map(p => '<div class="k"><div class="l">' + esc(p.label) + '</div>' + (p.mode === 'manual' ? badge('man', 'MANUAL') : badge('live', 'LIVE')) + '<div class="v">' + nf(p.followers) + '</div><div class="d">' + (chg(p.change30) || 'as of ' + esc(p.date)) + '</div></div>').join('')
    + '</div>';
  h += '<div class="grid"><div>';
  h += '<div class="cd" id="socTable"><div class="ch">Accounts<span class="r">' + (Sx.meta.connected ? (Sx.meta.lastError ? '<span class="dn">Meta sync error</span>' : 'Meta synced ' + esc(when(Sx.meta.lastSync))) : 'Meta not connected') + '</span></div>'
    + (Sx.platforms.length ? '<div class="tblwrap"><table class="tbl"><tr><th>Platform</th><th>Followers</th><th>30 days</th><th>Posts</th><th>Reach</th><th>Engagement</th><th>As of</th></tr>'
      + Sx.platforms.map(p => '<tr data-plat="' + p.platform + '"><td><b>' + esc(p.label) + '</b></td><td>' + nf(p.followers) + '</td><td>' + (p.change30 == null ? '—' : chg(p.change30).replace(' in 30 days', '')) + '</td><td>' + nf(p.posts) + '</td><td>' + nf(p.reach) + '</td><td>' + nf(p.engagement) + '</td><td>' + esc(p.date) + (p.mode === 'manual' ? ' · typed in' : ' · Meta') + '</td></tr>').join('') + '</table></div>'
      : '<div class="empty">No figures yet.</div>') + '</div>';
  for(const p of Sx.platforms.filter(p => p.history.length > 1)) h += '<div class="cd"><div class="ch">' + esc(p.label) + ' followers<span class="r">last 90 days</span></div>' + bars(p.history.slice(-14), 'followers', 'date') + '</div>';
  h += '</div><div>';
  if(D.canEdit){
    h += '<div class="cd" id="socAdd"><div class="ch">Type in figures</div><div class="form">'
      + '<label>Platform<select id="soPlat">' + Object.entries(D.platforms).map(([k, l]) => '<option value="' + k + '">' + esc(l) + '</option>').join('') + '</select></label>'
      + '<label>Date<input type="date" id="soDate" value="' + todayYmd() + '" max="' + todayYmd() + '"></label>'
      + '<label>Followers<input id="soFol" inputmode="numeric"></label>'
      + '<label>Posts<input id="soPosts" inputmode="numeric"></label>'
      + '<label>Reach<input id="soReach" inputmode="numeric"></label>'
      + '<label>Engagement<input id="soEng" inputmode="numeric"></label>'
      + '<div class="full"><button class="btn" id="soSave" onclick="socSave()">Save</button></div></div><div class="note">Saving the same platform and date again replaces that day\'s figures.</div></div>';
    if(Sx.meta.connected) h += '<div class="cd"><div class="row">Meta<span class="r"><button class="btn sec sm" id="soSync" onclick="socSync()">Check Meta now</button></span></div></div>';
  }
  h += '<div class="cd"><div class="ch">Recent entries</div>' + (D.recent.length ? D.recent.slice(0, 12).map(r => '<div class="row">' + esc(r.label) + ' · ' + esc(r.date) + '<span class="r">' + nf(r.followers) + '</span></div>').join('') : '<div class="empty">None yet.</div>') + '</div>';
  return h + '</div></div>';
}
window.socSave = async () => { try{ await api('POST', '/api/mgmt/social', { platform: $('soPlat').value, date: $('soDate').value, followers: $('soFol').value, posts: $('soPosts').value, reach: $('soReach').value, engagement: $('soEng').value }); toast('Figures saved'); load(); }catch(e){ toast(e.message); } };
window.socSync = async () => { try{ const r = await api('POST', '/api/mgmt/social/sync'); toast('Meta checked: ' + (r.saved || []).join(', ')); load(); }catch(e){ toast(e.message); } };

if(!TOKEN) lock('Please sign in to the OPS app first, then open the dashboard again.');
else load();
setInterval(() => { if(document.visibilityState === 'visible' && S.view === 'overview' && !S.busy) load(); }, 120000);
