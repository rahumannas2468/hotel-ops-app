'use strict';
/* =========================================================
   Employee Self-Service Leave — Phase 3 UI (2026-10)
   Takes over the LEAVE tab ONLY when /api/leave2/status says enabled;
   otherwise the existing Leave screens in app.js render as before.
   Every rule is enforced again on the server.
========================================================= */
const L2 = {
  status: null, tried: false, view: 'mine', me: null, queue: null, detail: null, team: null, policy: null, records: null, perms: null,
  form: { categoryCode: '', startDate: '', endDate: '', reason: '', docs: [], preview: null },
  note: '', exception: '', cancelReason: '', hr: { verifierName: '', verifiedOn: '', reference: '' }, effFrom: '', polNote: '',
  draft: null, rec: { userId: '', employeeNo: '', joiningDate: '', entitlementDays: '', openingBalance: '', openingAsOf: '', sourceRef: '' }, special: '', error: null, busy: false,
};
const L2_STATUS = { PENDING_ACCOUNTS: ['w', 'WAITING · ACCOUNTS'], PENDING_SPECIAL: ['w', 'WAITING · FIRST APPROVER'], PENDING_OWNER: ['w', 'WAITING · OWNER'], APPROVED: ['g', 'APPROVED'], REJECTED: ['r', 'REJECTED'], CANCELLED: ['', 'CANCELLED'] };
function l2Pill(s){ const x = L2_STATUS[s] || ['', s]; return '<span class="rs-pill ' + x[0] + '">' + x[1] + '</span>'; }
function l2Date(s){ return s ? rLabel(s) + ' ' + s.slice(0, 4) : '—'; }

function leave2TakesOver(){
  if(!L2.tried){
    L2.tried = true;
    api('GET', '/api/leave2/status').then(s => {
      L2.status = s; L2.perms = s.perms;
      if(s.perms.finalApprove || s.perms.special || (s.perms.accounts && !s.perms.apply)) L2.view = 'approvals';
      else if(s.perms.manager) L2.view = 'team';
      if(s.enabled && State.activeTab === 'leave') renderLeaveScreen();
    }).catch(() => {});
  }
  return !!(L2.status && L2.status.enabled);
}

async function l2Load(){
  const v = L2.view;
  try{
    if(v === 'mine' || v === 'apply'){ if(!L2.me) L2.me = await api('GET', '/api/leave2/me'); }
    if(v === 'approvals' && !L2.queue) L2.queue = (await api('GET', '/api/leave2/approvals')).applications;
    if(v === 'team' && !L2.team) L2.team = (await api('GET', '/api/leave2/team')).applications;
    if(v === 'setup'){
      if(!L2.policy) L2.policy = await api('GET', '/api/leave2/policy');
      if(!L2.records) L2.records = (await api('GET', '/api/leave2/records')).people;
      if(L2.perms.finalApprove && !L2.specials) L2.specials = (await api('GET', '/api/roster/admin/permissions')).permissions.filter(p => p.perm === 'leave.first_approve_accountant');
    }
    L2.error = null;
  }catch(e){ L2.error = e.message; }
}
function l2NeedsLoad(){
  const v = L2.view;
  return ((v === 'mine' || v === 'apply') && !L2.me) || (v === 'approvals' && !L2.queue) || (v === 'team' && !L2.team)
    || (v === 'setup' && (!L2.policy || !L2.records || (L2.perms.finalApprove && !L2.specials)));
}

function renderLeave2Screen(force){
  const main = document.getElementById('mainArea'), ae = document.activeElement;
  if(!force && ae && main.contains(ae) && /INPUT|TEXTAREA|SELECT/.test(ae.tagName)) return;
  const p = L2.perms;
  let h = '<div class="section-title" style="margin-top:4px;">Leave</div><div class="filter-scroll">';
  const tabs = [];
  if(p.apply) tabs.push(['mine', 'My Leave']);
  if(p.accounts || p.special || p.finalApprove) tabs.push(['approvals', 'Approvals']);
  if(p.manager || p.accounts || p.finalApprove) tabs.push(['team', 'Who is away']);
  if(p.accounts || p.finalApprove) tabs.push(['setup', 'Setup']);
  tabs.forEach(([k, l]) => { h += '<button class="filter-chip' + (L2.view === k ? ' active' : '') + '" onclick="App.l2View(\'' + k + '\')">' + l + '</button>'; });
  if(p.apply) h += '<button class="filter-chip" style="border-color:#002E6D;color:#002E6D" onclick="App.l2Apply()">+ Apply for leave</button>';
  h += '</div>';
  if(L2.error) h += '<div class="rs-banner rs-bad">' + escapeHtml(L2.error) + '</div>';
  const v = L2.view;
  h += v === 'mine' ? l2MineHtml() : v === 'apply' ? l2ApplyHtml() : v === 'approvals' ? l2QueueHtml() : v === 'detail' ? l2DetailHtml() : v === 'team' ? l2TeamHtml() : v === 'setup' ? l2SetupHtml() : '';
  main.innerHTML = h;
  if(!L2.busy && l2NeedsLoad()){ L2.busy = true; l2Load().finally(() => { L2.busy = false; if(State.activeTab === 'leave') renderLeave2Screen(true); }); }
}

function l2MineHtml(){
  const m = L2.me; if(!m) return '<div class="rs-note">Loading…</div>';
  const b = m.balance; let h = '';
  if(b && b.active){
    h += '<div class="rs-kpis"><div class="rs-kpi"><b>' + b.accrued + '</b><span>Accrued annual (to ' + b.asOf + ')</span></div>'
      + '<div class="rs-kpi" style="border-color:#1E7F52"><b style="color:#1E7F52">' + b.available + '</b><span>Available now</span></div>'
      + '<div class="rs-kpi"><b>' + b.used + '</b><span>Used</span></div><div class="rs-kpi"><b>' + b.upcoming + '</b><span>Approved upcoming</span></div>'
      + '<div class="rs-kpi"><b style="color:#8a5200">' + b.pending + '</b><span>Pending</span></div><div class="rs-kpi"><b>' + b.sickUsedThisYear + '</b><span>Sick days used this year</span></div></div>'
      + '<details class="rs-card"><summary style="font-size:12.5px;font-weight:600;cursor:pointer">How this is calculated</summary><div style="font:11.5px/1.7 ui-monospace,monospace">'
      + 'Opening ' + b.openingBalance + ' at ' + b.openingAsOf + '<br>+ ' + b.daysElapsed + ' days × ' + b.entitlementDays + '/365 = ' + (b.accrued - b.openingBalance).toFixed(2)
      + '<br>− used ' + b.used + ' − approved upcoming ' + b.upcoming + ' − pending ' + b.pending + '<br>= available, rounded down to ' + b.rounding + ' → <b>' + b.available + '</b></div></details>';
  } else if(b){
    h += '<div class="rs-banner rs-info"><b>Balance not yet active.</b> ' + escapeHtml(b.reason) + ' You can still apply; Accounts checks your balance by hand.</div>';
  }
  const r = m.record;
  h += '<div class="rs-card"><b style="font-size:13px">My employment record 🔒</b>' + (r ? '<div style="font-size:12.5px;margin-top:4px">Employee ID ' + escapeHtml(r.employeeNo || '—') + ' · joined ' + r.joiningDate + ' · entitlement ' + r.entitlementDays + ' days/year<br>' + (r.status === 'APPROVED' ? '<span class="rs-pill g">APPROVED BY OWNER</span>' : '<span class="rs-pill w">WAITING FOR OWNER</span>') + '</div>' : '<div class="rs-note">Not entered yet. Accounts enters it from your contract.</div>')
    + '<div class="rs-note">Read only. If something is wrong, contact Accounts.</div></div>';
  h += '<b style="font-size:13px">My applications</b>';
  if(!m.applications.length) h += '<div class="rs-note">No applications yet.</div>';
  m.applications.forEach(a => {
    h += '<div class="rs-card"><div class="rs-row" style="justify-content:space-between"><b>' + escapeHtml(a.ref) + ' · ' + escapeHtml(a.icon + ' ' + a.categoryName) + '</b>' + l2Pill(a.status) + '</div>'
      + '<div style="font-size:12.5px">' + l2Date(a.startDate) + ' → ' + l2Date(a.endDate) + ' · ' + a.calendarDays + ' calendar day(s)' + (a.deductDays !== null ? ' · deducts ' + a.deductDays : '') + '<br>Return to work: ' + l2Date(a.returnDate) + (a.returnTime ? ' ' + a.returnTime : '') + '</div>'
      + (a.approvals && a.approvals.length ? '<div class="rs-note">' + a.approvals.map(x => (x.decision === 'APPROVED' ? '✓ ' : '✗ ') + escapeHtml(x.actor.name) + ' ' + new Date(x.at).toLocaleString() + (x.note ? ' · "' + escapeHtml(x.note) + '"' : '')).join('<br>') + '</div>' : '')
      + (a.status.startsWith('PENDING') ? '<button class="rs-btn bad" onclick="App.l2Cancel(' + a.id + ')">Cancel request</button>' : '') + '</div>';
  });
  return h;
}

function l2ApplyHtml(){
  const m = L2.me; if(!m) return '<div class="rs-note">Loading…</div>';
  const f = L2.form, pv = f.preview;
  let h = '<div class="rs-card"><b style="font-size:13px">Apply for leave</b>'
    + '<div class="rs-row" style="margin-top:6px"><div class="rs-in" style="background:#f2f4f8">' + escapeHtml(State.me.name) + ' 🔒</div><div class="rs-in" style="background:#f2f4f8">' + escapeHtml(State.me.dept || State.me.department || '') + ' 🔒</div></div>'
    + '<div class="rs-row" style="margin-top:6px"><select id="l2Cat" class="rs-in" onchange="L2.form.categoryCode=this.value;App.l2Preview()"><option value="">Leave type…</option>'
    + m.categories.map(c => '<option value="' + c.code + '"' + (f.categoryCode === c.code ? ' selected' : '') + '>' + escapeHtml(c.icon + ' ' + c.name) + '</option>').join('') + '</select></div>'
    + '<div class="rs-row" style="margin-top:6px"><label class="rs-note">Start <input id="l2From" type="date" class="rs-in" value="' + f.startDate + '" onchange="L2.form.startDate=this.value;App.l2Preview()"></label>'
    + '<label class="rs-note">End <input id="l2To" type="date" class="rs-in" value="' + f.endDate + '" onchange="L2.form.endDate=this.value;App.l2Preview()"></label></div>';
  if(pv && pv.calendarDays){
    h += '<div class="rs-banner rs-info">' + pv.calendarDays + ' calendar day(s) · ' + pv.rosteredDays + ' rostered day(s)' + (pv.deductDays !== null ? ' · deducts ' + pv.deductDays + ' from ' + pv.deductFrom : ' · no automatic deduction') + '<br>Expected return to work: <b>' + l2Date(pv.returnDate) + (pv.returnTime ? ' ' + pv.returnTime : '') + '</b>'
      + (pv.balance && pv.balance.active && pv.deductFrom === 'ANNUAL' ? '<br>Annual balance: ' + pv.balance.available + ' → ' + (pv.balance.available - pv.deductDays) : '') + (pv.needsDocument ? '<br><b>A supporting document is required.</b>' : '') + '</div>';
  }
  (pv && pv.errors || []).forEach(e => { h += '<div class="rs-banner rs-bad">✗ ' + escapeHtml(e) + '</div>'; });
  h += '<textarea id="l2Reason" class="rs-in" style="width:100%;margin-top:6px" rows="2" maxlength="500" placeholder="Reason / remarks (required)" oninput="L2.form.reason=this.value">' + escapeHtml(f.reason) + '</textarea>'
    + '<div class="rs-note">Supporting document (PDF, JPG, PNG · max 4.5 MB · up to 3). Only you, Accounts and the Owner can open it.</div>'
    + '<input id="l2Doc" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onchange="App.l2AddDoc(this)">'
    + f.docs.map((d, i) => '<div class="rs-note">📎 ' + escapeHtml(d.filename) + ' <button class="rs-btn" style="padding:1px 6px" onclick="App.l2DelDoc(' + i + ')">✕</button></div>').join('')
    + '<div class="rs-row" style="margin-top:8px"><button class="rs-btn" onclick="App.l2View(\'mine\')">Cancel</button><button class="rs-btn pri" onclick="App.l2Submit()">Submit request</button></div>'
    + '<div class="rs-note">Approval: Accounts, then the Owner. Your schedule changes only after both approve. You cannot edit a request after submitting; you can cancel it while it is pending.</div></div>';
  return h;
}

function l2QueueHtml(){
  const q = L2.queue; if(!q) return '<div class="rs-note">Loading…</div>';
  let h = '';
  if(!q.length) h += '<div class="rs-note">No applications waiting.</div>';
  q.forEach(a => { h += '<div class="rs-card" style="cursor:pointer" onclick="App.l2Open(' + a.id + ')"><div class="rs-row" style="justify-content:space-between"><b>' + escapeHtml(a.ref + ' · ' + a.name) + '</b>' + (a.myTurn ? '<span class="rs-pill w">YOUR TURN</span>' : l2Pill(a.status)) + '</div><div style="font-size:12.5px">' + escapeHtml(a.icon + ' ' + a.categoryName) + ' · ' + a.startDate + ' → ' + a.endDate + ' · ' + a.calendarDays + ' day(s) · ' + escapeHtml(a.department) + '</div></div>'; });
  return h;
}

function l2DetailHtml(){
  const a = L2.detail; if(!a) return '<div class="rs-note">Loading…</div>';
  let h = '<div class="rs-row" style="justify-content:space-between"><button class="rs-btn" onclick="App.l2View(\'approvals\')">‹ Approvals</button>' + l2Pill(a.status) + '</div>';
  h += '<div class="rs-card"><b>' + escapeHtml(a.ref + ' · ' + a.name + ' · ' + a.department) + '</b><div style="font-size:12.5px;margin-top:4px">' + escapeHtml(a.icon + ' ' + a.categoryName) + ' · ' + l2Date(a.startDate) + ' → ' + l2Date(a.endDate)
    + '<br>' + a.calendarDays + ' calendar · ' + a.rosteredDays + ' rostered day(s)' + (a.deductDays !== null ? ' · deducts ' + a.deductDays + ' (' + a.deductFrom + ')' : ' · balance check: by hand') + '<br>Return to work: ' + l2Date(a.returnDate) + (a.returnTime ? ' ' + a.returnTime : '')
    + '<br>Reason: ' + escapeHtml(a.reason) + '</div>';
  const b = a.balanceBefore;
  if(b) h += '<div class="rs-note">' + (b.active ? 'Annual balance (without this request): ' + b.available : 'Balance not active: ' + escapeHtml(b.reason)) + '</div>';
  (a.documents || []).forEach(d => { h += '<div class="rs-note">📎 <a href="#" onclick="App.l2Doc(' + a.id + ',' + d.id + ');return false">' + escapeHtml(d.filename) + '</a> (opening is logged)</div>'; });
  const st = a.staffingNow || a.staffing || [];
  st.forEach(s => { h += '<div class="rs-banner ' + (s.ruleStatus === 'APPROVED' ? 'rs-bad' : 'rs-warn') + '">Staffing: ' + escapeHtml(s.message) + '</div>'; });
  h += '</div><div class="rs-card rs-tl"><b style="font-size:13px">Approval record</b><div>Submitted · ' + new Date(a.createdAt).toLocaleString() + '</div>';
  a.approvals.forEach(x => { h += '<div>' + (x.decision === 'APPROVED' ? '✓' : '✗') + ' ' + ({ accounts: 'Accounts', special: 'First approver', owner: 'Owner' })[x.stage] + ' · ' + escapeHtml(x.actor.name) + ' · ' + new Date(x.at).toLocaleString() + (x.note ? ' · "' + escapeHtml(x.note) + '"' : '') + (x.staffingException ? '<br>⚠ Staffing exception: ' + escapeHtml(x.staffingException) : '') + '</div>'; });
  h += '</div>';
  if(a.myTurn){
    const short = st.some(s => s.ruleStatus === 'APPROVED');
    h += '<div class="rs-card"><div class="rs-note">' + (a.status === 'PENDING_OWNER' ? 'Final approval: the roster is marked and the employee is notified.' : 'Step 1 of 2: approving sends it to the Owner.') + ' Staffing never blocks a leave request; the Manager arranges cover with a schedule proposal.</div>'
      + '<textarea id="l2Note" class="rs-in" style="width:100%" rows="2" placeholder="Note (required to reject)" oninput="L2.note=this.value">' + escapeHtml(L2.note) + '</textarea>'
      + (a.status === 'PENDING_OWNER' && short ? '<textarea id="l2Exc" class="rs-in" style="width:100%;margin-top:6px" rows="2" placeholder="Operational staffing exception reason (needed for non-statutory leave below an approved minimum)" oninput="L2.exception=this.value">' + escapeHtml(L2.exception) + '</textarea>' : '')
      + '<div class="rs-row" style="margin-top:8px"><button class="rs-btn ok" onclick="App.l2Decide(\'approve\')">' + (a.status === 'PENDING_OWNER' ? 'Approve leave' : 'Approve · send to Owner') + '</button><button class="rs-btn bad" onclick="App.l2Decide(\'reject\')">Reject</button></div></div>';
  } else if(a.status === 'APPROVED' && L2.perms.finalApprove){
    h += '<div class="rs-card"><textarea id="l2Cr" class="rs-in" style="width:100%" rows="2" placeholder="Reason for cancelling this approved leave" oninput="L2.cancelReason=this.value"></textarea><button class="rs-btn bad" style="margin-top:6px" onclick="App.l2OwnerCancel()">Cancel approved leave (restores the roster)</button></div>';
  }
  return h;
}

function l2TeamHtml(){
  const t = L2.team; if(!t) return '<div class="rs-note">Loading…</div>';
  let h = '<div class="rs-note">Next 3 months. Dates and leave type only; reasons and documents are private.</div>';
  if(!t.length) h += '<div class="rs-note">Nobody is away.</div>';
  t.forEach(a => { h += '<div class="rs-card rs-row" style="justify-content:space-between"><span><b>' + escapeHtml(a.name) + '</b> · ' + escapeHtml(a.department) + '<br><span style="font-size:12.5px">' + escapeHtml(a.icon + ' ' + a.categoryName) + ' · ' + a.startDate + ' → ' + a.endDate + '</span></span>' + l2Pill(a.status) + '</div>'; });
  return h;
}

function l2SetupHtml(){
  const pol = L2.policy, recs = L2.records, p = L2.perms;
  if(!pol || !recs) return '<div class="rs-note">Loading…</div>';
  let h = '<div class="rs-banner rs-info">Nothing here is invented. Accounts enters the policy and employment records from company policy and contracts; an authorised HR / legal person checks the policy against Saudi labour requirements; the Owner approves. Until then balances read "Not yet active".</div>';
  // Policy
  h += '<div class="rs-card"><b style="font-size:13px">Leave policy</b><div class="rs-note">Active: ' + (pol.active ? 'version ' + pol.active.id + ', effective ' + pol.active.effectiveFrom : '<b>none</b>') + '</div>';
  pol.versions.forEach(v => {
    h += '<div class="rs-diff" style="grid-template-columns:1fr auto"><span>Version ' + v.id + ' · by ' + escapeHtml(v.enteredBy ? v.enteredBy.name : '') + (v.hr ? '<br><span class="rs-note">HR/legal: ' + escapeHtml(v.hr.verifierName + ' · ' + v.hr.verifiedOn + ' · ' + v.hr.reference) + '</span>' : '') + (v.approvedBy ? '<br><span class="rs-note">approved by ' + escapeHtml(v.approvedBy.name) + ', effective ' + v.effectiveFrom + '</span>' : '') + '</span><span class="rs-pill">' + v.status + '</span></div>';
    if(v.status === 'DRAFT' && p.accounts) h += '<div class="rs-row" style="margin:4px 0"><input id="l2HrN' + v.id + '" class="rs-in" placeholder="HR / legal verifier name" oninput="L2.hr.verifierName=this.value"><input id="l2HrD' + v.id + '" type="date" class="rs-in" oninput="L2.hr.verifiedOn=this.value"><input id="l2HrR' + v.id + '" class="rs-in" placeholder="Reference (memo no.)" oninput="L2.hr.reference=this.value"><button class="rs-btn" onclick="App.l2Hr(' + v.id + ')">Record HR / legal check</button></div>';
    if(v.status === 'HR_VERIFIED' && p.finalApprove) h += '<div class="rs-row" style="margin:4px 0"><label class="rs-note">Effective from <input id="l2Eff' + v.id + '" type="date" class="rs-in" oninput="L2.effFrom=this.value"></label><button class="rs-btn ok" onclick="App.l2PolDecide(' + v.id + ',\'approve\')">Approve policy</button><input id="l2PolN' + v.id + '" class="rs-in" placeholder="Reason if rejecting" oninput="L2.polNote=this.value"><button class="rs-btn bad" onclick="App.l2PolDecide(' + v.id + ',\'reject\')">Reject</button></div>';
  });
  if(p.accounts){
    const d = L2.draft || (L2.draft = { rounding: 0.5, categories: pol.categories.map(c => ({ code: c.code, deducts: 'NONE', dayBasis: 'CALENDAR', docAfterDays: null, noticeDays: 0, backdateDays: 0, statutory: false, active: true })) });
    h += '<div style="margin-top:8px"><b style="font-size:12.5px">New policy draft</b><div class="rs-note">Fill in from the approved company policy. Every value is your entry, nothing is pre-set by the system.</div><div class="rs-scroll"><table class="rs-grid" style="font-size:11.5px"><thead><tr><th class="nm">Type</th><th>Deducts</th><th>Days</th><th>Doc if &gt; days</th><th>Notice</th><th>Back-date</th><th>Statutory</th><th>On</th></tr></thead><tbody>';
    d.categories.forEach((c, i) => { const nm = (pol.categories.find(x => x.code === c.code) || {}).name;
      const sel = (f, opts) => '<select id="l2P' + f + i + '" class="rs-in" onchange="App.l2Rule(' + i + ',\'' + f + '\',this.value)">' + opts.map(o => '<option' + (String(c[f]) === o ? ' selected' : '') + '>' + o + '</option>').join('') + '</select>';
      const num = f => '<input id="l2P' + f + i + '" class="rs-in" style="width:56px" type="number" min="0" value="' + (c[f] === null ? '' : c[f]) + '" onchange="App.l2Rule(' + i + ',\'' + f + '\',this.value)">';
      h += '<tr><td class="nm">' + escapeHtml(nm) + '</td><td>' + sel('deducts', ['NONE', 'ANNUAL', 'SICK']) + '</td><td>' + sel('dayBasis', ['CALENDAR', 'ROSTERED']) + '</td><td>' + num('docAfterDays') + '</td><td>' + num('noticeDays') + '</td><td>' + num('backdateDays') + '</td>'
        + '<td><input id="l2Ps' + i + '" type="checkbox" ' + (c.statutory ? 'checked' : '') + ' onchange="App.l2Rule(' + i + ',\'statutory\',this.checked)"></td><td><input id="l2Pa' + i + '" type="checkbox" ' + (c.active ? 'checked' : '') + ' onchange="App.l2Rule(' + i + ',\'active\',this.checked)"></td></tr>'; });
    h += '</tbody></table></div><div class="rs-row" style="margin-top:6px"><label class="rs-note">Rounding <select id="l2Round" class="rs-in" onchange="L2.draft.rounding=Number(this.value)">' + [0.25, 0.5, 1].map(x => '<option' + (d.rounding === x ? ' selected' : '') + '>' + x + '</option>').join('') + '</select></label><button class="rs-btn pri" onclick="App.l2SavePolicy()">Save draft</button></div></div>';
  }
  h += '</div>';
  // Records
  h += '<div class="rs-card"><b style="font-size:13px">Employment records</b>';
  recs.forEach(x => {
    const a = x.active, pe = x.pending;
    h += '<div class="rs-diff" style="grid-template-columns:1fr auto"><span><b>' + escapeHtml(x.name) + '</b> · ' + escapeHtml(x.department) + '<br><span class="rs-note">' + (a ? 'Approved: ID ' + escapeHtml(a.employeeNo || '—') + ', joined ' + a.joiningDate + ', ' + a.entitlementDays + ' d/yr, opening ' + a.openingBalance + ' @ ' + a.openingAsOf : 'No approved record') + (pe ? '<br>Pending: joined ' + pe.joiningDate + ', ' + pe.entitlementDays + ' d/yr, opening ' + pe.openingBalance + ' @ ' + pe.openingAsOf + ' · source ' + escapeHtml(pe.sourceRef || '') : '') + '</span></span><span>'
      + (pe && p.finalApprove ? '<button class="rs-btn ok" onclick="App.l2RecDecide(' + pe.id + ',true)">Approve</button> <button class="rs-btn bad" onclick="App.l2RecDecide(' + pe.id + ',false)">Reject</button>' : (pe ? '<span class="rs-pill w">WAITING · OWNER</span>' : a ? '<span class="rs-pill g">APPROVED</span>' : '<span class="rs-pill">MISSING</span>')) + '</span></div>';
  });
  if(p.finalApprove && recs.some(x => x.pending)) h += '<input id="l2RecNote" class="rs-in" style="width:100%;margin-top:6px" placeholder="Reason, required if you reject a record" oninput="L2.recNote=this.value">';
  if(p.accounts){
    const r = L2.rec;
    h += '<div style="margin-top:8px"><b style="font-size:12.5px">Enter / update a record</b><div class="rs-row" style="margin-top:4px"><select id="l2RecU" class="rs-in" onchange="L2.rec.userId=this.value"><option value="">Employee…</option>' + recs.map(x => '<option value="' + escapeHtml(x.id) + '"' + (r.userId === x.id ? ' selected' : '') + '>' + escapeHtml(x.name) + '</option>').join('') + '</select>'
      + '<input id="l2RecN" class="rs-in" placeholder="Employee ID" value="' + escapeHtml(r.employeeNo) + '" oninput="L2.rec.employeeNo=this.value"></div><div class="rs-row" style="margin-top:4px"><label class="rs-note">Joined <input id="l2RecJ" type="date" class="rs-in" value="' + r.joiningDate + '" oninput="L2.rec.joiningDate=this.value"></label>'
      + '<input id="l2RecE" class="rs-in" style="width:110px" type="number" step="0.5" placeholder="Days / year" value="' + r.entitlementDays + '" oninput="L2.rec.entitlementDays=this.value"><input id="l2RecO" class="rs-in" style="width:110px" type="number" step="0.5" placeholder="Opening bal." value="' + r.openingBalance + '" oninput="L2.rec.openingBalance=this.value">'
      + '<label class="rs-note">as of <input id="l2RecA" type="date" class="rs-in" value="' + r.openingAsOf + '" oninput="L2.rec.openingAsOf=this.value"></label></div><div class="rs-row" style="margin-top:4px"><input id="l2RecS" class="rs-in" style="flex:1" placeholder="Source (contract / record reference)" value="' + escapeHtml(r.sourceRef) + '" oninput="L2.rec.sourceRef=this.value"><button class="rs-btn pri" onclick="App.l2SaveRec()">Send to Owner</button></div></div>';
  }
  h += '</div>';
  // Special approver (decision I)
  if(p.finalApprove){
    const cur = L2.specials || [];
    h += '<div class="rs-card"><b style="font-size:13px">First approver for the Accountant\'s own leave</b><div class="rs-note">One permission only: approve or reject step 1 of the Accountant\'s leave. Must not be in Accounts and not the Owner. Without one, the Accountant\'s requests stay pending.</div>'
      + (cur.length ? cur.map(c => '<div class="rs-row" style="justify-content:space-between"><span>' + escapeHtml(c.userId) + '</span><button class="rs-btn bad" onclick="App.l2Special(\'' + escapeHtml(c.userId) + '\',false)">Revoke</button></div>').join('') : '<div class="rs-banner rs-warn">Not appointed.</div>')
      + '<div class="rs-row"><select id="l2Sp" class="rs-in" onchange="L2.special=this.value"><option value="">Choose…</option>' + recs.filter(x => x.department !== 'Accounts').map(x => '<option value="' + escapeHtml(x.id) + '">' + escapeHtml(x.name + ' · ' + x.department) + '</option>').join('') + '</select><button class="rs-btn pri" onclick="App.l2Special(L2.special,true)">Appoint</button></div></div>';
  }
  return h;
}

Object.assign(App, {
  l2View(v){ L2.view = v; if(v === 'mine') L2.me = null; if(v === 'approvals') L2.queue = null; if(v === 'team') L2.team = null; if(v === 'setup'){ L2.policy = null; L2.records = null; L2.specials = null; } renderLeave2Screen(true); },
  l2Apply(){ L2.form = { categoryCode: '', startDate: '', endDate: '', reason: '', docs: [], preview: null }; L2.view = 'apply'; renderLeave2Screen(true); },
  async l2Preview(){ const f = L2.form; if(!f.categoryCode || !f.startDate || !f.endDate){ renderLeave2Screen(true); return; }
    try{ f.preview = await api('POST', '/api/leave2/preview', { categoryCode: f.categoryCode, startDate: f.startDate, endDate: f.endDate }); }catch(e){ showToast(e.message); } renderLeave2Screen(true); },
  l2AddDoc(input){ const file = input.files && input.files[0]; if(!file) return;
    if(file.size > 4500000){ showToast('File too large (max 4.5 MB).'); return; }
    const rd = new FileReader(); rd.onload = () => { L2.form.docs.push({ filename: file.name, dataUri: rd.result }); renderLeave2Screen(true); }; rd.readAsDataURL(file); },
  l2DelDoc(i){ L2.form.docs.splice(i, 1); renderLeave2Screen(true); },
  async l2Submit(){ const f = L2.form;
    try{ const r = await api('POST', '/api/leave2/applications', { categoryCode: f.categoryCode, startDate: f.startDate, endDate: f.endDate, reason: f.reason, documents: f.docs });
      showToast('Submitted · ' + r.application.ref); App.l2View('mine'); }catch(e){ showToast(e.message); } },
  async l2Cancel(id){ try{ await api('POST', '/api/leave2/applications/' + id + '/cancel', { reason: 'Cancelled by applicant' }); showToast('Cancelled'); }catch(e){ showToast(e.message); } App.l2View('mine'); },
  async l2Open(id){ L2.view = 'detail'; L2.detail = null; L2.note = ''; L2.exception = ''; renderLeave2Screen(true);
    try{ L2.detail = (await api('GET', '/api/leave2/applications/' + id)).application; }catch(e){ L2.error = e.message; } renderLeave2Screen(true); },
  async l2Decide(act){ const a = L2.detail;
    try{ await api('POST', '/api/leave2/applications/' + a.id + '/' + act, { note: L2.note, staffingException: L2.exception }); showToast(act === 'approve' ? 'Approved' : 'Rejected'); }catch(e){ showToast(e.message); }
    await App.l2Open(a.id); },
  async l2OwnerCancel(){ const a = L2.detail; try{ await api('POST', '/api/leave2/applications/' + a.id + '/cancel', { reason: L2.cancelReason }); showToast('Cancelled · roster restored'); }catch(e){ showToast(e.message); } await App.l2Open(a.id); },
  async l2Doc(appId, docId){ try{ const d = (await api('GET', '/api/leave2/applications/' + appId + '/documents/' + docId)).document;
    const a = document.createElement('a'); a.href = d.dataUri; a.download = d.filename; document.body.appendChild(a); a.click(); a.remove(); }catch(e){ showToast(e.message); } },
  l2Rule(i, f, v){ const c = L2.draft.categories[i]; if(f === 'statutory' || f === 'active') c[f] = !!v; else if(f === 'deducts' || f === 'dayBasis') c[f] = v; else c[f] = v === '' ? (f === 'docAfterDays' ? null : 0) : Math.max(0, Math.round(Number(v))); },
  async l2SavePolicy(){ try{ await api('POST', '/api/leave2/policy', { rules: L2.draft }); showToast('Policy draft saved'); L2.draft = null; }catch(e){ showToast(e.message); } App.l2View('setup'); },
  async l2Hr(id){ try{ await api('POST', '/api/leave2/policy/' + id + '/hr-verify', L2.hr); showToast('HR / legal check recorded'); }catch(e){ showToast(e.message); } App.l2View('setup'); },
  async l2PolDecide(id, act){ try{ await api('POST', '/api/leave2/policy/' + id + '/' + act, { effectiveFrom: L2.effFrom, note: L2.polNote }); showToast(act === 'approve' ? 'Policy approved' : 'Policy rejected'); }catch(e){ showToast(e.message); } App.l2View('setup'); },
  async l2SaveRec(){ const r = L2.rec; try{ await api('POST', '/api/leave2/records', Object.assign({}, r, { entitlementDays: Number(r.entitlementDays), openingBalance: Number(r.openingBalance) })); showToast('Sent to the Owner'); }catch(e){ showToast(e.message); } App.l2View('setup'); },
  async l2RecDecide(id, ok){ try{ await api('POST', '/api/leave2/records/' + id + '/' + (ok ? 'approve' : 'reject'), { note: ok ? '' : (L2.recNote || '') }); showToast(ok ? 'Record approved' : 'Record returned'); }catch(e){ showToast(e.message); } App.l2View('setup'); },
  async l2Special(userId, grant){ if(!userId){ showToast('Choose an employee.'); return; }
    try{ await api('PUT', '/api/roster/admin/permissions', { userId, perm: 'leave.first_approve_accountant', grant }); showToast(grant ? 'Appointed' : 'Revoked'); }catch(e){ showToast(e.message); } App.l2View('setup'); },
});
