/* Guest QR Codes — Owner/Admin screen inside Ops (2026-10).
   Lists the 45 room QR codes for the guest services page, renders each code
   (vendored qrcode-generator, MIT), downloads single PNGs, prints all codes
   as branded A4 sheets (browser "Save as PDF"), enable / disable /
   regenerate, and shows 30-day scan and request counts. */
const GqrState = { rooms: null, enabled: false, loading: false, error: null, busy: null };

function gqrMatrix(text){
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  return q;
}
// Crisp PNG with a 4-module quiet zone (required for reliable scanning).
function gqrPng(text, px){
  const q = gqrMatrix(text), n = q.getModuleCount(), quiet = 4, cell = Math.max(2, Math.floor(px / (n + quiet * 2)));
  const size = cell * (n + quiet * 2);
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, size, size); g.fillStyle = '#132A4A';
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
  main.innerHTML = h;
}

function gqrPrintHtml(rooms){
  const cards = rooms.filter(r => r.enabled).map(r => '<div class="gqp-card"><div class="gqp-top"><img src="/logo.png" alt=""><div><b>NAS HOTEL</b><span>BY DEFAF HOSPITALITY</span></div></div>'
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
.gqr-sum b{display:block;font-size:22px;color:#132A4A;font-variant-numeric:tabular-nums}.gqr-sum span{font-size:11.5px;color:#5C6478}
.gqr-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:10px}
.gqr-card{display:flex;gap:10px;align-items:center;background:var(--surface,#fff);border:1px solid var(--border,#E4E7F0);border-radius:14px;padding:10px}
.gqr-card img{width:96px;height:96px;image-rendering:pixelated;flex:none}
.gqr-card.off img{opacity:.25}
.gqr-meta{display:flex;flex-direction:column;gap:3px;min-width:0}
.gqr-meta b{font-size:16px;color:#132A4A}.gqr-meta small{color:#5C6478;font-size:12px}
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
  #gqrPrint{display:block!important;position:absolute;left:0;top:0;width:100%}
  .gqp-page{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:repeat(3,minmax(0,1fr));gap:6mm;height:262mm;overflow:hidden;page-break-after:always;break-after:page}
  .gqp-page:last-child{page-break-after:auto;break-after:auto}
  .gqp-card{border:1.2mm solid #B48A55;border-radius:5mm;padding:3mm;overflow:hidden;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1.5mm;font-family:Georgia,serif;color:#132A4A;background:#FAF7F2!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .gqp-top{display:flex;align-items:center;gap:3mm}.gqp-top img{width:9mm}.gqp-top b{display:block;letter-spacing:.25em;font-size:12pt;font-weight:400}.gqp-top span{font-size:6pt;letter-spacing:.25em;color:#B48A55}
  .gqp-room{font-size:18pt;line-height:1.1}.gqp-room span{font-size:14pt;color:#B48A55;margin-inline-start:3mm}
  .gqp-qr{width:40mm;height:40mm;image-rendering:pixelated}
  .gqp-cta{font-size:11pt}.gqp-cta.ar{direction:rtl;font-family:Tahoma,sans-serif}
  .gqp-small{font-size:6.5pt;color:#6A7180;font-family:Arial,sans-serif;text-align:center}
}`;
  const el = document.createElement('style'); el.textContent = css; document.head.appendChild(el);
})();

Object.assign(App, {
  async gqrOpen(){
    OpsState.view = 'gqr'; GqrState.error = null; renderOpsScreen();
    try{ const r = await api('GET', '/api/admin/guest-qr'); GqrState.rooms = r.rooms; GqrState.enabled = r.enabled; }
    catch(e){ GqrState.error = e.message; }
    if(OpsState.view === 'gqr') renderOpsScreen();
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
