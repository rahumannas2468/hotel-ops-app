/* Guest Feedback dashboard — Owner / Admin and Manager only (2026-10).
   Star ratings and written reviews guests leave on completed Guest QR
   requests. The server refuses every other role (GET /api/admin/guest-feedback
   → 403); this screen is only the view. */
const GfbState = { data: null, error: null, loading: false, range: '30', from: '', to: '', dept: '', room: '', tab: 'overview' };
const GFB_DEPTS = ['Housekeeping', 'Maintenance', 'Coffee Shop', 'Laundry', 'Reception', 'Complaints'];
const GFB_ICON = { Housekeeping: '🛏️', Maintenance: '🔧', 'Coffee Shop': '☕', Laundry: '👕', Reception: '🛎️', Complaints: '📝' };

function gfbCanView(){ return !!(State.me && (State.me.role === 'Owner / Admin' || State.me.role === 'Manager')); }
function gfbStars(n, size){
  const s = size || 15; let h = '<span class="gfb-stars" aria-label="' + n + ' of 5 stars">';
  for(let i = 1; i <= 5; i++) h += '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" class="' + (i <= Math.round(n) ? 'on' : '') + '"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"/></svg>';
  return h + '</span>';
}
function gfbAvg(v){ if(v == null) return '—'; v = Number(v); return v % 1 === 0 ? v.toFixed(1) : String(parseFloat(v.toFixed(2))); }
function gfbDate(ms){ return ms ? new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'; }
function gfbDayInput(ms){ const d = new Date(ms + 3 * 3600000); return d.toISOString().slice(0, 10); }
function gfbQuery(){
  const s = GfbState, q = new URLSearchParams();
  if(s.range === 'custom'){
    if(s.from) q.set('from', String(Date.parse(s.from + 'T00:00:00+03:00')));
    if(s.to) q.set('to', String(Date.parse(s.to + 'T23:59:59+03:00')));
  } else { const now = Date.now(); q.set('from', String(now - Number(s.range) * 86400000)); q.set('to', String(now)); }
  if(s.dept) q.set('dept', s.dept);
  if(s.room) q.set('room', s.room);
  return q.toString();
}

function renderGfbScreen(){
  const main = document.getElementById('mainArea');
  if(!gfbCanView()){ main.innerHTML = opsBackBtn() + '<div class="empty-state" style="padding:40px 16px;"><div class="big">🔒</div>Guest feedback is visible to Owner / Admin and Manager only.</div>'; return; }
  const s = GfbState, d = s.data;
  let h = opsBackBtn() + '<div class="section-title" style="margin-top:4px;">Guest Feedback</div>';
  h += '<div class="gfb-note">🔒 Private — only Owner / Admin and Manager can see guest ratings and reviews.</div>';
  // filters
  h += '<div class="gfb-filters" id="gfbFilters">'
    + '<div class="gfb-seg">' + [['7', '7 days'], ['30', '30 days'], ['90', '90 days'], ['custom', 'Custom']].map(([v, l]) =>
      '<button class="' + (s.range === v ? 'on' : '') + '" id="gfbR' + v + '" onclick="App.gfbSet(\'range\',\'' + v + '\')">' + l + '</button>').join('') + '</div>'
    + (s.range === 'custom' ? '<label>From <input type="date" id="gfbFrom" value="' + escapeHtml(s.from) + '" onchange="App.gfbSet(\'from\',this.value)"></label><label>To <input type="date" id="gfbTo" value="' + escapeHtml(s.to) + '" onchange="App.gfbSet(\'to\',this.value)"></label>' : '')
    + '<label>Department <select id="gfbDept" onchange="App.gfbSet(\'dept\',this.value)"><option value="">All</option>' + GFB_DEPTS.map(x => '<option' + (s.dept === x ? ' selected' : '') + '>' + x + '</option>').join('') + '</select></label>'
    + '<label>Room <input id="gfbRoom" inputmode="numeric" placeholder="All" value="' + escapeHtml(s.room) + '" onchange="App.gfbSet(\'room\',this.value.replace(/\\D/g,\'\'))" style="width:70px"></label></div>';
  if(s.error) h += '<div class="banner-error">' + escapeHtml(s.error) + '</div>';
  if(!d){ main.innerHTML = h + '<div class="empty-state" style="padding:24px 16px;">Loading…</div>'; return; }
  const sm = d.summary;
  h += '<div class="gfb-kpis" id="gfbKpis">'
    + '<div class="gfb-kpi big"><span>Overall rating</span><b id="gfbAvg">' + gfbAvg(sm.avg) + '</b>' + (sm.avg != null ? gfbStars(sm.avg, 16) : '') + '</div>'
    + '<div class="gfb-kpi"><span>Total reviews</span><b id="gfbTotal">' + sm.total + '</b><small>' + sm.withComment + ' with comments</small></div>'
    + '<div class="gfb-kpi"><span>Completed vs rated</span><b id="gfbRated">' + sm.ratedOfCompleted + ' / ' + sm.completed + '</b><small>' + (sm.rateRate == null ? '—' : sm.rateRate + '% rated') + '</small></div>'
    + '<div class="gfb-kpi' + (sm.lowOpen ? ' alert' : '') + '"><span>Low ratings (1–2★)</span><b id="gfbLow">' + sm.low + '</b><small>' + sm.lowOpen + ' need follow-up</small></div></div>';
  // tabs
  const tabs = [['overview', 'Overview'], ['low', 'Low ratings' + (sm.lowOpen ? ' (' + sm.lowOpen + ')' : '')], ['comments', 'Written feedback'], ['rooms', 'Rooms'], ['history', 'History']];
  h += '<div class="gfb-tabs">' + tabs.map(([k, l]) => '<button class="' + (s.tab === k ? 'on' : '') + '" id="gfbTab-' + k + '" onclick="App.gfbSet(\'tab\',\'' + k + '\')">' + l + '</button>').join('') + '</div>';
  if(s.tab === 'overview'){
    h += '<div class="gfb-card"><div class="gfb-h">By department</div><div class="gfb-depts" id="gfbDepts">' + d.byDept.map(x =>
      '<div class="gfb-dept" id="gfbDept-' + x.dept.replace(/\s/g, '') + '"><div class="gfb-dn">' + GFB_ICON[x.dept] + ' ' + x.dept + '</div><div class="gfb-dv"><b>' + gfbAvg(x.avg) + '</b>' + (x.avg != null ? gfbStars(x.avg, 13) : '') + '</div><small>' + x.count + ' review' + (x.count === 1 ? '' : 's') + ' · ' + x.completed + ' completed' + (x.low ? ' · <span class="gfb-red">' + x.low + ' low</span>' : '') + '</small></div>').join('') + '</div></div>';
    const max = Math.max(1, ...Object.values(d.breakdown));
    h += '<div class="gfb-card"><div class="gfb-h">Star breakdown</div><div class="gfb-bars" id="gfbBreakdown">' + [5, 4, 3, 2, 1].map(n =>
      '<div class="gfb-bar"><span>' + n + '★</span><div><i style="width:' + Math.round(d.breakdown[n] / max * 100) + '%" class="' + (n <= 2 ? 'low' : '') + '"></i></div><b>' + d.breakdown[n] + '</b></div>').join('') + '</div></div>';
    if(d.daily.length){
      h += '<div class="gfb-card"><div class="gfb-h">Rating trend (daily average)</div><div class="gfb-trend" id="gfbTrend">' + d.daily.slice(-30).map(x =>
        '<div title="' + x.day + ': ' + gfbAvg(x.avg) + '★ (' + x.count + ')"><i style="height:' + Math.round(x.avg / 5 * 100) + '%" class="' + (x.avg <= 2 ? 'low' : '') + '"></i><small>' + x.day.slice(8) + '</small></div>').join('') + '</div></div>';
    }
  }
  const row = (r, withAck) => '<div class="gfb-rev' + (r.stars <= 2 ? ' low' : '') + '" id="gfbRev-' + r.id + '"><div class="gfb-rh">' + gfbStars(r.stars, 15) + '<b>Room ' + r.room + '</b><span>' + escapeHtml(r.dept) + ' · ' + escapeHtml(r.service) + '</span></div>'
    + (r.comment ? '<div class="gfb-rc">“' + escapeHtml(r.comment) + '”</div>' : '')
    + '<div class="gfb-rm">' + escapeHtml(r.ref) + ' · task #' + r.taskId + ' · rated ' + gfbDate(r.createdAt) + (r.ackAt ? ' · ✓ followed up by ' + escapeHtml(r.ackBy) : '') + '</div>'
    + (withAck && !r.ackAt ? '<button class="btn btn-primary gfb-ack" id="gfbAck-' + r.id + '" onclick="App.gfbAck(' + r.id + ')">Mark as followed up</button>' : '') + '</div>';
  if(s.tab === 'low') h += '<div id="gfbLowList">' + (d.low.length ? d.low.map(r => row(r, true)).join('') : '<div class="empty-state">No low ratings in this period. 🎉</div>') + '</div>';
  if(s.tab === 'comments') h += '<div id="gfbComments">' + (d.comments.length ? d.comments.map(r => row(r, r.stars <= 2)).join('') : '<div class="empty-state">No written feedback in this period.</div>') + '</div>';
  if(s.tab === 'rooms') h += '<div class="gfb-card"><table class="gfb-table" id="gfbRooms"><thead><tr><th>Room</th><th>Reviews</th><th>Average</th><th>Low</th><th>Last</th></tr></thead><tbody>'
    + (d.rooms.length ? d.rooms.map(r => '<tr><td><a href="#" onclick="App.gfbSet(\'room\',\'' + r.room + '\');return false">' + r.room + '</a></td><td>' + r.count + '</td><td>' + gfbAvg(r.avg) + ' ' + gfbStars(r.avg, 11) + '</td><td>' + (r.low ? '<span class="gfb-red">' + r.low + '</span>' : '0') + '</td><td>' + gfbDate(r.last) + '</td></tr>').join('') : '<tr><td colspan="5">No ratings yet.</td></tr>') + '</tbody></table></div>';
  if(s.tab === 'history') h += '<div class="gfb-card"><table class="gfb-table" id="gfbHistory"><thead><tr><th>Date</th><th>Room</th><th>Department</th><th>Stars</th><th>Reference</th></tr></thead><tbody>'
    + (d.history.length ? d.history.map(r => '<tr><td>' + gfbDate(r.createdAt) + '</td><td>' + r.room + '</td><td>' + escapeHtml(r.dept) + '</td><td>' + gfbStars(r.stars, 11) + '</td><td>' + escapeHtml(r.ref) + '</td></tr>').join('') : '<tr><td colspan="5">No ratings yet.</td></tr>') + '</tbody></table></div>';
  main.innerHTML = h;
}

(function(){
  const css = `
.gfb-note{font-size:12.5px;color:#5C6478;background:#F8EDEE;border-radius:10px;padding:8px 10px;margin:4px 0 10px}
.gfb-filters{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;margin-bottom:10px;font-size:13px;color:#5C6478}
.gfb-filters label{display:flex;gap:6px;align-items:center}
.gfb-filters input,.gfb-filters select{border:1px solid #E0E0E0;border-radius:8px;padding:6px 8px;font:inherit;background:#fff}
.gfb-seg{display:inline-flex;border:1px solid #E0E0E0;border-radius:10px;overflow:hidden}
.gfb-seg button,.gfb-tabs button{border:0;background:#fff;padding:7px 11px;font-weight:600;font-size:13px;color:#002E6D}
.gfb-seg button.on,.gfb-tabs button.on{background:#002E6D;color:#fff}
.gfb-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-bottom:10px}
.gfb-kpi{background:#fff;border:1px solid #E4E7F0;border-radius:12px;padding:10px;display:flex;flex-direction:column;gap:2px}
.gfb-kpi span{font-size:11.5px;color:#5C6478}.gfb-kpi b{font-size:24px;color:#002E6D;font-variant-numeric:tabular-nums;line-height:1.1}.gfb-kpi small{font-size:11.5px;color:#5C6478}
.gfb-kpi.big{border-top:3px solid #DBA5AB}.gfb-kpi.alert{border-color:#DBA5AB;background:#F8EDEE}
.gfb-tabs{display:flex;gap:6px;overflow-x:auto;margin-bottom:10px}.gfb-tabs button{border:1px solid #E0E0E0;border-radius:999px;white-space:nowrap}
.gfb-card{background:#fff;border:1px solid #E4E7F0;border-radius:12px;padding:12px;margin-bottom:10px}
.gfb-h{font-weight:700;color:#002E6D;margin-bottom:8px}
.gfb-depts{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
.gfb-dept{border:1px solid #EEE;border-radius:10px;padding:8px}.gfb-dn{font-weight:600;font-size:13px}.gfb-dv{display:flex;align-items:center;gap:6px}.gfb-dv b{font-size:20px;color:#002E6D}.gfb-dept small{color:#5C6478;font-size:11.5px}
.gfb-stars{display:inline-flex;gap:1px;vertical-align:middle}.gfb-stars svg{fill:#E4E4E4}.gfb-stars svg.on{fill:#002E6D}
.gfb-bars{display:grid;gap:6px}.gfb-bar{display:grid;grid-template-columns:30px 1fr 34px;align-items:center;gap:8px;font-size:13px}
.gfb-bar div{height:12px;background:#F1F2F5;border-radius:6px;overflow:hidden}.gfb-bar i{display:block;height:100%;background:#002E6D;border-radius:6px}.gfb-bar i.low{background:#DBA5AB}.gfb-bar b{text-align:end;font-variant-numeric:tabular-nums}
.gfb-trend{display:flex;align-items:flex-end;gap:3px;height:110px}.gfb-trend div{flex:1;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;height:100%;min-width:8px}
.gfb-trend i{display:block;width:100%;max-width:18px;background:#002E6D;border-radius:4px 4px 0 0}.gfb-trend i.low{background:#DBA5AB}.gfb-trend small{font-size:9.5px;color:#888}
.gfb-rev{background:#fff;border:1px solid #E4E7F0;border-radius:12px;padding:10px 12px;margin-bottom:8px}.gfb-rev.low{border-inline-start:4px solid #DBA5AB}
.gfb-rh{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center}.gfb-rh b{color:#002E6D}.gfb-rh span{color:#5C6478;font-size:13px}
.gfb-rc{margin:6px 0;font-size:14px;color:#1A1A1A}.gfb-rm{font-size:11.5px;color:#777}.gfb-ack{width:auto!important;padding:8px 14px!important;margin-top:8px}
.gfb-table{width:100%;border-collapse:collapse;font-size:13px}.gfb-table th{text-align:start;color:#5C6478;font-weight:600;border-bottom:1px solid #EEE;padding:6px 4px}.gfb-table td{border-bottom:1px solid #F3F3F3;padding:6px 4px}
.gfb-red{color:#9B3A45;font-weight:700}
@media (max-width:560px){.gfb-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.gfb-table th:nth-child(5),.gfb-table td:nth-child(5){display:none}}`;
  const el = document.createElement('style'); el.textContent = css; document.head.appendChild(el);
})();

Object.assign(App, {
  async gfbOpen(){ OpsState.view = 'gfb'; GfbState.error = null; renderOpsScreen(); return App.gfbLoad(); },
  async gfbLoad(){
    try{ GfbState.data = await api('GET', '/api/admin/guest-feedback?' + gfbQuery()); GfbState.error = null; }
    catch(e){ GfbState.error = e.message; }
    if(OpsState.view === 'gfb') renderOpsScreen();
  },
  gfbSet(k, v){
    GfbState[k] = v;
    if(k === 'range' && v === 'custom' && !GfbState.from){ GfbState.to = gfbDayInput(Date.now()); GfbState.from = gfbDayInput(Date.now() - 30 * 86400000); }
    if(k === 'room' && v) GfbState.tab = 'history';
    if(k === 'tab') return renderOpsScreen();
    return App.gfbLoad();
  },
  async gfbAck(id){
    try{ await api('POST', '/api/admin/guest-feedback/' + id + '/ack'); showToast('Marked as followed up'); }
    catch(e){ showToast(e.message); }
    App.gfbLoad();
  }
});
