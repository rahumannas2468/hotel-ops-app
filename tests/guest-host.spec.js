// Guest domain separation (GUEST_HOST): on the guest host only guest pages
// and guest APIs exist; the staff app, staff login and staff APIs are 404.
// The staff host keeps working as before.
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const { makeLog, BASE_URL } = require('./helpers/login');
const port = new URL(BASE_URL).port || 80;
const get = (path, host, method, body) => new Promise((res) => {
  const r = http.request({ host: '127.0.0.1', port, path, method: method || 'GET', headers: Object.assign({ Host: host }, body ? { 'Content-Type': 'application/json' } : {}) }, (x) => {
    const c = []; x.on('data', d => c.push(d)); x.on('end', () => res({ status: x.statusCode, text: Buffer.concat(c).toString(), type: x.headers['content-type'] || '' }));
  });
  r.on('error', () => res({ status: 0, text: '' })); if (body) r.write(JSON.stringify(body)); r.end();
});
(async () => {
  const { log, summarize } = makeLog();
  try {
    const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
    const tok = db.prepare('SELECT token FROM guest_qr WHERE room=101').get().token;
    const G = 'guest.test.local', S = 'localhost';
    const root = await get('/', G);
    log('Guest host "/" shows the guest landing page (scan the QR code)', root.status === 200 && root.text.includes('Scan the QR code in your room') && !root.text.includes('loginUsername'));
    log('Guest host: room QR page works', (await get('/g/' + tok, G)).text.includes('guest.js'));
    log('Guest host: guest session API works', (await get(`/api/guest/${tok}/session`, G)).status === 200);
    log('Guest host: guest styles, logos and photo load', (await get('/guest/guest.css', G)).status === 200 && (await get('/guest/brand/logo-white-full.png', G)).status === 200 && (await get('/hotel-bg.jpg', G)).status === 200);
    log('Guest host: staff app files are NOT served (404)', (await get('/app.js', G)).status === 404 && (await get('/index.html', G)).status === 404 && (await get('/ops-plus.js', G)).status === 404);
    log('Guest host: staff login API is NOT available (404)', (await get('/api/login', G, 'POST', { username: 'nasser', password: 'x' })).status === 404);
    log('Guest host: staff APIs are NOT available (404)', (await get('/api/tasks', G)).status === 404 && (await get('/api/constants', G)).status === 404 && (await get('/api/admin/guest-qr', G)).status === 404);
    log('Staff host unchanged: staff app at "/"', (await get('/', S)).text.includes('loginUsername') || (await get('/', S)).text.includes('app.js'));
    log('Staff host unchanged: staff API still answers', (await get('/api/constants', S)).status === 200);
  } catch (e) { log('Spec crashed', false, e.stack); }
  const failed = summarize(); process.exit(failed ? 1 : 0);
})();
