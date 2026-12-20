/* Guest QR Codes — Owner/Admin screen inside Ops (2026-10).
   Lists the 45 room QR codes for the guest services page, renders each code
   (vendored qrcode-generator, MIT), downloads single PNGs, prints all codes
   as branded A4 sheets (browser "Save as PDF"), enable / disable /
   regenerate, and shows 30-day scan and request counts. */
const GqrState = { rooms: null, enabled: false, loading: false, error: null, busy: null };
// Room TVs (2026-12): Samsung TV app -> same requests as the room's QR page (guesttv.js).
const GtvState = { tvs: null, rooms: [], enabled: false, error: null };

function gqrMatrix(text){
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  return q;
}
// Crisp PNG with a 4-module quiet zone (required for reliable scanning).
function gqrPng(text, px){
  const q = gqrMatrix(text), n = q.getModuleCount(), quiet = 4, cell = Math.max(2, Math.floor(px / (n + quiet * 2)));
  const size = cell * (n + quiet * 2);
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, size, size); g.fillStyle = '#002E6D';
  for(let r = 0; r < n; r++) for(let col = 0; col < n; col++) if(q.isDark(r, col)) g.fillRect((col + quiet) * cell, (r + quiet) * cell, cell, cell);
  return c.toDataURL('image/png');
}

function renderGqrScreen(){
  const main = document.getElementById('mainArea');
  if(!isAdmin()){ main.innerHTML = opsBackBtn() + '<div class="empty-state" style="padding:40px 16px;"><div class="big">🔒</div>Guest QR Codes are Owner/Admin only.</div>'; return; }
  const s = GqrState;
  let h = opsBackBtn() + '<div class="section-title" style="margin-top:4px;">Guest QR Codes</div>';
  h += '<div class="empty-state" style="text-align:left;padding:8px 2px;font-size:12.5px;">One code per room. Guests scan it to open Guest Services for that room — no app, no login. Requests arrive here as normal tasks. Regenerating a code makes the old sticker stop working.</div>';
  if(s.error) h += '<div class="banner-error">' + escapeHtml(s.error) + '</div>';
  if(!s.rooms){ main.innerHTML = h + '<div class="empty-state" style="padding:24px 16px;">Loading…</div>'; return; }
  const on = s.rooms.filter(r => r.enabled).length, scans = s.rooms.reduce((a, r) => a + r.scans30, 0), reqs = s.rooms.reduce((a, r) => a + r.requests30, 0);
  if(!s.enabled) h += '<div class="banner-error" id="gqrOff" style="background:#FFF3DE;color:#8a5200;border-color:#F2D29B">Guest page is switched off on this server (GUEST_QR_ENABLED). Codes can be prepared and printed; scanning shows "not found" until it is switched on.</div>';
  h += '<div class="gqr-sum"><div><b>' + s.rooms.length + '</b><span>rooms</span></div><div><b>' + on + '</b><span>codes active</span></div><div><b>' + scans + '</b><span>scans · 30 days</span></div><div><b>' + reqs + '</b><span>requests · 30 days</span></div></div>';
  h += '<div style="display:flex;gap:8px;flex-wrap:wrap;margin:8px 0 12px"><button class="btn btn-primary" id="gqrPrintAll" style="width:auto;padding:10px 16px" onclick="App.gqrPrint()">Print all ' + s.rooms.length + ' (PDF)</button></div>';
  h += '<div class="gqr-grid">' + s.rooms.map(r => {
    const img = gqrPng(r.url, 240);
    return '<div class="gqr-card' + (r.enabled ? '' : ' off') + '" id="gqr-' + r.room + '"><img alt="QR room ' + r.room + '" src="' + img + '"><div class="gqr-meta"><b>Room ' + r.room + '</b>'
      + '<span class="gqr-pill ' + (r.enabled ? 'on' : 'off') + '">' + (r.enabled ? 'Active' : 'Off') + '</span>'
      + '<small>' + r.scans30 + ' scans · ' + r.requests30 + ' requests (30 d)' + (r.version > 1 ? ' · v' + r.version : '') + '</small>'
      + '<div class="gqr-act"><button onclick="App.gqrDownload(' + r.room + ')">Download</button>'
      + '<button onclick="App.gqrToggle(' + r.room + ',' + (r.enabled ? 'false' : 'true') + ')">' + (r.enabled ? 'Disable' : 'Enable') + '</button>'
      + '<button class="danger" onclick="App.gqrRegenerate(' + r.room + ')">Regenerate</button></div></div></div>';
  }).join('') + '</div>';
  h += gtvSectionHtml();
  main.innerHTML = h;
}

function gtvSectionHtml(){
  const s = GtvState;
  let h = '<div class="section-title" style="margin-top:22px;">Room TVs</div>';
  h += '<div class="empty-state" style="text-align:left;padding:8px 2px;font-size:12.5px;">NAS Hotel TV app: guests send the same requests as the QR page with the TV remote. A new TV appears here as <b>waiting</b> after it is switched on — choose its room once.</div>';
  if(s.error) return h + '<div class="banner-error">' + escapeHtml(s.error) + '</div>';
  if(!s.tvs) return h + '<div class="empty-state" style="padding:12px 16px;">Loading…</div>';
  if(!s.enabled) h += '<div class="banner-error" style="background:#FFF3DE;color:#8a5200;border-color:#F2D29B">TV requests are switched off on this server (GUEST_TV_ENABLED and GUEST_QR_ENABLED). TVs can be assigned now; requests start when it is switched on.</div>';
  if(!s.tvs.length) return h + '<div class="empty-state" style="padding:12px 16px;">No TVs yet. Switch on a TV with the NAS Hotel app — it will appear here.</div>';
  const opts = (sel) => '<option value="">Room…</option>' + s.rooms.map(n => '<option value="' + n + '"' + (n === sel ? ' selected' : '') + '>' + n + '</option>').join('');
  const when = (t) => t ? new Date(t).toLocaleString() : '—';
  h += '<div class="gtv-list">' + s.tvs.map(t => {
    const id = escapeHtml(t.duid);
    return '<div class="gtv-row' + (t.room ? '' : ' wait') + '"><div><b>' + (t.room ? 'Room ' + t.room : 'Waiting') + '</b> <small>TV ' + id + (t.appVersion ? ' · app ' + escapeHtml(t.appVersion) : '') + ' · last seen ' + when(t.lastSeen) + '</small></div>'
      + '<div class="gtv-act"><select id="gtv-room-' + id + '">' + opts(t.room) + '</select><button onclick="App.gtvAssign(\'' + id + '\')">Save room</button>'
      + (t.room ? '<button onclick="App.gtvAction(\'' + id + '\',\'' + (t.enabled ? 'disable' : 'enable') + '\')">' + (t.enabled ? 'Disable' : 'Enable') + '</button>' : '')
      + '<button class="danger" onclick="App.gtvAction(\'' + id + '\',\'remove\')">Remove</button></div></div>';
  }).join('') + '</div>';
  return h;
}

function gqrPrintHtml(rooms){
  const cards = rooms.filter(r => r.enabled).map(r => '<div class="gqp-card"><img class="gqp-logo" src="/guest/brand/logo-color.png" alt="NAS Hotel">'
    + '<div class="gqp-room">Room ' + r.room + ' <span>غرفة ' + r.room + '</span></div><img class="gqp-qr" src="' + gqrPng(r.url, 600) + '" alt="">'
    + '<div class="gqp-cta">Scan for Guest Services</div><div class="gqp-cta ar">امسح الرمز لخدمات الضيوف</div><div class="gqp-small">No app · No login · Housekeeping · Maintenance · Coffee Shop · Reception</div></div>');
  const pages = [];
  for(let i = 0; i < cards.length; i += 6) pages.push('<section class="gqp-page">' + cards.slice(i, i + 6).join('') + '</section>');
  return pages.join('');
}

(function(){
  const css = `
.gqr-sum{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:6px 0}
.gqr-sum div{background:var(--surface,#fff);border:1px solid var(--border,#E4E7F0);border-radius:12px;padding:10px;text-align:center}
.gqr-sum b{display:block;font-size:22px;color:#002E6D;font-variant-numeric:tabular-nums}.gqr-sum span{font-size:11.5px;color:#666666}
.gtv-list{display:flex;flex-direction:column;gap:8px}
.gtv-row{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;background:var(--surface,#fff);border:1px solid var(--border,#E4E7F0);border-radius:12px;padding:10px 12px}
.gtv-row.wait{border-color:#DBA5AB;background:#FFF7F8}
.gtv-row small{color:#666;font-size:11.5px}
.gtv-act{display:flex;gap:6px;flex-wrap:wrap}
.gtv-act button,.gtv-act select{padding:6px 10px;border-radius:8px;border:1px solid var(--border,#E4E7F0);background:#fff;font-size:12.5px}
.gtv-act button.danger{color:#b00020}
.gqr-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:10px}
.gqr-card{display:flex;gap:10px;align-items:center;background:var(--surface,#fff);border:1px solid var(--border,#E4E7F0);border-radius:14px;padding:10px}
.gqr-card img{width:96px;height:96px;image-rendering:pixelated;flex:none}
.gqr-card.off img{opacity:.25}
.gqr-meta{display:flex;flex-direction:column;gap:3px;min-width:0}
.gqr-meta b{font-size:16px;color:#002E6D}.gqr-meta small{color:#666666;font-size:12px}
.gqr-pill{align-self:flex-start;font-size:11px;font-weight:700;border-radius:999px;padding:2px 8px}.gqr-pill.on{background:#E3F4EA;color:#1E8A57}.gqr-pill.off{background:#F1F2F5;color:#666}
.gqr-act{display:flex;gap:4px;flex-wrap:wrap;margin-top:2px}
.gqr-act button{border:1px solid var(--border,#E4E7F0);background:#fff;border-radius:8px;padding:5px 8px;font-size:12px;font-weight:600}
.gqr-act button.danger{color:#B42318;border-color:#F1C4BF}
#gqrPrint{display:none}
@media (max-width:520px){.gqr-sum{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media print{
  @page{size:A4;margin:10mm}
  body *{visibility:hidden!important}
  #gqrPrint,#gqrPrint *{visibility:visible!important}
  #gqrPrint{display:block!important;position:absolute;left:0;top:0;width:100%;background:#FFFFFF}
  html,body{background:#FFFFFF!important}
  .gqp-page{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:repeat(3,minmax(0,1fr));gap:6mm;height:262mm;overflow:hidden;page-break-after:always;break-after:page}
  .gqp-page:last-child{page-break-after:auto;break-after:auto}
  .gqp-card{border:1mm solid #002E6D;border-bottom-width:3mm;border-bottom-color:#DBA5AB;border-radius:5mm;padding:4mm 3mm 3mm;overflow:hidden;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:space-evenly;gap:1mm;font-family:'DIN Next LT Arabic','DIN Next LT Pro','Segoe UI',Arial,sans-serif;color:#002E6D;background:#FFFFFF!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .gqp-logo{height:12mm;width:auto}
  .gqp-room{font-size:18pt;line-height:1.1;font-weight:500}.gqp-room span{font-size:15pt;margin-inline-start:3mm;padding-inline-start:3mm;border-inline-start:.6mm solid #DBA5AB}
  .gqp-qr{width:38mm;height:38mm;image-rendering:pixelated}
  .gqp-cta{font-size:11pt}.gqp-cta.ar{direction:rtl}
  .gqp-small{font-size:6.5pt;color:#666666;text-align:center}
}`;
  const el = document.createElement('style'); el.textContent = css; document.head.appendChild(el);
})();

Object.assign(App, {
  async gqrOpen(){
    OpsState.view = 'gqr'; GqrState.error = null; renderOpsScreen();
    try{ const r = await api('GET', '/api/admin/guest-qr'); GqrState.rooms = r.rooms; GqrState.enabled = r.enabled; }
    catch(e){ GqrState.error = e.message; }
    try{ const t = await api('GET', '/api/admin/guest-tv'); GtvState.tvs = t.tvs; GtvState.rooms = t.rooms; GtvState.enabled = t.enabled; GtvState.error = null; }
    catch(e){ GtvState.error = e.message; }
    if(OpsState.view === 'gqr') renderOpsScreen();
  },
  async gtvAssign(duid){
    const sel = document.getElementById('gtv-room-' + duid); const room = sel ? Number(sel.value) : 0;
    if(!room){ showToast('Choose a room first'); return; }
    try{ await api('POST', '/api/admin/guest-tv', { duid, room }); showToast('TV ' + duid + ' is now Room ' + room); }
    catch(e){ showToast(e.message); }
    App.gqrOpen();
  },
  async gtvAction(duid, action){
    if(action === 'remove' && !confirm('Remove TV ' + duid + '? It will show "not set up" until it is assigned again.')) return;
    try{ await api('POST', '/api/admin/guest-tv/' + duid + '/' + action); showToast('TV ' + duid + ': ' + action + 'd'); }
    catch(e){ showToast(e.message); }
    App.gqrOpen();
  },
  gqrDownload(room){
    const r = GqrState.rooms.find(x => x.room === room); if(!r) return;
    const a = document.createElement('a'); a.href = gqrPng(r.url, 1200); a.download = 'NAS-Hotel-Room-' + room + '-QR.png';
    document.body.appendChild(a); a.click(); a.remove();
  },
  async gqrToggle(room, on){
    try{ await api('POST', '/api/admin/guest-qr/' + room + '/' + (on ? 'enable' : 'disable')); showToast('Room ' + room + ' QR ' + (on ? 'enabled' : 'disabled')); }
    catch(e){ showToast(e.message); }
    App.gqrOpen();
  },
  async gqrRegenerate(room){
    if(!confirm('Regenerate the guest QR code for Room ' + room + '? The printed sticker for this room will stop working and must be replaced.')) return;
    try{ await api('POST', '/api/admin/guest-qr/' + room + '/regenerate'); showToast('New QR code for Room ' + room + ' — print and replace the sticker'); }
    catch(e){ showToast(e.message); }
    App.gqrOpen();
  },
  gqrPrint(){
    let box = document.getElementById('gqrPrint');
    if(!box){ box = document.createElement('div'); box.id = 'gqrPrint'; document.body.appendChild(box); }
    box.innerHTML = gqrPrintHtml(GqrState.rooms || []);
    const imgs = [...box.querySelectorAll('img')];
    Promise.all(imgs.map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; }))).then(() => window.print());
  }
});
