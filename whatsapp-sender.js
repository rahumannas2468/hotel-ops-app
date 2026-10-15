'use strict';
// WhatsApp Guest Services — outbound messages (2026-10).
// WA_SEND_MODE=mock (default): nothing leaves the server, every message is
// stored in wa_outbox (used by the built-in simulator and the test suite).
// WA_SEND_MODE=live: Meta WhatsApp Cloud API. The access token is read from
// the environment only and is never logged or stored.
const { db } = require('./db');

const LIMITS = { button: 20, maxButtons: 3, listButton: 20, rowTitle: 24, rowDesc: 72, section: 24, maxRows: 10, body: 1024, text: 4096 };

db.exec(`
CREATE TABLE IF NOT EXISTS wa_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wa_outbox_phone ON wa_outbox(phone, id);
CREATE TABLE IF NOT EXISTS wa_message_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  direction TEXT NOT NULL,
  phone_masked TEXT NOT NULL,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  ok INTEGER NOT NULL DEFAULT 1,
  error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wa_message_log_created ON wa_message_log(created_at);
-- Full conversation per guest number (2026-10): guest messages, bot replies,
-- Reception replies from Hotel Ops, and replies typed in the WhatsApp
-- Business phone app (coexistence "echoes"). Shown in Ops → Conversations.
CREATE TABLE IF NOT EXISTS wa_chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  direction TEXT NOT NULL,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  wamid TEXT,
  staff_id TEXT,
  status TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wa_chat_phone ON wa_chat(phone, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_chat_wamid ON wa_chat(wamid) WHERE wamid IS NOT NULL;
`);

function maskPhone(p){
  const s = String(p || '');
  return s.length <= 6 ? '***' : s.slice(0, 4) + '*'.repeat(s.length - 7) + s.slice(-3);
}
function logLine(direction, phone, kind, summary, ok, error){
  db.prepare('INSERT INTO wa_message_log (direction,phone_masked,kind,summary,ok,error,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(direction, maskPhone(phone), kind, String(summary || '').slice(0, 160), ok ? 1 : 0, error ? String(error).slice(0, 300) : null, Date.now());
}

const insChat = db.prepare('INSERT OR IGNORE INTO wa_chat (phone,direction,source,kind,body,wamid,staff_id,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)');
// direction: in | out · source: guest | bot | staff | phone_app | history
function recordChat(phone, direction, source, kind, body, { wamid = null, staffId = null, status = null, at = Date.now() } = {}){
  try{
    return insChat.run(String(phone || ''), direction, source, String(kind || '?'), String(body ?? '').slice(0, 4096), wamid ? String(wamid) : null, staffId, status, at).changes;
  }catch(e){ return 0; /* never block the guest flow */ }
}
function setChatStatus(wamid, status){
  if(!wamid) return;
  // never move a message "backwards" (read -> delivered) when statuses arrive out of order
  const rank = { sent:1, delivered:2, read:3, failed:4 };
  const row = db.prepare('SELECT status FROM wa_chat WHERE wamid=?').get(String(wamid));
  if(!row || (rank[row.status] || 0) >= (rank[status] || 0)) return;
  db.prepare('UPDATE wa_chat SET status=? WHERE wamid=?').run(status, String(wamid));
}
// Human-readable text of an outgoing payload (body + its buttons / list rows).
function chatText(p){
  if(p.type === 'text') return p.text.body;
  if(p.type === 'template') return `[template] ${p.template.name}`;
  if(p.type === 'interactive'){
    const i = p.interactive;
    const opts = i.type === 'button' ? i.action.buttons.map(b => b.reply.title) : (i.action.sections || []).flatMap(s => s.rows.map(r => r.title));
    return i.body.text + (opts.length ? '\n[' + opts.join(' | ') + ']' : '');
  }
  return `[${p.type}]`;
}

function check(cond, msg){ if(!cond) throw new Error('WhatsApp limit: ' + msg); }
const len = (s) => [...String(s || '')].length;

function buildText(to, body){
  check(len(body) <= LIMITS.text, 'text too long');
  return { messaging_product:'whatsapp', recipient_type:'individual', to, type:'text', text:{ preview_url:false, body } };
}
function buildButtons(to, body, buttons){
  check(buttons.length >= 1 && buttons.length <= LIMITS.maxButtons, 'max 3 reply buttons');
  check(len(body) <= LIMITS.body, 'body too long');
  for(const b of buttons) check(len(b.title) <= LIMITS.button, `button "${b.title}" > 20`);
  return { messaging_product:'whatsapp', recipient_type:'individual', to, type:'interactive',
    interactive:{ type:'button', body:{ text:body }, action:{ buttons: buttons.map(b => ({ type:'reply', reply:{ id:b.id, title:b.title } })) } } };
}
function buildList(to, body, buttonLabel, sections){
  const rows = sections.reduce((n, s) => n + s.rows.length, 0);
  check(rows >= 1 && rows <= LIMITS.maxRows, 'list must have 1-10 rows in total');
  check(len(buttonLabel) <= LIMITS.listButton, `list button "${buttonLabel}" > 20`);
  check(len(body) <= LIMITS.body, 'body too long');
  for(const s of sections){
    check(!s.title || len(s.title) <= LIMITS.section, `section "${s.title}" > 24`);
    for(const r of s.rows){
      check(len(r.title) <= LIMITS.rowTitle, `row "${r.title}" > 24`);
      check(!r.description || len(r.description) <= LIMITS.rowDesc, `row desc "${r.description}" > 72`);
    }
  }
  return { messaging_product:'whatsapp', recipient_type:'individual', to, type:'interactive',
    interactive:{ type:'list', body:{ text:body }, action:{ button:buttonLabel, sections } } };
}
function buildTemplate(to, name, lang, params){
  return { messaging_product:'whatsapp', to, type:'template',
    template:{ name, language:{ code: lang === 'ar' ? 'ar' : 'en' }, components:[{ type:'body', parameters: params.map(p => ({ type:'text', text:String(p) })) }] } };
}
function summarize(p){
  if(p.type === 'text') return p.text.body;
  if(p.type === 'interactive') return `[${p.interactive.type}] ` + p.interactive.body.text;
  if(p.type === 'template') return `[template] ${p.template.name}`;
  return `[${p.type || 'status'}]`;
}

function sendMode(){ return process.env.WA_SEND_MODE === 'live' ? 'live' : 'mock'; }

async function send(payload, meta = {}){
  const to = payload.to || '';
  const kind = payload.type || 'status';
  if(sendMode() !== 'live'){
    db.prepare('INSERT INTO wa_outbox (phone,kind,payload,status,error,created_at) VALUES (?,?,?,?,?,?)').run(to, kind, JSON.stringify(payload), 'mock', null, Date.now());
    if(payload.type){
      logLine('out', to, kind, summarize(payload), true, null);
      recordChat(to, 'out', meta.source || 'bot', kind, chatText(payload), { staffId: meta.staffId || null, status:'sent' });
    }
    return { ok:true, mock:true };
  }
  const version = process.env.WA_GRAPH_VERSION || 'v25.0';
  try{
    const res = await fetch(`https://graph.facebook.com/${version}/${process.env.WA_PHONE_NUMBER_ID}/messages`, {
      method:'POST',
      headers:{ Authorization:`Bearer ${process.env.WA_ACCESS_TOKEN}`, 'Content-Type':'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    const err = res.ok ? null : `${res.status} ${data && data.error ? (data.error.code || '') + ' ' + (data.error.message || '') : ''}`.trim();
    db.prepare('INSERT INTO wa_outbox (phone,kind,payload,status,error,created_at) VALUES (?,?,?,?,?,?)').run(to, kind, JSON.stringify(payload), res.ok ? 'sent' : 'failed', err, Date.now());
    if(payload.type){
      logLine('out', to, kind, summarize(payload), res.ok, err);
      const wamid = res.ok && data && data.messages && data.messages[0] ? data.messages[0].id : null;
      recordChat(to, 'out', meta.source || 'bot', kind, chatText(payload), { wamid, staffId: meta.staffId || null, status: res.ok ? 'sent' : 'failed' });
    }
    return { ok:res.ok };
  }catch(e){
    db.prepare('INSERT INTO wa_outbox (phone,kind,payload,status,error,created_at) VALUES (?,?,?,?,?,?)').run(to, kind, JSON.stringify(payload), 'failed', String(e.message), Date.now());
    logLine('out', to, kind, summarize(payload), false, e.message);
    if(payload.type) recordChat(to, 'out', meta.source || 'bot', kind, chatText(payload), { staffId: meta.staffId || null, status:'failed' });
    return { ok:false };
  }
}

module.exports = {
  LIMITS, maskPhone, logLine, buildText, buildButtons, buildList, buildTemplate, sendMode, recordChat, setChatStatus, chatText,
  text: (to, body, meta) => send(buildText(to, body), meta),
  buttons: (to, body, buttons, meta) => send(buildButtons(to, body, buttons), meta),
  list: (to, body, label, sections, meta) => send(buildList(to, body, label, sections), meta),
  template: (to, name, lang, params, meta) => send(buildTemplate(to, name, lang, params), meta),
  markRead: (wamid) => (sendMode() === 'live' ? send({ messaging_product:'whatsapp', status:'read', message_id:wamid }) : Promise.resolve({ ok:true })),
};
