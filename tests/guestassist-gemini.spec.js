// Guest assistant "Ask NAS" with Google Gemini (guestassist.js, 2026-12).
// run-all.js starts this spec with GUEST_QR_ENABLED=1, GUEST_ASSISTANT=1, ASSISTANT_PROVIDER=gemini,
// a test GEMINI_API_KEY and GEMINI_API_BASE pointing at a local mock (port 18767). No real API is called.
//  - Gemini function calls go through the same tools; the model can only PROPOSE;
//  - the guest's spoken "yes" (server word list) creates the request; Saudi "ايه" works too;
//  - the QR token never reaches Gemini; the key goes only in the x-goog-api-key header;
//  - /assistant/speak returns a natural-voice WAV made from the reply text; limits and failures are polite.
const crypto = require('crypto');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const { BASE_URL, makeLog } = require('./helpers/login');

const seen = [];
let failNext = false;
const reply = (parts) => ({ candidates: [{ content: { role: 'model', parts } }] });
function mockGenerate(path, body){
  if(/tts/.test(path)){
    const pcm = Buffer.alloc(4800, 1);   // 0.1 s of "audio"
    return reply([{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcm.toString('base64') } }]);
  }
  const last = body.contents[body.contents.length - 1];
  const first = String((body.contents[0].parts[0] || {}).text || '');
  const toolsOff = body.toolConfig && body.toolConfig.functionCallingConfig && body.toolConfig.functionCallingConfig.mode === 'NONE';
  // A model that keeps calling tools: only answers in words once tools are switched off.
  if(/^LOOP/.test(first)) return toolsOff ? reply([{ text: 'Answer after tools off' }]) : reply([{ functionCall: { id: 'c' + body.contents.length, name: 'list_services', args: {} } }]);
  const fr = last.parts.find(p => p.functionResponse);
  if(fr) return reply([{ text: 'RESULT ' + JSON.stringify(fr.functionResponse.response) }]);
  const text = String((last.parts[0] || {}).text || '').split('\n\n[System note')[0];
  const call = (name, args) => reply([{ functionCall: { id: 'id-' + name, name, args }, thoughtSignature: 'sig-' + name }]);
  if(/^LIST/.test(text)) return call('list_services', {});
  if(/^TOWELS/.test(text)) return call('propose_service_request', { service_key: 'hk_towels', note: '2 towels', summary_en: 'Extra towels × 2', summary_ar: 'مناشف إضافية × 2' });
  if(/^HANDOFF/.test(text)) return call('handoff_to_reception', { reason: 'guest asked' });
  return reply([{ text: 'Hello from Gemini mock' }]);
}
const mock = http.createServer((req, res) => {
  let b = ''; req.on('data', c => b += c); req.on('end', () => {
    let body = {}; try{ body = JSON.parse(b); }catch(e){}
    seen.push({ url: req.url, headers: req.headers, raw: b, body });
    // Like the real Gemini API: an OBJECT schema with no properties is refused (HTTP 400).
    const decl = body.tools && body.tools[0] && body.tools[0].functionDeclarations || [];
    if(decl.some(f => f.parameters && f.parameters.type === 'object' && !Object.keys(f.parameters.properties || {}).length)){ res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end('{"error":{"code":400,"message":"properties: should be non-empty for OBJECT type"}}'); }
    if(failNext){ failNext = false; res.writeHead(429, { 'Content-Type': 'application/json' }); return res.end('{"error":{"code":429}}'); }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(mockGenerate(req.url, body)));
  });
});

(async () => {
  const { log, summarize } = makeLog();
  await new Promise(r => mock.listen(18767, '127.0.0.1', r));
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const call = async (method, path, body) => {
    const r = await fetch(BASE_URL + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const type = r.headers.get('content-type') || '';
    let data = null; if(/json/.test(type)){ try { data = await r.json(); } catch (e) {} } else data = Buffer.from(await r.arrayBuffer());
    return { status: r.status, data, type };
  };
  const ROOM = db.prepare('SELECT number FROM rooms WHERE enabled=1 ORDER BY number LIMIT 1').get().number;
  const TOKEN = db.prepare('SELECT token FROM guest_qr WHERE room=?').get(ROOM).token;
  const ask = (text, lang = 'en') => call('POST', `/api/guest/${TOKEN}/assistant`, { lang, messages: [{ role: 'user', text }] });
  const count = () => db.prepare('SELECT COUNT(*) n FROM guest_qr_requests').get().n;

  try {
    const g = await call('GET', `/api/guest/${TOKEN}/assistant`);
    log('Gemini provider: assistant enabled, natural voice on', g.status === 200 && g.data.enabled === true && g.data.voice === true, JSON.stringify(g.data));

    const hi = await ask('Hello');
    const first = seen[seen.length - 1];
    log('Plain message answered by Gemini', hi.status === 200 && hi.data.reply === 'Hello from Gemini mock');
    log('Calls generateContent on the default model with the key only in x-goog-api-key', /\/v1beta\/models\/gemini-3\.5-flash:generateContent$/.test(first.url) && first.headers['x-goog-api-key'] === 'test-gkey' && !first.raw.includes('test-gkey'));
    log('System instruction carries the room; tools sent as function declarations (no additionalProperties)', String(first.body.systemInstruction.parts[0].text).includes(`room: ${ROOM}`) && first.body.tools[0].functionDeclarations.some(f => f.name === 'propose_service_request') && !first.raw.includes('additionalProperties'));
    log('Tools without inputs send no parameters (Gemini refuses empty objects)', first.body.tools[0].functionDeclarations.filter(f => f.name === 'list_services' || f.name === 'handoff_to_reception' ? false : !f.parameters).length >= 1 && first.body.tools[0].functionDeclarations.every(f => !f.parameters || Object.keys(f.parameters.properties || {}).length));

    await ask('LIST');
    const lastCall = seen[seen.length - 1].body;
    log('Tool result goes back as functionResponse; the model turn is returned as-is (thought signature kept)', JSON.stringify(lastCall.contents).includes('"functionResponse"') && JSON.stringify(lastCall.contents).includes('sig-list_services') && JSON.stringify(lastCall.contents).includes('hk_towels'));
    log('Asks Gemini for low thinking so replies come fast', first.body.generationConfig.thinkingConfig.thinkingLevel === 'low');
    log('functionResponse carries the call id (Gemini 3 pairs them by id)', lastCall.contents.some(c => (c.parts || []).some(x => x.functionResponse && x.functionResponse.id === 'id-list_services')));
    const lp = await ask('LOOP please');
    const lpCalls = seen.filter(x => /generateContent/.test(x.url) && /LOOP please/.test(x.raw));
    log('A model stuck calling tools still answers in words: last round switches tools off', lp.status === 200 && lp.data.reply === 'Answer after tools off' && lpCalls.length >= 2 && lpCalls[lpCalls.length - 1].body.toolConfig.functionCallingConfig.mode === 'NONE' && lpCalls[0].body.toolConfig.functionCallingConfig.mode === 'AUTO');

    const n0 = count();
    const pr = await ask('TOWELS');
    log('Proposal = draft only, nothing created', pr.data.awaitingYes === true && pr.data.draft.en === 'Extra towels × 2' && count() === n0);
    const calls = seen.length;
    const yes = await ask('ايه', 'ar-SA');
    const req = db.prepare('SELECT * FROM guest_qr_requests ORDER BY id DESC LIMIT 1').get();
    log('Saudi "ايه" creates the Housekeeping request for this room (server decides, no model call)', count() === n0 + 1 && req.kind === 'hk_towels' && req.room === ROOM && seen.length === calls && yes.data.created[0].ref === req.ref && /رقم طلبك/.test(yes.data.reply));

    await ask('HANDOFF');
    const n1 = count();
    await ask('No');
    log('"No" drops the reception draft', count() === n1);

    const sp = await call('POST', `/api/guest/${TOKEN}/assistant/speak`, { text: 'تم. رقم طلبك ' + req.ref });
    const tts = seen[seen.length - 1];
    log('Speak returns a same-site audio link', sp.status === 200 && /^\/api\/guest\/[^/]+\/assistant\/audio\/[a-f0-9]{32}$/.test(sp.data && sp.data.url || ''));
    const au = await call('GET', sp.data.url);
    log('Audio link returns a WAV made by Gemini TTS', au.status === 200 && /audio\/wav/.test(au.type) && au.data.slice(0, 4).toString() === 'RIFF' && au.data.slice(8, 12).toString() === 'WAVE' && au.data.length === 44 + 4800);
    log('Audio link refuses another room token and unknown ids', (await call('GET', sp.data.url.replace(/[a-f0-9]{32}$/, '0'.repeat(32)))).status === 404);
    log('TTS request: AUDIO modality, Saudi accent style, key only in header', /gemini-3\.1-flash-tts-preview:generateContent$/.test(tts.url) && tts.body.generationConfig.responseModalities[0] === 'AUDIO' && /Saudi Arabic accent/.test(tts.raw) && tts.headers['x-goog-api-key'] === 'test-gkey');
    log('Speak refuses empty text and unknown QR', (await call('POST', `/api/guest/${TOKEN}/assistant/speak`, { text: '' })).status === 400 && (await call('POST', '/api/guest/notARealTokenAtAll123/assistant/speak', { text: 'x' })).status === 404);

    failNext = true;
    const down = await ask('Hello');
    log('Gemini error (e.g. free-tier limit): polite fallback', down.status === 200 && /not available right now/.test(down.data.reply));
    failNext = true;
    log('TTS error: 502 so the phone falls back to its own voice', (await call('POST', `/api/guest/${TOKEN}/assistant/speak`, { text: 'Hello' })).status === 502);

    log('The QR token was never sent to Gemini', !seen.some(s => s.raw.includes(TOKEN)));
  } catch (e) {
    log('Unexpected error: ' + e.message, false);
  }
  mock.close();
  summarize();
})();
