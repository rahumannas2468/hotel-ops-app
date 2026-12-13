/* =========================================================
   Plans calendar — page script (2026-12)
   Same sign-in as OPS (the OPS session token in this browser).
   The server checks the plans.view permission on every request.
========================================================= */
'use strict';
const TOKEN = (() => { try{ return localStorage.getItem('hotelops_token'); }catch(e){ return null; } })();
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayYmd = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);   // Riyadh date
const D = ymd => new Date(ymd + 'T00:00:00Z');
const Y = d => d.toISOString().slice(0, 10);
const addDays = (ymd, n) => { const d = D(ymd); d.setUTCDate(d.getUTCDate() + n); return Y(d); };
const weekStart = ymd => addDays(ymd, -D(ymd).getUTCDay());   // weeks start on Sunday
const fmt = (ymd, o) => D(ymd).toLocaleString('en-GB', Object.assign({ timeZone: 'UTC' }, o));
const when = ms => ms ? new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
const dateRange = (a, b) => a === b ? fmt(a, { day: 'numeric', month: 'short', year: 'numeric' })
  : (a.slice(0, 7) === b.slice(0, 7) ? fmt(a, { day: 'numeric' }) : fmt(a, { day: 'numeric', month: 'short' })) + ' – ' + fmt(b, { day: 'numeric', month: 'short', year: 'numeric' });
const VIEWS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['list', 'List']];
const wide = () => window.matchMedia('(min-width: 900px)').matches;

const S = { view: 'week', anchor: todayYmd(), data: null, filter: new Set(), dept: '', sel: null, detail: null, mode: '' };

async function api(method, path, body){
  const r = await fetch(path, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}), body: body ? JSON.stringify(body) : undefined });
  let d = null; try{ d = await r.json(); }catch(e){}
  if(!r.ok){ const e = new Error((d && d.error) || ('Error ' + r.status)); e.status = r.status; throw e; }
  return d;
}
function toast(msg){ const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), 2600); }
function lock(msg){ document.body.innerHTML = '<div class="lock"><img src="/logo.png" width="56" alt=""><h2>Plans calendar</h2><p>' + esc(msg) + '</p><p><a href="/">Open the OPS app</a></p></div>'; }
const col = s => 'var(--c-' + s + ')', bg = s => 'var(--b-' + s + ')';
const pill = p => '<span class="st"><i class="dot" style="background:' + col(p.status) + '"></i> ' + esc(p.statusLabel) + '</span>';
const sub = p => [p.department, p.responsible].filter(Boolean).map(esc).join(' · ');

function range(){
  const a = S.anchor;
  if(S.view === 'day') return [a, a];
  if(S.view === 'week') return [weekStart(a), addDays(weekStart(a), 6)];
  const first = a.slice(0, 8) + '01', last = Y(new Date(Date.UTC(+a.slice(0, 4), +a.slice(5, 7), 0)));
  if(S.view === 'list') return [first, last];
  return [weekStart(first), addDays(weekStart(last), 6)];
}
function title(){
  const [a, b] = range();
  if(S.view === 'day') return fmt(a, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  if(S.view === 'week') return dateRange(a, b);
  return fmt(S.anchor, { month: 'long', year: 'numeric' });
}
async function load(){
  const [a, b] = range();
  try{ S.data = await api('GET', '/api/plans?from=' + a + '&to=' + b); }
  catch(e){ if(e.status === 401) return lock('Please sign in to the OPS app first, then open the Plans calendar again.'); if(e.status === 403 || e.status === 404) return lock(e.message); $('main').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; return; }
  render();
  if(S.sel) openDetail(S.sel, true);
}
const visible = () => (S.data ? S.data.plans : []).filter(p => (!S.filter.size || S.filter.has(p.status)) && (!S.dept || p.department === S.dept));
const onDay = (list, ymd) => list.filter(p => p.start <= ymd && p.end >= ymd);

/* ---------- shell ---------- */
function renderShell(){
  const seg = VIEWS.map(([k, l]) => '<button data-v="' + k + '" class="' + (S.view === k ? 'on' : '') + '">' + l + '</button>').join('');
  $('views').innerHTML = seg; $('viewsPhone').innerHTML = seg;
  $('range').textContent = title();
  $('rangePhone').innerHTML = '<button data-step="-1" aria-label="Previous">‹</button><span>' + esc(S.view === 'week' || S.view === 'day' ? fmt(S.anchor, { month: 'long', year: 'numeric' }) : title()) + '</span><button data-step="1" aria-label="Next">›</button>';
  const c = S.data.counts;
  $('chips').innerHTML = '<button class="chip' + (S.filter.size ? '' : ' on') + '" data-f="">All · ' + S.data.total + '</button>'
    + S.data.statuses.map(s => '<button class="chip' + (S.filter.has(s.key) ? ' on' : '') + '" data-f="' + s.key + '"><i class="dot" style="background:' + col(s.key) + '"></i>' + esc(s.label) + ' · ' + (c[s.key] || 0) + '</button>').join('');
  const dsel = $('dept'); if(dsel.options.length <= 1) S.data.departments.forEach(d => { const o = document.createElement('option'); o.value = d; o.textContent = d; dsel.appendChild(o); });
}
function render(){
  if(!S.data) return;
  renderShell();
  const v = visible();
  let h = '';
  if(S.view === 'week') h = strip(v) + (wide() ? weekGrid(v) : dayList(v, S.anchor, true));
  else if(S.view === 'day') h = strip(v) + dayList(v, S.anchor, false);
  else if(S.view === 'month') h = monthGrid(v);
  else h = listView(v);
  $('main').innerHTML = h;
}

/* ---------- phone week strip + numbered day list ---------- */
function strip(v){
  const ws = weekStart(S.anchor), t = todayYmd();
  let h = '<div class="strip">';
  for(let i = 0; i < 7; i++){
    const d = addDays(ws, i), items = onDay(v, d);
    h += '<button class="sd' + (d === S.anchor ? ' on' : '') + (d === t ? ' today' : '') + '" data-day="' + d + '">' + fmt(d, { weekday: 'short' }).toUpperCase() + '<b>' + +d.slice(8) + '</b><span class="dots">' + items.slice(0, 4).map(p => '<i style="background:' + col(p.status) + '"></i>').join('') + '</span></button>';
  }
  return h + '</div>';
}
function dayList(v, ymd, phoneOnly){
  const items = onDay(v, ymd), multi = items.filter(p => p.start !== p.end), single = items.filter(p => p.start === p.end);
  let h = '<div class="' + (phoneOnly ? 'dayview-phone' : '') + '"><h3>' + esc(fmt(ymd, { weekday: 'long', day: 'numeric', month: 'long' })) + '</h3>';
  h += multi.map(p => '<div class="multi" data-id="' + p.id + '" style="border-color:' + col(p.status) + ';background:' + bg(p.status) + '">' + esc(p.title) + ' · ' + esc(dateRange(p.start, p.end)) + ' · ' + esc(p.statusLabel) + '</div>').join('');
  h += single.map((p, i) => '<div class="row" data-id="' + p.id + '"><div class="n">' + (i + 1) + '</div><div class="card' + (S.sel === p.id ? ' sel' : '') + '" style="border-color:' + col(p.status) + '">' + pill(p) + '<b>' + esc(p.title) + '</b><small>' + (sub(p) || '&nbsp;') + '</small></div></div>').join('');
  if(!items.length) h += '<div class="empty">No plans on this day. Press + to add one.</div>';
  return h + '</div>';
}

/* ---------- computer week grid (numbered rows under each date) ---------- */
function weekGrid(v){
  const ws = weekStart(S.anchor), days = [...Array(7)].map((_, i) => addDays(ws, i)), t = todayYmd(), we = days[6];
  const multi = v.filter(p => p.start !== p.end), lanes = [];
  for(const p of multi){
    const a = Math.max(0, days.indexOf(p.start < ws ? ws : p.start)), b = days.indexOf(p.end > we ? we : p.end);
    let L = lanes.findIndex(l => l.every(x => b < x.a || a > x.b)); if(L < 0){ lanes.push([]); L = lanes.length - 1; }
    lanes[L].push({ a, b, p });
  }
  const singles = days.map(d => v.filter(p => p.start === p.end && p.start === d));
  const rows = Math.max(4, ...singles.map(s => s.length));
  let h = '<div class="grid" style="grid-template-columns:44px repeat(7,minmax(0,1fr))">';
  h += '<div class="gc"></div>' + days.map(d => '<div class="gh' + (d === t ? ' today' : '') + '" data-day="' + d + '" data-goday="1"><small>' + fmt(d, { weekday: 'short' }).toUpperCase() + '</small><b>' + +d.slice(8) + '</b></div>').join('');
  if(lanes.length){
    h += '<div class="glabel">Multi</div><div class="glane" style="grid-column:2/9;height:' + (lanes.length * 31 + 8) + 'px">';
    lanes.forEach((l, i) => l.forEach(x => {
      h += '<div class="gbar' + (S.sel === x.p.id ? ' sel' : '') + '" data-id="' + x.p.id + '" style="top:' + (6 + i * 31) + 'px;left:calc(' + (x.a / 7 * 100) + '% + 4px);width:calc(' + ((x.b - x.a + 1) / 7 * 100) + '% - 8px);border-color:' + col(x.p.status) + ';background:' + bg(x.p.status) + '">'
        + esc(x.p.title) + ' · ' + esc(dateRange(x.p.start, x.p.end)) + ' · <i class="dot" style="background:' + col(x.p.status) + '"></i>' + esc(x.p.statusLabel) + '</div>';
    }));
    h += '</div>';
  }
  for(let r = 0; r < rows; r++){
    h += '<div class="rn">' + (r + 1) + '</div>';
    for(let i = 0; i < 7; i++){
      const p = singles[i][r];
      h += '<div class="cell">' + (p ? '<div class="ev' + (S.sel === p.id ? ' sel' : '') + '" data-id="' + p.id + '" style="border-color:' + col(p.status) + ';background:' + bg(p.status) + '"><b>' + esc(p.title) + '</b><small>' + (sub(p) || '') + '</small>' + pill(p) + '</div>' : '') + '</div>';
    }
  }
  return h + '</div>';
}

/* ---------- month ---------- */
function monthGrid(v){
  const [a, b] = range(), m = S.anchor.slice(0, 7), t = todayYmd();
  let h = '<div class="month">' + ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'].map(x => '<div class="mh">' + x + '</div>').join('');
  for(let d = a; d <= b; d = addDays(d, 1)){
    const items = onDay(v, d);
    h += '<div class="mc' + (d.slice(0, 7) !== m ? ' out' : '') + (d === t ? ' today' : '') + '" data-day="' + d + '" data-goday="1"><span class="d">' + +d.slice(8) + '</span>'
      + items.slice(0, 3).map(p => '<div class="mi" style="border-color:' + col(p.status) + ';background:' + bg(p.status) + '">' + esc(p.title) + '</div>').join('')
      + (items.length > 3 ? '<div class="more">+' + (items.length - 3) + ' more</div>' : '')
      + '<div class="mdots">' + items.slice(0, 6).map(p => '<i style="background:' + col(p.status) + '"></i>').join('') + '</div></div>';
  }
  return h + '</div>';
}

/* ---------- list ---------- */
function listView(v){
  const [a] = range();
  if(!v.length) return '<div class="empty">No plans in ' + esc(title()) + '.</div>';
  const groups = {};
  v.forEach(p => { const k = p.start < a ? a : p.start; (groups[k] = groups[k] || []).push(p); });
  return Object.keys(groups).sort().map(k => '<div class="lgrp">' + esc(fmt(k, { weekday: 'long', day: 'numeric', month: 'long' })) + '</div>'
    + groups[k].map((p, i) => '<div class="row" data-id="' + p.id + '"><div class="n">' + (i + 1) + '</div><div class="card' + (S.sel === p.id ? ' sel' : '') + '" style="border-color:' + col(p.status) + '">' + pill(p) + '<b>' + esc(p.title) + '</b><small>' + esc(dateRange(p.start, p.end)) + (sub(p) ? ' · ' + sub(p) : '') + '</small></div></div>').join('')).join('');
}

/* ---------- details: right panel (computer) / bottom sheet (phone) ---------- */
function showBox(html){
  if(wide()) $('panel').innerHTML = html;
  else { $('sheetBox').innerHTML = '<button class="x" data-close="1" aria-label="Close">×</button>' + html; $('sheet').hidden = false; }
}
function closeSheet(){ $('sheet').hidden = true; $('sheetBox').innerHTML = ''; if(!wide()){ S.sel = null; S.mode = ''; } }
async function openDetail(id, quiet){
  S.sel = id; if(!quiet) S.mode = '';
  try{ S.detail = await api('GET', '/api/plans/' + id); }catch(e){ if(!quiet) toast(e.message); return; }
  if(!quiet) render();
  if(quiet && !wide() && $('sheet').hidden) return;
  showBox(detailHtml());
}
function detailHtml(){
  const { plan: p, comments, history, statuses } = S.detail;
  let h = '<div class="d-top">PLAN #' + p.id + (p.department ? ' · ' + esc(p.department) : '') + '</div><h2 class="d-title">' + esc(p.title) + '</h2>';
  h += '<div class="flow' + (S.mode === 'status' ? ' edit' : '') + '" id="flow">' + statuses.map(s => '<button data-status="' + s.key + '" class="' + (s.key === p.status ? 'cur' : '') + '" style="' + (s.key === p.status ? 'background:' + bg(s.key) + ';color:' + col(s.key) + ';outline-color:' + col(s.key) : '') + '">' + esc(s.label) + '</button>').join('') + '</div>';
  if(S.mode === 'status') h += '<div style="font-size:12px;color:var(--dim);margin:-6px 0 8px">Tap the new status.</div>';
  h += '<div class="kv"><span>Dates</span><b>' + esc(dateRange(p.start, p.end)) + '</b></div>'
    + '<div class="kv"><span>Responsible</span><b>' + esc(p.responsible || '—') + '</b></div>'
    + '<div class="kv"><span>Department</span><b>' + esc(p.department || '—') + '</b></div>'
    + '<div class="kv"><span>Created by</span><b>' + esc(p.createdBy || '—') + '</b></div>';
  if(p.notes) h += '<div class="sec">Notes</div><div class="notes">' + esc(p.notes) + '</div>';
  h += '<div class="sec">Comments' + (comments.length ? ' · ' + comments.length : '') + '</div>';
  h += comments.map(c => '<div class="cm"><b>' + esc(c.by) + '</b> · ' + esc(when(c.at)) + '<br>' + esc(c.body) + '</div>').join('') || '<div style="font-size:12.5px;color:var(--dim)">No comments yet.</div>';
  if(S.mode === 'comment') h += '<div style="margin-top:8px"><textarea id="cmText" maxlength="2000" placeholder="Write a comment"></textarea><div class="acts" style="margin-top:6px"><button class="btn p sm" id="cmSend">Send</button><button class="btn sm" data-mode="">Cancel</button></div></div>';
  const verb = h2 => h2.action === 'created' ? 'Plan created (' + esc(h2.detail || '') + ')' : h2.action === 'status' ? esc(h2.detail) : h2.action === 'edited' ? 'Edited: ' + esc(h2.detail) : 'Comment added';
  h += '<div class="log">' + history.map(x => esc(when(x.at)) + ' · ' + esc(x.by) + ': ' + verb(x)).join('<br>') + '</div>';
  h += '<div class="acts"><button class="btn p" data-mode="status" id="bStatus">Change status</button><button class="btn" id="bEdit">Edit</button><button class="btn" data-mode="comment" id="bComment">Comment</button></div>';
  return h;
}

/* ---------- new / edit form ---------- */
function formHtml(p){
  const isNew = !p, d = S.data.departments, today = S.view === 'month' || S.view === 'list' ? todayYmd() : S.anchor;
  return '<h2 class="d-title">' + (isNew ? 'New plan' : 'Edit plan') + '</h2><div class="f">'
    + '<label class="full">Title<input id="fTitle" maxlength="140" value="' + esc(p ? p.title : '') + '"></label>'
    + '<label>Start date<input type="date" id="fStart" value="' + esc(p ? p.start : today) + '"></label>'
    + '<label>End date<input type="date" id="fEnd" value="' + esc(p ? p.end : today) + '"></label>'
    + '<label>Department<select id="fDept"><option value="">—</option>' + d.map(x => '<option' + (p && p.department === x ? ' selected' : '') + '>' + esc(x) + '</option>').join('') + '</select></label>'
    + '<label>Responsible<input id="fResp" maxlength="80" value="' + esc(p ? p.responsible : '') + '"></label>'
    + (isNew ? '<label class="full">Status<select id="fStatus">' + S.data.statuses.map(s => '<option value="' + s.key + '">' + esc(s.label) + '</option>').join('') + '</select></label>' : '')
    + '<label class="full">Notes<textarea id="fNotes" maxlength="2000">' + esc(p ? p.notes : '') + '</textarea></label></div>'
    + '<div class="err" id="fErr"></div><div class="acts"><button class="btn p" id="fSave">' + (isNew ? 'Add plan' : 'Save changes') + '</button><button class="btn" data-close="1">Cancel</button></div>';
}
function openForm(p){
  S.form = p ? p.id : 'new';
  $('sheetBox').innerHTML = '<button class="x" data-close="1" aria-label="Close">×</button>' + formHtml(p);
  $('sheet').hidden = false; setTimeout(() => $('fTitle') && $('fTitle').focus(), 50);
}
async function saveForm(){
  const body = { title: $('fTitle').value, start: $('fStart').value, end: $('fEnd').value || $('fStart').value, department: $('fDept').value, responsible: $('fResp').value, notes: $('fNotes').value };
  if($('fStatus')) body.status = $('fStatus').value;
  const btn = $('fSave'); btn.disabled = true;
  try{
    const r = S.form === 'new' ? await api('POST', '/api/plans', body) : await api('POST', '/api/plans/' + S.form, body);
    toast(S.form === 'new' ? 'Plan added' : 'Plan saved');
    $('sheet').hidden = true; S.form = null; S.sel = r.plan.id; S.mode = '';
    if(S.view !== 'month' && S.view !== 'list' && (r.plan.end < range()[0] || r.plan.start > range()[1])) S.anchor = r.plan.start;
    await load();
    if(!wide()) openDetail(r.plan.id);
  }catch(e){ $('fErr').textContent = e.message; btn.disabled = false; }
}

/* ---------- events ---------- */
document.addEventListener('click', async e => {
  const t = e.target.closest('button, [data-id], [data-day], [data-close], .sheet-bg'); if(!t) return;
  if(t.dataset.close || t.classList.contains('sheet-bg')){ if(S.form){ S.form = null; $('sheet').hidden = true; if(!wide() && S.sel) openDetail(S.sel, false); } else closeSheet(); return; }
  if(t.dataset.v){ S.view = t.dataset.v; return load(); }
  if(t.dataset.step){ step(+t.dataset.step); return; }
  if(t.dataset.f !== undefined){ const f = t.dataset.f; if(!f) S.filter.clear(); else if(S.filter.has(f)) S.filter.delete(f); else S.filter.add(f); return render(); }
  if(t.dataset.day){ S.anchor = t.dataset.day; if(t.dataset.goday) S.view = 'day'; return load(); }
  if(t.dataset.id){ return openDetail(Number(t.dataset.id)); }
  if(t.dataset.status && S.mode === 'status'){
    try{ await api('POST', '/api/plans/' + S.sel + '/status', { status: t.dataset.status }); toast('Status changed'); S.mode = ''; await load(); if(!wide()) openDetail(S.sel); }catch(err){ toast(err.message); }
    return;
  }
  if(t.dataset.mode !== undefined && S.detail){ S.mode = S.mode === t.dataset.mode ? '' : t.dataset.mode; showBox(detailHtml()); if(S.mode === 'comment') setTimeout(() => $('cmText') && $('cmText').focus(), 30); return; }
  if(t.id === 'cmSend'){
    const body = $('cmText').value.trim(); if(!body) return toast('Write a comment first.');
    t.disabled = true;
    try{ await api('POST', '/api/plans/' + S.sel + '/comments', { body }); toast('Comment added'); S.mode = ''; await openDetail(S.sel, true); if(!wide()) showBox(detailHtml()); load(); }catch(err){ toast(err.message); t.disabled = false; }
    return;
  }
  if(t.id === 'bEdit' && S.detail){ return openForm(S.detail.plan); }
  if(t.id === 'fSave') return saveForm();
  if(t.id === 'bNew' || t.id === 'fab') return openForm(null);
  if(t.id === 'bToday'){ S.anchor = todayYmd(); return load(); }
  if(t.id === 'bPrev') return step(-1);
  if(t.id === 'bNext') return step(1);
});
$('dept').addEventListener('change', e => { S.dept = e.target.value; render(); });
function step(n){
  if(S.view === 'day') S.anchor = addDays(S.anchor, n);
  else if(S.view === 'week') S.anchor = addDays(S.anchor, 7 * n);
  else { const d = D(S.anchor.slice(0, 8) + '01'); d.setUTCMonth(d.getUTCMonth() + n); S.anchor = Y(d); }
  load();
}
let lastWide = wide();
window.addEventListener('resize', () => { if(wide() !== lastWide){ lastWide = wide(); closeSheet(); render(); if(S.sel && wide()) openDetail(S.sel, true); } });

if(!TOKEN) lock('Please sign in to the OPS app first, then open the Plans calendar again.');
else load();
