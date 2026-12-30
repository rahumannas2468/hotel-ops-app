'use strict';
/* =========================================================
   WhatsApp Guest Services — staff screens inside the Ops tab.
   Loaded after app.js and reuses its helpers (api, escapeHtml, showToast,
   adminHubCardHtml, OpsState, State, isAdmin). Reception + Owner/Admin can
   act; Manager can view. All rules are enforced again on the server.
========================================================= */
const WaState = {
  overview: null, verifications: null, links: null, inbox: null, loading: false, error: null,
  approve: {},                     // verificationId -> { room, checkoutDate, guestName }
  linkForm: { phone:'', room:'', checkoutDate:'', guestName:'' },
  reply: { phone:'', text:'' },
  admin: { tab:'catalog', catalog:null, info:null, settings:null, log:null },
  sim: { phone:'966500000001', name:'Test Guest A', after:0, bubbles:[], text:'' },
  chats: null, chatSearch: '', chat: null, chatPhone: null, chatReply: '', pollTimer: null,
};

// Permission matrix (permissions.js): whatsapp.view / whatsapp.act — mirrors server.js waGuard().
function waCanView(){ return can('whatsapp.view') || can('whatsapp.act'); }
function waCanAct(){ return can('whatsapp.act'); }
function waTomorrow(){ return new Date(Date.now() + 86400000).toLocaleDateString('en-CA', { timeZone:'Asia/Riyadh' }); }
function waFmt(ms){ return ms ? new Date(ms).toLocaleString() : '—'; }
function waBack(){ return '<div class="admin-back-row" onclick="App.waOpen(\'waHub\')">‹ WhatsApp</div>'; }

// Ops hub entry (called from renderOpsHub in app.js)
function waHubCardsHtml(){
  if(!waCanView()) return '';
  if(!WaState.overview && !WaState.triedOverview){
    WaState.triedOverview = true;
    App.waLoadOverview().then(() => { if(WaState.overview && State.activeTab === 'ops' && OpsState.view === 'hub') renderOpsScreen(); });
  }
  const o = WaState.overview;
  const badge = o ? (o.pendingVerifications || 0) + (o.unreadConversations || 0) : null;
  let html = '<div class="section-title" style="margin-top:20px;">WhatsApp Guest Services</div>';
  html += adminHubCardHtml('💬','WhatsApp Guest Services','Conversations, guest verification, linked numbers','App.waOpen(\'waHub\')', badge || null);
  return html;
}

function renderWaScreen(){
  const v = OpsState.view;
  if(v === 'waVerify') return renderWaVerify();
  if(v === 'waLinks') return renderWaLinks();
  if(v === 'waInbox') return renderWaInbox();
  if(v === 'waAdmin') return renderWaAdmin();
  if(v === 'waSim') return renderWaSim();
  if(v === 'waChats') return renderWaChats();
  if(v === 'waChat') return renderWaChat();
  return renderWaHub();
}
function waStatusBanner(){
  const o = WaState.overview;
  if(!o) return '';
  if(!o.enabled) return '<div class="banner-error">WhatsApp is not switched on for this server yet (WHATSAPP_ENABLED). Screens work, but no WhatsApp messages are received or sent.</div>';
  let s = 'Mode: <b>' + (o.sendMode === 'live' ? 'LIVE (Meta)' : 'TEST / mock — nothing is sent to WhatsApp') + '</b>';
  if(!o.serviceOn) s += ' &middot; <b>guest service paused</b>';
  if(o.sendMode === 'live' && o.pilot) s += ' &middot; <b>PILOT</b>: bot answers ' + (o.pilotCount || 0) + ' test number(s) only; other guests are handled in the WhatsApp Business app';
  return '<div class="um-card" style="font-size:12.5px;">' + s + '</div>';
}
function renderWaHub(){
  const o = WaState.overview || {};
  let html = opsBackBtn();
  html += '<div class="section-title" style="margin-top:4px;">WhatsApp Guest Services</div>';
  if(WaState.error) html += '<div class="banner-error">' + escapeHtml(WaState.error) + '</div>';
  html += waStatusBanner();
  html += '<div class="admin-hub-list">';
  html += adminHubCardHtml('💬','Conversations','Every WhatsApp chat with guests — bot, Reception and phone-app replies','App.waOpen(\'waChats\')', o.unreadConversations || null);
  html += adminHubCardHtml('🔐','Guest Verification','Confirm guests and link their WhatsApp number to a room','App.waOpen(\'waVerify\')', o.pendingVerifications || null);
  html += adminHubCardHtml('🔗','Linked WhatsApp Numbers','Who can request room services · revoke · check-out','App.waOpen(\'waLinks\')', o.linkedNumbers || null);
  html += adminHubCardHtml('📨','WhatsApp Inbox','Guest messages to Reception and replies','App.waOpen(\'waInbox\')');
  if(isAdmin()) html += adminHubCardHtml('⚙️','WhatsApp Settings','Menu items, hotel information, settings, message log','App.waOpen(\'waAdmin\')');
  if(o.simulator && waCanAct()) html += adminHubCardHtml('🧪','WhatsApp Simulator','Test the guest conversation (mock, nothing is sent)','App.waOpen(\'waSim\')');
  html += '</div>';
  html += '<div class="um-meta" style="margin-top:12px;">Today: ' + (o.requests24h || 0) + ' guest requests · ' + (o.openTasks || 0) + ' still open · ' + (o.failed24h || 0) + ' failed messages</div>';
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Verification ---- */
function renderWaVerify(){
  let html = waBack();
  html += '<div class="section-title" style="margin-top:4px;">Guest Verification</div>';
  if(WaState.error) html += '<div class="banner-error">' + escapeHtml(WaState.error) + '</div>';
  html += '<div class="um-meta" style="margin-top:0;">Confirm the guest first — call the room or compare the name with the PMS. A room number typed on WhatsApp is not proof.</div>';
  const list = WaState.verifications;
  if(!list) html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  else if(!list.length) html += '<div class="empty-state" style="padding:24px 16px;">No pending verifications.</div>';
  else html += list.map(v => {
    const f = WaState.approve[v.id] || (WaState.approve[v.id] = { room:String(v.claimedRoom), checkoutDate:waTomorrow(), guestName:'' });
    return '<div class="um-card flagged" id="waVerif' + v.id + '"><div class="um-name">Says room ' + escapeHtml(v.claimedRoom) + ' <span class="role-tag">' + escapeHtml(v.lang.toUpperCase()) + '</span></div>'
      + '<div class="um-meta">WhatsApp +' + escapeHtml(v.phone) + (v.profileName ? ' &middot; ' + escapeHtml(v.profileName) : '') + ' &middot; ' + waFmt(v.createdAt)
      + '<br>Waiting: ' + v.heldRequests.map(h => escapeHtml(h.title) + (h.qty ? ' ×' + h.qty : '')).join(', ') + '</div>'
      + (waCanAct() ? '<div class="field-label">Room</div><input class="text-input" inputmode="numeric" value="' + escapeHtml(f.room) + '" oninput="App.waSetApprove(' + v.id + ',\'room\',this.value)">'
        + '<div class="field-label">Check-out date</div><input class="text-input" type="date" value="' + escapeHtml(f.checkoutDate) + '" oninput="App.waSetApprove(' + v.id + ',\'checkoutDate\',this.value)">'
        + '<div class="field-label">Guest name (optional)</div><input class="text-input" value="' + escapeHtml(f.guestName) + '" oninput="App.waSetApprove(' + v.id + ',\'guestName\',this.value)">'
        + '<div class="um-actions"><button class="um-actionbtn safe" onclick="App.waApprove(' + v.id + ')">Approve &amp; link</button><button class="um-actionbtn danger" onclick="App.waReject(' + v.id + ')">Reject</button></div>' : '')
      + '</div>';
  }).join('');
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Linked numbers ---- */
function renderWaLinks(){
  const f = WaState.linkForm;
  if(!f.checkoutDate) f.checkoutDate = waTomorrow();
  let html = waBack();
  html += '<div class="section-title" style="margin-top:4px;">Linked WhatsApp Numbers</div>';
  if(WaState.error) html += '<div class="banner-error">' + escapeHtml(WaState.error) + '</div>';
  if(waCanAct()){
    html += '<div class="field-label" style="margin-top:0;">Link a number at check-in</div>';
    html += '<input class="text-input" id="waLinkPhone" inputmode="tel" placeholder="WhatsApp number with country code, e.g. 9665XXXXXXXX" value="' + escapeHtml(f.phone) + '" oninput="App.waSetLinkForm(\'phone\',this.value)">';
    html += '<input class="text-input" id="waLinkRoom" inputmode="numeric" placeholder="Room" value="' + escapeHtml(f.room) + '" oninput="App.waSetLinkForm(\'room\',this.value)">';
    html += '<input class="text-input" id="waLinkCheckout" type="date" value="' + escapeHtml(f.checkoutDate) + '" oninput="App.waSetLinkForm(\'checkoutDate\',this.value)">';
    html += '<input class="text-input" id="waLinkName" placeholder="Guest name (optional)" value="' + escapeHtml(f.guestName) + '" oninput="App.waSetLinkForm(\'guestName\',this.value)">';
    html += '<button class="btn btn-outline" style="margin-top:8px;" onclick="App.waCreateLink()">+ LINK NUMBER</button>';
  }
  const list = WaState.links;
  if(!list) html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  else {
    html += '<div class="field-label">Active <span class="count-pill">' + list.length + '</span></div>';
    if(!list.length) html += '<div class="empty-state" style="padding:16px;">No linked numbers.</div>';
    html += list.map(l => '<div class="um-card"><div class="um-name">Room ' + escapeHtml(l.room) + (l.guestName ? ' &middot; ' + escapeHtml(l.guestName) : '') + '</div>'
      + '<div class="um-meta">+' + escapeHtml(l.phone) + (l.profileName ? ' &middot; ' + escapeHtml(l.profileName) : '') + '<br>Until ' + waFmt(l.checkoutAt) + ' &middot; linked by ' + displayName(l.linkedBy) + '</div>'
      + (waCanAct() ? '<div class="um-actions"><button class="um-actionbtn danger" onclick="App.waRevoke(' + l.id + ')">Revoke</button><button class="um-actionbtn" onclick="App.waCheckoutRoom(' + l.room + ')">Check-out room ' + escapeHtml(l.room) + '</button></div>' : '')
      + '</div>').join('');
  }
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Inbox ---- */
function renderWaInbox(){
  let html = waBack();
  html += '<div class="section-title" style="margin-top:4px;">WhatsApp Inbox</div>';
  if(WaState.error) html += '<div class="banner-error">' + escapeHtml(WaState.error) + '</div>';
  if(waCanAct()){
    html += '<input class="text-input" id="waReplyPhone" inputmode="tel" placeholder="Guest WhatsApp number" value="' + escapeHtml(WaState.reply.phone) + '" oninput="WaState.reply.phone=this.value">';
    html += '<textarea class="text-input" id="waReplyText" rows="2" placeholder="Reply (allowed within 24 hours of the guest\'s last message)" oninput="WaState.reply.text=this.value">' + escapeHtml(WaState.reply.text) + '</textarea>';
    html += '<button class="btn btn-outline" style="margin-top:8px;" onclick="App.waSendReply()">SEND REPLY</button>';
  }
  const list = WaState.inbox;
  if(!list) html += '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  else if(!list.length) html += '<div class="empty-state" style="padding:16px;">No messages yet.</div>';
  else html += list.map(m => '<div class="um-card' + (m.direction === 'system' ? ' flagged' : '') + '">'
    + '<div class="um-name">' + (m.direction === 'out' ? '↩ Reply' : m.direction === 'system' ? 'System' : 'From guest')
    + ' <span class="role-tag">' + (m.room ? 'Room ' + escapeHtml(m.room) : 'not verified') + '</span></div>'
    + '<div class="um-meta" dir="auto">+' + escapeHtml(m.phone) + (m.profileName ? ' &middot; ' + escapeHtml(m.profileName) : '') + ' &middot; ' + waFmt(m.createdAt)
    + '<br>' + escapeHtml(m.body) + '</div>'
    + (waCanAct() && m.direction !== 'out' && m.canReply ? '<div class="um-actions"><button class="um-actionbtn" onclick="App.waReplyTo(\'' + escapeHtml(m.phone) + '\')">Reply</button></div>' : '')
    + '</div>').join('');
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Conversations ---- */
function waAgo(ms){
  if(!ms) return '';
  const d = Date.now() - ms;
  if(d < 60000) return 'now';
  if(d < 3600000) return Math.floor(d / 60000) + ' min';
  if(d < 86400000) return new Date(ms).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' });
  return new Date(ms).toLocaleDateString();
}
function waWho(m){
  if(m.direction === 'in') return m.source === 'history' ? 'Guest · earlier' : 'Guest';
  if(m.source === 'bot') return '🤖 Bot';
  if(m.source === 'staff') return 'Reception · ' + displayName(m.staffId);
  if(m.source === 'phone_app') return '📱 Phone app';
  if(m.source === 'history') return '📱 Phone app · earlier';
  return m.source;
}
function waTick(m){
  if(m.direction !== 'out') return '';
  return { sent:' ✓', delivered:' ✓✓', read:' <span style="color:#34B7F1;">✓✓</span>', failed:' <span style="color:var(--danger,#c0392b);">⚠ not delivered</span>' }[m.status] || '';
}
function renderWaChats(){
  let html = waBack();
  html += '<div class="section-title" style="margin-top:4px;">Conversations</div>';
  if(WaState.error) html += '<div class="banner-error">' + escapeHtml(WaState.error) + '</div>';
  html += waStatusBanner();
  html += '<input class="text-input" id="waChatSearch" placeholder="Search name or number" value="' + escapeHtml(WaState.chatSearch) + '" oninput="App.waChatSearch(this.value)">';
  html += '<div id="waChatList">' + waChatListHtml() + '</div>';
  document.getElementById('mainArea').innerHTML = html;
}
function waChatListHtml(){
  const list = WaState.chats;
  if(!list) return '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  if(!list.length) return '<div class="empty-state" style="padding:24px 16px;">No conversations yet.</div>';
  return list.map(c => '<div class="um-card wa-chat-row" data-waphone="' + escapeHtml(c.phone) + '" style="cursor:pointer;" onclick="App.waOpenChat(this.dataset.waphone)">'
    + '<div class="um-name">' + escapeHtml(c.profileName || ('+' + c.phone))
    + (c.room ? ' <span class="role-tag">Room ' + escapeHtml(c.room) + '</span>' : ' <span class="role-tag">not verified</span>')
    + (c.staffOnPhoneUntil ? ' <span class="role-tag">📱 staff on phone</span>' : '')
    + (c.unread ? ' <span class="badge badge-wa">' + c.unread + ' new</span>' : '')
    + '<span style="float:right;font-weight:400;font-size:12px;opacity:.7;">' + waAgo(c.lastMessage.createdAt) + '</span></div>'
    + '<div class="um-meta" dir="auto" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + (c.profileName ? '+' + escapeHtml(c.phone) + ' &middot; ' : '')
    + (c.lastMessage.direction === 'out' ? '↩ ' : '') + escapeHtml(c.lastMessage.body.split('\n')[0]) + '</div></div>').join('');
}
function waChatMsgsHtml(){
  const c = WaState.chat;
  if(!c) return '<div class="empty-state" style="padding:24px 16px;">Loading…</div>';
  if(!c.messages.length) return '<div class="empty-state" style="padding:16px;">No messages yet.</div>';
  let day = '';
  return c.messages.map(m => {
    const d = new Date(m.createdAt).toLocaleDateString();
    const sep = d !== day ? '<div class="um-meta" style="text-align:center;margin:10px 0 4px;">' + escapeHtml(d) + '</div>' : '';
    day = d;
    const mine = m.direction === 'out';
    const bg = mine ? (m.source === 'bot' ? 'background:var(--card,#fff);' : 'background:#DCF8C6;color:#1b1b1b;') : '';
    return sep + '<div class="um-card wa-msg wa-msg-' + escapeHtml(m.source) + '" style="' + (mine ? 'margin-left:18%;' : 'margin-right:18%;') + bg + '" dir="auto">'
      + '<div class="um-meta" style="margin-top:0;font-size:11.5px;">' + escapeHtml(waWho(m)) + ' &middot; ' + new Date(m.createdAt).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' }) + waTick(m) + '</div>'
      + '<div style="white-space:pre-wrap;font-size:14px;margin-top:3px;">' + escapeHtml(m.body) + '</div></div>';
  }).join('');
}
function renderWaChat(){
  const c = WaState.chat;
  let html = '<div class="admin-back-row" onclick="App.waOpen(\'waChats\')">‹ Conversations</div>';
  if(WaState.error) html += '<div class="banner-error">' + escapeHtml(WaState.error) + '</div>';
  if(c){
    html += '<div class="section-title" style="margin-top:4px;">' + escapeHtml(c.profileName || ('+' + c.phone)) + '</div>';
    html += '<div class="um-meta" style="margin-top:0;">+' + escapeHtml(c.phone)
      + (c.room ? ' &middot; <b>Room ' + escapeHtml(c.room) + '</b>' + (c.guestName ? ' (' + escapeHtml(c.guestName) + ')' : '') + ' until ' + waFmt(c.checkoutAt) : ' &middot; not verified')
      + '</div>';
    if(c.staffOnPhoneUntil){
      html += '<div class="um-card" style="font-size:12.5px;">📱 Staff are replying from the WhatsApp Business phone app — the bot stays quiet for free text until '
        + new Date(c.staffOnPhoneUntil).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' }) + '.'
        + (waCanAct() ? ' <button class="um-actionbtn" onclick="App.waResumeBot()">Resume bot now</button>' : '') + '</div>';
    }
  }
  html += '<div id="waChatMsgs" style="margin-top:8px;">' + waChatMsgsHtml() + '</div>';
  if(c && waCanAct()){
    if(c.canReply){
      html += '<textarea class="text-input" id="waChatReply" rows="2" placeholder="Reply as Reception…" oninput="WaState.chatReply=this.value">' + escapeHtml(WaState.chatReply) + '</textarea>';
      html += '<button class="btn btn-outline" style="margin-top:8px;" onclick="App.waChatSend()">SEND</button>';
    } else {
      html += '<div class="um-meta">More than 24 hours since the guest\'s last message — WhatsApp only allows approved templates now. The guest can message again at any time.</div>';
    }
  }
  document.getElementById('mainArea').innerHTML = html;
  const box = document.getElementById('waChatMsgs'); if(box && box.lastElementChild) box.lastElementChild.scrollIntoView({ block:'nearest' });
}

/* ---- Admin settings ---- */
function renderWaAdmin(){
  const a = WaState.admin;
  let html = waBack();
  html += '<div class="section-title" style="margin-top:4px;">WhatsApp Settings</div>';
  if(WaState.error) html += '<div class="banner-error">' + escapeHtml(WaState.error) + '</div>';
  html += '<div class="chip-row">' + [['catalog','Menu items'],['info','Hotel information'],['settings','Settings'],['log','Message log']]
    .map(([k, lbl]) => '<span class="chip' + (a.tab === k ? ' selected' : '') + '" onclick="App.waAdminTab(\'' + k + '\')">' + lbl + '</span>').join('') + '</div>';
  if(a.tab === 'catalog'){
    html += '<div class="um-meta">Max 10 active items per department · titles max 24 characters. Each item becomes a task of the chosen Task Type. Coffee Shop prices are test values until confirmed.</div>';
    html += (a.catalog || []).map(i => '<div class="um-card" data-wakey="' + i.key + '"><div class="um-name">' + escapeHtml(i.dept) + ' <span class="role-tag">' + escapeHtml(i.task_type) + '</span></div>'
      + '<input class="text-input" name="title_en" maxlength="24" value="' + escapeHtml(i.title_en) + '"><input class="text-input" name="title_ar" dir="rtl" maxlength="24" value="' + escapeHtml(i.title_ar) + '">'
      + (i.dept === 'Coffee Shop' ? '<input class="text-input" name="price" inputmode="decimal" value="' + escapeHtml(i.price) + '" placeholder="Price SAR">' : '')
      + '<div class="um-actions"><label class="um-meta" style="margin:0;"><input type="checkbox" name="active" ' + (i.active ? 'checked' : '') + '> Active</label>'
      + '<button class="um-actionbtn safe" onclick="App.waSaveCatalog(\'' + i.key + '\')">Save</button></div></div>').join('');
  } else if(a.tab === 'info'){
    html += '<div class="um-meta">Public information anyone can read on WhatsApp. Confirmed: check-in 3:00 PM, check-out 12:00 PM. Breakfast and Coffee Shop hours stay hidden until you replace [TO BE CONFIRMED] with the real hours and tick Active. Never put private data (e.g. Wi-Fi passwords) here.</div>';
    html += (a.info || []).map(i => '<div class="um-card" data-wainfo="' + i.key + '">'
      + '<input class="text-input" name="title_en" maxlength="24" value="' + escapeHtml(i.title_en) + '"><input class="text-input" name="title_ar" dir="rtl" maxlength="24" value="' + escapeHtml(i.title_ar) + '">'
      + '<textarea class="text-input" name="body_en" rows="3">' + escapeHtml(i.body_en) + '</textarea><textarea class="text-input" name="body_ar" dir="rtl" rows="3">' + escapeHtml(i.body_ar) + '</textarea>'
      + '<div class="um-actions"><label class="um-meta" style="margin:0;"><input type="checkbox" name="active" ' + (i.active ? 'checked' : '') + '> Active</label>'
      + '<button class="um-actionbtn safe" onclick="App.waSaveInfo(\'' + i.key + '\')">Save</button></div></div>').join('');
  } else if(a.tab === 'settings'){
    const s = a.settings || {};
    const labels = { service_enabled:'Guest service on (1) / paused (0)', duplicate_window_min:'Block repeat request (minutes)', verification_expiry_hours:'Verification request expires after (hours)',
      max_held_requests:'Max requests waiting for verification', max_room_attempts:'Wrong room number attempts', rate_limit_per_min:'Max messages per number per minute', checkout_time:'Hotel check-out time (HH:MM)', phone_reply_pause_min:'Bot quiet after a phone-app reply (minutes, 0 = off)', chat_retention_days:'Delete WhatsApp messages after (days, 30–1095)',
      pilot_mode:'Pilot: bot answers only the pilot numbers (1) / everyone (0)', pilot_numbers:'Pilot numbers (with country code, comma separated)', auto_language:'Auto language: reply in the guest\'s language (1) / always ask first (0)' };
    html += Object.keys(labels).map(k => '<div class="field-label">' + labels[k] + '</div><input class="text-input" data-waset="' + k + '" value="' + escapeHtml(s[k] ?? '') + '">').join('');
    html += '<button class="btn btn-outline" style="margin-top:10px;" onclick="App.waSaveSettings()">SAVE SETTINGS</button>';
  } else {
    html += '<div class="um-meta">Phone numbers are masked. Access tokens are never logged.</div>';
    html += (a.log || []).map(l => '<div class="um-card"><div class="um-meta" style="margin-top:0;" dir="auto">' + waFmt(l.created_at) + ' &middot; ' + escapeHtml(l.direction) + ' &middot; ' + escapeHtml(l.phone_masked)
      + ' &middot; ' + escapeHtml(l.kind) + '<br>' + escapeHtml(l.summary) + (l.error ? '<br><b>' + escapeHtml(l.error) + '</b>' : '') + '</div></div>').join('');
  }
  document.getElementById('mainArea').innerHTML = html;
}

/* ---- Simulator (mock mode only) ---- */
function waBubbleHtml(b){
  if(b.from === 'guest') return '<div class="um-card" style="margin-left:22%;background:var(--surface2);" dir="auto">' + escapeHtml(b.text) + '</div>';
  const p = b.payload;
  let body = '', actions = '';
  if(p.type === 'text') body = p.text.body;
  else if(p.type === 'template') body = '[template] ' + p.template.name;
  else if(p.type === 'interactive'){
    body = p.interactive.body.text;
    const opts = p.interactive.type === 'button' ? p.interactive.action.buttons.map(x => x.reply) : p.interactive.action.sections.flatMap(s => s.rows);
    actions = '<div class="um-actions">' + opts.map(o => '<button class="um-actionbtn" data-waid="' + escapeHtml(o.id) + '" onclick="App.waSimReply(this.dataset.waid,this.textContent)">' + escapeHtml(o.title) + '</button>').join('') + '</div>';
  }
  return '<div class="um-card" style="margin-right:22%;" dir="auto"><div class="um-meta" style="margin-top:0;white-space:pre-wrap;color:var(--text);">' + escapeHtml(body) + '</div>' + actions + '</div>';
}
function renderWaSim(){
  const s = WaState.sim;
  let html = waBack();
  html += '<div class="section-title" style="margin-top:4px;">WhatsApp Simulator <span class="role-tag">MOCK</span></div>';
  html += '<div class="um-meta" style="margin-top:0;">Acts like a guest phone. Messages go through the real webhook code; nothing is sent to WhatsApp.</div>';
  if(WaState.error) html += '<div class="banner-error">' + escapeHtml(WaState.error) + '</div>';
  html += '<select class="text-input" id="waSimPhone" onchange="App.waSimSwitch(this.value)">' + ['966500000001','966500000002','966500000003']
    .map((p, i) => '<option value="' + p + '"' + (p === s.phone ? ' selected' : '') + '>Test guest ' + 'ABC'[i] + ' · ' + p + '</option>').join('') + '</select>';
  html += '<div id="waSimChat" style="margin-top:10px;">' + s.bubbles.map(waBubbleHtml).join('') + '</div>';
  html += '<input class="text-input" id="waSimText" placeholder="Message (try: Hi / مرحبا)" value="' + escapeHtml(s.text) + '" oninput="WaState.sim.text=this.value" onkeydown="if(event.key===\'Enter\')App.waSimSendText()">';
  html += '<div class="um-actions"><button class="um-actionbtn safe" onclick="App.waSimSendText()">Send</button><button class="um-actionbtn" onclick="App.waSimSendPhoto()">📷 Send test photo</button><button class="um-actionbtn" onclick="App.waSimPull()">Refresh</button><button class="um-actionbtn" onclick="App.waSimEcho()">📱 Staff reply from phone app</button></div>';
  document.getElementById('mainArea').innerHTML = html;
}

Object.assign(App, {
  async waLoadOverview(){ try{ WaState.overview = await api('GET', '/api/whatsapp/overview'); }catch(e){ /* role without access, or offline */ } },
  async waOpen(view){
    OpsState.view = view; WaState.error = null;
    if(State.activeTab !== 'ops') State.activeTab = 'ops';
    renderMain();
    try{
      await App.waLoadOverview();
      if(view === 'waVerify') WaState.verifications = (await api('GET', '/api/whatsapp/verifications')).verifications;
      if(view === 'waLinks') WaState.links = (await api('GET', '/api/whatsapp/links')).links;
      if(view === 'waInbox') WaState.inbox = (await api('GET', '/api/whatsapp/inbox')).messages;
      if(view === 'waAdmin') await App.waAdminTab(WaState.admin.tab, true);
      if(view === 'waSim') await App.waSimPull();
      if(view === 'waChats') WaState.chats = (await api('GET', '/api/whatsapp/chats?q=' + encodeURIComponent(WaState.chatSearch))).conversations;
    }catch(e){ WaState.error = e.message; }
    if(OpsState.view === view) renderOpsScreen();
    App.waPoll();
  },
  // Conversations refresh themselves every 10 s while open (without
  // re-rendering the reply box, so typing is never interrupted).
  waPoll(){
    if(WaState.pollTimer) clearInterval(WaState.pollTimer);
    WaState.pollTimer = null;
    if(OpsState.view !== 'waChats' && OpsState.view !== 'waChat') return;
    WaState.pollTimer = setInterval(async () => {
      if(State.activeTab !== 'ops' || (OpsState.view !== 'waChats' && OpsState.view !== 'waChat') || document.hidden){
        if(State.activeTab !== 'ops' || (OpsState.view !== 'waChats' && OpsState.view !== 'waChat')){ clearInterval(WaState.pollTimer); WaState.pollTimer = null; }
        return;
      }
      try{
        if(OpsState.view === 'waChats'){
          WaState.chats = (await api('GET', '/api/whatsapp/chats?q=' + encodeURIComponent(WaState.chatSearch))).conversations;
          const el = document.getElementById('waChatList'); if(el) el.innerHTML = waChatListHtml();
        } else if(WaState.chatPhone){
          const prev = WaState.chat;
          const c = await api('GET', '/api/whatsapp/chats/' + WaState.chatPhone);
          const changed = !prev || c.messages.length !== prev.messages.length || (c.messages.length && c.messages[c.messages.length - 1].id !== prev.messages[prev.messages.length - 1].id)
            || JSON.stringify(c.messages.map(m => m.status)) !== JSON.stringify(prev.messages.map(m => m.status)) || c.canReply !== prev.canReply || c.staffOnPhoneUntil !== prev.staffOnPhoneUntil;
          WaState.chat = c;
          if(changed){
            const typing = document.activeElement && document.activeElement.id === 'waChatReply';
            if(typing){ const box = document.getElementById('waChatMsgs'); if(box){ box.innerHTML = waChatMsgsHtml(); } }
            else renderOpsScreen();
          }
        }
      }catch(e){ /* offline — try again next tick */ }
    }, 10000);
  },
  waChatSearch(v){
    WaState.chatSearch = v;
    clearTimeout(WaState.searchTimer);
    WaState.searchTimer = setTimeout(async () => {
      try{ WaState.chats = (await api('GET', '/api/whatsapp/chats?q=' + encodeURIComponent(v))).conversations; WaState.error = null; }catch(e){ WaState.error = e.message; }
      const el = document.getElementById('waChatList'); if(el) el.innerHTML = waChatListHtml();
    }, 300);
  },
  async waOpenChat(phone){
    WaState.chatPhone = phone; WaState.chat = null; WaState.chatReply = ''; WaState.error = null;
    OpsState.view = 'waChat'; renderOpsScreen();
    try{ WaState.chat = await api('GET', '/api/whatsapp/chats/' + phone); }catch(e){ WaState.error = e.message; }
    if(OpsState.view === 'waChat') renderOpsScreen();
    App.waLoadOverview();
    App.waPoll();
  },
  async waChatSend(){
    const text = WaState.chatReply.trim(); if(!text) return;
    try{
      await api('POST', '/api/whatsapp/chats/' + WaState.chatPhone + '/reply', { text });
      WaState.chatReply = ''; WaState.error = null;
      WaState.chat = await api('GET', '/api/whatsapp/chats/' + WaState.chatPhone);
    }catch(e){ WaState.error = e.message; }
    renderOpsScreen();
  },
  async waResumeBot(){
    try{ await api('POST', '/api/whatsapp/chats/' + WaState.chatPhone + '/resume-bot', {}); showToast('Bot resumed for this guest'); WaState.chat = await api('GET', '/api/whatsapp/chats/' + WaState.chatPhone); }
    catch(e){ WaState.error = e.message; }
    renderOpsScreen();
  },
  waSetApprove(id, key, val){ (WaState.approve[id] = WaState.approve[id] || {})[key] = val; },
  async waApprove(id){
    const f = WaState.approve[id] || {};
    try{
      const r = await api('POST', '/api/whatsapp/verifications/' + id + '/approve', { room: Number(f.room), checkoutDate: f.checkoutDate, guestName: f.guestName || '' });
      showToast('Linked to room ' + r.room + (r.created.length ? ' · ' + r.created.length + ' task(s) created' : '') + (r.coffeeReconfirm === 'asked' ? ' · coffee order: guest asked to confirm' : ''));
      delete WaState.approve[id];
      await App.waOpen('waVerify');
    }catch(e){ WaState.error = e.message; renderOpsScreen(); }
  },
  async waReject(id){
    if(!confirm('Reject this verification? No task will be created and the guest is told to contact Reception.')) return;
    try{ await api('POST', '/api/whatsapp/verifications/' + id + '/reject', {}); showToast('Rejected'); await App.waOpen('waVerify'); }
    catch(e){ WaState.error = e.message; renderOpsScreen(); }
  },
  waSetLinkForm(key, val){ WaState.linkForm[key] = val; },
  async waCreateLink(){
    const f = WaState.linkForm;
    try{
      const r = await api('POST', '/api/whatsapp/links', { phone: f.phone, room: Number(f.room), checkoutDate: f.checkoutDate, guestName: f.guestName });
      showToast('Linked to room ' + r.room);
      WaState.linkForm = { phone:'', room:'', checkoutDate:'', guestName:'' };
      await App.waOpen('waLinks');
    }catch(e){ WaState.error = e.message; renderOpsScreen(); }
  },
  async waRevoke(id){
    if(!confirm('Revoke this number? The guest can no longer request room services.')) return;
    try{ await api('POST', '/api/whatsapp/links/' + id + '/revoke', {}); showToast('Access revoked'); await App.waOpen('waLinks'); }
    catch(e){ WaState.error = e.message; renderOpsScreen(); }
  },
  async waCheckoutRoom(room){
    if(!confirm('Check-out room ' + room + '? Every WhatsApp number linked to it is unlinked.')) return;
    try{ const r = await api('POST', '/api/whatsapp/rooms/' + room + '/checkout', {}); showToast(r.unlinked + ' number(s) unlinked'); await App.waOpen('waLinks'); }
    catch(e){ WaState.error = e.message; renderOpsScreen(); }
  },
  waReplyTo(phone){ WaState.reply.phone = phone; renderOpsScreen(); const el = document.getElementById('waReplyText'); if(el) el.focus(); },
  async waSendReply(){
    try{ await api('POST', '/api/whatsapp/inbox/reply', { phone: WaState.reply.phone, text: WaState.reply.text }); WaState.reply.text = ''; showToast('Reply sent'); await App.waOpen('waInbox'); }
    catch(e){ WaState.error = e.message; renderOpsScreen(); }
  },
  async waAdminTab(tab, skipRender){
    WaState.admin.tab = tab;
    try{
      if(tab === 'catalog') WaState.admin.catalog = (await api('GET', '/api/whatsapp/admin/catalog')).items;
      if(tab === 'info') WaState.admin.info = (await api('GET', '/api/whatsapp/admin/info')).topics;
      if(tab === 'settings') WaState.admin.settings = (await api('GET', '/api/whatsapp/admin/settings')).settings;
      if(tab === 'log') WaState.admin.log = (await api('GET', '/api/whatsapp/admin/log')).entries;
      WaState.error = null;
    }catch(e){ WaState.error = e.message; }
    if(!skipRender) renderOpsScreen();
  },
  async waSaveCatalog(key){
    const card = document.querySelector('[data-wakey="' + key + '"]'); const v = (n) => card.querySelector('[name=' + n + ']');
    const body = { title_en: v('title_en').value, title_ar: v('title_ar').value, active: v('active').checked ? 1 : 0 };
    if(v('price')) body.price = Number(v('price').value);
    try{ await api('PATCH', '/api/whatsapp/admin/catalog/' + key, body); showToast('Saved'); await App.waAdminTab('catalog'); }
    catch(e){ WaState.error = e.message; renderOpsScreen(); }
  },
  async waSaveInfo(key){
    const card = document.querySelector('[data-wainfo="' + key + '"]'); const v = (n) => card.querySelector('[name=' + n + ']');
    const body = { title_en: v('title_en').value, title_ar: v('title_ar').value, body_en: v('body_en').value, body_ar: v('body_ar').value, active: v('active').checked ? 1 : 0 };
    try{ await api('PATCH', '/api/whatsapp/admin/info/' + key, body); showToast('Saved'); await App.waAdminTab('info'); }
    catch(e){ WaState.error = e.message; renderOpsScreen(); }
  },
  async waSaveSettings(){
    const body = {}; document.querySelectorAll('[data-waset]').forEach(i => { body[i.dataset.waset] = (i.dataset.waset === 'checkout_time' || i.dataset.waset === 'pilot_numbers') ? i.value.trim() : Number(i.value); });
    try{ await api('PUT', '/api/whatsapp/admin/settings', body); showToast('Settings saved'); await App.waAdminTab('settings'); }
    catch(e){ WaState.error = e.message; renderOpsScreen(); }
  },
  async waSimPull(){
    const s = WaState.sim;
    const r = await api('GET', '/api/whatsapp/sim/outbox?phone=' + s.phone + '&after=' + s.after);
    r.messages.forEach(m => { s.after = m.id; s.bubbles.push({ from:'hotel', payload: m.payload }); });
    if(OpsState.view === 'waSim') renderOpsScreen();
  },
  async waSimSend(body, shown){
    const s = WaState.sim;
    s.bubbles.push({ from:'guest', text: shown });
    try{ await api('POST', '/api/whatsapp/sim/send', Object.assign({ phone: s.phone, name: s.name }, body)); WaState.error = null; }
    catch(e){ WaState.error = e.message; }
    await App.waSimPull();
  },
  waSimSendText(){ const t = WaState.sim.text.trim(); if(!t) return; WaState.sim.text = ''; App.waSimSend({ kind:'text', text:t }, t); },
  waSimSendPhoto(){ const t = WaState.sim.text.trim(); WaState.sim.text = ''; App.waSimSend({ kind:'image', text:t }, '📷 Photo' + (t ? ': ' + t : '')); },
  waSimReply(id, title){ App.waSimSend({ kind:'reply', id, title }, title); },
  async waSimEcho(){
    const t = WaState.sim.text.trim(); if(!t){ WaState.error = 'Type the staff message first.'; return renderOpsScreen(); }
    WaState.sim.text = '';
    WaState.sim.bubbles.push({ from:'hotel', payload:{ type:'text', text:{ body:'📱 (staff, phone app) ' + t } } });
    try{ await api('POST', '/api/whatsapp/sim/send', { phone: WaState.sim.phone, kind:'echo', text:t }); WaState.error = null; }catch(e){ WaState.error = e.message; }
    renderOpsScreen();
  },
  waSimSwitch(phone){ const s = WaState.sim; s.phone = phone; s.name = 'Test Guest ' + 'ABC'[Number(phone.slice(-1)) - 1]; s.after = 0; s.bubbles = []; App.waSimPull(); },
});
