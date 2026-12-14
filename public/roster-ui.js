'use strict';
/* =========================================================
   3-Month Staff Roster — Phase 1 UI (2026-10)
   Takes over the SHIFTS tab ONLY when /api/roster/status says enabled.
   Otherwise the legacy Shifts screen in app.js renders exactly as before.
   Reuses app.js helpers: api, escapeHtml, showToast, State, App.
   Every rule is enforced again on the server.
========================================================= */
const RosterState = {
  edits: {}, sheet: null, review: false, reviewChecks: null, reason: 'Schedule update', sending: false,
  status: null, tried: false, view: 'month', dept: 'ALL', monthStart: null, weekStart: null,
  data: null, dataKey: null, me: null, changes: null, filter: 'OPEN', detail: null, note: '',
  draft: { id: null, reason: '', items: [], pick: { userId: '', date: '', preset: 'E', start: '15:00', end: '23:00' }, checks: null },
  error: null, busy: false,
  // Phase 2
  cov: null, rules: null, shiftTypes: null, override: '', hist: { userId: '', rows: null, staff: null },
  weekly: { userId: '', pattern: null, staff: null, result: null },
  staffForm: { rows: [{ dept: 'Reception', band: 'ANY', min: 1 }], note: '' },
};
const R_PRESETS = { M: ['07:00', '15:00'], E: ['15:00', '23:00'], N: ['23:00', '07:00'], D: ['07:00', '16:00'] };
const R_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// Leave / absence types (2026-11). The server sends the list in /api/roster/status; this copy is the fallback.
const R_LEAVE_FALLBACK = [
  ['ANNUAL', 'Annual Vacation', 'Vacation', '✈️'], ['SICK', 'Sick Leave', 'Sick', '🤒'], ['MEDICAL', 'Medical Leave', 'Medical', '⚕️'],
  ['EMERGENCY', 'Emergency Leave', 'Emergency', '⚠️'], ['EMERGENCY_VAC', 'Emergency Vacation', 'Emerg. Vac', '🚨'], ['UNPAID', 'Unpaid Leave', 'Unpaid', '⭕'],
  ['HAJJ', 'Hajj Leave', 'Hajj', '🕋'], ['MATERNITY', 'Maternity Leave', 'Maternity', '🤰'], ['PATERNITY', 'Paternity Leave (new baby)', 'Paternity', '👶'],
  ['MARRIAGE', 'Marriage Leave', 'Marriage', '💍'], ['BEREAVEMENT', 'Bereavement Leave', 'Bereavement', '🕊️'], ['EXAM', 'Exam Leave', 'Exam', '📚'],
  ['HOLIDAY', 'Public Holiday (Eid / National Day)', 'Holiday', '🎉'], ['TRIP', 'Business Trip / Training', 'Trip', '💼'], ['ABSENT', 'Absent', 'Absent', '❌'], ['OTHER', 'Other Leave', 'Other', '•'],
].map(([code, name, short, icon]) => ({ code, name, short, icon }));
function rLeaveTypes(){ return (RosterState.status && RosterState.status.leaveTypes) || R_LEAVE_FALLBACK; }
function rLeaveOf(name){ return name ? rLeaveTypes().find(t => t.name === name || t.code === name) || null : null; }
// Name of a leave cell: edits carry .category, live cells .label (the server hides the type from colleagues: "Away").
function rLeaveName(c){ return (c && (c.category || c.label)) || 'Leave'; }
function rLeaveIcon(c){ const t = rLeaveOf(rLeaveName(c)); return t ? t.icon : (rLeaveName(c) === 'Away' ? '' : '🌴'); }
const R_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

(function injectRosterCss(){
  const css = `
.rs-chip{display:inline-flex;align-items:center;justify-content:center;min-width:30px;height:22px;padding:0 4px;border-radius:5px;font:600 10.5px/1 ui-monospace,Menlo,monospace;white-space:nowrap}
.rs-M{background:#DCE9FF;color:#1B4C8F}.rs-E{background:#E7E1FA;color:#4A3A9C}.rs-N{background:#26304D;color:#E6EBFA}.rs-D{background:#DCF1E5;color:#1D6744}
.rs-OFF{color:#4B5563;background:#E5E7EB;border:1px solid #D1D5DB}
.rs-LEAVE{background:#F4C46B;color:#4A2F00}.rs-none{color:#b5bccb}
.rs-pend{outline:2px dashed #C77700;outline-offset:1px}
.rs-scroll{overflow-x:auto;-webkit-overflow-scrolling:touch;margin:0 -4px;padding:0 4px}
table.rs-grid{border-collapse:collapse;font-size:11px}
table.rs-grid th,table.rs-grid td{padding:3px 2px;text-align:center;border-bottom:1px solid #e6e9f0}
table.rs-grid th{font-size:10px;color:#6b7385;font-weight:600}
table.rs-grid th.we{color:#C9878F}
table.rs-grid th.today{color:#002E6D;text-decoration:underline}
table.rs-grid .nm{text-align:left;position:sticky;left:0;background:#fff;padding-right:8px;white-space:nowrap;font-size:12px;z-index:1}
table.rs-grid tr.dep td{background:#f2f4f8;text-align:left;font:600 10px ui-monospace,monospace;letter-spacing:.08em;text-transform:uppercase;color:#6b7385;padding:4px 6px}
table.rs-week .rs-chip{flex-direction:column;height:auto;min-height:34px;min-width:72px;padding:3px 5px;line-height:1.3}
.rs-note{font-size:12px;color:#5b6478;margin:6px 0}
.rs-banner{border-radius:8px;padding:8px 10px;font-size:12.5px;margin:8px 0}
.rs-warn{background:#FCEBD0;color:#8a5200}.rs-info{background:#eef1f7;color:#14213d}.rs-ok{background:#DDF2E7;color:#1E7F52}.rs-bad{background:#FBE0DE;color:#B8322B}
.rs-card{background:#fff;border:1px solid #e1e5ee;border-radius:10px;padding:10px 12px;margin:8px 0}
.rs-act{display:flex;gap:14px;align-items:center;cursor:pointer;border-color:#E3A64A;background:#FFF8EC;padding:14px}.rs-big{font:800 30px/1 system-ui,sans-serif;color:#8a5200;min-width:34px;text-align:center}
.rs-done{color:#1E7F52;background:#F1FAF5;border-color:#CFEBDC;font-weight:600;padding:14px}
.rs-tap{cursor:pointer}.rs-tap:active{background:#eef3ff}
td.rs-ed .rs-chip{outline:2.5px solid #002E6D;outline-offset:1px;box-shadow:0 0 0 4px #DCE6F7}
.rs-editbar{position:sticky;top:0;z-index:5;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;background:#FFF8EC;border:1px solid #E3A64A;border-radius:10px;padding:8px 10px;margin:6px 0;font-size:13px}
.rs-sheet-bg{position:fixed;inset:0;background:rgba(10,20,40,.35);z-index:1000}
.rs-sheet{position:fixed;left:0;right:0;bottom:0;z-index:1001;background:#fff;border-radius:16px 16px 0 0;padding:16px 16px 28px;box-shadow:0 -8px 30px rgba(0,0,0,.18);max-width:640px;margin:0 auto;max-height:88vh;overflow-y:auto}
.rs-opts{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.rs-opt{border:1.5px solid #d9dfea;background:#fff;border-radius:10px;padding:10px 4px;display:flex;flex-direction:column;align-items:center;gap:2px;font-size:12px;cursor:pointer}
.rs-opt b{font-size:15px}.rs-opt.on{border-color:#002E6D;background:#EEF3FF}
.rs-lopts{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
.rs-lopt{border:1.5px solid #ecd9b0;background:#FFF8EA;border-radius:10px;padding:6px 4px;display:flex;flex-direction:column;align-items:center;gap:2px;font-size:11px;line-height:1.2;text-align:center;cursor:pointer;color:#4A2F00}
.rs-lopt .rs-li{font-size:18px}.rs-lopt.on{border-color:#B7791F;background:#F4C46B}
@media (max-width:520px){.rs-lopts{grid-template-columns:repeat(3,1fr)}}
.rs-mc .rs-li{font-size:12px;line-height:1}
.rs-line{display:flex;justify-content:space-between;padding:7px 0;border-top:1px solid #f0f2f6;font-size:14px}
.rs-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.rs-pill{font:700 10.5px ui-monospace,monospace;padding:2px 7px;border-radius:999px;background:#eef1f7;color:#5b6478}
.rs-pill.w{background:#FCEBD0;color:#8a5200}.rs-pill.g{background:#DDF2E7;color:#1E7F52}.rs-pill.r{background:#FBE0DE;color:#B8322B}
.rs-in{border:1px solid #d9dfea;border-radius:8px;padding:7px 9px;font-size:13px;background:#fff;min-height:34px}
.rs-btn{border:1px solid #d9dfea;background:#fff;border-radius:8px;padding:7px 12px;font-weight:600;font-size:12.5px;cursor:pointer}
.rs-btn.pri{background:#002E6D;border-color:#002E6D;color:#fff}.rs-btn.ok{background:#1E7F52;border-color:#1E7F52;color:#fff}.rs-btn.bad{color:#B8322B;border-color:#B8322B}
.rs-btn[disabled]{opacity:.45;cursor:not-allowed}
.rs-diff{display:grid;grid-template-columns:1fr auto auto auto;gap:6px;align-items:center;font-size:12.5px;border:1px solid #e1e5ee;border-radius:8px;padding:6px 8px;margin:4px 0}
.rs-tl div{font-size:12.5px;padding:3px 0}
.rs-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px;margin:8px 0}
.rs-kpi{border:1px solid #e1e5ee;border-radius:10px;padding:8px 10px;background:#fff}
.rs-kpi b{display:block;font-size:22px;font-variant-numeric:tabular-nums}.rs-kpi span{font-size:11px;color:#5b6478}
.rs-cal{display:grid;grid-template-columns:repeat(7,1fr);gap:2px}
.rs-cal div{aspect-ratio:1;border-radius:3px;font:9.5px ui-monospace,monospace;display:flex;align-items:center;justify-content:center}
.rs-cal .h{aspect-ratio:auto;color:#8a92a6;font-size:9px}
.c-ok{background:#DDF2E7;color:#1E7F52}.c-tight{background:#FCEBD0;color:#8a5200}.c-short{background:#FBE0DE;color:#B8322B;font-weight:700}
.c-warn{background:#fff;color:#8a5200;box-shadow:inset 0 0 0 1.5px #E3A64A}.c-none{background:#eef1f7;color:#5b6478}.c-unknown{background:transparent;color:#c3c9d6}
.c-pend{text-decoration:underline dotted}
.rs-legend{display:flex;flex-direction:column;gap:6px;margin:6px 0 8px}
.rs-lgrp{display:flex;flex-wrap:wrap;gap:5px;align-items:center}.rs-lgh{font-size:12px;color:#14213d;min-width:92px;margin-inline-end:2px}.rs-lgh small{font-weight:600;color:#6b7385}
.rs-daysum{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 2px}.rs-daysum span{font-size:12px;font-weight:700;border-radius:999px;padding:3px 9px}
.rs-lg{display:inline-flex;align-items:center;gap:5px;border-radius:999px;padding:4px 9px;font-size:11.5px;font-weight:600;line-height:1.2;max-width:100%}
.rs-lg.rs-OFF,.rs-lg.rs-LEAVE{font-weight:600}
.rs-chip.rs-cust{background:#F4F5F8;color:#3b4252;box-shadow:inset 0 0 0 1px #c9cfdb}
table.rs-month .rs-mc{flex-direction:column;gap:1px;min-width:36px;height:30px;padding:0 2px;font:600 9.5px/1.05 system-ui,-apple-system,sans-serif;letter-spacing:-.01em}
table.rs-month .rs-mc.rs-OFF,table.rs-month .rs-mc.rs-LEAVE{font-size:9.5px}
table.rs-month th.rs-dh{cursor:pointer;padding:3px 1px;min-width:38px;border-radius:6px 6px 0 0;user-select:none}
table.rs-month th.rs-dh .wd{display:block;font-size:9.5px;font-weight:600}
table.rs-month th.rs-dh .dn{display:block;font-size:13px;font-weight:700;color:#14213d}
table.rs-month th.we{background:#FBF1F2}
table.rs-month th.we .wd,table.rs-month th.we .dn{color:#B4636E}
table.rs-month td.we{background:#FDF8F9}
table.rs-month th.today{background:#002E6D;text-decoration:none}
table.rs-month th.today .wd,table.rs-month th.today .dn{color:#fff}
table.rs-month td.today{background:#E6EEFB;box-shadow:inset 2px 0 0 #002E6D,inset -2px 0 0 #002E6D}
table.rs-month th.sel{outline:2px solid #E3A64A;outline-offset:-2px}
table.rs-month .nm{white-space:normal;min-width:96px;max-width:118px;vertical-align:middle;z-index:2}
table.rs-month thead .nm{z-index:3}
.rs-nmn{font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rs-usual{font-size:9.5px;color:#6b7385;line-height:1.2;margin-top:1px}
.rs-day{border-color:#9DB4DA;background:#F7FAFF}
.rs-day .rs-grp{display:flex;gap:8px;align-items:flex-start;padding:6px 0;border-top:1px solid #e6ebf3;font-size:13px}
.rs-day .rs-grp .rs-lg{flex-shrink:0}
.rs-day .rs-who{padding-top:3px;line-height:1.35;overflow-wrap:anywhere}`;
  const el = document.createElement('style'); el.textContent = css; document.head.appendChild(el);
})();

function rIso(d){ return d.toISOString().slice(0, 10); }
function rAdd(s, n){ return rIso(new Date(Date.parse(s + 'T00:00:00Z') + n * 86400000)); }
function rDow(s){ return new Date(s + 'T00:00:00Z').getUTCDay(); }
function rLabel(s){ const d = new Date(s + 'T00:00:00Z'); return R_DAYS[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + R_MON[d.getUTCMonth()]; }
function rCode(c){
  if(!c) return 'none';
  if(c.kind !== 'SHIFT') return c.kind;
  const p = Object.keys(R_PRESETS).find(k => R_PRESETS[k][0] === c.start && R_PRESETS[k][1] === c.end);
  return p || (Number(c.start.slice(0, 2)) >= 20 || Number(c.start.slice(0, 2)) < 4 ? 'N' : Number(c.start.slice(0, 2)) >= 12 ? 'E' : 'M');
}
function rChip(c, { times = false, pend = null } = {}){
  const k = rCode(c);
  const cls = 'rs-chip rs-' + k + (pend ? ' rs-pend' : '');
  const title = pend ? ' title="' + escapeHtml('Pending ' + pend.ref + ': → ' + (pend.kind === 'SHIFT' ? pend.start + '–' + pend.end : pend.kind)) + '"' : '';
  if(!c) return '<span class="' + cls + '">·</span>';
  if(c.kind === 'LEAVE'){ const t = rLeaveOf(rLeaveName(c)); return '<span class="' + cls + '" data-leave="' + escapeHtml(t ? t.code : '') + '"' + (title || ' title="' + escapeHtml(rLeaveName(c)) + '"') + '>' + escapeHtml((t ? t.icon + ' ' + t.short : rLeaveName(c))) + '</span>'; }
  if(c.kind === 'OFF') return '<span class="' + cls + '"' + title + '>OFF</span>';
  const lab = k + (k === 'N' ? '☾' : '');
  if(!times) return '<span class="' + cls + '"' + title + '>' + lab + '</span>';
  return '<span class="' + cls + '"' + title + '><span>' + lab + '</span><span style="font-weight:400">' + c.start + '→' + c.end + (c.overnight ? ' +1' : '') + '</span></span>';
}
/* ---------- Month view: readable shift names, 12-hour times and colours (display only) ---------- */
// 2026-11: three groups by START time — Morning (4AM–11:59AM), Evening (12PM–5:59PM), Night (6PM–3:59AM).
// The old "Day" name is gone: a 7AM–4PM shift is a Morning shift. Each group has its own colour family
// (Morning warm yellow, Evening orange, Night dark navy); every shift time inside it gets its own shade.
const R_NAMES = { M: 'Morning', D: 'Morning', E: 'Evening', N: 'Night' };
const R_GROUPS = [['M', 'Morning', '☀️'], ['E', 'Evening', '🌆'], ['N', 'Night', '🌙']];
const R_SHADES = {
  M: [['#FFF1B8', '#5C4500'], ['#FFE59A', '#5A3F00'], ['#FCEBC4', '#6B4A0C'], ['#FFF6D5', '#6E5300'], ['#F7DF8F', '#4F3B00'], ['#FFE8B3', '#6B4400'], ['#F3E6B5', '#544210'], ['#FFF0A3', '#584600'], ['#F9E2A8', '#5E4206'], ['#FCF2C9', '#5F4B08']],
  E: [['#FFDDC2', '#7F3410'], ['#FFCFAA', '#73300A'], ['#FDE3D2', '#8F2D12'], ['#FFC79E', '#6E2A04'], ['#FBD6BE', '#7E3F06'], ['#FFE8D6', '#8C3A14'], ['#F8C9AE', '#702810'], ['#FFD9B5', '#7F3B00'], ['#FCD0B8', '#7A2C0C'], ['#FFE1C9', '#84400E']],
  N: [['#26304D', '#E6EBFA'], ['#1E2A44', '#DCE4F7'], ['#2E2A55', '#E8E4FF'], ['#1E3A4C', '#DDEFF7'], ['#352A4A', '#EFE6FF'], ['#22323D', '#E3EEF5'], ['#2B2F3F', '#E9ECF5'], ['#18304A', '#D9E8F8']],
};
// 2026-12 (Owner): every Morning shift uses ONE colour (the first Morning shade) and every
// Evening shift uses ONE colour (the second Evening shade), so a group reads as one colour.
// Night keeps its navy shades.
const R_ONE = { M: R_SHADES.M[0], E: R_SHADES.E[1] };
function rMins(t){ return Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)); }
function r12(t){ let h = Number(t.slice(0, 2)); const m = t.slice(3, 5); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return h + (m !== '00' ? ':' + m : '') + ap; }
function rOrder(start){ return (rMins(start) - 240 + 1440) % 1440; } // the hotel day runs 04:00 → 03:59
function rFamily(start){
  const h = Number(start.slice(0, 2));
  return h >= 4 && h < 12 ? 'M' : h >= 12 && h < 18 ? 'E' : 'N';
}
// Every known shift definition (built-in presets + the server's shift types), keyed "start-end".
function rDefs(){
  const src = RosterState.shiftTypes || null, data = RosterState.data || null;
  if(RosterState._defs && RosterState._defsSrc === src && RosterState._defsData === data) return RosterState._defs;
  const map = {};
  const add = (start, end, dept) => {
    const key = start + '-' + end;
    if(!map[key]){
      const fam = rFamily(start), over = rMins(end) <= rMins(start);
      const times = r12(start) + '–' + r12(end) + (over ? ' (next day)' : '');
      const short = R_NAMES[fam] + ' ' + r12(start) + '–' + r12(end);
      map[key] = { key, start, end, fam, preset: !!Object.keys(R_PRESETS).find(k => R_PRESETS[k][0] === start && R_PRESETS[k][1] === end), name: R_NAMES[fam], short, times, label: short + (over ? ' (next day)' : ''), depts: {} };
    }
    if(dept) map[key].depts[dept] = true;
  };
  Object.keys(R_PRESETS).forEach(k => add(R_PRESETS[k][0], R_PRESETS[k][1], null));
  (src || []).forEach(t => { if(t && t.start && t.end) add(t.start, t.end, t.dept); });
  // 2026-11: every other shift time on the schedule gets its own colour too (no plain white "Other" boxes).
  if(data && data.cells) Object.keys(data.cells).forEach(u => Object.values(data.cells[u] || {}).forEach(c => { if(c && c.kind === 'SHIFT' && c.start && c.end) add(c.start, c.end, null); }));
  const dur = (x) => (rMins(x.end) - rMins(x.start) + 1440) % 1440;
  const list = Object.values(map).sort((a, b) => rOrder(a.start) - rOrder(b.start) || dur(a) - dur(b));
  const used = { M: 0, E: 0, N: 0 };
  list.forEach(x => { const c = R_ONE[x.fam] || R_SHADES[x.fam][used[x.fam]++ % R_SHADES[x.fam].length]; x.bg = c[0]; x.fg = c[1]; });
  RosterState._defs = { map, list }; RosterState._defsSrc = src; RosterState._defsData = data;
  return RosterState._defs;
}
function rDefOf(c){ return c && c.kind === 'SHIFT' ? rDefs().map[c.start + '-' + c.end] || null : null; }
function rShiftShort(c){ const df = rDefOf(c); return df ? df.short : r12(c.start) + '–' + r12(c.end); }
function rLegendChip(df, timesOnly){ return '<span class="rs-lg" data-shift="' + escapeHtml(df.name) + '" title="' + escapeHtml(df.label) + '" style="background:' + df.bg + ';color:' + df.fg + '">' + escapeHtml(timesOnly ? df.times : df.label) + '</span>'; }
function rMonthCell(c, pend){
  const k = rCode(c);
  const pc = pend ? ' rs-pend' : '';
  const ptip = pend ? 'Pending ' + pend.ref + ': → ' + (pend.kind === 'SHIFT' ? r12(pend.start) + '–' + r12(pend.end) : pend.kind) : '';
  const tip = (t) => (t || ptip) ? ' title="' + escapeHtml([t, ptip].filter(Boolean).join(' · ')) + '"' : '';
  if(!c) return '<span class="rs-chip rs-mc rs-none' + pc + '" data-code="none"' + tip('Outside the 3-month window') + '>·</span>';
  if(c.kind === 'LEAVE'){ const t = rLeaveOf(rLeaveName(c));
    return '<span class="rs-chip rs-mc rs-LEAVE' + pc + '" data-code="LEAVE" data-leave="' + escapeHtml(t ? t.code : '') + '"' + tip(rLeaveName(c)) + '>'
      + (t ? '<span class="rs-li">' + t.icon + '</span><span>' + escapeHtml(t.short) + '</span>' : 'Leave') + '</span>'; }
  if(c.kind === 'OFF') return '<span class="rs-chip rs-mc rs-OFF' + pc + '" data-code="OFF"' + tip('Day off') + '>OFF</span>';
  const df = rDefOf(c);
  return '<span class="rs-chip rs-mc rs-' + k + (df ? '' : ' rs-cust') + pc + '" data-code="' + k + '" data-shift="' + (df ? escapeHtml(df.name) : 'Other') + '"'
    + (df ? ' style="background:' + df.bg + ';color:' + df.fg + '"' : '') + tip(df ? df.label : 'Other time ' + r12(c.start) + '–' + r12(c.end))
    + '><span>' + r12(c.start) + '</span><span>' + r12(c.end) + '</span></span>';
}
// Legend: the shift types of the departments on screen (or the built-in presets), plus any other shift seen.
function rMonthLegendHtml(days){
  const d = RosterState.data; if(!d) return '';
  const defs = rDefs(); const depts = {}; d.staff.forEach(s => { depts[s.department] = true; });
  const show = {}; let custom = false, leave = false;
  const st = RosterState.shiftTypes || [];
  if(st.length) st.forEach(t => { if(depts[t.dept] && defs.map[t.start + '-' + t.end]) show[t.start + '-' + t.end] = true; });
  else Object.keys(R_PRESETS).forEach(k => { show[R_PRESETS[k][0] + '-' + R_PRESETS[k][1]] = true; });
  d.staff.forEach(s => days.forEach(day => {
    const c = (d.cells[s.id] || {})[day]; if(!c) return;
    if(c.kind === 'LEAVE') leave = true;
    else if(c.kind === 'SHIFT'){ const df = rDefOf(c); if(df) show[df.key] = true; else custom = true; }
  }));
  // One row per group (Morning / Evening / Night): the group name once, then its shift times.
  let h = '<div class="rs-legend" id="rsLegend">';
  R_GROUPS.forEach(([fam, name, icon]) => {
    const xs = defs.list.filter(x => show[x.key] && x.fam === fam); if(!xs.length) return;
    h += '<div class="rs-lgrp" data-group="' + name + '"><b class="rs-lgh">' + icon + ' ' + name + ' <small>' + xs.length + '</small></b>' + xs.map(x => rLegendChip(x, true)).join('') + '</div>';
  });
  h += '<div class="rs-lgrp" data-group="Other">';
  if(custom) h += '<span class="rs-lg rs-cust" data-shift="Other" style="background:#F4F5F8;color:#3b4252;box-shadow:inset 0 0 0 1px #c9cfdb">Other times (shown in the box)</span>';
  h += '<span class="rs-lg rs-OFF" data-shift="OFF">OFF · day off</span>';
  if(leave) h += '<span class="rs-lg rs-LEAVE" data-shift="Leave">Leave</span>';
  return h + '</div></div>';
}
// Most common shift for one person in the visible days.
function rUsualShift(userId, days){
  const d = RosterState.data; const cnt = {}; let best = null;
  days.forEach(day => { const c = (d.cells[userId] || {})[day]; if(!c || c.kind !== 'SHIFT') return;
    const k = c.start + '-' + c.end; cnt[k] = (cnt[k] || 0) + 1; if(!best || cnt[k] > cnt[best.k]) best = { k, c }; });
  return best;
}
/* Staff order in the grid (2026-11): inside each department, earliest start first
   (the hotel day runs 04:00 -> 03:59, so 7AM, 8AM, 9AM ... 11PM). With a date
   tapped, that day's start decides; otherwise the person's usual shift.
   OFF, then leave, then no schedule go last. Departments keep their order. */
function rSortKey(s, days){
  const d = RosterState.data, day = RosterState.dayPanel;
  const len = c => (rMins(c.end) - rMins(c.start) + 1440) % 1440;
  if(day && days.includes(day)){
    const c = (d.cells[s.id] || {})[day]; // saved schedule only, so rows do not jump while editing
    if(c && c.kind === 'SHIFT') return [0, rOrder(c.start), len(c)];
    return [!c ? 3 : c.kind === 'OFF' ? 1 : 2, 0, 0];
  }
  const b = rUsualShift(s.id, days);
  return b ? [0, rOrder(b.c.start), len(b.c)] : [1, 0, 0];
}
function rSortedStaff(days){
  const deps = [], by = {};
  RosterState.data.staff.forEach(s => { if(!by[s.department]){ by[s.department] = []; deps.push(s.department); } by[s.department].push(s); });
  const cmp = (a, b) => { for(let i = 0; i < 3; i++) if(a.k[i] !== b.k[i]) return a.k[i] - b.k[i]; return String(a.s.name).localeCompare(String(b.s.name)); };
  return deps.flatMap(dep => by[dep].map(s => ({ s, k: rSortKey(s, days) })).sort(cmp).map(x => x.s));
}
function rUsualHtml(userId, days){
  const best = rUsualShift(userId, days);
  return '<div class="rs-usual">' + (best ? 'Usually ' + escapeHtml(rShiftShort(best.c)).replace(/ (\S+–\S+)$/, ' <span style="white-space:nowrap">$1</span>') : 'No shifts in this view') + '</div>';
}
// "Who works on <day>" card, grouped by shift in time order.
function rDayPanelHtml(){
  const day = RosterState.dayPanel, d = RosterState.data; if(!day || !d) return '';
  const groups = {};
  d.staff.forEach(s => {
    const c = (d.cells[s.id] || {})[day];
    let g;
    if(!c) g = { key: 'zz-none', order: 3e4, label: 'Not scheduled', cls: 'rs-none', style: 'background:#f2f4f8;color:#6b7385' };
    else if(c.kind === 'OFF') g = { key: 'zx-off', order: 1e4, label: 'OFF', cls: 'rs-OFF' };
    else if(c.kind === 'LEAVE'){ const t = rLeaveOf(rLeaveName(c)); g = t ? { key: 'zy-leave-' + t.code, order: 2e4 + rLeaveTypes().indexOf(t), label: t.icon + ' ' + t.name, cls: 'rs-LEAVE' } : { key: 'zy-leave', order: 2e4 + 99, label: 'Leave', cls: 'rs-LEAVE' }; }
    else { const df = rDefOf(c); g = df ? { key: df.key, order: rOrder(df.start) + ((rMins(df.end) - rMins(df.start) + 1440) % 1440) / 1e4, label: df.label, df }
      : { key: c.start + '-' + c.end, order: rOrder(c.start) + ((rMins(c.end) - rMins(c.start) + 1440) % 1440) / 1e4, label: 'Other ' + r12(c.start) + '–' + r12(c.end) + (rMins(c.end) <= rMins(c.start) ? ' (next day)' : ''), cls: 'rs-cust', style: 'background:#F4F5F8;color:#3b4252;box-shadow:inset 0 0 0 1px #c9cfdb' }; }
    (groups[g.key] = groups[g.key] || Object.assign({ names: [] }, g)).names.push(s.name);
  });
  const list = Object.values(groups).sort((a, b) => a.order - b.order);
  let h = '<div class="rs-card rs-day" id="rsDayPanel" data-day="' + day + '"><div class="rs-row" style="justify-content:space-between;flex-wrap:nowrap"><b style="font-size:14px">Who works on ' + rLabel(day) + (day === d.today ? ' · today' : '') + '</b><button class="rs-btn" aria-label="Close" onclick="App.rDayPanel(null)">✕</button></div>';
  if(!list.length) h += '<div class="rs-note">Nobody in this department.</div>';
  // How many people per group that day.
  const cnt = { M: 0, E: 0, N: 0, OFF: 0 };
  list.forEach(g => { if(g.df) cnt[g.df.fam] += g.names.length; else if(g.cls === 'rs-OFF') cnt.OFF += g.names.length; });
  if(list.length) h += '<div class="rs-daysum" id="rsDaySum">' + R_GROUPS.map(([f, name, icon]) => '<span data-group="' + name + '" style="background:' + (R_ONE[f] || R_SHADES[f][0])[0] + ';color:' + (R_ONE[f] || R_SHADES[f][0])[1] + '">' + icon + ' ' + name + ' ' + cnt[f] + '</span>').join('') + '<span class="rs-OFF" data-group="OFF">OFF ' + cnt.OFF + '</span></div>';
  list.forEach(g => {
    const chip = g.df ? rLegendChip(g.df) : '<span class="rs-lg ' + (g.cls || '') + '" data-shift="' + escapeHtml(g.label) + '"' + (g.style ? ' style="' + g.style + '"' : '') + '>' + escapeHtml(g.label) + '</span>';
    h += '<div class="rs-grp" data-group="' + escapeHtml(g.df ? g.df.name : g.label) + '">' + chip + '<span class="rs-who">' + g.names.map(escapeHtml).join(', ') + '</span></div>';
  });
  return h + '</div>';
}
function rStatusPill(s){
  const m = { DRAFT: '', PENDING_ACCOUNTS: 'w', PENDING_OWNER: 'w', APPROVED: 'g', REJECTED: 'r', STALE: 'r', WITHDRAWN: '' };
  return '<span class="rs-pill ' + (m[s] || '') + '">' + escapeHtml(s.replace('_', ' ')) + '</span>';
}

// Called first thing in app.js renderShiftsScreen().
function rosterTakesOver(){
  // Re-check every 20 s while off (see leave2TakesOver).
  if(!RosterState.tried || (!(RosterState.status && RosterState.status.enabled) && Date.now() - (RosterState.checkedAt || 0) > 20000)){
    RosterState.tried = true; RosterState.checkedAt = Date.now();
    api('GET', '/api/roster/status').then(s => { RosterState.status = s; if(s.perms && s.perms.privileged) RosterState.view = 'dashboard'; if(s.enabled && State.activeTab === 'shifts') renderShiftsScreen(); }).catch(() => {});
  }
  return !!(RosterState.status && RosterState.status.enabled);
}

async function rLoad(force){
  const st = RosterState.status; const v = RosterState.view;
  if(!RosterState.monthStart){ const t = st.today; RosterState.monthStart = t.slice(0, 8) + '01'; RosterState.weekStart = rAdd(t, -rDow(t)); }
  try{
    if((v === 'month' || v === 'week') && st.perms.edit && !RosterState.shiftTypes) RosterState.shiftTypes = (await api('GET', '/api/roster/shift-types')).shiftTypes;
    // Month view names its colours from the shift types; anyone may read them. Falls back to the built-in presets.
    if(v === 'month' && !RosterState.shiftTypes){ try{ RosterState.shiftTypes = (await api('GET', '/api/roster/shift-types')).shiftTypes; }catch(e){ RosterState.shiftTypes = null; } }
    if(v === 'month' || v === 'week'){
      let from, to;
      if(v === 'month'){ from = RosterState.monthStart < st.today ? st.today : RosterState.monthStart; const d = new Date(from + 'T00:00:00Z'); to = rIso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))); }
      else { from = RosterState.weekStart; to = rAdd(from, 6); }
      const key = v + (v === 'month' ? RosterState.monthStart : RosterState.weekStart) + RosterState.dept;
      if(force || RosterState.dataKey !== key){ RosterState.data = await api('GET', '/api/roster?from=' + from + '&to=' + to + '&dept=' + encodeURIComponent(RosterState.dept)); RosterState.dataKey = key; }
    } else if(v === 'me'){
      if(force || !RosterState.me) RosterState.me = await api('GET', '/api/roster/me?from=' + st.today + '&to=' + rAdd(st.today, 41));
    } else if(v === 'proposals'){
      if(force || !RosterState.changes){ const r = await api('GET', '/api/roster/changes'); RosterState.changes = r.changes; }
    } else if(v === 'dashboard'){
      if(force || !RosterState.cov) RosterState.cov = await api('GET', '/api/roster/coverage?from=' + st.today + '&to=' + st.horizonEnd);
    } else if(v === 'staffing'){
      if(force || !RosterState.rules){ RosterState.rules = (await api('GET', '/api/roster/staffing')).rules; RosterState.shiftTypes = (await api('GET', '/api/roster/shift-types')).shiftTypes; }
    } else if(v === 'weekly'){
      const w = RosterState.weekly;
      if(!w.staff) w.staff = (await api('GET', '/api/roster?from=' + st.today + '&to=' + st.today)).staff;
      if(w.userId && !w.pattern) w.pattern = (await api('GET', '/api/roster/weekly/' + encodeURIComponent(w.userId))).pattern;
    } else if(v === 'history'){
      const hs = RosterState.hist;
      if(!hs.staff) hs.staff = (await api('GET', '/api/roster?from=' + st.today + '&to=' + st.today)).staff;
      if(hs.userId && !hs.rows) hs.rows = (await api('GET', '/api/roster/history?userId=' + encodeURIComponent(hs.userId))).history;
    } else if(v === 'new'){
      if(!RosterState.shiftTypes) RosterState.shiftTypes = (await api('GET', '/api/roster/shift-types')).shiftTypes;
      if(!RosterState.data || RosterState.dataKey !== 'staff'){ RosterState.data = await api('GET', '/api/roster?from=' + st.today + '&to=' + st.today); RosterState.dataKey = 'staff'; }
    }
    RosterState.error = null;
  }catch(e){ RosterState.error = e.message; }
}

function renderRosterScreen(force){
  const main = document.getElementById('mainArea');
  const ae = document.activeElement;
  // Don't wipe a form the user is typing in when the app's periodic refresh re-renders.
  if(!force && ae && main.contains(ae) && /INPUT|TEXTAREA|SELECT/.test(ae.tagName) && ['new', 'detail', 'staffing'].includes(RosterState.view)) return;
  if(!force && (RosterState.sheet || RosterState.review)) return;
  const st = RosterState.status, p = st.perms;
  let h = '<div class="section-title" style="margin-top:4px;">Schedule · 3 months</div>';
  h += '<div class="filter-scroll">';
  // Management sees 3 main tabs + "More"; the rest stays one tap away so the screen is not crowded.
  let tabs = [['month', 'Month'], ['week', 'Week'], ['me', 'My schedule']];
  const more = [['week', 'Week'], ['me', 'My schedule'], ['staffing', 'Staffing'], ['history', 'History']];
  if(p.ownerDirect) more.push(['weekly', 'Weekly schedule']);
  if(p.privileged){
    tabs = [['dashboard', 'Overview'], ['month', 'Month'], ['proposals', 'Approvals']];
    if(more.some(([k]) => k === RosterState.view)) RosterState.showMore = true;
  }
  tabs.forEach(([k, l]) => { h += '<button class="filter-chip' + (RosterState.view === k ? ' active' : '') + '" onclick="App.rView(\'' + k + '\')">' + l + '</button>'; });
  if(p.privileged) h += '<button class="filter-chip' + (RosterState.showMore ? ' active' : '') + '" onclick="App.rToggleMore()">More ' + (RosterState.showMore ? '▴' : '▾') + '</button>';
  h += '</div>';
  if(p.privileged && RosterState.showMore){
    h += '<div class="filter-scroll" style="margin-top:6px">';
    more.forEach(([k, l]) => { h += '<button class="filter-chip' + (RosterState.view === k ? ' active' : '') + '" style="font-size:12px" onclick="App.rView(\'' + k + '\')">' + l + '</button>'; });
    h += '</div>';
  }
  if(p.edit && !['month', 'week'].includes(RosterState.view)) h += '<button class="rs-btn pri" style="width:100%;margin:8px 0 2px;padding:10px" onclick="App.rStartEdit()">✎ Edit schedule</button>';
  if(RosterState.error) h += '<div class="rs-banner rs-bad">' + escapeHtml(RosterState.error) + '</div>';
  const v = RosterState.view;
  if(v === 'month') h += rMonthHtml();
  else if(v === 'week') h += rWeekHtml();
  else if(v === 'me') h += rMeHtml();
  else if(v === 'proposals') h += rProposalsHtml();
  else if(v === 'detail') h += rDetailHtml();
  else if(v === 'new') h += rDraftHtml();
  else if(v === 'dashboard') h += rDashHtml();
  else if(v === 'staffing') h += rStaffingHtml();
  else if(v === 'history') h += rHistoryHtml();
  else if(v === 'weekly') h += rWeeklyHtml();
  if(v === 'month' || v === 'week') h += rSheetHtml() + rReviewHtml();
  // Keep the sideways scroll of the Month / Week grid when the screen is re-drawn
  // (the app refreshes every few seconds, and tapping a day re-draws too). It resets
  // only when the user changes view or moves to another month / week (2026-12).
  const scrollKey = v + '|' + (v === 'month' ? RosterState.monthStart : v === 'week' ? RosterState.weekStart : '');
  const keep = [...main.querySelectorAll('.rs-scroll')].map(e => e.scrollLeft);
  const sameView = RosterState._scrollKey === scrollKey;
  RosterState._scrollKey = scrollKey;
  main.innerHTML = h;
  if(sameView) main.querySelectorAll('.rs-scroll').forEach((e, i) => { if(keep[i]) e.scrollLeft = keep[i]; });
  if(!RosterState.busy && rNeedsLoad()){ RosterState.busy = true; rLoad().finally(() => { RosterState.busy = false; if(State.activeTab === 'shifts') renderRosterScreen(true); }); }
}
function rNeedsLoad(){
  const v = RosterState.view;
  if(v === 'month' || v === 'week'){ return !RosterState.data || !RosterState.monthStart || RosterState.dataKey !== (v + (v === 'month' ? RosterState.monthStart : RosterState.weekStart) + RosterState.dept); }
  if(v === 'me') return !RosterState.me;
  if(v === 'proposals') return !RosterState.changes;
  if(v === 'new') return !RosterState.data || RosterState.dataKey !== 'staff' || !RosterState.shiftTypes;
  if(v === 'dashboard') return !RosterState.cov;
  if(v === 'staffing') return !RosterState.rules;
  if(v === 'history') return !RosterState.hist.staff || (RosterState.hist.userId && !RosterState.hist.rows);
  if(v === 'weekly') return !RosterState.weekly.staff || (RosterState.weekly.userId && !RosterState.weekly.pattern);
  return false;
}

function rDeptChips(){
  const p = RosterState.status.perms;
  if(!p.privileged) return '<div class="rs-note">Your department · read only 🔒</div>';
  let h = '<div class="filter-scroll">';
  ['ALL'].concat(RosterState.status.depts).forEach(d => { h += '<button class="filter-chip' + (RosterState.dept === d ? ' active' : '') + '" onclick="App.rDept(\'' + escapeHtml(d) + '\')">' + (d === 'ALL' ? 'All' : escapeHtml(d)) + '</button>'; });
  return h + '</div>';
}
function rGrid(days, { times = false, month = false } = {}){
  const d = RosterState.data; if(!d) return '<div class="rs-note">Loading…</div>';
  const pend = d.pending || {};
  const chip = (c, pp) => month ? rMonthCell(c, pp) : rChip(c, { times, pend: pp });
  let h = '<div class="rs-scroll"><table class="rs-grid' + (times ? ' rs-week' : '') + (month ? ' rs-month' : '') + '"><thead><tr><th class="nm"></th>';
  days.forEach(s => { const w = rDow(s); const cls = (w === 5 || w === 6 ? 'we' : '') + (s === d.today ? ' today' : '');
    if(month) h += '<th class="rs-dh ' + cls + (RosterState.dayPanel === s ? ' sel' : '') + '" data-day="' + s + '" title="Who works on ' + rLabel(s) + '" onclick="App.rDayPanel(\'' + s + '\')"><span class="wd">' + R_DAYS[w] + '</span><span class="dn">' + Number(s.slice(8)) + '</span></th>';
    else h += '<th class="' + cls + '">' + R_DAYS[w].slice(0, times ? 3 : 1) + '<br>' + Number(s.slice(8)) + '</th>'; });
  h += '</tr></thead><tbody>';
  let dep = null;
  rSortedStaff(days).forEach(s => {
    if(s.department !== dep){ dep = s.department; h += '<tr class="dep"><td colspan="' + (days.length + 1) + '">' + escapeHtml(dep) + '</td></tr>'; }
    h += month ? '<tr><td class="nm"><div class="rs-nmn">' + escapeHtml(s.name) + '</div>' + rUsualHtml(s.id, days) + '</td>' : '<tr><td class="nm">' + escapeHtml(s.name) + '</td>';
    days.forEach(day => {
      const c = (d.cells[s.id] || {})[day]; const pp = (pend[s.id] || {})[day];
      const ed = RosterState.edits[s.id + '|' + day];
      const w = rDow(day); const mc = month ? ((w === 5 || w === 6) ? ' we' : '') + (day === d.today ? ' today' : '') : '';
      if(rCanEdit(day, s.department)) h += '<td class="rs-tap' + (ed ? ' rs-ed' : '') + mc + '" onclick="App.rEditCell(\'' + escapeHtml(s.id) + '\',\'' + day + '\')">' + chip(ed || c, ed ? null : pp) + '</td>';
      else h += '<td' + (mc ? ' class="' + mc.trim() + '"' : '') + '>' + chip(c, pp) + '</td>';
    });
    h += '</tr>';
  });
  return h + '</tbody></table></div>';
}
/* ---------- Manager edit mode: tap cells, then send all changes to the Owner in one go ----------
   Owner direct change (2026-11): the Owner (final approver) uses the same edit mode; saving applies at once.
   A proposer who is not the Manager may only edit staff of their own department (perms.editDepts). */
function rDirect(){ const st = RosterState.status; return !!(st && st.perms.ownerDirect); }
function rCanEditDept(dept){ const p = RosterState.status.perms; return !p.editDepts || p.editDepts.includes(dept); }
function rCanEdit(day, dept){ const st = RosterState.status; return !!(st && st.perms.edit && day >= st.today && day <= st.horizonEnd && (dept === undefined || rCanEditDept(dept))); }
function rEditCount(){ return Object.keys(RosterState.edits).length; }
function rSame(a, b){ return a && b && a.kind === b.kind && (a.kind !== 'SHIFT' || (a.start === b.start && a.end === b.end)) && (a.kind !== 'LEAVE' || rLeaveName(a) === rLeaveName(b)); }
function rStaffOf(id){ return ((RosterState.data && RosterState.data.staff) || []).find(x => x.id === id); }
function rEditBarHtml(){
  const p = RosterState.status.perms;
  if(!p.edit) return '';
  const n = rEditCount(), direct = rDirect();
  const scope = p.editDepts ? ' You can change ' + escapeHtml(p.editDepts.join(', ')) + ' staff only.' : '';
  if(!n) return '<div class="rs-banner rs-info" id="rsEditHint" style="margin:6px 0">✎ Tap any day to change a shift. ' + (direct ? 'When you are done, save: as Owner your changes apply immediately (no approval step).' : 'When you are done, send all changes to the Owner in one go.') + scope + '</div>';
  return '<div class="rs-editbar"><span>✎ <b>' + n + '</b> change' + (n > 1 ? 's' : '') + ' not ' + (direct ? 'saved' : 'sent') + ' yet</span><span class="rs-row"><button class="rs-btn" onclick="App.rClearEdits()">Clear</button><button class="rs-btn pri" onclick="App.rOpenReview()">' + (direct ? 'Review &amp; save ›' : 'Review &amp; send ›') + '</button></span></div>';
}
function rSheetHtml(){
  const sh = RosterState.sheet; if(!sh) return '';
  const s = rStaffOf(sh.userId) || { name: sh.userId, department: '' };
  const cur = ((RosterState.data.cells[sh.userId] || {})[sh.date]) || null;
  const ed = RosterState.edits[sh.userId + '|' + sh.date];
  const types = (RosterState.shiftTypes || []).filter(t => t.dept === s.department);
  const opts = types.length ? types.map(t => ({ label: t.code, start: t.start, end: t.end })) : Object.keys(R_PRESETS).map(k => ({ label: k, start: R_PRESETS[k][0], end: R_PRESETS[k][1] }));
  const now = ed || cur;
  let h = '<div class="rs-sheet-bg" onclick="App.rCloseSheet()"></div><div class="rs-sheet">';
  h += '<div class="rs-row" style="justify-content:space-between"><b style="font-size:15px">' + escapeHtml(s.name) + '</b><button class="rs-btn" onclick="App.rCloseSheet()">✕</button></div>';
  h += '<div class="rs-note" style="margin:2px 0 10px">' + rLabel(sh.date) + ' · now: <b>' + (cur ? rFmt(cur) : '—') + '</b>' + (ed ? ' → <b style="color:#002E6D">' + rFmt(ed) + '</b>' : '') + '</div>';
  if(cur && cur.kind === 'LEAVE' && cur.locked){ h += '<div class="rs-banner rs-warn">This day is approved leave from a leave request and cannot be changed here.</div></div>'; return h; }
  h += '<div class="rs-opts">';
  opts.forEach(o => { const on = now && now.kind === 'SHIFT' && now.start === o.start && now.end === o.end;
    h += '<button class="rs-opt' + (on ? ' on' : '') + '" onclick="App.rSetCell({kind:\'SHIFT\',start:\'' + o.start + '\',end:\'' + o.end + '\'})"><b>' + escapeHtml(o.label) + '</b><span>' + o.start + '–' + o.end + '</span></button>'; });
  h += '<button class="rs-opt' + (now && now.kind === 'OFF' ? ' on' : '') + '" onclick="App.rSetCell({kind:\'OFF\'})"><b>OFF</b><span>day off</span></button></div>';
  const cs = (now && now.kind === 'SHIFT') ? now : { start: '', end: '' };
  h += '<div class="rs-note" style="margin-top:12px">Other time</div><div class="rs-row"><input id="rsCS" type="time" class="rs-in" value="' + cs.start + '"> – <input id="rsCE" type="time" class="rs-in" value="' + cs.end + '"><button class="rs-btn pri" onclick="App.rSetCustom()">Set</button></div>';
  // Leave / absence (2026-11): pick a type, then the last day (one day by default).
  const lv = sh.leave || null, end = RosterState.status.horizonEnd;
  h += '<div class="rs-note" style="margin-top:14px">Leave / absence</div><div class="rs-lopts">';
  rLeaveTypes().forEach(t => { const on = lv ? lv === t.code : (now && now.kind === 'LEAVE' && rLeaveName(now) === t.name);
    h += '<button class="rs-lopt' + (on ? ' on' : '') + '" data-leave="' + t.code + '" onclick="App.rPickLeave(\'' + t.code + '\')"><span class="rs-li">' + t.icon + '</span><span>' + escapeHtml(t.name) + '</span></button>'; });
  h += '</div>';
  if(lv){ const t = rLeaveOf(lv);
    h += '<div class="rs-card" id="rsLeaveRange" style="margin-top:8px"><b>' + t.icon + ' ' + escapeHtml(t.name) + '</b>'
      + '<div class="rs-row" style="margin-top:6px;align-items:center;gap:6px"><span>From <b>' + rLabel(sh.date) + '</b> to</span>'
      + '<input id="rsLto" type="date" class="rs-in" style="width:auto" min="' + sh.date + '" max="' + end + '" value="' + escapeHtml(sh.leaveTo || sh.date) + '" onchange="RosterState.sheet.leaveTo=this.value">'
      + '<button class="rs-btn pri" id="rsLset" onclick="App.rSetLeave()">Set leave</button></div>'
      + '<div class="rs-note">Up to ' + rLabel(end) + ' (end of the 3-month schedule). Only marks the schedule; leave balances are not changed.</div></div>';
  }
  if(ed) h += '<button class="rs-btn bad" style="width:100%;margin-top:12px" onclick="App.rSetCell(null)">Undo this change</button>';
  return h + '</div>';
}
function rReviewHtml(){
  if(!RosterState.review) return '';
  const r = RosterState.reviewChecks;
  const list = Object.values(RosterState.edits).sort((a, b) => (a.date + a.userId).localeCompare(b.date + b.userId));
  let h = '<div class="rs-sheet-bg" onclick="App.rCloseReview()"></div><div class="rs-sheet" style="max-height:85vh;overflow:auto">';
  const direct = rDirect();
  h += '<div class="rs-row" style="justify-content:space-between"><b style="font-size:15px">' + (direct ? 'Apply ' : 'Send ') + list.length + ' change' + (list.length > 1 ? 's' : '') + (direct ? ' now' : ' to the Owner') + '</b><button class="rs-btn" onclick="App.rCloseReview()">✕</button></div>';
  list.forEach(e => {
    const s = rStaffOf(e.userId); const cur = (RosterState.data.cells[e.userId] || {})[e.date];
    const errs = r ? r.errors.filter(x => x.userId === e.userId && x.date === e.date) : [];
    h += '<div class="rs-diff"><span>' + escapeHtml(s ? s.name : e.userId) + ' · ' + rLabel(e.date) + '</span><span class="rs-chip rs-' + rCode(cur) + '">' + (cur ? rFmt(cur) : '—') + '</span><span>→</span><span class="rs-chip rs-' + rCode(e) + '">' + rFmt(e) + '</span></div>';
    errs.forEach(x => { h += '<div class="rs-banner rs-bad" style="margin:2px 0 6px">✗ ' + escapeHtml(x.message) + ' <a href="#" onclick="event.preventDefault();App.rCloseReview();App.rEditCell(\'' + escapeHtml(e.userId) + '\',\'' + e.date + '\')">Fix</a></div>'; });
  });
  if(r){
    const other = r.errors.filter(x => !x.userId);
    other.forEach(x => { h += '<div class="rs-banner rs-bad">✗ ' + escapeHtml(x.message) + '</div>'; });
    if(r.needsOverride && direct) h += '<div class="rs-banner rs-bad" style="margin-top:8px">Staffing falls below an approved minimum. You may apply it only with a staffing override and a reason (recorded in the audit log).</div><textarea id="rsOverride" class="rs-in" style="width:100%" rows="2" placeholder="Override reason (required)" oninput="RosterState.override=this.value">' + escapeHtml(RosterState.override) + '</textarea>';
    else if(r.needsOverride) h += '<div class="rs-banner rs-warn">Staffing falls below an approved minimum. You can still send it; the Owner decides.</div>';
    r.warnings.slice(0, 5).forEach(x => { h += '<div class="rs-banner rs-warn">! ' + escapeHtml(x.message) + '</div>'; });
  } else h += '<div class="rs-note">Checking…</div>';
  h += '<div class="rs-note" style="margin-top:10px">' + (direct ? 'Reason (kept in the change record)' : 'Reason (the Owner will see this)') + '</div><textarea id="rsReason" class="rs-in" style="width:100%" rows="2" oninput="RosterState.reason=this.value">' + escapeHtml(RosterState.reason) + '</textarea>';
  const blocked = !r || (r.errors.length && !r.needsOverride) || RosterState.sending;
  h += '<button id="rsSend" class="rs-btn pri" style="width:100%;margin-top:10px;padding:12px;font-size:14px" ' + (blocked ? 'disabled' : '') + ' onclick="App.rSendEdits()">' + (RosterState.sending ? (direct ? 'Saving…' : 'Sending…') : (direct ? (r && r.needsOverride ? 'Apply now with staffing override' : 'Apply now · no approval needed') : 'Send to Owner for approval')) + '</button>';
  if(r && r.errors.length && !r.needsOverride) h += '<div class="rs-note">Fix the red items first.</div>';
  return h + '</div>';
}

function rMonthHtml(){
  const ms = RosterState.monthStart; if(!ms) return '<div class="rs-note">Loading…</div>';
  const d = new Date(ms + 'T00:00:00Z'); const n = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  const today = RosterState.status.today;
  // The roster starts today: past days of the current month are not shown.
  const days = []; for(let i = 0; i < n; i++){ const x = rAdd(ms, i); if(x >= today) days.push(x); }
  let h = '<div class="rs-row" style="justify-content:space-between;margin:6px 0"><button class="rs-btn" ' + (ms <= today ? 'disabled' : '') + ' onclick="App.rMonth(-1)">‹</button><b>' + R_MON[d.getUTCMonth()] + ' ' + d.getUTCFullYear() + (ms < today ? ' · from today' : '') + '</b><button class="rs-btn" ' + (rAdd(ms, n) > RosterState.status.horizonEnd ? 'disabled' : '') + ' onclick="App.rMonth(1)">›</button></div>';
  if(!days.length) return h + '<div class="rs-note">This month is in the past.</div>';
  if(RosterState.dayPanel && !days.includes(RosterState.dayPanel)) RosterState.dayPanel = null;
  h += rDeptChips() + rMonthLegendHtml(days) + rEditBarHtml() + rDayPanelHtml() + rGrid(days, { month: true });
  h += '<div class="rs-note">Tap a date to see who works that day. "·" = outside the 3-month window' + (RosterState.status.perms.privileged ? ' · dashed outline = change waiting for approval (current shift shown)' : '') + '</div>';
  return h;
}
function rWeekHtml(){
  const ws = RosterState.weekStart; if(!ws) return '<div class="rs-note">Loading…</div>';
  const days = []; for(let i = 0; i < 7; i++) days.push(rAdd(ws, i));
  let h = '<div class="rs-row" style="justify-content:space-between;margin:6px 0"><button class="rs-btn" onclick="App.rWeek(-1)">‹</button><b>' + rLabel(ws) + ' – ' + rLabel(days[6]) + '</b><button class="rs-btn" onclick="App.rWeek(1)">›</button></div>';
  return h + rDeptChips() + rEditBarHtml() + rGrid(days, { times: true });
}
function rMeHtml(){
  const m = RosterState.me; if(!m) return '<div class="rs-note">Loading…</div>';
  let h = '<div class="rs-banner rs-info">🔒 Read only. Only management can change schedules, and every change needs the Owner\'s approval.</div>';
  m.days.forEach(x => {
    h += '<div class="rs-card rs-row" style="justify-content:space-between;margin:5px 0;' + (x.date === m.today ? 'border-color:#345CA5' : '') + '"><span>' + rLabel(x.date) + (x.date === m.today ? ' · <b>today</b>' : '') + '</span>'
      + (x.kind === 'SHIFT' ? '<span style="font-family:ui-monospace,monospace">' + x.start + '–' + x.end + (x.overnight ? ' (+1)' : '') + ' ' + rChip(x) + '</span>' : rChip(x)) + '</div>';
  });
  if(!m.days.length) h += '<div class="rs-note">No roster days yet.</div>';
  return h;
}
function rProposalsHtml(){
  const list = RosterState.changes; if(!list) return '<div class="rs-note">Loading…</div>';
  const f = RosterState.filter;
  let h = '<div class="filter-scroll">';
  [['OPEN', 'Open'], ['MINE', 'Needs me'], ['DONE', 'Closed']].forEach(([k, l]) => { h += '<button class="filter-chip' + (f === k ? ' active' : '') + '" onclick="App.rFilter(\'' + k + '\')">' + l + '</button>'; });
  h += '</div>';
  const rows = list.filter(c => f === 'MINE' ? c.myTurn : f === 'OPEN' ? ['DRAFT', 'PENDING_ACCOUNTS', 'PENDING_OWNER'].includes(c.status) : !['DRAFT', 'PENDING_ACCOUNTS', 'PENDING_OWNER'].includes(c.status));
  if(!rows.length) h += '<div class="rs-note">Nothing here.</div>';
  rows.forEach(c => {
    h += '<div class="rs-card" style="cursor:pointer" onclick="App.rOpen(' + c.id + ')"><div class="rs-row" style="justify-content:space-between"><b>' + escapeHtml(c.ref) + ' · rev ' + c.revision + '</b>' + (c.urgent && ['PENDING_ACCOUNTS', 'PENDING_OWNER'].includes(c.status) ? '<span class="rs-pill r">URGENT</span> ' : '') + (c.myTurn ? '<span class="rs-pill w">YOUR TURN</span>' : rStatusPill(c.status)) + '</div>'
      + '<div style="font-size:12.5px">' + escapeHtml(c.reason) + '</div><div class="rs-note">' + c.itemCount + ' day(s) · by ' + escapeHtml(c.proposer.name) + '</div></div>';
  });
  return h;
}
function rFmt(o){ if(o.kind === 'LEAVE'){ const ic = rLeaveIcon(o); return (ic ? ic + ' ' : '') + escapeHtml(rLeaveName(o)); } return o.kind === 'SHIFT' ? o.start + '–' + o.end : (o.kind || '—'); }
function rDetailHtml(){
  const c = RosterState.detail; if(!c) return '<div class="rs-note">Loading…</div>';
  const p = RosterState.status.perms, me = State.me.id;
  let h = '<div class="rs-row" style="justify-content:space-between"><button class="rs-btn" onclick="App.rView(\'proposals\')">‹ Proposals</button>' + rStatusPill(c.status) + '</div>';
  h += '<div class="rs-card"><b>' + escapeHtml(c.ref) + ' · revision ' + c.revision + '</b><div style="font-size:13px;margin-top:4px">' + escapeHtml(c.reason) + '</div><div class="rs-note">Proposed by ' + escapeHtml(c.proposer.name) + '</div>';
  if(c.staleReason) h += '<div class="rs-banner rs-bad">' + escapeHtml(c.staleReason) + '</div>';
  c.items.forEach(i => { h += '<div class="rs-diff"><span>' + escapeHtml(i.name) + ' · ' + rLabel(i.date) + '</span><span class="rs-chip rs-' + rCode(i.old.kind ? i.old : null) + '">' + rFmt(i.old) + '</span><span>→</span><span class="rs-chip rs-' + rCode(i.new) + '">' + rFmt(i.new) + '</span></div>'; });
  if(c.checks){
    h += '<div style="margin-top:6px">';
    c.checks.errors.forEach(e => { h += '<div class="rs-banner rs-bad">✗ ' + escapeHtml(e.message) + '</div>'; });
    c.checks.warnings.forEach(e => { h += '<div class="rs-banner rs-warn">! ' + escapeHtml(e.message) + '</div>'; });
    if(!c.checks.errors.length && !c.checks.warnings.length) h += '<div class="rs-banner rs-ok">✓ All checks pass against the live roster.</div>';
    h += '</div>';
  }
  h += '</div>';
  h += '<div class="rs-card rs-tl"><b style="font-size:13px">Approval record</b>';
  if(c.submittedAt) h += '<div>Submitted · ' + new Date(c.submittedAt).toLocaleString() + '</div>';
  c.approvals.forEach(a => { h += '<div>' + (a.decision === 'APPROVED' ? '✓' : '✗') + ' ' + (a.stage === 'accounts' ? 'Accounts' : 'Owner') + ' · ' + escapeHtml(a.actor.name) + ' · rev ' + a.revision + ' · ' + new Date(a.at).toLocaleString() + (a.note ? ' · "' + escapeHtml(a.note) + '"' : '') + '</div>'; });
  (c.overrides || []).forEach(o => { h += '<div style="color:#B8322B">⚠ Staffing override · ' + escapeHtml(o.actor.name) + ' · rev ' + o.revision + ' · "' + escapeHtml(o.reason) + '"</div>'; });
  if(!c.approvals.length) h += '<div class="rs-note">No decisions yet.</div>';
  h += '</div>';
  const mine = c.proposer.id === me;
  const myTurn = !mine && (['PENDING_ACCOUNTS', 'PENDING_OWNER'].includes(c.status) && p.finalApprove);
  if(myTurn){
    h += '<div class="rs-card"><div class="rs-note">' + 'Owner approval · approving activates the change immediately.' + '</div>'
      + '<textarea id="rsNote" class="rs-in" style="width:100%" rows="2" placeholder="Note (required to reject)" oninput="RosterState.note=this.value">' + escapeHtml(RosterState.note) + '</textarea>'
      + (c.checks && c.checks.needsOverride ? (c.status === 'PENDING_OWNER'
          ? '<div class="rs-banner rs-bad" style="margin-top:8px">Staffing falls below an approved minimum. You may approve only with a staffing override and a reason (recorded in the audit log).</div><textarea id="rsOverride" class="rs-in" style="width:100%" rows="2" placeholder="Override reason (required)" oninput="RosterState.override=this.value">' + escapeHtml(RosterState.override) + '</textarea>'
          : '<div class="rs-banner rs-warn" style="margin-top:8px">Staffing falls below an approved minimum. If you approve, the Owner must record a staffing override.</div>') : '')
      + '<div class="rs-row" style="margin-top:8px"><button class="rs-btn ok" ' + (c.checks && c.checks.errors.length && !c.checks.needsOverride ? 'disabled' : '') + ' onclick="App.rDecide(\'approve\')">' + (c.checks && c.checks.needsOverride ? 'Approve with staffing override' : 'Approve & activate') + '</button><button class="rs-btn bad" onclick="App.rDecide(\'reject\')">Reject</button></div></div>';
  } else if(['PENDING_ACCOUNTS', 'PENDING_OWNER'].includes(c.status) && p.finalApprove && mine){
    h += '<div class="rs-banner rs-info">You proposed this change, so you cannot approve it.</div>';
  }
  if(mine && ['DRAFT', 'PENDING_ACCOUNTS', 'PENDING_OWNER', 'REJECTED', 'STALE'].includes(c.status)){
    h += '<div class="rs-row" style="margin:8px 0">';
    if(c.status === 'DRAFT' && p.ownerDirect){
      if(c.checks && c.checks.needsOverride) h += '</div><div class="rs-banner rs-bad">Staffing falls below an approved minimum. You may apply it only with a staffing override and a reason (recorded in the audit log).</div><textarea id="rsOverride" class="rs-in" style="width:100%" rows="2" placeholder="Override reason (required)" oninput="RosterState.override=this.value">' + escapeHtml(RosterState.override) + '</textarea><div class="rs-row" style="margin:8px 0">';
      h += '<button class="rs-btn pri" ' + (c.checks && c.checks.errors.length && !c.checks.needsOverride ? 'disabled' : '') + ' onclick="App.rSubmit()">Apply now (Owner direct change) →</button>';
    }
    else if(c.status === 'DRAFT') h += '<button class="rs-btn pri" ' + (c.checks && c.checks.errors.length && !c.checks.needsOverride ? 'disabled' : '') + ' onclick="App.rSubmit()">Submit for approval →</button>';
    h += '<button class="rs-btn" onclick="App.rEdit()">' + (['REJECTED', 'STALE'].includes(c.status) ? 'Revise as new revision' : 'Edit (resets approvals)') + '</button>';
    if(['DRAFT', 'PENDING_ACCOUNTS', 'PENDING_OWNER'].includes(c.status)) h += '<button class="rs-btn bad" onclick="App.rWithdraw()">Withdraw</button>';
    h += '</div>';
  }
  return h;
}
function rDraftHtml(){
  const dr = RosterState.draft, d = RosterState.data, st = RosterState.status;
  if(!d) return '<div class="rs-note">Loading…</div>';
  let h = rDirect() ? '<div class="rs-banner rs-info">As Owner, your saved change applies immediately when you press Apply now (no approval step).</div>'
    : '<div class="rs-banner rs-warn">The approved schedule does not change until the Owner approves. Staff keep seeing the current schedule.</div>';
  h += '<div class="rs-card"><b style="font-size:13px">' + (dr.id ? 'Edit proposal (a new revision)' : 'New schedule change') + '</b>';
  h += '<div class="rs-row" style="margin-top:8px"><select id="rsUser" class="rs-in" onchange="App.rPickUser(this.value)"><option value="">Employee…</option>'
    + d.staff.filter(s => rCanEditDept(s.department)).map(s => '<option value="' + escapeHtml(s.id) + '"' + (dr.pick.userId === s.id ? ' selected' : '') + '>' + escapeHtml(s.name + ' · ' + s.department) + '</option>').join('') + '</select>'
    + '<input id="rsDate" type="date" class="rs-in" min="' + st.today + '" max="' + st.horizonEnd + '" value="' + escapeHtml(dr.pick.date) + '" onchange="RosterState.draft.pick.date=this.value"></div>';
  const selStaff = d.staff.find(x => x.id === dr.pick.userId);
  const types = (RosterState.shiftTypes || []).filter(t => selStaff && t.dept === selStaff.department);
  const opts = types.length ? types.map(t => ['T' + t.id, t.label]) : [['M', 'Morning 07–15'], ['E', 'Evening 15–23'], ['N', 'Night 23–07'], ['D', 'Day 07–16']];
  h += '<div class="rs-row" style="margin-top:8px"><select id="rsPreset" class="rs-in" onchange="App.rPreset(this.value)">'
    + opts.concat([['C', 'Custom time'], ['OFF', 'OFF (weekly off)']]).map(([k, l]) => '<option value="' + k + '"' + (dr.pick.preset === k ? ' selected' : '') + '>' + escapeHtml(l) + '</option>').join('') + '</select>';
  if(dr.pick.preset !== 'OFF') h += '<input id="rsStart" type="time" class="rs-in" value="' + dr.pick.start + '" onchange="RosterState.draft.pick.start=this.value;RosterState.draft.pick.preset=\'C\'"><input id="rsEnd" type="time" class="rs-in" value="' + dr.pick.end + '" onchange="RosterState.draft.pick.end=this.value;RosterState.draft.pick.preset=\'C\'">';
  h += '<button class="rs-btn" onclick="App.rAddItem()">+ Add day</button></div>';
  h += '<div style="margin-top:8px">';
  if(!dr.items.length) h += '<div class="rs-note">No days added yet.</div>';
  dr.items.forEach((it, idx) => { const s = d.staff.find(x => x.id === it.userId);
    h += '<div class="rs-diff"><span>' + escapeHtml((s ? s.name : it.userId)) + ' · ' + rLabel(it.date) + '</span><span></span><span class="rs-chip rs-' + rCode(it.kind === 'SHIFT' ? it : { kind: it.kind }) + '">' + rFmt(it) + '</span><button class="rs-btn" style="padding:2px 8px" onclick="App.rRemoveItem(' + idx + ')">✕</button></div>'; });
  h += '</div>';
  h += '<textarea id="rsReason" class="rs-in" style="width:100%;margin-top:8px" rows="2" maxlength="500" placeholder="Reason (required)" oninput="RosterState.draft.reason=this.value">' + escapeHtml(dr.reason) + '</textarea>';
  h += '<label class="rs-note" style="display:flex;gap:6px;align-items:center"><input id="rsUrgent" type="checkbox" ' + (dr.urgent ? 'checked' : '') + ' onchange="RosterState.draft.urgent=this.checked"> Urgent (e.g. sick cover tonight): shown first to the Owner, reminder after 2h. Still needs the Owner\'s approval.</label>';
  if(dr.checks){
    dr.checks.errors.forEach(e => { h += '<div class="rs-banner rs-bad">✗ ' + escapeHtml((e.date ? e.date + ': ' : '') + e.message) + '</div>'; });
    dr.checks.warnings.forEach(e => { h += '<div class="rs-banner rs-warn">! ' + escapeHtml((e.date ? e.date + ': ' : '') + e.message) + '</div>'; });
    if(!dr.checks.errors.length && !dr.checks.warnings.length) h += '<div class="rs-banner rs-ok">✓ Checks pass.</div>';
  }
  h += '<div class="rs-row" style="margin-top:8px"><button class="rs-btn" onclick="App.rCheck()">Check</button><button class="rs-btn pri" onclick="App.rSaveDraft()">Save draft</button><button class="rs-btn" onclick="App.rView(\'proposals\')">Cancel</button></div>';
  h += '<div class="rs-note">After saving, open the draft and press Submit. Next: the Owner approves.</div></div>';
  return h;
}

Object.assign(App, {
  rStartEdit(){ RosterState.view = 'week'; renderRosterScreen(true); },
  rEditCell(userId, date){ RosterState.sheet = { userId, date }; renderRosterScreen(true); },
  rCloseSheet(){ RosterState.sheet = null; renderRosterScreen(true); },
  rSetCell(val){
    const sh = RosterState.sheet; if(!sh) return;
    const key = sh.userId + '|' + sh.date; const cur = (RosterState.data.cells[sh.userId] || {})[sh.date];
    if(!val || rSame(val, cur)) delete RosterState.edits[key];
    else RosterState.edits[key] = Object.assign({ userId: sh.userId, date: sh.date }, val);
    RosterState.sheet = null; RosterState.reviewChecks = null; renderRosterScreen(true);
  },
  rPickLeave(code){ const sh = RosterState.sheet; if(!sh) return; sh.leave = sh.leave === code ? null : code; renderRosterScreen(true);
    setTimeout(() => { const e = document.getElementById('rsLeaveRange'); if(e && e.scrollIntoView) e.scrollIntoView({ block: 'nearest' }); }, 0); },
  rSetLeave(){
    const sh = RosterState.sheet; if(!sh || !sh.leave) return;
    const t = rLeaveOf(sh.leave); const st = RosterState.status;
    const el = document.getElementById('rsLto'); let to = (el && el.value) || sh.leaveTo || sh.date;
    if(to < sh.date){ showToast('The last day cannot be before the first day.'); return; }
    if(to > st.horizonEnd) to = st.horizonEnd;
    const cells = RosterState.data.cells[sh.userId] || {};
    let n = 0, skipped = 0;
    for(let d = sh.date; d <= to; d = rAdd(d, 1)){
      const cur = cells[d]; const key = sh.userId + '|' + d;
      if(cur && cur.kind === 'LEAVE' && cur.locked){ skipped++; continue; }
      const val = { kind: 'LEAVE', category: t.name };
      if(cur && rSame(val, cur)){ delete RosterState.edits[key]; continue; }
      RosterState.edits[key] = Object.assign({ userId: sh.userId, date: d }, val); n++;
    }
    RosterState.sheet = null; RosterState.reviewChecks = null;
    showToast(t.icon + ' ' + t.name + ': ' + n + ' day(s) marked' + (skipped ? ' · ' + skipped + ' day(s) already on approved leave skipped' : '') + '. Review & save to apply.');
    renderRosterScreen(true);
  },
  rSetCustom(){
    const a = (document.getElementById('rsCS') || {}).value, b = (document.getElementById('rsCE') || {}).value;
    if(!a || !b){ showToast('Choose a start and end time.'); return; }
    App.rSetCell({ kind: 'SHIFT', start: a, end: b });
  },
  rClearEdits(){ if(!confirm('Clear all changes that are not sent yet?')) return; RosterState.edits = {}; RosterState.reviewChecks = null; renderRosterScreen(true); },
  rEditItems(){ return Object.values(RosterState.edits).map(e => ({ userId: e.userId, date: e.date, kind: e.kind, start: e.start, end: e.end, category: e.kind === 'LEAVE' ? e.category : undefined })); },
  async rOpenReview(){
    RosterState.review = true; RosterState.reviewChecks = null; renderRosterScreen(true);
    try{ RosterState.reviewChecks = await api('POST', '/api/roster/validate', { items: App.rEditItems() }); }
    catch(e){ RosterState.reviewChecks = { errors: [{ message: e.message }], warnings: [] }; }
    renderRosterScreen(true);
  },
  rCloseReview(){ RosterState.review = false; renderRosterScreen(true); },
  async rSendEdits(){
    const reason = String(RosterState.reason || '').trim();
    if(!reason){ showToast('Please write a short reason.'); return; }
    if(rDirect()) return App.rApplyDirect(reason);
    RosterState.sending = true; renderRosterScreen(true);
    try{
      const c = await api('POST', '/api/roster/changes', { reason, items: App.rEditItems() });
      await api('POST', '/api/roster/changes/' + c.change.id + '/submit');
      const n = rEditCount();
      RosterState.edits = {}; RosterState.review = false; RosterState.reviewChecks = null; RosterState.reason = 'Schedule update';
      RosterState.dataKey = null; RosterState.changes = null; RosterState.cov = null;
      showToast(n + ' change' + (n > 1 ? 's' : '') + ' sent to the Owner for approval');
    }catch(e){
      RosterState.reviewChecks = (e.data && e.data.checks) || { errors: [{ message: e.message }], warnings: [] };
    }
    RosterState.sending = false; renderRosterScreen(true);
  },
  // Owner direct change: one draft (re-used if the Owner has to add an override reason), then submit = applied at once.
  async rApplyDirect(reason){
    const r = RosterState.reviewChecks;
    const body = {};
    if(r && r.needsOverride){
      if(!String(RosterState.override || '').trim()){ showToast('Write the override reason first.'); return; }
      body.override = true; body.overrideReason = RosterState.override;
    }
    RosterState.sending = true; renderRosterScreen(true);
    try{
      const items = App.rEditItems();
      let id = RosterState.directDraftId;
      if(id){ try{ await api('PUT', '/api/roster/changes/' + id, { reason, items }); }catch(e){ id = null; } }
      if(!id){ id = (await api('POST', '/api/roster/changes', { reason, items })).change.id; }
      RosterState.directDraftId = id;
      await api('POST', '/api/roster/changes/' + id + '/submit', body);
      const n = rEditCount();
      RosterState.edits = {}; RosterState.review = false; RosterState.reviewChecks = null; RosterState.reason = 'Schedule update'; RosterState.override = ''; RosterState.directDraftId = null;
      RosterState.dataKey = null; RosterState.changes = null; RosterState.cov = null;
      showToast(n + ' change' + (n > 1 ? 's' : '') + ' applied · roster updated');
    }catch(e){
      // Re-check so the sheet shows the live state (e.g. the staffing override box) next to the server's message.
      let ck = null; try{ ck = await api('POST', '/api/roster/validate', { items: App.rEditItems() }); }catch(_){ ck = null; }
      RosterState.reviewChecks = ck ? Object.assign({}, ck, { errors: ck.errors.length ? ck.errors : [{ message: e.message }] }) : { errors: [{ message: e.message }], warnings: [] };
      showToast(e.message);
    }
    RosterState.sending = false; renderRosterScreen(true);
  },
  rToggleMore(){ RosterState.showMore = !RosterState.showMore; renderRosterScreen(true); },
  rToggleCal(){ RosterState.showCal = !RosterState.showCal; renderRosterScreen(true); },
  rOpenApprovals(){ RosterState.filter = 'MINE'; App.rView('proposals'); },
  rView(v){ RosterState.view = v; if(v === 'proposals') RosterState.changes = null; if(v === 'me') RosterState.me = null; if(v === 'dashboard') RosterState.cov = null; if(v === 'staffing') RosterState.rules = null; renderRosterScreen(true); },
  rDept(d){ RosterState.dept = d; renderRosterScreen(true); },
  rDayPanel(day){
    RosterState.dayPanel = (day && RosterState.dayPanel !== day) ? day : null; renderRosterScreen(true);
    const el = document.getElementById('rsDayPanel'); if(el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  },
  rMonth(n){ const d = new Date(RosterState.monthStart + 'T00:00:00Z'); RosterState.monthStart = rIso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1))); renderRosterScreen(true); },
  rWeek(n){ RosterState.weekStart = rAdd(RosterState.weekStart, 7 * n); renderRosterScreen(true); },
  rFilter(f){ RosterState.filter = f; renderRosterScreen(true); },
  async rOpen(id){ RosterState.view = 'detail'; RosterState.detail = null; RosterState.note = ''; renderRosterScreen(true);
    try{ RosterState.detail = (await api('GET', '/api/roster/changes/' + id)).change; }catch(e){ RosterState.error = e.message; } renderRosterScreen(true); },
  rNew(){ RosterState.draft = { id: null, reason: '', items: [], pick: { userId: '', date: RosterState.status.today, preset: 'E', start: '15:00', end: '23:00' }, checks: null }; RosterState.view = 'new'; renderRosterScreen(true); },
  rPreset(k){ const p = RosterState.draft.pick; p.preset = k; const t = k[0] === 'T' && (RosterState.shiftTypes || []).find(x => 'T' + x.id === k);
    if(t){ p.start = t.start; p.end = t.end; } else if(R_PRESETS[k]){ p.start = R_PRESETS[k][0]; p.end = R_PRESETS[k][1]; } renderRosterScreen(true); },
  rAddItem(){ const p = RosterState.draft.pick;
    if(!p.userId || !p.date){ showToast('Choose an employee and a date.'); return; }
    const it = p.preset === 'OFF' ? { userId: p.userId, date: p.date, kind: 'OFF' } : { userId: p.userId, date: p.date, kind: 'SHIFT', start: p.start, end: p.end };
    RosterState.draft.items = RosterState.draft.items.filter(x => !(x.userId === it.userId && x.date === it.date)).concat([it]);
    RosterState.draft.checks = null; renderRosterScreen(true); },
  rRemoveItem(i){ RosterState.draft.items.splice(i, 1); RosterState.draft.checks = null; renderRosterScreen(true); },
  async rCheck(){ try{ RosterState.draft.checks = await api('POST', '/api/roster/validate', { items: RosterState.draft.items, changeId: RosterState.draft.id }); }catch(e){ showToast(e.message); } renderRosterScreen(true); },
  async rSaveDraft(){ const dr = RosterState.draft;
    try{
      const r = dr.id ? await api('PUT', '/api/roster/changes/' + dr.id, { reason: dr.reason, items: dr.items, urgent: !!dr.urgent }) : await api('POST', '/api/roster/changes', { reason: dr.reason, items: dr.items, urgent: !!dr.urgent });
      showToast('Draft saved'); await App.rOpen(r.change.id);
    }catch(e){ showToast(e.message); } },
  rEdit(){ const c = RosterState.detail;
    RosterState.draft = { id: c.id, urgent: c.urgent, reason: c.reason, items: c.items.map(i => ({ userId: i.userId, date: i.date, kind: i.new.kind, start: i.new.start, end: i.new.end })), pick: { userId: '', date: RosterState.status.today, preset: 'E', start: '15:00', end: '23:00' }, checks: null };
    RosterState.view = 'new'; RosterState.data = null; renderRosterScreen(true); },
  async rSubmit(){ const c = RosterState.detail, direct = rDirect(); const body = {};
    if(direct && c.checks && c.checks.needsOverride){
      if(!String(RosterState.override || '').trim()){ showToast('Write the override reason first.'); return; }
      body.override = true; body.overrideReason = RosterState.override;
    }
    try{ await api('POST', '/api/roster/changes/' + c.id + '/submit', body); showToast(direct ? 'Applied · roster updated' : 'Submitted to the Owner');
      if(direct){ RosterState.override = ''; RosterState.data = null; RosterState.dataKey = null; RosterState.cov = null; }
    }catch(e){ showToast(e.message); } await App.rOpen(c.id); },
  async rWithdraw(){ try{ await api('POST', '/api/roster/changes/' + RosterState.detail.id + '/withdraw'); showToast('Withdrawn'); }catch(e){ showToast(e.message); } await App.rOpen(RosterState.detail.id); },
  async rDecide(act){ const c = RosterState.detail;
    const body = { revision: c.revision, note: RosterState.note };
    if(act === 'approve' && c.status === 'PENDING_OWNER' && c.checks && c.checks.needsOverride){
      if(!RosterState.override.trim()){ showToast('Write the override reason first.'); return; }
      body.override = true; body.overrideReason = RosterState.override;
    }
    try{ await api('POST', '/api/roster/changes/' + c.id + '/' + act, body); RosterState.override = ''; RosterState.cov = null;
      showToast(act === 'approve' ? (c.status === 'PENDING_OWNER' ? 'Approved · roster updated' : 'Approved · sent to Owner') : 'Rejected');
      RosterState.data = null; RosterState.dataKey = null;
    }catch(e){ showToast(e.message); }
    await App.rOpen(c.id); },
});

/* ---------- Phase 2 screens ---------- */
function rDashHtml(){
  const c = RosterState.cov; if(!c) return '<div class="rs-note">Loading…</div>';
  const k = c.kpis, p = RosterState.status.perms, today = RosterState.status.today;
  const pending = k.pendingAccounts + k.pendingOwner;
  let h = '';
  // 1. The one thing to act on.
  if(p.finalApprove){
    h += k.myTurn
      ? '<div class="rs-card rs-act" onclick="App.rOpenApprovals()"><div class="rs-big">' + k.myTurn + '</div><div><b>Shift change' + (k.myTurn > 1 ? 's' : '') + ' waiting for your approval</b><div class="rs-note" style="margin:2px 0 0">Tap to review ›</div></div></div>'
      : '<div class="rs-card rs-done">✓ No shift changes waiting for you</div>';
  } else {
    h += pending
      ? '<div class="rs-card rs-act" onclick="App.rOpenApprovals()"><div class="rs-big">' + pending + '</div><div><b>Change' + (pending > 1 ? 's' : '') + ' waiting for the Owner</b><div class="rs-note" style="margin:2px 0 0">Tap to see ›</div></div></div>'
      : '<div class="rs-card rs-done">✓ No changes waiting</div>';
  }
  // 2. Today, per department, in one small card.
  h += '<div class="rs-card"><div class="rs-row" style="justify-content:space-between"><b style="font-size:13px">Today on duty</b><span class="rs-note" style="margin:0">' + (k.onLeaveToday ? k.onLeaveToday + ' on leave' : 'nobody on leave') + '</span></div>';
  for(const dept of Object.keys(c.depts)){
    const x = c.depts[dept][today];
    h += '<div class="rs-line"><span>' + escapeHtml(dept) + '</span><b>' + (x ? x.counts.ANY : '–') + '</b></div>';
  }
  h += '</div>';
  // 3. Only show a staffing alert when there is one.
  if(k.shortDays) h += '<div class="rs-banner rs-bad">⚠ ' + k.shortDays + ' day(s) below the approved minimum staffing. Open the calendar below.</div>';
  else if(k.warnDays) h += '<div class="rs-banner rs-warn">' + k.warnDays + ' day(s) below a proposed minimum (warning only).</div>';
  // 4. Detailed calendar on request.
  h += '<button class="rs-btn" style="width:100%;margin-top:4px" onclick="App.rToggleCal()">' + (RosterState.showCal ? 'Hide staffing calendar ▴' : 'Show staffing calendar ▾') + '</button>';
  if(!RosterState.showCal) return h;
  h += '<div class="rs-note">🟩 enough staff · 🟨 exactly at minimum · 🟥 below minimum · grey: no rule set</div>';
  for(const dept of Object.keys(c.depts)){
    const days = c.depts[dept];
    h += '<div class="rs-card"><b style="font-size:13px">' + escapeHtml(dept) + '</b><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-top:6px">';
    const months = {};
    Object.keys(days).forEach(d => { (months[d.slice(0, 7)] = months[d.slice(0, 7)] || []).push(d); });
    Object.keys(months).forEach(m => {
      const first = m + '-01'; const y = Number(m.slice(0, 4)), mo = Number(m.slice(5)) - 1;
      const n = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
      h += '<div><div class="rs-note" style="margin:0 0 3px">' + R_MON[mo] + ' ' + y + '</div><div class="rs-cal">' + ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(x => '<div class="h">' + x + '</div>').join('');
      for(let i = 0; i < rDow(first); i++) h += '<div></div>';
      for(let dd = 1; dd <= n; dd++){
        const ds = m + '-' + String(dd).padStart(2, '0'); const x = days[ds];
        const st = x ? x.status : 'unknown';
        const tip = x ? dept + ' ' + ds + ': on duty ' + x.counts.ANY + (x.checks.length ? ' · ' + x.checks.map(ch => ch.band + ' ' + ch.n + '/' + ch.min + (ch.ruleStatus === 'PROPOSED' ? ' (proposed)' : '')).join(', ') : '') + (x.onLeave ? ' · on leave ' + x.onLeave : '') : 'outside the roster window';
        h += '<div class="c-' + st + (x && x.pending ? ' c-pend' : '') + '" title="' + escapeHtml(tip) + '">' + dd + '</div>';
      }
      h += '</div></div>';
    });
    h += '</div></div>';
  }
  return h;
}

function rStaffingHtml(){
  const rules = RosterState.rules; if(!rules) return '<div class="rs-note">Loading…</div>';
  const p = RosterState.status.perms, me = State.me.id;
  let h = '<div class="rs-banner rs-info">Decision E: the Manager proposes minimums, the Owner approves them. Proposed minimums only <b>warn</b>. Approved minimums <b>block</b> schedule changes unless the Owner records an override. Leave is never blocked by staffing.</div>';
  const pill = s => s === 'APPROVED' ? '<span class="rs-pill g">APPROVED · ENFORCED</span>' : s === 'PROPOSED' ? '<span class="rs-pill w">PROPOSED · WARNING ONLY</span>' : '<span class="rs-pill">RETIRED</span>';
  const live = rules.filter(r => r.status !== 'RETIRED');
  h += '<div class="rs-card"><b style="font-size:13px">Minimum staffing rules</b>';
  if(!live.length) h += '<div class="rs-note">No rules yet.</div>';
  live.forEach(r => {
    h += '<div class="rs-diff" style="grid-template-columns:1fr auto"><span>' + escapeHtml(r.dept) + ' · ' + (r.band === 'ANY' ? 'whole day' : r.band + ' band') + ' · min <b>' + r.min + '</b><br><span class="rs-note">by ' + escapeHtml(r.proposedBy ? r.proposedBy.name : '—') + (r.approvedBy ? ' · approved by ' + escapeHtml(r.approvedBy.name) : '') + '</span></span><span>' + pill(r.status)
      + (r.status === 'PROPOSED' && p.finalApprove && (!r.proposedBy || r.proposedBy.id !== me) ? ' <button class="rs-btn ok" onclick="App.rRuleDecide(' + r.id + ',true)">Approve</button> <button class="rs-btn bad" onclick="App.rRuleDecide(' + r.id + ',false)">Reject</button>' : '') + '</span></div>';
  });
  if(p.finalApprove && live.some(r => r.status === 'PROPOSED')) h += '<textarea id="rsRuleNote" class="rs-in" style="width:100%;margin-top:6px" rows="2" placeholder="Reason, required if you reject" oninput="RosterState.ruleNote=this.value">' + escapeHtml(RosterState.ruleNote || '') + '</textarea>';
  h += '</div>';
  if(p.propose){
    const f = RosterState.staffForm;
    h += '<div class="rs-card"><b style="font-size:13px">Propose minimums</b><div class="rs-note">Bands: M = shifts starting 04:00–11:59, E = 12:00–19:59, N = 20:00–03:59, whole day = any shift.</div>';
    f.rows.forEach((r, i) => {
      h += '<div class="rs-row" style="margin:4px 0"><select id="rsSd' + i + '" class="rs-in" onchange="App.rStaffSet(' + i + ',\'dept\',this.value)">' + RosterState.status.depts.map(d => '<option' + (r.dept === d ? ' selected' : '') + '>' + escapeHtml(d) + '</option>').join('') + '</select>'
        + '<select id="rsSb' + i + '" class="rs-in" onchange="App.rStaffSet(' + i + ',\'band\',this.value)">' + [['ANY', 'Whole day'], ['M', 'M band'], ['E', 'E band'], ['N', 'N band']].map(([k, l]) => '<option value="' + k + '"' + (r.band === k ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>'
        + '<input id="rsSm' + i + '" type="number" min="0" max="50" class="rs-in" style="width:70px" value="' + r.min + '" onchange="App.rStaffSet(' + i + ',\'min\',this.value)"><button class="rs-btn" onclick="App.rStaffDel(' + i + ')">✕</button></div>';
    });
    h += '<div class="rs-row"><button class="rs-btn" onclick="App.rStaffAdd()">+ Row</button></div>'
      + '<textarea id="rsSnote" class="rs-in" style="width:100%;margin-top:6px" rows="2" placeholder="Note for the Owner (optional)" oninput="RosterState.staffForm.note=this.value">' + escapeHtml(f.note) + '</textarea>'
      + '<div class="rs-row" style="margin-top:6px"><button class="rs-btn pri" onclick="App.rStaffSubmit()">Send to Owner for approval</button></div></div>';
  }
  const st = RosterState.shiftTypes || [];
  h += '<div class="rs-card"><b style="font-size:13px">Shift types (presets)</b><div class="rs-note">Taken from the existing weekly patterns. The Owner can change them.</div>';
  RosterState.status.depts.forEach(d => { const t = st.filter(x => x.dept === d); if(t.length) h += '<div style="font-size:12.5px;margin:3px 0"><b>' + escapeHtml(d) + ':</b> ' + t.map(x => escapeHtml(x.label)).join(' · ') + '</div>'; });
  return h + '</div>';
}

// Owner: one employee's Sunday..Saturday pattern, applied from tomorrow (2026-11).
const R_WDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function rWeeklyHtml(){
  const w = RosterState.weekly; if(!w.staff) return '<div class="rs-note">Loading…</div>';
  let h = '<div class="rs-card" id="rsWeekly"><b style="font-size:14px">Weekly schedule</b><div class="rs-note">Set one employee\'s usual week. It is applied straight away to every day from tomorrow to the end of the 3-month schedule, and kept for the months after. Leave days are not changed.</div>'
    + '<select id="rsWuser" class="rs-in" onchange="App.rWeeklyUser(this.value)"><option value="">Choose an employee…</option>'
    + w.staff.map(s => '<option value="' + escapeHtml(s.id) + '"' + (w.userId === s.id ? ' selected' : '') + '>' + escapeHtml(s.name + ' · ' + s.department) + '</option>').join('') + '</select>';
  if(w.userId && !w.pattern) h += '<div class="rs-note">Loading…</div>';
  if(w.pattern){
    w.pattern.forEach((p, i) => {
      const off = p.kind !== 'SHIFT';
      h += '<div class="rs-row rs-wday" data-day="' + i + '" style="align-items:center;gap:8px;margin-top:6px"><span style="width:92px;font-weight:600">' + R_WDAYS[i] + '</span>'
        + '<label style="display:flex;align-items:center;gap:4px"><input type="checkbox" id="rsWoff' + i + '"' + (off ? ' checked' : '') + ' onchange="App.rWeeklySet(' + i + ',\'off\',this.checked)"> OFF</label>'
        + (off ? '' : '<input type="time" class="rs-in" id="rsWs' + i + '" style="width:auto" value="' + escapeHtml(p.start || '') + '" onchange="App.rWeeklySet(' + i + ',\'start\',this.value)">'
          + '<span>to</span><input type="time" class="rs-in" id="rsWe' + i + '" style="width:auto" value="' + escapeHtml(p.end || '') + '" onchange="App.rWeeklySet(' + i + ',\'end\',this.value)">'
          + (p.start && p.end ? '<span class="rs-note">' + r12(p.start) + '–' + r12(p.end) + (rMins(p.end) <= rMins(p.start) ? ' (next day)' : '') + '</span>' : ''))
        + '</div>';
    });
    if(w.needOverride) h += '<div class="rs-banner rs-bad">Staffing would fall below an approved minimum. Write the reason to go ahead:</div><input class="rs-in" id="rsWoverride" placeholder="Reason for the staffing override" value="' + escapeHtml(w.overrideReason || '') + '" oninput="RosterState.weekly.overrideReason=this.value">';
    h += '<button class="rs-btn pri" id="rsWsave" style="width:100%;margin-top:10px;padding:10px" onclick="App.rWeeklySave()">Save weekly schedule</button>';
  }
  if(w.result) h += '<div class="rs-banner rs-info" id="rsWresult">' + escapeHtml(w.result) + '</div>';
  return h + '</div>';
}
function rHistoryHtml(){
  const hs = RosterState.hist; if(!hs.staff) return '<div class="rs-note">Loading…</div>';
  let h = '<div class="rs-card"><select id="rsHuser" class="rs-in" onchange="App.rHistUser(this.value)"><option value="">Choose an employee…</option>'
    + hs.staff.map(s => '<option value="' + escapeHtml(s.id) + '"' + (hs.userId === s.id ? ' selected' : '') + '>' + escapeHtml(s.name + ' · ' + s.department) + '</option>').join('') + '</select>';
  if(hs.userId && !hs.rows) h += '<div class="rs-note">Loading…</div>';
  if(hs.rows){
    if(!hs.rows.length) h += '<div class="rs-note">No approved changes for this employee yet.</div>';
    hs.rows.forEach(r => { const o = { kind: r.old_kind, start: r.old_start, end: r.old_end, category: r.old_category }, n = { kind: r.new_kind, start: r.new_start, end: r.new_end, category: r.new_category };
      h += '<div class="rs-diff"><span>' + rLabel(r.work_date) + ' · ' + escapeHtml(r.ref || '') + '<br><span class="rs-note">applied ' + new Date(r.applied_at).toLocaleString() + '</span></span><span class="rs-chip rs-' + rCode(o.kind ? o : null) + '">' + rFmt(o) + '</span><span>→</span><span class="rs-chip rs-' + rCode(n) + '">' + rFmt(n) + '</span></div>'; });
  }
  return h + '<div class="rs-note">Every approved change is kept permanently. Nothing is deleted.</div></div>';
}

Object.assign(App, {
  rStaffAdd(){ RosterState.staffForm.rows.push({ dept: 'Reception', band: 'ANY', min: 1 }); renderRosterScreen(true); },
  rStaffDel(i){ RosterState.staffForm.rows.splice(i, 1); renderRosterScreen(true); },
  rStaffSet(i, f, v){ RosterState.staffForm.rows[i][f] = f === 'min' ? Number(v) : v; },
  async rStaffSubmit(){ const f = RosterState.staffForm;
    try{ const r = await api('POST', '/api/roster/staffing', { rules: f.rows.map(x => ({ dept: x.dept, band: x.band, min: Math.round(Number(x.min)) })), note: f.note });
      RosterState.rules = r.rules; RosterState.cov = null; showToast('Sent to the Owner'); }catch(e){ showToast(e.message); } renderRosterScreen(true); },
  async rRuleDecide(id, approve){
    let note = '';
    if(!approve){ note = (RosterState.ruleNote || '').trim(); if(!note){ showToast('Write the reason for rejecting first.'); return; } }
    try{ const r = await api('POST', '/api/roster/staffing/' + id + '/' + (approve ? 'approve' : 'reject'), { note }); RosterState.rules = r.rules; RosterState.cov = null; showToast(approve ? 'Approved · now enforced' : 'Rejected'); }catch(e){ showToast(e.message); }
    renderRosterScreen(true); },
  rPickUser(id){ const p = RosterState.draft.pick; p.userId = id;
    const s = RosterState.data && RosterState.data.staff.find(x => x.id === id);
    const t = s && (RosterState.shiftTypes || []).find(x => x.dept === s.department);
    if(t && p.preset !== 'OFF'){ p.preset = 'T' + t.id; p.start = t.start; p.end = t.end; }
    renderRosterScreen(true); },
  rWeeklyUser(id){ const w = RosterState.weekly; w.userId = id; w.pattern = null; w.result = null; w.needOverride = false; w.overrideReason = ''; renderRosterScreen(true); },
  rWeeklySet(i, f, v){ const p = RosterState.weekly.pattern[i];
    if(f === 'off'){ if(v){ p.kind = 'OFF'; } else { p.kind = 'SHIFT'; p.start = p.start || '09:00'; p.end = p.end || '18:00'; } }
    else p[f] = v;
    renderRosterScreen(true); },
  async rWeeklySave(){ const w = RosterState.weekly; if(!w.pattern) return;
    const body = { userId: w.userId, days: w.pattern.map(p => p.kind === 'SHIFT' ? { kind: 'SHIFT', start: p.start, end: p.end } : { kind: 'OFF' }) };
    if(w.needOverride){ const r = (w.overrideReason || '').trim(); if(!r){ showToast('Write the reason for the staffing override first.'); return; } body.override = true; body.overrideReason = r; }
    try{ const r = await api('POST', '/api/roster/weekly', body);
      w.pattern = r.pattern; w.needOverride = false; w.overrideReason = '';
      w.result = 'Saved. ' + r.changedDays + ' day(s) updated from tomorrow' + (r.change ? ' (' + r.change.ref + ')' : '') + '.';
      RosterState.dataKey = null; RosterState.cov = null; RosterState.changes = null; showToast('Weekly schedule saved');
    }catch(e){ if(/override/i.test(e.message)) w.needOverride = true; w.result = null; showToast(e.message); }
    renderRosterScreen(true); },
  rHistUser(id){ RosterState.hist.userId = id; RosterState.hist.rows = null; renderRosterScreen(true); },
});

/* ---- Admin Settings: Schedule & Leave on/off (Owner / Admin) ---- */
const SLSwitch = { status: null, loading: false, busy: false, msg: null };
function renderAdminScheduleLeaveSection(){
  const main = document.getElementById('mainArea');
  if(!SLSwitch.status && !SLSwitch.loading){
    SLSwitch.loading = true;
    api('GET', '/api/roster/status').then(s => { SLSwitch.status = s; }).catch(e => { SLSwitch.msg = e.message; })
      .finally(() => { SLSwitch.loading = false; if(AdminState.section === 'scheduleLeave') renderAdminScheduleLeaveSection(); });
  }
  const st = SLSwitch.status;
  let h = adminBackBtn() + '<div class="section-title" style="margin-top:4px;">Schedule &amp; Leave</div>';
  h += '<div class="rs-card">';
  if(!st){ h += '<div class="rs-note">Loading…</div>'; }
  else {
    const on = st.enabled;
    h += '<div style="font-size:15px;margin-bottom:8px">Status: <b id="slStatus" style="color:' + (on ? '#1a7f37' : '#b42318') + '">' + (on ? 'ON' : 'OFF') + '</b>'
      + (on ? ' · Leave: <b>' + (st.leaveEnabled ? 'ON' : 'OFF') + '</b>' : '') + '</div>';
    h += '<div class="rs-note" style="margin-bottom:10px">Shift changes: Manager → Owner. Leave: Employee → Accounts → Owner. Accountant\'s own leave: Owner only.'
      + (on ? '' : ' Switching on gives you the final-approval right and copies the current weekly shifts into the 3-month schedule.') + '</div>';
    if(!on && !st.enableAllowed) h += '<div class="rs-banner rs-warn">This server is not set up for it yet (ROSTER_V2_ALLOWED is missing in Railway).</div>';
    else h += on
      ? '<button id="slOff" class="rs-btn bad" ' + (SLSwitch.busy ? 'disabled' : '') + ' onclick="App.slSwitch(false)">Switch off</button>'
      : '<button id="slOn" class="rs-btn pri" ' + (SLSwitch.busy ? 'disabled' : '') + ' onclick="App.slSwitch(true)">Switch on Schedule &amp; Leave</button>';
  }
  if(SLSwitch.msg) h += '<div class="rs-banner rs-info" style="margin-top:10px">' + escapeHtml(SLSwitch.msg) + '</div>';
  h += '</div>';
  main.innerHTML = h;
}
Object.assign(App, {
  async slSwitch(on){
    if(!on && !confirm('Switch off Schedule & Leave? Data is kept and the old screens come back.')) return;
    SLSwitch.busy = true; SLSwitch.msg = null; renderAdminScheduleLeaveSection();
    try{
      const r = await api('POST', '/api/roster/admin/switch', { on });
      SLSwitch.msg = on ? 'Switched on. ' + r.inserted + ' day(s) copied into the schedule.' : 'Switched off.';
      RosterState.tried = false; RosterState.status = null;
      if(typeof L2 !== 'undefined'){ L2.tried = false; L2.status = null; }
    }catch(e){ SLSwitch.msg = e.message; }
    SLSwitch.busy = false; SLSwitch.status = null; renderAdminScheduleLeaveSection();
  }
});
