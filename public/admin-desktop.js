/* =========================================================
   Owner / Admin desktop layout (2026-11)
   Only for the Owner / Admin account on a wide screen (≥ 1024 px):
   a left sidebar with every section, a wider work area, and a desktop
   Dashboard (key numbers, live tasks table, week chart, shifts).
   Phones and every other role keep the existing app exactly as it is —
   nothing here runs unless body.ad-desk is set. Display only: every
   button calls the same App.* actions as the phone screens.
========================================================= */
const AdDesk = { on: false, pay: null, orders: null, loadedAt: 0, tab: 'OPEN' };
const AD_WIDE = '(min-width: 1024px)';
function adIsDesk(){ return !!(State.me && State.me.role === 'Owner / Admin' && State.me.desktopLayout === true && window.matchMedia && window.matchMedia(AD_WIDE).matches); }
const adIco = (p) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + p + '</svg>';
const AD_I = {
  dash: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  tasks: '<path d="M9 11l3 3 8-8M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9"/>',
  rooms: '<path d="M3 18V8M3 13h18v5M7 11a2 2 0 1 0 0-.01"/>',
  shifts: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/>',
  leave: '<path d="M12 3v18M5 8c3-3 11-3 14 0M5 8c0 4 3 6 7 6s7-2 7-6"/>',
  pay: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3 10h18"/>',
  qr: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2z"/>',
  menu: '<path d="M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5zM16 10h1.5a2.5 2.5 0 0 1 0 5H16"/>',
  wa: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  star: '<path d="M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
  staff: '<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0M17 11a3 3 0 1 0 0-6M22 21a6 6 0 0 0-4-5.6"/>',
  reports: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  ops: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
  admin: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
};
// [group, key, label, icon, tab, opsAction]
const AD_NAV = [
  ['OPERATIONS', 'home', 'Dashboard', 'dash', 'home'],
  ['OPERATIONS', 'tasks', 'Tasks', 'tasks', 'tasks'],
  ['OPERATIONS', 'rooms', 'Room Status', 'rooms', 'ops', 'opsOpenRoomStatus'],
  ['OPERATIONS', 'shifts', 'Shifts', 'shifts', 'shifts'],
  ['OPERATIONS', 'leave', 'Leave', 'leave', 'leave'],
  ['OPERATIONS', 'payments', 'Payments', 'pay', 'payments'],
  ['GUESTS', 'gqr', 'Guest QR Codes', 'qr', 'ops', 'gqrOpen'],
  ['GUESTS', 'gm', 'Coffee Shop Menu', 'menu', 'ops', 'gmOpen'],
  ['GUESTS', 'wa', 'WhatsApp', 'wa', 'ops', 'waOpen'],
  ['GUESTS', 'gfb', 'Guest Feedback', 'star', 'ops', 'gfbOpen'],
  ['MANAGEMENT', 'staff', 'Staff', 'staff', 'staff'],
  ['MANAGEMENT', 'reports', 'Reports', 'reports', 'reports'],
  ['MANAGEMENT', 'ops', 'More tools', 'ops', 'ops'],
  ['MANAGEMENT', 'admin', 'Admin & Settings', 'admin', 'admin'],
];

(function adCss(){
  const css = `
#adSide,#adTop{display:none}
body.ad-desk #adSide{display:flex}
body.ad-desk #adTop{display:flex}
body.ad-desk .bottomnav,body.ad-desk #fabNewTask,body.ad-desk #homeHero{display:none!important}
body.ad-desk #app{max-width:none;margin:0 0 0 248px;background:#F5F6F8;min-height:100vh}
body.ad-desk #mainArea{max-width:1200px;width:100%;margin:0 auto;padding:22px 28px 40px;box-sizing:border-box}
body.ad-desk .modal-sheet{max-width:640px;border-radius:18px;margin-bottom:5vh}
#adSide{position:fixed;left:0;top:0;bottom:0;width:248px;background:#0B2A5B;color:#C7D2E6;flex-direction:column;padding:20px 14px;z-index:50;overflow-y:auto;box-sizing:border-box;font-family:Inter,system-ui,sans-serif}
#adSide .br{display:flex;gap:10px;align-items:center;padding:2px 8px 18px}
#adSide .br .l{width:36px;height:36px;border-radius:10px;background:#fff;color:#0B2A5B;display:grid;place-items:center;font:800 12px Inter,system-ui,sans-serif}
#adSide .br b{color:#fff;font-size:15px;display:block}#adSide .br small{font-size:11px;color:#93A3C4}
#adSide .gl{font-size:10.5px;font-weight:600;letter-spacing:1px;color:#7487AD;margin:14px 10px 6px}
#adSide button.ni{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:10px;width:100%;padding:9px 10px;border-radius:9px;font-size:13.5px;font-weight:550;cursor:pointer;color:#C7D2E6;margin-bottom:2px}
#adSide button.ni:hover{background:rgba(255,255,255,.07);color:#fff}
#adSide button.ni.on{background:rgba(255,255,255,.14);color:#fff}
#adSide button.ni:focus-visible{outline:2px solid #DBA5AB}
#adSide svg{width:17px;height:17px;flex:none}
#adSide .nb{margin-left:auto;font-size:11px;font-weight:650;background:#E11D48;color:#fff;border-radius:999px;padding:1px 7px}
#adSide .new{all:unset;box-sizing:border-box;display:flex;gap:8px;align-items:center;justify-content:center;width:100%;margin:6px 0 4px;padding:10px;border-radius:10px;background:#fff;color:#0B2A5B;font-weight:700;font-size:13.5px;cursor:pointer}
#adSide .me{margin-top:auto;display:flex;gap:10px;align-items:center;padding:14px 8px 4px;border-top:1px solid rgba(255,255,255,.1)}
#adSide .me .a{width:34px;height:34px;border-radius:50%;background:#E8EDF6;color:#0B2A5B;display:grid;place-items:center;font-weight:700;font-size:12px}
#adSide .me b{color:#fff;font-size:13px;display:block}#adSide .me small{font-size:11px;color:#93A3C4}
.ad{font-family:Inter,system-ui,sans-serif;color:#0F172A}
.ad-h{display:flex;align-items:baseline;gap:12px;margin:0 0 16px}.ad-h h1{font-size:22px;font-weight:750;letter-spacing:-.4px;margin:0}.ad-h span{font-size:13px;color:#64748B}
.ad-kp{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin-bottom:18px}
.ad-k{background:#fff;border:1px solid #E6E8EC;border-radius:14px;padding:16px 18px;cursor:pointer}.ad-k:hover{border-color:#C9D2E3}
.ad-k .l{font-size:12.5px;font-weight:550;color:#64748B}.ad-k .v{font-size:28px;font-weight:750;letter-spacing:-.8px;margin-top:8px}.ad-k .v small{font-size:15px;color:#94A3B8;font-weight:600}.ad-k .d{font-size:12px;font-weight:550;margin-top:2px;color:#64748B}
.ad-dn{color:#B91C1C!important}.ad-up{color:#15803D!important}
.ad-grid{display:grid;grid-template-columns:minmax(0,1fr) 330px;gap:18px;align-items:start}
.ad-cd{background:#fff;border:1px solid #E6E8EC;border-radius:14px;overflow:hidden}
.ad-ch{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid #EEF0F3}.ad-ch b{font-size:15px;font-weight:650}.ad-ch .r{margin-left:auto;font-size:12px;color:#64748B;font-weight:600}
.ad-tabs{margin-left:auto;display:flex;background:#F1F3F6;border-radius:9px;padding:3px}.ad-tabs button{all:unset;cursor:pointer;font-size:12px;font-weight:600;padding:6px 11px;border-radius:7px;color:#475569}.ad-tabs button.on{background:#fff;color:#0F172A;box-shadow:0 1px 2px rgba(0,0,0,.08)}
table.ad-t{width:100%;border-collapse:collapse}table.ad-t th{text-align:left;font-size:11.5px;font-weight:600;color:#64748B;padding:10px 18px;background:#FAFBFC;border-bottom:1px solid #EEF0F3}
table.ad-t td{padding:11px 18px;border-bottom:1px solid #F1F3F5;font-size:13px}table.ad-t tr.rw{cursor:pointer}table.ad-t tr.rw:hover td{background:#F8FAFD}
.ad-rm{font-weight:700;color:#0B2A5B}.ad-mu{color:#64748B}
.ad-pl{font-size:11px;font-weight:650;padding:3px 9px;border-radius:999px;white-space:nowrap}
.ad-NEW{background:#EFF4FF;color:#1D4ED8}.ad-PROG{background:#FFF7E6;color:#B45309}.ad-DONE{background:#ECFDF3;color:#15803D}.ad-LATE{background:#FEF2F2;color:#B91C1C}
.ad-av{display:inline-flex;align-items:center;gap:7px}.ad-av i{width:24px;height:24px;border-radius:50%;background:#E8EDF6;color:#0B2A5B;display:grid;place-items:center;font-size:10px;font-weight:700;font-style:normal}
.ad-empty{padding:28px 18px;text-align:center;color:#64748B;font-size:13px}
.ad-side{display:flex;flex-direction:column;gap:18px}
.ad-bars{display:flex;align-items:flex-end;gap:10px;height:130px;padding:16px 18px 10px}.ad-bars div{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:6px;font-size:11px;color:#64748B;height:100%}
.ad-bars i{width:100%;border-radius:6px 6px 2px 2px;background:#C9D5EA;min-height:3px}.ad-bars .t i{background:#0B2A5B}.ad-bars b{font-size:11px;color:#0F172A}
.ad-li{display:flex;align-items:center;gap:10px;padding:11px 18px;border-top:1px solid #F1F3F5;font-size:13px;cursor:pointer}.ad-li:first-child{border-top:0}.ad-li:hover{background:#F8FAFD}
.ad-li .g{width:8px;height:8px;border-radius:50%}.ad-li span{margin-left:auto;font-weight:650}`;
  const s = document.createElement('style'); s.id = 'adCss'; s.textContent = css; document.head.appendChild(s);
})();

function adSideHtml(){
  const me = State.me || {}; const t = State.activeTab;
  const open = (State.tasks || []).filter(x => x.status !== 'COMPLETED' && x.status !== 'CANCELLED').length;
  let h = '<div class="br"><div class="l">NAS</div><div><b>NAS Hotel Ops</b><small>Owner / Admin</small></div></div>';
  h += '<button class="new" id="adNewTask" onclick="App.openNewTask()">' + adIco(AD_I.plus) + 'New task</button>';
  let grp = '';
  AD_NAV.forEach(([g, key, label, ic, tab]) => {
    if(key === 'payments' && !can('payments.view')) return;
    if(g !== grp){ h += '<div class="gl">' + g + '</div>'; grp = g; }
    const on = AdDesk.cur ? AdDesk.cur === key : (tab === t && tab !== 'ops');
    h += '<button class="ni' + (on ? ' on' : '') + '" id="adNav-' + key + '" onclick="App.adGo(\'' + key + '\')">' + adIco(AD_I[ic]) + escapeHtml(label) + (key === 'tasks' && open ? '<span class="nb">' + open + '</span>' : '') + '</button>';
  });
  h += '<div class="me"><div class="a">' + escapeHtml((me.name || '?').charAt(0).toUpperCase()) + '</div><div><b>' + escapeHtml(me.name || '') + '</b><small>' + escapeHtml(me.role || '') + '</small></div></div>';
  return h;
}

const adMin = (ms) => Math.max(0, Math.round((Date.now() - ms) / 60000));
function adAgo(m){ return m < 60 ? m + ' min' : m < 1440 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : Math.floor(m / 1440) + ' d'; }
function adStatus(t){
  if(t.status === 'COMPLETED') return ['DONE', 'Done'];
  if(typeof isTaskOverdue === 'function' && isTaskOverdue(t)) return ['LATE', 'Overdue'];
  if(t.status === 'NEW') return ['NEW', 'New'];
  return ['PROG', 'In progress'];
}
function adDayKey(ms){ const d = new Date(ms + 3 * 3600000); return d.toISOString().slice(0, 10); }  // Riyadh day
function adDashHtml(){
  const tasks = State.tasks || [];
  const today = adDayKey(Date.now());
  const open = tasks.filter(t => t.status !== 'COMPLETED' && t.status !== 'CANCELLED');
  const late = open.filter(t => adStatus(t)[0] === 'LATE');
  const doneToday = tasks.filter(t => t.status === 'COMPLETED' && t.completedAt && adDayKey(t.completedAt) === today);
  const yKey = adDayKey(Date.now() - 86400000);
  const doneY = tasks.filter(t => t.status === 'COMPLETED' && t.completedAt && adDayKey(t.completedAt) === yKey).length;
  const unassigned = open.filter(t => !t.assignedId && !(t.assignees && t.assignees.length)).length;
  const p = AdDesk.pay, o = AdDesk.orders;
  const g = (typeof riyadhGreetingParts === 'function') ? riyadhGreetingParts() : { dateStr: '' };
  let h = '<div class="ad" id="adDash"><div class="ad-h"><h1>Dashboard</h1><span>' + escapeHtml(g.dateStr || '') + '</span></div>';
  h += '<div class="ad-kp">';
  h += '<div class="ad-k" id="adKOpen" onclick="App.adGo(\'tasks\')"><div class="l">Open tasks</div><div class="v">' + open.length + '</div><div class="d' + (late.length ? ' ad-dn' : '') + '">' + (late.length ? late.length + ' overdue' : 'none overdue') + ' · ' + unassigned + ' unassigned</div></div>';
  const diff = doneY ? Math.round((doneToday.length - doneY) / doneY * 100) : null;
  h += '<div class="ad-k" id="adKDone" onclick="App.adGo(\'tasks\')"><div class="l">Completed today</div><div class="v">' + doneToday.length + '</div><div class="d' + (diff != null ? (diff >= 0 ? ' ad-up' : ' ad-dn') : '') + '">' + (diff != null ? (diff >= 0 ? '▲ ' : '▼ ') + Math.abs(diff) + '% vs yesterday (' + doneY + ')' : 'yesterday: ' + doneY) + '</div></div>';
  const staffN = (State.staff || []).filter(s => s.status === 'ACTIVE').length;
  const busy = new Set(open.filter(t => t.assignedId).map(t => t.assignedId)).size;
  h += '<div class="ad-k" id="adKStaff" onclick="App.adGo(\'staff\')"><div class="l">Staff busy now</div><div class="v">' + busy + ' <small>/ ' + staffN + '</small></div><div class="d">with an open task</div></div>';
  h += can('payments.view')
    ? '<div class="ad-k" id="adKPay" onclick="App.adGo(\'payments\')"><div class="l">Payments today</div><div class="v">' + (p ? escapeHtml(p.kpis.paidTodayText) : '…') + ' <small>SAR</small></div><div class="d">' + (p ? p.kpis.paidCountToday + ' paid · ' + p.kpis.waiting + ' waiting' : 'loading') + (o && o.counts.toPost ? ' · <b class="ad-dn">' + o.counts.toPost + ' room charge' + (o.counts.toPost > 1 ? 's' : '') + ' to post</b>' : '') + '</div></div>'
    : '<div class="ad-k"><div class="l">Unassigned</div><div class="v">' + unassigned + '</div><div class="d">waiting for staff</div></div>';
  h += '</div><div class="ad-grid">';
  // live tasks
  const tab = AdDesk.tab;
  let list = tab === 'LATE' ? late : tab === 'DONE' ? doneToday : open;
  list = list.slice().sort((a, b) => tab === 'DONE' ? (b.completedAt - a.completedAt) : ((adStatus(b)[0] === 'LATE') - (adStatus(a)[0] === 'LATE')) || (a.createdAt - b.createdAt));
  h += '<div class="ad-cd" id="adLive"><div class="ad-ch"><b>Live tasks</b><div class="ad-tabs">'
    + [['OPEN', 'Open · ' + open.length], ['LATE', 'Overdue · ' + late.length], ['DONE', 'Done today · ' + doneToday.length]].map(([k, l]) => '<button class="' + (tab === k ? 'on' : '') + '" id="adTab-' + k + '" onclick="App.adTab(\'' + k + '\')">' + l + '</button>').join('') + '</div></div>';
  if(!list.length) h += '<div class="ad-empty">Nothing here right now.</div>';
  else {
    h += '<table class="ad-t"><tr><th>Room</th><th>Task</th><th>Department</th><th>Assigned</th><th>' + (tab === 'DONE' ? 'Done at' : 'Waiting') + '</th><th>Status</th></tr>';
    list.slice(0, 14).forEach(t => {
      const st = adStatus(t);
      const nm = (id) => { const e = staffById(id); return e ? e.name : String(id); };
      const who = t.assignees && t.assignees.length ? t.assignees.map(a => nm(a.userId)).join(', ') : (t.assignedId ? nm(t.assignedId) : null);
      const ini = who ? who.split(/\s+/).map(x => x.charAt(0)).join('').slice(0, 2).toUpperCase() : '';
      h += '<tr class="rw" data-task="' + t.id + '" onclick="App.openTaskDetail(' + t.id + ')"><td class="ad-rm">' + escapeHtml(t.room) + '</td><td><b>' + escapeHtml(t.type) + '</b></td><td>' + escapeHtml(t.dept) + '</td>'
        + '<td>' + (who ? '<span class="ad-av"><i>' + escapeHtml(ini) + '</i>' + escapeHtml(who) + '</span>' : '<span class="ad-mu">Unassigned</span>') + '</td>'
        + '<td class="' + (st[0] === 'LATE' ? 'ad-dn' : '') + '">' + (tab === 'DONE' ? escapeHtml(fmtClock(new Date(t.completedAt))) : adAgo(adMin(t.createdAt))) + '</td>'
        + '<td><span class="ad-pl ad-' + st[0] + '">' + st[1] + '</span></td></tr>';
    });
    h += '</table>';
    if(list.length > 14) h += '<div class="ad-empty" style="padding:12px"><a href="#" onclick="App.adGo(\'tasks\');return false">See all ' + list.length + ' in Tasks</a></div>';
  }
  h += '</div><div class="ad-side">';
  // week chart (completed per day, last 7 days)
  const days = []; for(let i = 6; i >= 0; i--){ const ms = Date.now() - i * 86400000; days.push({ k: adDayKey(ms), d: new Date(ms + 3 * 3600000).toUTCString().slice(0, 3) }); }
  days.forEach(x => { x.n = tasks.filter(t => t.status === 'COMPLETED' && t.completedAt && adDayKey(t.completedAt) === x.k).length; });
  const mx = Math.max(1, ...days.map(x => x.n));
  h += '<div class="ad-cd" id="adWeek"><div class="ad-ch"><b>Completed this week</b><span class="r">' + days.reduce((s, x) => s + x.n, 0) + ' tasks</span></div><div class="ad-bars">'
    + days.map((x, i) => '<div class="' + (i === 6 ? 't' : '') + '"><b>' + x.n + '</b><i style="height:' + Math.round(x.n / mx * 90) + 'px"></i>' + x.d + '</div>').join('') + '</div></div>';
  // open tasks by department
  const byD = {}; open.forEach(t => { byD[t.dept] = (byD[t.dept] || 0) + 1; });
  const dc = { Housekeeping: '#0B2A5B', Maintenance: '#EA580C', 'Coffee Shop': '#B45309', Reception: '#1D4ED8', Laundry: '#0F766E' };
  h += '<div class="ad-cd" id="adDepts"><div class="ad-ch"><b>Open by department</b></div>'
    + (Object.keys(byD).length ? Object.entries(byD).sort((a, b) => b[1] - a[1]).map(([d, n]) => '<div class="ad-li" onclick="App.adGo(\'tasks\')"><i class="g" style="background:' + (dc[d] || '#94A3B8') + '"></i>' + escapeHtml(d) + '<span>' + n + '</span></div>').join('') : '<div class="ad-empty">No open tasks.</div>') + '</div>';
  // waiting for you
  const nN = typeof notificationCount === 'function' ? notificationCount() : 0;
  const leaveN = (typeof LeaveState !== 'undefined' && LeaveState.unread) || 0;
  h += '<div class="ad-cd" id="adWait"><div class="ad-ch"><b>Waiting for you</b></div>'
    + '<div class="ad-li" onclick="App.adGo(\'leave\')">Leave updates<span>' + leaveN + '</span></div>'
    + (o ? '<div class="ad-li" onclick="App.adGo(\'payments\')">Room charges to post<span>' + o.counts.toPost + '</span></div><div class="ad-li" onclick="App.adGo(\'payments\')">Coffee payments to collect<span>' + o.counts.collect + '</span></div>' : '')
    + '<div class="ad-li" onclick="App.openNotifications && App.openNotifications()">Notifications<span>' + nN + '</span></div></div>';
  h += '</div></div></div>';
  return h;
}

async function adLoadNumbers(){
  if(!can('payments.view') || Date.now() - AdDesk.loadedAt < 30000) return;
  AdDesk.loadedAt = Date.now();
  try{ AdDesk.pay = await api('GET', '/api/payments?filter=ALL'); }catch(e){ AdDesk.pay = null; }
  try{ AdDesk.orders = await api('GET', '/api/guest-orders?filter=open'); }catch(e){ AdDesk.orders = null; }
  if(AdDesk.on && State.activeTab === 'home') adRender();
}
function adRender(){
  const desk = adIsDesk();
  document.body.classList.toggle('ad-desk', desk);
  AdDesk.on = desk;
  let side = document.getElementById('adSide');
  if(!desk){ return; }
  if(!side){ side = document.createElement('aside'); side.id = 'adSide'; side.setAttribute('aria-label', 'Main menu'); document.body.appendChild(side); }
  if(State.activeTab !== 'ops' && AD_NAV.some(x => x[1] === State.activeTab)) AdDesk.cur = State.activeTab;
  side.innerHTML = adSideHtml();
  if(State.activeTab === 'home'){ document.getElementById('mainArea').innerHTML = adDashHtml(); adLoadNumbers(); }
}

// Wrap renderMain once: the phone app renders first, then (desktop Owner only) the sidebar / dashboard.
(function(){
  const orig = renderMain;
  renderMain = function(){ orig.apply(this, arguments); try{ adRender(); }catch(e){ console.error('admin desktop', e); } };
  let rz = null;
  window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { const was = AdDesk.on; if(was !== adIsDesk()) renderMain(); }, 150); });
})();

Object.assign(App, {
  adGo(key){
    const n = AD_NAV.find(x => x[1] === key); if(!n) return;
    AdDesk.cur = key;
    App.switchTab(n[4]);
    if(n[5] && typeof App[n[5]] === 'function'){ try{ n[5] === 'waOpen' ? App.waOpen('waHub') : App[n[5]](); }catch(e){} }
    const side = document.getElementById('adSide'); if(side && AdDesk.on) side.innerHTML = adSideHtml();
  },
  adTab(k){ AdDesk.tab = k; if(AdDesk.on && State.activeTab === 'home') adRender(); },
});
