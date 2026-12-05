// Management Dashboard — Night Audit file upload + full-width desktop (2026-12).
// Until the Jaras API is connected, the Night Audit report can be uploaded as
// CSV or Excel (.xlsx). Proves, on a throw-away test DB: a table CSV (several
// days, Saudi day/month/year dates, "13,500.00" amounts) and a one-day summary
// report (label | value, Arabic labels too) are read correctly; an .xlsx built
// here (real zip + sheet XML, shared strings) is read; nothing is saved by the
// preview; Save stores the days as "upload" and the overview shows them as
// UPLOADED with the right occupancy / ADR; bad rows are flagged and skipped;
// .xls and junk files get a clear message; Reception is refused; the page flow
// (choose file → Read → preview → Save) works; the desktop dashboard now uses
// the full window width; no JS errors.
const crypto = require('crypto');
const zlib = require('zlib');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');
const { BASE_URL, launchOpts, makeLog } = require('./helpers/login');

// Tiny .xlsx writer for the test (one sheet, shared strings for text cells).
function makeXlsx(rows){
  const strings = [], idx = s => { let i = strings.indexOf(s); if(i < 0){ i = strings.length; strings.push(s); } return i; };
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const col = i => String.fromCharCode(65 + i);
  const sheet = '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
    + rows.map((r, ri) => '<row r="' + (ri + 1) + '">' + r.map((v, ci) => v === '' ? '' : typeof v === 'number' ? '<c r="' + col(ci) + (ri + 1) + '"><v>' + v + '</v></c>' : '<c r="' + col(ci) + (ri + 1) + '" t="s"><v>' + idx(v) + '</v></c>').join('') + '</row>').join('')
    + '</sheetData></worksheet>';
  const sst = '<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' + strings.map(s => '<si><t>' + esc(s) + '</t></si>').join('') + '</sst>';
  const files = [['[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'], ['xl/workbook.xml', '<workbook/>'], ['xl/sharedStrings.xml', sst], ['xl/worksheets/sheet1.xml', sheet]];
  const locals = [], centrals = []; let off = 0;
  for(const [name, text] of files){
    const data = Buffer.from(text), comp = zlib.deflateRawSync(data), nm = Buffer.from(name), crc = zlib.crc32(data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nm, comp); centrals.push(ch, nm); off += 30 + nm.length + comp.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const sessionOf = (userId) => {
    const t = 'test-' + crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(t, userId, Date.now() + 3600000);
    db.prepare('UPDATE users SET must_change_password=0 WHERE id=?').run(userId);
    return t;
  };
  const call = async (method, path, body, bearer) => {
    const h = { 'Content-Type': 'application/json' }; if (bearer) h.Authorization = 'Bearer ' + bearer;
    const r = await fetch(BASE_URL + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch (e) {}
    return { status: r.status, data };
  };
  const dayAgo = n => new Date(Date.now() + 3 * 3600000 - n * 86400000).toISOString().slice(0, 10);
  const dmy = s => s.slice(8, 10) + '/' + s.slice(5, 7) + '/' + s.slice(0, 4);
  const b64 = s => Buffer.from(s).toString('base64');
  const count = () => db.prepare('SELECT COUNT(*) n FROM mgmt_daily_stats').get().n;
  const jsErrors = [];

  try {
    const OWNER = sessionOf('nasser'), RECEP = sessionOf('saudi');
    const d3 = dayAgo(3), d2 = dayAgo(2), d1 = dayAgo(1);

    // ---- table CSV: three days, one bad row
    const csv = 'Business Date,Total Rooms,Occupied Rooms,Out of Order,Room Revenue,Total Revenue,Arrivals,Departures\n'
      + dmy(d3) + ',60,40,0,"12,000.00","13,000.00",10,8\n' + dmy(d2) + ',60,45,1,"13,500.00",15000,12,9\n' + dmy(d1) + ',60,70,0,9000,9500,5,5\n';
    const pv = await call('POST', '/api/mgmt/revenue/import', { filename: 'audit.csv', data: b64(csv) }, OWNER);
    log('Table CSV: preview reads 3 days (Saudi day/month/year dates, "13,500.00")', pv.status === 200 && pv.data.layout === 'table' && pv.data.rows.length === 3 && pv.data.rows[1].date === d2 && pv.data.rows[1].roomRevenue === '13500.00', JSON.stringify(pv.data && pv.data.rows && pv.data.rows[1]));
    log('Table CSV: the impossible row (70 of 60 rooms) is flagged', pv.data.rows[2].ok === false && /more than the total rooms/.test(pv.data.rows[2].errors.join(' ')));
    log('Preview saves nothing', count() === 0);
    log('Reception cannot upload (403)', (await call('POST', '/api/mgmt/revenue/import', { filename: 'audit.csv', data: b64(csv) }, RECEP)).status === 403);
    const cm = await call('POST', '/api/mgmt/revenue/import', { filename: 'audit.csv', data: b64(csv), commit: true }, OWNER);
    log('Save: 2 good days saved, 1 skipped', cm.status === 200 && cm.data.saved === 2 && cm.data.skipped === 1, JSON.stringify(cm.data));
    const row2 = db.prepare('SELECT * FROM mgmt_daily_stats WHERE business_date=?').get(d2);
    log('Saved day is marked "upload" with amounts in halalas', row2 && row2.source === 'upload' && row2.room_revenue === 1350000 && row2.rooms_ooo === 1);

    // ---- summary report CSV (label | value, Arabic labels, no date → chosen date)
    const sum = 'NAS Hotel - Night Audit\nإجمالي الغرف,60\nالغرف المشغولة,50\nOut of Order,0\nRoom Revenue,"SAR 15,000.50"\nإجمالي الإيرادات,16200\nArrivals,14\nDepartures,11\n';
    const sp = await call('POST', '/api/mgmt/revenue/import', { filename: 'summary.csv', data: b64(sum), date: d1 }, OWNER);
    const s0 = sp.data && sp.data.rows[0];
    log('Summary report: Arabic + English labels read, date taken from the chosen date', sp.status === 200 && sp.data.layout === 'summary' && s0.date === d1 && s0.roomsTotal === 60 && s0.roomsOccupied === 50 && s0.roomRevenue === '15000.50' && s0.totalRevenue === '16200.00' && s0.ok, JSON.stringify(s0));

    // ---- .xlsx
    const xlsx = makeXlsx([['Night Audit Report', ''], ['Business Date', d1], ['Total Rooms', 60], ['Rooms Sold', 48], ['Out of Order', 2], ['Room Revenue', 14400], ['Total Revenue', 15800], ['Arrivals', 9], ['Departures', 7]]);
    const xp = await call('POST', '/api/mgmt/revenue/import', { filename: 'night-audit.xlsx', data: xlsx.toString('base64') }, OWNER);
    const x0 = xp.data && xp.data.rows && xp.data.rows[0];
    log('Excel .xlsx: summary sheet read (date, 48 of 60, 14,400.00)', xp.status === 200 && x0 && x0.date === d1 && x0.roomsOccupied === 48 && x0.roomsOoo === 2 && x0.roomRevenue === '14400.00' && x0.ok, JSON.stringify(xp.data));
    const xc = await call('POST', '/api/mgmt/revenue/import', { filename: 'night-audit.xlsx', data: xlsx.toString('base64'), commit: true }, OWNER);
    log('Excel .xlsx: saved', xc.status === 200 && xc.data.saved === 1);
    const ov = (await call('GET', '/api/mgmt/overview?period=week', null, OWNER)).data.revenue;
    log('Overview (week): source "upload", 3 days, occupancy (40+45+48)/(60+59+58) = 75.1%', ov.source === 'upload' && ov.current.days === 3 && ov.current.occupancy === 75.1, JSON.stringify(ov.current));

    // ---- bad files
    const xls = await call('POST', '/api/mgmt/revenue/import', { filename: 'old.xls', data: b64('junk') }, OWNER);
    log('.xls gets a "save as .xlsx or CSV" message', xls.status === 400 && /Save As/.test(xls.data.error));
    const junk = await call('POST', '/api/mgmt/revenue/import', { filename: 'x.csv', data: b64('hello,world\n1,2\n') }, OWNER);
    log('A file without Night Audit labels gets a clear message', junk.status === 400 && /No Night Audit figures/.test(junk.data.error));
    log('A broken .xlsx gets a clear message', (await call('POST', '/api/mgmt/revenue/import', { filename: 'x.xlsx', data: b64('not a zip') }, OWNER)).status === 400);
    log('Audit log records the upload', !!db.prepare(`SELECT 1 FROM audit_log WHERE action='mgmt.revenue.upload'`).get());

    // ---- page flow + full width
    const ctx = await browser.newContext({ viewport: { width: 1920, height: 1000 } });
    const p = await ctx.newPage();
    p.on('pageerror', e => jsErrors.push(e.message)); p.on('dialog', d => d.accept());
    await p.addInitScript(t => localStorage.setItem('hotelops_token', t), OWNER);
    await p.goto(BASE_URL + '/management', { waitUntil: 'networkidle' });
    await p.waitForSelector('#kRates', { timeout: 10000 });
    const w = await p.evaluate(() => ({ main: document.getElementById('main').getBoundingClientRect().width, grid: document.querySelector('.grid').getBoundingClientRect().right, win: window.innerWidth }));
    log('Desktop 1920 px: dashboard uses the full width (no empty band on the right)', w.main >= w.win - 240 - 2 && w.grid >= w.win - 40, JSON.stringify(w));
    await p.click('#perTop [data-period="week"]'); await p.waitForTimeout(700);
    log('Overview (Week) revenue card says UPLOADED', /UPLOADED/.test(await p.textContent('#kRevenue')), await p.textContent('#kRevenue'));
    await p.click('#side-revenue'); await p.waitForSelector('#fRead');
    const d0 = dayAgo(0);
    const f2 = 'Date,Total Rooms,Occupied Rooms,Room Revenue,Total Revenue\n' + d0 + ',60,30,9000,9900\n';
    await p.setInputFiles('#fFile', { name: 'today.csv', mimeType: 'text/csv', buffer: Buffer.from(f2) });
    await p.click('#fRead'); await p.waitForSelector('#upTable', { timeout: 5000 });
    log('Page: Read file shows the preview table', /9,000\.00/.test(await p.textContent('#upTable')) && /OK/.test(await p.textContent('#upTable')));
    await p.click('#fCommit'); await p.waitForTimeout(900);
    log('Page: Save stores the day and shows a message', /saved from the Night Audit file/.test(await p.textContent('#toast')) && db.prepare('SELECT source FROM mgmt_daily_stats WHERE business_date=?').get(d0).source === 'upload');
    await p.setInputFiles('#fFile', { name: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2\n') });
    await p.click('#fRead'); await p.waitForSelector('#upError', { timeout: 5000 });
    log('Page: a file without figures shows the message, nothing saved', /No Night Audit figures/.test(await p.textContent('#upError')));
    await ctx.close();
    log('No JavaScript errors', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Unexpected error: ' + e.message, false, e.stack);
  } finally {
    await browser.close();
    summarize();
  }
})();
