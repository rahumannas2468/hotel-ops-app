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
`);

function maskPhone(p){
  const s = String(p || '');
  return s.length <= 6 ? '***' : s.slice(0, 4) + '*'.repeat(s.length - 7) + s.slice(-3);
}
function logLine(direction, phone, kind, summary, ok, error){
  db.prepare('INSERT INTO wa_message_log (direction,phone_masked,kind,summary,ok,error,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(direction, maskPhone(phone), kind, String(summary || '').slice(0, 160), ok ? 1 : 0, error ? String(error).slice(0, 300) : null, Date.now());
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

async function send(payload){
  const to = payload.to || '';
  const kind = payload.type || 'status';
  if(sendMode() !== 'live'){
    db.prepare('INSERT INTO wa_outbox (phone,kind,payload,status,error,created_at) VALUES (?,?,?,?,?,?)').run(to, kind, JSON.stringify(payload), 'mock', null, Date.now());
    if(payload.type) logLine('out', to, kind, summarize(payload), true, null);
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
    if(payload.type) logLine('out', to, kind, summarize(payload), res.ok, err);
    return { ok:res.ok };
  }catch(e){
    db.prepare('INSERT INTO wa_outbox (phone,kind,payload,status,error,created_at) VALUES (?,?,?,?,?,?)').run(to, kind, JSON.stringify(payload), 'failed', String(e.message), Date.now());
    logLine('out', to, kind, summarize(payload), false, e.message);
    return { ok:false };
  }
}

module.exports = {
  LIMITS, maskPhone, logLine, buildText, buildButtons, buildList, buildTemplate, sendMode,
  text: (to, body) => send(buildText(to, body)),
  buttons: (to, body, buttons) => send(buildButtons(to, body, buttons)),
  list: (to, body, label, sections) => send(buildList(to, body, label, sections)),
  template: (to, name, lang, params) => send(buildTemplate(to, name, lang, params)),
  markRead: (wamid) => (sendMode() === 'live' ? send({ messaging_product:'whatsapp', status:'read', message_id:wamid }) : Promise.resolve({ ok:true })),
};
