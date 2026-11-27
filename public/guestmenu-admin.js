/* Coffee Shop Menu — Ops screen (2026-10) for the Guest QR digital menu.
   Owner / Admin: edit names (EN/AR), descriptions, prices, categories,
   photos, show/hide, add items, publish. Manager and Coffee Shop staff:
   mark items available / sold out. The server enforces the same rules. */
/* Laundry (2026-10): the same screen also manages the Laundry price list
   (shop 'laundry'): Owner / Admin edits and publishes; Manager and Laundry
   staff mark items available / unavailable. */
const GmState = { shop: 'coffee', data: null, error: null, cat: 'all', q: '', edit: null, adding: false, busy: false, confirm: '', loadConfirm: '' };
const GM_SHOPS = {
  coffee: { title: 'Coffee Shop Menu', staff: 'Coffee Shop', icon: '☕', list: 'menu', search: 'Search menu…', lock: 'The Coffee Shop menu is for Owner / Admin, Manager and Coffee Shop staff.',
    note: 'Before the menu is published, orders are confirmed by phone and no payment is taken. Once published, guests choose: pay now online (Lite), pay on delivery (cash / card) or charge to room — Reception / Accounts then post the room charge in Jaras.', demo: '🧪 <b>Demo menu — not published.</b> Guests do not see these prices as final. Edit the items and prices, then the Owner publishes.', live: 'guests see this menu' },
  laundry: { title: 'Laundry Price List', staff: 'Laundry', icon: '👕', list: 'price list', search: 'Search laundry items…', lock: 'The Laundry price list is for Owner / Admin, Manager and Laundry staff.',
    note: 'Prices are per piece. Laundry orders are confirmed by phone and the pieces are counted at pickup — no payment is taken in the app.', demo: '🧪 <b>Demo price list — not published.</b> Guests see only "Laundry pickup only" until the Owner sets the real prices and publishes.', live: 'guests see this price list' },
};
const gmCfg = () => GM_SHOPS[GmState.shop] || GM_SHOPS.coffee;
// Permission matrix (permissions.js): menu.<shop>.availability / .edit / .publish — the server enforces the same keys.
function gmCanOpen(shop){ const p = 'menu.' + (shop === 'laundry' ? 'laundry' : 'coffee'); return can(p + '.availability') || can(p + '.edit') || can(p + '.publish'); }
function gmThumb(i){
  const src = i.photo || (i.builtInPhoto ? '/guest/menu/' + i.key + '.jpg' : null);
  return src ? '<img src="' + escapeHtml(src) + '" alt="">' : '<span class="gm-ph">' + gmCfg().icon + '</span>';
}
function gmMoney(n){ return (Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, ''); }

function renderGmScreen(){
  const main = document.getElementById('mainArea');
  const cfg = gmCfg();
  if(!gmCanOpen(GmState.shop)){ main.innerHTML = opsBackBtn() + '<div class="empty-state" style="padding:40px 16px;"><div class="big">🔒</div>' + cfg.lock + '</div>'; return; }
  const s = GmState, d = s.data;
  let h = opsBackBtn() + '<div class="section-title" style="margin-top:4px;" id="gmTitle">' + cfg.title + '</div>';
  if(s.error) h += '<div class="banner-error" id="gmErr">' + escapeHtml(s.error) + '</div>';
  if(!d){ main.innerHTML = h + '<div class="empty-state" style="padding:24px 16px;">Loading…</div>'; return; }
  h += d.published
    ? '<div class="gm-status live" id="gmStatus">✅ <b>Published</b> — ' + cfg.live + (d.publishedAt ? ' · since ' + new Date(d.publishedAt).toLocaleDateString('en-GB') : '') + '</div>'
    : '<div class="gm-status" id="gmStatus">' + cfg.demo + '</div>';
  h += '<div class="gm-note">Prices include ' + Math.round(d.vatRate * 100) + '% VAT. ' + cfg.note + '</div>';
  const canPub = d.canPublish === undefined ? d.canEdit : d.canPublish;
  if(d.canEdit || canPub){
    h += '<div class="gm-bar">';
    if(d.canEdit) h += '<button class="btn btn-primary gm-btn" id="gmAddBtn" onclick="App.gmAdd()">+ Add item</button>';
    if(!canPub){ /* edit only: no publish controls */ }
    else if(!d.published) h += '<div class="gm-pub"><input id="gmConfirm" placeholder="Type PUBLISH" value="' + escapeHtml(s.confirm) + '" oninput="GmState.confirm=this.value"><button class="btn gm-btn gm-dark" id="gmPublishBtn" onclick="App.gmPublish(true)">Publish ' + cfg.list + '</button></div>';
    else h += '<button class="btn gm-btn gm-ghost" id="gmUnpublishBtn" onclick="App.gmPublish(false)">Back to demo (unpublish)</button>';
    h += '</div>';
  }
  // The real NAS Coffee Shop menu (POS list, with photos) — loaded once by the Owner.
  if(GmState.shop === 'coffee' && d.posMenu && !d.posMenu.loaded && d.canEdit && canPub){
    h += '<div class="gm-pos" id="gmPos"><div><b>☕ NAS Coffee Shop menu — ' + d.posMenu.items + ' items with photos</b><small>The items and VAT-inclusive prices from the hotel POS (Hot Drinks, Cold Drinks, Breakfast, Sandwiches, Snacks). '
      + (d.published ? 'The menu is published, so the new items are added hidden — show them when ready.' : 'The demo items are hidden from guests (nothing is deleted). Check the items, then publish.') + '</small></div>'
      + '<div class="gm-pub"><input id="gmLoadConfirm" placeholder="Type LOAD" value="' + escapeHtml(s.loadConfirm) + '" oninput="GmState.loadConfirm=this.value"><button class="btn gm-btn gm-dark" id="gmLoadPosBtn" onclick="App.gmLoadPos()">Load menu</button></div></div>';
  }
  if(s.adding) h += gmForm({ key: '', cat: s.cat !== 'all' ? s.cat : (d.categories[0] || {}).key, en: '', ar: '', descEn: '', descAr: '', price: '', active: true }, d, true);
  h += '<div class="gm-cats">' + [{ key: 'all', en: 'All' }].concat(d.categories).map(c => {
    const n = c.key === 'all' ? d.items.length : d.items.filter(i => i.cat === c.key).length;
    return '<button class="' + (s.cat === c.key ? 'on' : '') + '" id="gmCat-' + c.key + '" onclick="App.gmSet(\'cat\',\'' + c.key + '\')">' + escapeHtml(c.en) + ' <small>' + n + '</small></button>'; }).join('') + '</div>';
  h += '<input class="gm-search" id="gmSearch" placeholder="' + cfg.search + '" value="' + escapeHtml(s.q) + '" oninput="App.gmSearch(this.value)">';
  const q = s.q.trim().toLowerCase();
  const list = d.items.filter(i => (s.cat === 'all' || i.cat === s.cat) && (!q || (i.en + ' ' + i.ar).toLowerCase().includes(q)));
  h += '<div class="gm-list" id="gmList">' + (list.length ? list.map(i => s.edit === i.key ? gmForm(i, d, false) : gmRow(i, d)).join('') : '<div class="empty-state">No items.</div>') + '</div>';
  main.innerHTML = h;
}
function gmRow(i, d){
  const cat = d.categories.find(c => c.key === i.cat);
  return '<div class="gm-item' + (i.active ? '' : ' hidden-item') + (i.available ? '' : ' soldout') + '" id="gm-' + i.key + '">'
    + '<div class="gm-th">' + gmThumb(i) + '</div>'
    + '<div class="gm-tx"><b>' + escapeHtml(i.en) + '</b><span dir="rtl">' + escapeHtml(i.ar) + '</span><small>' + escapeHtml(cat ? cat.en : i.cat) + ' · ' + gmMoney(i.price) + ' SAR'
    + (i.active ? '' : ' · <em>hidden from guests</em>') + (i.demo ? ' · demo' : '') + '</small></div>'
    + '<div class="gm-ac"><label class="gm-sw" title="Available"><input type="checkbox" id="gmAv-' + i.key + '" ' + (i.available ? 'checked' : '') + (d.canToggle === false ? ' disabled' : '') + ' onchange="App.gmAvail(\'' + i.key + '\',this.checked)"><span></span><em>' + (i.available ? 'Available' : (GmState.shop === 'laundry' ? 'Unavailable' : 'Sold out')) + '</em></label>'
    + (d.canEdit ? '<button class="gm-edit" id="gmEdit-' + i.key + '" onclick="App.gmSet(\'edit\',\'' + i.key + '\')">Edit</button>' : '') + '</div></div>';
}
function gmForm(i, d, isNew){
  const id = isNew ? 'new' : i.key;
  return '<div class="gm-form" id="gmForm-' + id + '">'
    + (isNew ? '<div class="gm-h">New ' + (GmState.shop === 'laundry' ? 'laundry item' : 'menu item') + '</div>' : '<div class="gm-fph">' + gmThumb(i) + '<div><button class="gm-edit" id="gmPhotoBtn" onclick="document.getElementById(\'gmPhotoIn\').click()">' + (i.hasPhoto || i.builtInPhoto ? 'Change photo' : 'Add photo') + '</button>'
      + (i.hasPhoto ? ' <button class="gm-edit" id="gmPhotoDel" onclick="App.gmPhotoRemove(\'' + i.key + '\')">Remove photo</button>' : '')
      + '<input type="file" id="gmPhotoIn" accept="image/jpeg,image/png,image/webp" hidden onchange="App.gmPhoto(\'' + i.key + '\',this.files[0])"><small>Use your own photo of the real item (JPG / PNG, landscape). It is resized automatically.</small></div></div>')
    + '<div class="gm-grid"><label>Name (English)<input id="gmF-en" maxlength="60" value="' + escapeHtml(i.en) + '"></label>'
    + '<label>Name (Arabic)<input id="gmF-ar" dir="rtl" maxlength="60" value="' + escapeHtml(i.ar) + '"></label>'
    + '<label>Description (English)<input id="gmF-descEn" maxlength="120" value="' + escapeHtml(i.descEn) + '"></label>'
    + '<label>Description (Arabic)<input id="gmF-descAr" dir="rtl" maxlength="120" value="' + escapeHtml(i.descAr) + '"></label>'
    + '<label>Price (SAR, incl. VAT' + (GmState.shop === 'laundry' ? ', per piece' : '') + ')<input id="gmF-price" inputmode="decimal" value="' + escapeHtml(i.price) + '"></label>'
    + '<label>Category<select id="gmF-cat">' + d.categories.map(c => '<option value="' + c.key + '"' + (c.key === i.cat ? ' selected' : '') + '>' + escapeHtml(c.en) + '</option>').join('') + '</select></label>'
    + '<label class="gm-chk"><input type="checkbox" id="gmF-active" ' + (i.active ? 'checked' : '') + '> Show to guests</label></div>'
    + '<div class="gm-fa"><button class="btn btn-primary gm-btn" id="gmSave" onclick="App.gmSave(\'' + id + '\')">' + (isNew ? 'Add item' : 'Save') + '</button><button class="btn gm-btn gm-ghost" onclick="App.gmCancel()">Cancel</button></div></div>';
}

(function(){
  const css = `
.gm-status{background:#F8EDEE;border:1px solid #DBA5AB;border-radius:12px;padding:10px 12px;font-size:13px;margin-bottom:8px}.gm-status.live{background:#E6EAF0;border-color:#002E6D}
.gm-note{font-size:12px;color:#5C6478;margin:0 2px 10px}
.gm-pos{display:flex;flex-wrap:wrap;gap:10px;align-items:center;background:#E6EAF0;border:1px solid #002E6D;border-radius:12px;padding:10px 12px;margin-bottom:10px}.gm-pos>div:first-child{flex:1;min-width:220px}.gm-pos b{color:#002E6D}.gm-pos small{display:block;color:#5C6478;font-size:12px;margin-top:3px}
.gm-bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px}.gm-btn{width:auto!important;margin:0!important;padding:10px 14px!important}
.gm-dark{background:#002E6D;color:#fff}.gm-ghost{background:#fff;color:#002E6D;border:1px solid #CBD2E1!important}
.gm-pub{display:flex;gap:6px;margin-inline-start:auto}.gm-pub input,.gm-search{border:1px solid #E0E0E0;border-radius:10px;padding:9px 10px;font:inherit}.gm-pub input{width:130px}
.gm-cats{display:flex;gap:6px;overflow-x:auto;margin-bottom:8px}.gm-cats button{border:1px solid #E0E0E0;background:#fff;border-radius:999px;padding:7px 12px;font-weight:600;color:#002E6D;white-space:nowrap}
.gm-cats button.on{background:#002E6D;color:#fff}.gm-cats small{opacity:.7}
.gm-search{width:100%;box-sizing:border-box;margin-bottom:10px}
.gm-list{display:grid;gap:8px}
.gm-item{display:grid;grid-template-columns:64px 1fr auto;gap:10px;align-items:center;background:#fff;border:1px solid #E4E7F0;border-radius:12px;padding:8px}
.gm-item.hidden-item{opacity:.55}.gm-item.soldout .gm-th{filter:grayscale(1)}
.gm-th{width:64px;height:48px;border-radius:8px;overflow:hidden;background:#F8EDEE;display:grid;place-items:center}.gm-th img,.gm-fph img{width:100%;height:100%;object-fit:cover}
.gm-ph{font-size:22px}
.gm-tx{display:flex;flex-direction:column;min-width:0}.gm-tx b{color:#002E6D}.gm-tx span{font-size:13px;color:#333;text-align:left;unicode-bidi:isolate}.gm-tx small{font-size:11.5px;color:#5C6478}
.gm-ac{display:flex;flex-direction:column;align-items:flex-end;gap:6px}
.gm-edit{border:1px solid #CBD2E1;background:#fff;border-radius:8px;padding:6px 10px;font-weight:600;color:#002E6D;font-size:12.5px}
.gm-sw{display:flex;align-items:center;gap:6px;cursor:pointer;font-size:12px}.gm-sw input{position:absolute;opacity:0;width:1px;height:1px}
.gm-sw span{width:38px;height:22px;border-radius:999px;background:#C9CED8;position:relative;transition:background .15s}.gm-sw span::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform .15s}
.gm-sw input:checked+span{background:#002E6D}.gm-sw input:checked+span::after{transform:translateX(16px)}.gm-sw input:focus-visible+span{outline:2px solid #DBA5AB}
.gm-sw em{font-style:normal;color:#5C6478;min-width:52px}
.gm-form{background:#fff;border:2px solid #002E6D;border-radius:12px;padding:12px;margin-bottom:8px}.gm-h{font-weight:700;color:#002E6D;margin-bottom:8px}
.gm-fph{display:flex;gap:10px;align-items:center;margin-bottom:10px}.gm-fph>img,.gm-fph>.gm-ph{width:120px;height:78px;border-radius:10px;background:#F8EDEE;display:grid;place-items:center;flex:none}.gm-fph small{display:block;color:#5C6478;font-size:11.5px;margin-top:6px}
.gm-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}.gm-grid label{display:flex;flex-direction:column;gap:3px;font-size:12px;color:#5C6478}
.gm-grid input,.gm-grid select{border:1px solid #E0E0E0;border-radius:8px;padding:8px;font:inherit;color:#1A1A1A}.gm-chk{flex-direction:row!important;align-items:center;gap:6px!important}
.gm-fa{display:flex;gap:8px;margin-top:10px}
@media (max-width:520px){.gm-grid{grid-template-columns:1fr}.gm-pub{margin-inline-start:0}}`;
  const el = document.createElement('style'); el.textContent = css; document.head.appendChild(el);
})();

async function gmShrink(file){
  if(!file || !/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Choose a JPG, PNG or WEBP photo.');
  const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not read that photo.')); i.src = url; });
  // landscape 20:13 crop from the centre, max 900 px wide
  const W = Math.min(900, img.width), H = Math.round(W * 13 / 20);
  const sr = Math.min(img.width / 20, img.height / 13), sw = sr * 20, sh = sr * 13;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  c.getContext('2d').drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, 0, 0, W, H);
  return c.toDataURL('image/jpeg', 0.82);
}

Object.assign(App, {
  async gmOpen(shop){
    shop = shop === 'laundry' ? 'laundry' : 'coffee';
    if(GmState.shop !== shop) Object.assign(GmState, { shop, data: null, cat: 'all', q: '', confirm: '' });
    OpsState.view = 'gm'; GmState.error = null; GmState.edit = null; GmState.adding = false; renderOpsScreen(); return App.gmLoad();
  },
  async gmLoad(){
    try{ GmState.data = await api('GET', '/api/admin/guest-menu?shop=' + GmState.shop); GmState.error = null; }
    catch(e){ GmState.error = e.message; }
    if(OpsState.view === 'gm') renderOpsScreen();
  },
  gmSet(k, v){ GmState[k] = v; if(k === 'edit') GmState.adding = false; renderOpsScreen(); },
  gmSearch(v){ GmState.q = v; renderOpsScreen(); const i = document.getElementById('gmSearch'); if(i){ i.focus(); i.setSelectionRange(v.length, v.length); } },
  gmAdd(){ GmState.adding = true; GmState.edit = null; renderOpsScreen(); },
  gmCancel(){ GmState.adding = false; GmState.edit = null; GmState.error = null; renderOpsScreen(); },
  async gmSave(id){
    const v = k => (document.getElementById('gmF-' + k) || {}).value;
    const body = { shop: GmState.shop, en: v('en'), ar: v('ar'), descEn: v('descEn'), descAr: v('descAr'), price: Number(String(v('price')).replace(',', '.')), cat: v('cat'), active: document.getElementById('gmF-active').checked };
    try{
      if(id === 'new') await api('POST', '/api/admin/guest-menu/items', body);
      else await api('PUT', '/api/admin/guest-menu/items/' + id, body);
      GmState.adding = false; GmState.edit = null; GmState.error = null; showToast(GmState.shop === 'laundry' ? 'Price list saved' : 'Menu saved');
    }catch(e){ GmState.error = e.message; renderOpsScreen(); return; }
    App.gmLoad();
  },
  async gmAvail(key, on){
    try{ await api('POST', '/api/admin/guest-menu/items/' + key + '/availability', { available: on }); showToast(on ? 'Available' : (GmState.shop === 'laundry' ? 'Marked unavailable' : 'Marked sold out')); }
    catch(e){ showToast(e.message); }
    App.gmLoad();
  },
  async gmPhoto(key, file){
    try{ const photo = await gmShrink(file); await api('POST', '/api/admin/guest-menu/items/' + key + '/photo', { photo }); showToast('Photo updated'); GmState.error = null; }
    catch(e){ GmState.error = e.message; }
    App.gmLoad();
  },
  async gmPhotoRemove(key){
    try{ await api('POST', '/api/admin/guest-menu/items/' + key + '/photo', { remove: true }); showToast('Photo removed'); }
    catch(e){ GmState.error = e.message; }
    App.gmLoad();
  },
  async gmLoadPos(){
    try{ const r = await api('POST', '/api/admin/guest-menu/load-pos', { confirm: GmState.loadConfirm.trim() }); GmState.loadConfirm = ''; GmState.error = null; GmState.cat = 'all'; showToast(r.added + ' items added' + (r.hidden ? ' · ' + r.hidden + ' demo items hidden' : '')); }
    catch(e){ GmState.error = e.message; }
    App.gmLoad();
  },
  async gmPublish(on){
    try{ await api('POST', '/api/admin/guest-menu/publish', { shop: GmState.shop, publish: on, confirm: on ? GmState.confirm.trim() : undefined }); GmState.confirm = ''; GmState.error = null; showToast(on ? (GmState.shop === 'laundry' ? 'Price list published' : 'Menu published') : 'Back to demo'); }
    catch(e){ GmState.error = e.message; }
    App.gmLoad();
  }
});
