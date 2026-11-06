'use strict';
/* =========================================================
   PERMISSIONS (Admin > Permissions) — role x permission matrix
   Rows = permissions grouped by section, columns = roles (Owner / Admin
   first, locked ON), one toggle per cell that saves immediately. "Add New
   Role" creates a custom role (department + permissions copied from an
   existing role); a custom role nobody uses can be deleted (×).
   Server side: permissions.js + GET/PUT /api/admin/permissions,
   POST /api/admin/roles, DELETE /api/admin/roles/:name (Owner / Admin only,
   every change audited). Uses app.js globals: api, State, App, isAdmin,
   adminBackBtn, escapeHtml, showToast, loadConstants, AdminState.
========================================================= */
const PermState = { data: null, loading: false, error: null, q: '', adding: false, form: { name: '', department: '', copyFrom: '' }, busy: false, formError: null };

function permLoad(){
  PermState.loading = true; PermState.error = null;
  return api('GET', '/api/admin/permissions')
    .then(d => { PermState.data = d; })
    .catch(e => { PermState.error = e.message; })
    .finally(() => { PermState.loading = false; if(State.activeTab === 'admin' && AdminState.section === 'permissions') renderPermissionsScreen(); });
}

function permRowMatches(p, group, q){
  if(!q) return true;
  return (p.label + ' ' + p.description + ' ' + p.key + ' ' + group).toLowerCase().includes(q);
}

function renderPermissionsScreen(){
  const main = document.getElementById('mainArea');
  if(!isAdmin()){ main.innerHTML = '<div class="empty-state" style="padding:40px 16px;"><div class="big">🔒</div>Permissions are managed by Owner / Admin only.</div>'; return; }
  if(!PermState.data && !PermState.loading && !PermState.error) permLoad();
  // Keep the table's scroll position across re-renders (the app re-renders
  // every 8 s on its background poll).
  const oldScroll = document.getElementById('permScroll');
  const keep = oldScroll ? { left: oldScroll.scrollLeft, top: oldScroll.scrollTop } : null;

  let h = adminBackBtn();
  h += '<div class="section-title" style="margin-top:4px;" id="permTitle">Permissions'
    + '<button class="um-actionbtn" id="permAddRoleBtn" onclick="App.permStartAdd()">+ Add New Role</button></div>';
  h += '<div class="assumption-note">Permissions are per role — every user with that role gets the same access. Owner / Admin always has everything. '
    + 'User logins, this screen and system settings always stay Owner / Admin only. Changes apply on the user\'s next refresh.</div>';
  if(PermState.error) h += '<div class="banner-error" id="permError">' + escapeHtml(PermState.error) + '</div>';
  const d = PermState.data;
  if(!d){ main.innerHTML = h + '<div class="empty-state" style="padding:24px 16px;">Loading…</div>'; return; }

  if(PermState.adding){
    const f = PermState.form;
    h += '<div class="um-card perm-add" id="permAddForm"><div class="um-name">Add New Role</div>';
    if(PermState.formError) h += '<div class="banner-error" id="permFormError">' + escapeHtml(PermState.formError) + '</div>';
    h += '<div class="field-label" style="margin-top:6px;">Role name</div>'
      + '<input class="text-input" id="permRoleName" maxlength="40" placeholder="e.g. Housekeeping Supervisor" value="' + escapeHtml(f.name) + '" oninput="PermState.form.name=this.value">';
    h += '<div class="field-label">Department</div><select class="text-input" id="permRoleDept" onchange="PermState.form.department=this.value">'
      + '<option value="">Choose…</option>' + d.departments.map(x => '<option value="' + escapeHtml(x) + '"' + (f.department === x ? ' selected' : '') + '>' + escapeHtml(x) + '</option>').join('') + '</select>';
    h += '<div class="field-label">Copy permissions from</div><select class="text-input" id="permRoleCopy" onchange="PermState.form.copyFrom=this.value">'
      + '<option value="">Choose…</option>' + d.roles.map(r => '<option value="' + escapeHtml(r.name) + '"' + (f.copyFrom === r.name ? ' selected' : '') + '>' + escapeHtml(r.name) + '</option>').join('') + '</select>';
    h += '<div class="perm-form-note">The department decides which task queue the role works from. Permissions start as a copy and can be changed below.</div>';
    h += '<button class="btn btn-primary" id="permRoleCreate" ' + (PermState.busy ? 'disabled' : '') + ' onclick="App.permCreateRole()">' + (PermState.busy ? 'CREATING…' : 'CREATE ROLE') + '</button>'
      + '<button class="btn btn-outline" onclick="App.permCancelAdd()">Cancel</button></div>';
  }

  h += '<input class="text-input perm-search" id="permSearch" type="search" placeholder="Search permissions…" value="' + escapeHtml(PermState.q) + '" oninput="App.permSearch(this.value)">';

  const q = PermState.q.trim().toLowerCase();
  h += '<div class="perm-scroll" id="permScroll"><table class="perm-table" id="permTable"><thead><tr><th class="perm-sticky perm-corner">Permission</th>';
  d.roles.forEach(r => {
    h += '<th class="perm-role' + (r.locked ? ' locked' : '') + '" data-role="' + escapeHtml(r.name) + '"><div class="perm-role-name">' + (r.locked ? '🔒 ' : '') + escapeHtml(r.name)
      + (!r.builtin && r.userCount === 0 ? ' <button class="perm-del" title="Delete role" data-role="' + escapeHtml(r.name) + '" onclick="App.permDeleteRole(this)">×</button>' : '') + '</div>'
      + '<div class="perm-role-sub">' + escapeHtml(r.department) + ' · ' + r.userCount + ' user' + (r.userCount === 1 ? '' : 's') + (r.builtin ? '' : ' · custom') + '</div></th>';
  });
  h += '</tr></thead><tbody>';
  d.groups.forEach(g => {
    const any = g.permissions.some(p => permRowMatches(p, g.name, q));
    h += '<tr class="perm-group" data-group="' + escapeHtml(g.name) + '"' + (any ? '' : ' style="display:none"') + '><td class="perm-sticky">' + escapeHtml(g.name) + '</td><td colspan="' + d.roles.length + '"></td></tr>';
    g.permissions.forEach(p => {
      const text = (p.label + ' ' + p.description + ' ' + p.key + ' ' + g.name).toLowerCase();
      h += '<tr class="perm-row" data-group="' + escapeHtml(g.name) + '" data-perm="' + escapeHtml(p.key) + '" data-text="' + escapeHtml(text) + '"' + (permRowMatches(p, g.name, q) ? '' : ' style="display:none"') + '>'
        + '<td class="perm-sticky"><div class="perm-label">' + escapeHtml(p.label) + '</div><div class="perm-desc">' + escapeHtml(p.description) + '</div></td>';
      d.roles.forEach(r => {
        const on = !!(d.matrix[r.name] && d.matrix[r.name][p.key]);
        h += '<td class="perm-cell' + (r.locked ? ' locked' : '') + '"><label class="perm-sw"><input type="checkbox" data-role="' + escapeHtml(r.name) + '" data-perm="' + escapeHtml(p.key) + '"'
          + (on ? ' checked' : '') + (r.locked ? ' disabled title="Owner / Admin permissions are fixed"' : ' onchange="App.permToggle(this)"')
          + ' aria-label="' + escapeHtml(r.name + ': ' + p.label) + '"><span></span></label></td>';
      });
      h += '</tr>';
    });
  });
  h += '</tbody></table></div>';
  h += '<div class="empty-state" id="permNoMatch" style="padding:16px;' + (d.groups.some(g => g.permissions.some(p => permRowMatches(p, g.name, q))) ? 'display:none;' : '') + '">No permission matches “' + escapeHtml(PermState.q) + '”.</div>';
  main.innerHTML = h;
  const sc = document.getElementById('permScroll');
  if(sc && keep){ sc.scrollLeft = keep.left; sc.scrollTop = keep.top; }
}

Object.assign(App, {
  permStartAdd(){ PermState.adding = true; PermState.formError = null; PermState.form = { name: '', department: '', copyFrom: '' }; renderPermissionsScreen(); const el = document.getElementById('permRoleName'); if(el) el.focus(); },
  permCancelAdd(){ PermState.adding = false; PermState.formError = null; renderPermissionsScreen(); },
  // Filters rows in place (no re-render) so the search box keeps focus.
  permSearch(v){
    PermState.q = v || '';
    const q = PermState.q.trim().toLowerCase();
    const rows = document.querySelectorAll('#permTable tr.perm-row');
    const visibleGroups = new Set();
    rows.forEach(tr => { const ok = !q || tr.dataset.text.includes(q); tr.style.display = ok ? '' : 'none'; if(ok) visibleGroups.add(tr.dataset.group); });
    document.querySelectorAll('#permTable tr.perm-group').forEach(tr => { tr.style.display = visibleGroups.has(tr.dataset.group) ? '' : 'none'; });
    const nm = document.getElementById('permNoMatch');
    if(nm){ nm.style.display = visibleGroups.size ? 'none' : ''; nm.textContent = 'No permission matches “' + PermState.q + '”.'; }
  },
  // Optimistic: the checkbox already shows the new value; revert + toast if the save fails.
  async permToggle(el){
    const role = el.dataset.role, perm = el.dataset.perm, allowed = !!el.checked;
    el.disabled = true;
    try{
      await api('PUT', '/api/admin/permissions', { role, perm, allowed });
      if(PermState.data && PermState.data.matrix[role]) PermState.data.matrix[role][perm] = allowed;
    }catch(e){
      el.checked = !allowed;
      showToast(e.message || 'Could not save the permission.');
    }
    el.disabled = false;
  },
  async permCreateRole(){
    const f = PermState.form;
    const n = document.getElementById('permRoleName'); if(n) f.name = n.value;
    const dsel = document.getElementById('permRoleDept'); if(dsel) f.department = dsel.value;
    const csel = document.getElementById('permRoleCopy'); if(csel) f.copyFrom = csel.value;
    if(!f.name.trim() || !f.department || !f.copyFrom){ PermState.formError = 'Enter a role name, choose a department and a role to copy from.'; renderPermissionsScreen(); return; }
    PermState.busy = true; PermState.formError = null; renderPermissionsScreen();
    try{
      await api('POST', '/api/admin/roles', { name: f.name.trim(), department: f.department, copyFrom: f.copyFrom });
      PermState.adding = false;
      showToast('Role "' + f.name.trim() + '" created');
      try{ await loadConstants(); }catch(e){ /* role lists refresh on next load */ }
      await permLoad();
    }catch(e){ PermState.formError = e.message; }
    PermState.busy = false; renderPermissionsScreen();
  },
  async permDeleteRole(el){
    const role = el.dataset.role;
    if(!confirm('Delete the role "' + role + '"? This cannot be undone.')) return;
    try{
      await api('DELETE', '/api/admin/roles/' + encodeURIComponent(role));
      showToast('Role "' + role + '" deleted');
      try{ await loadConstants(); }catch(e){}
      await permLoad();
    }catch(e){ showToast(e.message); }
  },
});

(function(){
  const css = `
.perm-search{margin:4px 0 10px}
.perm-form-note{font-size:11.5px;color:var(--text-faint,#8A93AB);margin:8px 0}
.perm-scroll{overflow:auto;max-width:100%;max-height:70vh;border:1px solid var(--border,#E4E7F0);border-radius:12px;background:#fff;-webkit-overflow-scrolling:touch}
.perm-table{border-collapse:separate;border-spacing:0;font-size:12.5px;min-width:100%}
.perm-table th,.perm-table td{border-bottom:1px solid var(--border,#E4E7F0);padding:8px 10px;vertical-align:middle;background:#fff}
.perm-table thead th{position:sticky;top:0;z-index:2;background:var(--surface2,#F1F3F8);text-align:center;font-weight:800;color:var(--nas-blue,#002E6D);min-width:92px}
.perm-table .perm-sticky{position:sticky;left:0;z-index:1;text-align:left;min-width:180px;max-width:240px;border-right:1px solid var(--border,#E4E7F0)}
.perm-table thead .perm-corner{z-index:3;background:var(--surface2,#F1F3F8)}
.perm-role-name{font-size:12px;line-height:1.25;white-space:normal}
.perm-role-sub{font-size:10px;font-weight:600;color:var(--text-dim,#5C6478);margin-top:2px}
.perm-role.locked{color:#5C6478}
.perm-del{border:0;background:#F8EDEE;color:#b42318;border-radius:50%;width:20px;height:20px;line-height:18px;font-weight:800;cursor:pointer;padding:0;margin-left:2px}
.perm-group td{background:var(--surface2,#F1F3F8)!important;font-weight:800;font-size:11px;letter-spacing:.4px;text-transform:uppercase;color:var(--text-dim,#5C6478)}
.perm-label{font-weight:700;color:var(--nas-blue,#002E6D)}
.perm-desc{font-size:11px;color:var(--text-dim,#5C6478);margin-top:2px;line-height:1.3}
.perm-cell{text-align:center}
.perm-cell.locked{background:#F7F8FA!important}
.perm-sw{display:inline-flex;cursor:pointer;position:relative}
.perm-sw input{position:absolute;opacity:0;width:1px;height:1px}
.perm-sw span{width:38px;height:22px;border-radius:999px;background:#C9CED8;position:relative;transition:background .15s;display:inline-block}
.perm-sw span::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform .15s}
.perm-sw input:checked+span{background:#002E6D}
.perm-sw input:checked+span::after{transform:translateX(16px)}
.perm-sw input:disabled+span{opacity:.45;cursor:not-allowed}
.perm-sw input:focus-visible+span{outline:2px solid #DBA5AB}
@media (max-width:520px){
  .perm-table{font-size:12px}
  .perm-table th,.perm-table td{padding:7px 6px}
  .perm-table .perm-sticky{min-width:128px;max-width:150px}
  .perm-table thead th{min-width:78px}
  .perm-desc{font-size:10.5px}
}
`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
})();
