// 3-Month Roster — readable Month view (2026-11, display only). The Owner said
// the letter codes (M / E / N☾ / D) were hard to read on a phone. Proves the
// Month view now shows: a colour legend with full names + 12-hour times at the
// top, real times in every box (no letter codes), today's column highlighted,
// a "Who works on <day>" card when a date is tapped (grouped by shift in time
// order, following the department filter), a "Usually ..." line under each
// name, and no page-level horizontal scroll on an iPhone 13. run-all.js starts
// this spec's server with ROSTER_V2_ALLOWED=1 (like roster.spec.js).
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { chromium, devices } = require('playwright');
const { BASE_URL, launchOpts, makeLog } = require('./helpers/login');

const DAY = 86400000;
const add = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  const db = new DatabaseSync(process.env.HOTEL_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  const call = async (method, path, body, bearer) => {
    const h = { 'Content-Type': 'application/json' }; if (bearer) h.Authorization = 'Bearer ' + bearer;
    const r = await fetch(BASE_URL + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch (e) {}
    return { status: r.status, data };
  };
  // Test-only staff sessions written straight into the TEST database.
  const sessionOf = (userId) => {
    const t = 'test-' + crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(t, userId, Date.now() + 3600000);
    db.prepare('UPDATE users SET must_change_password=0 WHERE id=?').run(userId);
    return t;
  };
  const jsErrors = [];
  const pageFor = async (token, ctxOpts) => {
    const ctx = await browser.newContext(ctxOpts || { viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => jsErrors.push(e.message));
    page.on('dialog', d => d.accept());
    await page.addInitScript(t => localStorage.setItem('hotelops_token', t), token);
    await page.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#appShell:visible', { timeout: 10000 });
    return { ctx, page };
  };
  const openMonth = async (page) => {
    await page.click('[data-tab="shifts"]');
    await page.waitForSelector('button.filter-chip:has-text("Month")', { timeout: 10000 });
    await page.click('button.filter-chip:has-text("Month")');
    await page.waitForSelector('table.rs-month', { timeout: 10000 });
    await page.waitForTimeout(300);
  };
  // 2026-11: three groups by start time — 7AM–4PM is a Morning shift (no more "Day").
  const NAME = { '07:00-15:00': 'Morning', '07:00-16:00': 'Morning', '15:00-23:00': 'Evening', '23:00-07:00': 'Night' };
  const RANK = { Morning: 1, Evening: 3, Night: 4, OFF: 5, Leave: 6 };

  try {
    const OWNER = sessionOf('nasser');
    const sw = await call('POST', '/api/roster/admin/switch', { on: true }, OWNER);
    log('Setup: Owner switches Schedule & Leave on (weekly shifts copied in)', sw.status === 200, JSON.stringify(sw.data).slice(0, 200));
    const st = (await call('GET', '/api/roster/status', null, OWNER)).data;
    const T = st.today;
    // Test-only data on TODAY: one approved-leave day and one custom-time shift.
    db.prepare(`UPDATE roster_assignments SET kind='LEAVE', start=NULL, end=NULL WHERE user_id='amnah' AND work_date=?`).run(T);
    db.prepare(`UPDATE roster_assignments SET kind='SHIFT', start='08:30', end='12:30' WHERE user_id='ridoy' AND work_date=?`).run(T);
    const cell = (u, d) => db.prepare('SELECT kind, start, end FROM roster_assignments WHERE user_id=? AND work_date=?').get(u, d);
    const deptStaff = (dept) => db.prepare(`SELECT name FROM users WHERE status='ACTIVE' AND department=?`).all(dept).map(r => r.name);

    // ================================================== phone (iPhone 13), Owner
    const ph = await pageFor(OWNER, { ...devices['iPhone 13'] });
    const p = ph.page;
    await openMonth(p);

    // 1. Legend at the top with names + 12-hour times
    const legend = await p.$$eval('#rsLegend .rs-lg', els => els.map(e => e.textContent.trim()));
    const groups = await p.$$eval('#rsLegend .rs-lgrp[data-group]', els => els.map(e => ({ g: e.dataset.group, chips: [...e.querySelectorAll('.rs-lg')].map(c => c.textContent.trim()) })));
    const inGroup = (g, t) => (groups.find(x => x.g === g) || { chips: [] }).chips.includes(t);
    log('Legend: three groups — Morning, Evening, Night — each named once, then its 12-hour times', groups.filter(x => x.g !== 'Other').map(x => x.g).join() === 'Morning,Evening,Night'
      && inGroup('Morning', '7AM–3PM') && inGroup('Morning', '7AM–4PM') && inGroup('Evening', '3PM–11PM') && inGroup('Night', '11PM–7AM (next day)'), JSON.stringify(groups));
    log('Legend: no "Day" group and no repeated group names on the chips', !groups.some(x => x.g === 'Day') && !legend.some(t => /^(Day|Morning|Evening|Night) /.test(t)), JSON.stringify(legend));
    const offBg = await p.$eval('#rsLegend .rs-lg.rs-OFF', e => getComputedStyle(e).backgroundColor);
    log('Legend: OFF is plain grey', offBg === 'rgb(229, 231, 235)', offBg);
    log('Legend: OFF and Leave chips are shown; the custom time has its own colour chip (no "Other times")', legend.some(t => /^OFF/.test(t)) && legend.includes('Leave') && legend.some(t => /8:30AM–12:30PM/.test(t)) && !legend.some(t => /^Other times/.test(t)), JSON.stringify(legend));
    const legendAboveGrid = await p.evaluate(() => document.getElementById('rsLegend').getBoundingClientRect().top < document.querySelector('table.rs-month').getBoundingClientRect().top);
    log('Legend: sits above the grid', legendAboveGrid);
    const colours = await p.$$eval('#rsLegend .rs-lg[style]', els => els.map(e => getComputedStyle(e).backgroundColor));
    // 2026-12 (Owner): one colour for every Morning shift, one colour for every Evening shift.
    const grpCol = await p.$$eval('#rsLegend .rs-lgrp[data-group]', els => els.map(e => ({ g: e.dataset.group, c: [...e.querySelectorAll('.rs-lg[style]')].map(x => getComputedStyle(x).backgroundColor) })));
    const colOf = (g) => (grpCol.find(x => x.g === g) || { c: [] }).c;
    log('Legend: every Morning shift has the same colour (the first Morning shade)', colOf('Morning').length >= 2 && new Set(colOf('Morning')).size === 1 && colOf('Morning')[0] === 'rgb(255, 241, 184)', JSON.stringify(colOf('Morning')));
    log('Legend: every Evening shift has the same colour (the second Evening shade)', colOf('Evening').length >= 1 && new Set(colOf('Evening')).size === 1 && colOf('Evening')[0] === 'rgb(255, 207, 170)', JSON.stringify(colOf('Evening')));
    log('Legend: Morning, Evening and Night colours differ', colours.length >= 4 && colOf('Morning')[0] !== colOf('Evening')[0] && !colOf('Night').includes(colOf('Morning')[0]) && !colOf('Night').includes(colOf('Evening')[0]), JSON.stringify(grpCol));
    const nightBg = await p.$eval('#rsLegend .rs-lg[data-shift="Night"]', e => getComputedStyle(e).backgroundColor);
    const dark = (rgb) => { const m = rgb.match(/\d+/g).map(Number); return (m[0] * 299 + m[1] * 587 + m[2] * 114) / 1000 < 90; };
    log('Legend: Night is dark', dark(nightBg), nightBg);
    const oldText = await p.textContent('#mainArea');
    log('Old one-line code legend is gone', !oldText.includes('N☾ 23–07') && !oldText.includes('M 07–15'));

    // 2. Cells show times, not letter codes
    const cells = await p.$$eval('table.rs-month td .rs-mc', els => els.map(e => ({ code: e.dataset.code, text: e.textContent.trim(), parts: [...e.children].map(c => c.textContent), cust: e.classList.contains('rs-cust'), bg: getComputedStyle(e).backgroundColor })));
    const shifts = cells.filter(c => !['OFF', 'LEAVE', 'none'].includes(c.code));
    log('Cells: every shift box shows two 12-hour times', shifts.length > 20 && shifts.every(c => c.parts.length === 2 && c.parts.every(x => /^\d{1,2}(:\d{2})?(AM|PM)$/.test(x))), JSON.stringify(shifts.slice(0, 3)));
    log('Cells: no letter codes (M / E / N / D / NC / N☾) shown', !cells.some(c => /^(M|E|N|D|NC|N☾)$/.test(c.text)));
    log('Cells: the old letter code stays available as data-code (M / E / N / D)', ['M', 'E', 'N', 'D'].every(k => cells.some(c => c.code === k)));
    log('Cells: Night shows 11PM / 7AM; Day shows 7AM / 4PM', cells.some(c => c.parts.join('|') === '11PM|7AM') && cells.some(c => c.parts.join('|') === '7AM|4PM'));
    log('Cells: OFF reads "OFF", leave reads "Leave"', cells.some(c => c.code === 'OFF' && c.text === 'OFF') && cells.some(c => c.code === 'LEAVE' && c.text === 'Leave'));
    log('Cells: a custom-time shift is coloured too and shows its own times', cells.some(c => !c.cust && c.parts.join('|') === '8:30AM|12:30PM' && c.bg !== 'rgb(255, 255, 255)'));
    const plain = cells.filter(c => !['OFF', 'LEAVE', 'none'].includes(c.code) && (c.cust || c.bg === 'rgb(255, 255, 255)' || c.bg === 'rgba(0, 0, 0, 0)'));
    log('Cells: every shift box has a colour (no plain white boxes)', plain.length === 0, JSON.stringify(plain.slice(0, 3)));
    const bgOf = (codes) => [...new Set(shifts.filter(c => codes.includes(c.code)).map(c => c.bg))];
    log('Cells: every Morning box has the same colour, every Evening box has the same colour', bgOf(['M', 'D']).length === 1 && bgOf(['E']).length === 1 && bgOf(['M', 'D'])[0] !== bgOf(['E'])[0], JSON.stringify({ M: bgOf(['M', 'D']), E: bgOf(['E']) }));

    // 3. Today's column highlighted
    const today = await p.evaluate(() => {
      const th = document.querySelector('table.rs-month th.today');
      const tds = document.querySelectorAll('table.rs-month td.today');
      const rows = document.querySelectorAll('table.rs-month tbody tr:not(.dep)');
      return { day: th && th.dataset.day, thBg: th && getComputedStyle(th).backgroundColor, tdBg: tds[0] && getComputedStyle(tds[0]).backgroundColor, n: tds.length, rows: rows.length, txt: th && th.textContent };
    });
    log('Today: header is highlighted (filled)', today.day === T && today.thBg !== 'rgba(0, 0, 0, 0)' && today.thBg !== 'rgb(255, 255, 255)', JSON.stringify(today));
    log('Today: every cell in the column is tinted', today.n === today.rows && today.n > 0 && today.tdBg !== 'rgba(0, 0, 0, 0)');
    const hdr = await p.$$eval('table.rs-month th.rs-dh', els => els.map(e => ({ wd: e.querySelector('.wd').textContent, dn: e.querySelector('.dn').textContent, we: e.classList.contains('we'), day: e.dataset.day })));
    log('Header: short weekday name above the date number', hdr.length > 0 && hdr.every(h => /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)$/.test(h.wd) && Number(h.dn) === Number(h.day.slice(8))));
    log('Header: Fri / Sat keep the weekend tint', hdr.every(h => h.we === ['Fri', 'Sat'].includes(h.wd)));

    // 5. "Usually ..." under every name
    const usual = await p.$$eval('table.rs-month td.nm', els => els.map(e => ({ name: e.querySelector('.rs-nmn').textContent, usual: (e.querySelector('.rs-usual') || {}).textContent })));
    const sU = usual.find(u => u.name === 'SaUdi');
    log('Names: every person has a "Usually ..." line', usual.length > 5 && usual.every(u => /^(Usually |No shifts)/.test(u.usual || '')), JSON.stringify(usual.slice(0, 3)));
    log('Names: SaUdi is "Usually Evening 3PM–11PM"', sU && sU.usual === 'Usually Evening 3PM–11PM', JSON.stringify(sU));

    // 7. Phone: no page-level horizontal scroll; grid scrolls in its own box; name column sticky
    const measure = () => p.evaluate(() => { const s = document.querySelector('.rs-scroll'); return { vw: window.innerWidth, doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, box: s.clientWidth, inner: s.scrollWidth }; });
    let dims = await measure(), movedMonth = false;
    // Near the end of a month only a few days are left (past days are hidden), so the grid may not scroll: check next month.
    if (dims.inner <= dims.box) { await p.evaluate(() => App.rMonth(1)); await p.waitForTimeout(1200); await p.waitForSelector('table.rs-month'); dims = await measure(); movedMonth = true; }
    log('Phone: no page-level horizontal scroll at iPhone 13 width', dims.doc <= dims.vw && dims.body <= dims.vw, JSON.stringify(dims));
    const sticky = await p.evaluate(() => { const s = document.querySelector('.rs-scroll'); s.scrollLeft = 300; const c = document.querySelector('table.rs-month tbody tr:not(.dep) td.nm'); const r = { pos: getComputedStyle(c).position, cell: c.getBoundingClientRect().left, box: s.getBoundingClientRect().left, sl: s.scrollLeft }; s.scrollLeft = 0; return r; });
    log('Phone: the name column stays put while the grid scrolls sideways', dims.inner > dims.box && sticky.sl > 0 && sticky.pos === 'sticky' && Math.abs(sticky.cell - sticky.box) < 6, JSON.stringify(sticky));
    await p.screenshot({ path: '/tmp/claude-0/roster-month-phone.png' });
    // 7b. The grid stays where the user scrolled it when the app re-draws the screen (8-second refresh, tapping a day).
    const kept = await p.evaluate(async () => { const s0 = document.querySelector('.rs-scroll'); s0.scrollLeft = 250; const want = s0.scrollLeft; renderMain(); await new Promise(r => setTimeout(r, 50)); renderRosterScreen(true); return { want, after: document.querySelector('.rs-scroll').scrollLeft }; });
    log('Phone: sideways position is kept when the screen refreshes', kept.want > 0 && Math.abs(kept.after - kept.want) <= 1, JSON.stringify(kept));
    await p.waitForTimeout(8600);
    const kept2 = await p.evaluate(() => document.querySelector('.rs-scroll').scrollLeft);
    log('Phone: … and after the automatic 8-second refresh', Math.abs(kept2 - kept.want) <= 1, String(kept2));
    if (movedMonth) { await p.evaluate(() => App.rMonth(-1)); await p.waitForTimeout(1200); await p.waitForSelector('table.rs-month'); }

    // 4. Tap a date -> "Who works on" card, grouped by shift in time order, following the department filter
    await p.click('button.filter-chip:has-text("Reception")'); await p.waitForTimeout(1200);
    await p.waitForSelector('table.rs-month');
    await p.click(`table.rs-month th.rs-dh[data-day="${T}"]`); await p.waitForSelector('#rsDayPanel', { timeout: 5000 });
    const panel = await p.evaluate(() => {
      const el = document.getElementById('rsDayPanel');
      return { title: el.querySelector('b').textContent, groups: [...el.querySelectorAll('.rs-grp')].map(g => ({ g: g.dataset.group, label: g.querySelector('.rs-lg').textContent, names: g.querySelector('.rs-who').textContent.split(', ') })) };
    });
    const recep = deptStaff('Reception');
    const pNames = panel.groups.flatMap(g => g.names);
    log('Day card: title "Who works on <day>"', /^Who works on (Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{1,2} [A-Z][a-z]{2}/.test(panel.title), panel.title);
    log('Day card: lists exactly the Reception staff (department filter respected)', pNames.length === recep.length && recep.every(n => pNames.includes(n)), JSON.stringify(panel.groups));
    const wrong = [];
    for (const [id, name] of [['saudi', 'SaUdi'], ['turkey', 'Turkey'], ['amnah', 'Amnah Mam'], ['omer', 'Adwani Omer']]) {
      const c = cell(id, T); const g = panel.groups.find(x => x.names.includes(name));
      const want = c.kind === 'OFF' ? 'OFF' : c.kind === 'LEAVE' ? 'Leave' : (NAME[c.start + '-' + c.end] || null);
      if (!g || (want && g.g !== want)) wrong.push(name + ':' + want + '≠' + (g && g.g));
    }
    log('Day card: each person sits in the right shift group', wrong.length === 0, wrong.join(' | '));
    const ranks = panel.groups.map(g => RANK[g.g]).filter(Boolean);
    log('Day card: count per group (Morning / Evening / Night / OFF) matches the list', await p.evaluate(() => { const el = document.getElementById('rsDaySum'); if(!el) return false;
      const n = (g) => Number((el.querySelector('[data-group="' + g + '"]') || { textContent: 'x' }).textContent.match(/\d+$/)[0]);
      const rows = [...document.querySelectorAll('#rsDayPanel .rs-grp')]; const sum = (g) => rows.filter(r => r.dataset.group === g).reduce((s, r) => s + r.querySelector('.rs-who').textContent.split(', ').length, 0);
      return ['Morning', 'Evening', 'Night', 'OFF'].every(g => n(g) === sum(g)); }));
    log('Day card: groups in time order (Morning, Evening, Night, OFF, Leave)', ranks.every((r, i) => !i || r >= ranks[i - 1]), JSON.stringify(panel.groups.map(g => g.g)));
    log('Day card: group labels carry their times', panel.groups.filter(g => RANK[g.g] <= 4).every(g => /\d(AM|PM)–\d/.test(g.label)) && panel.groups.some(g => g.g === 'Leave'));
    log('Day card: tapped header is marked', await p.isVisible(`table.rs-month th.rs-dh.sel[data-day="${T}"]`));
    const dims2 = await p.evaluate(() => ({ vw: window.innerWidth, doc: document.documentElement.scrollWidth }));
    log('Day card: still no page-level horizontal scroll', dims2.doc <= dims2.vw, JSON.stringify(dims2));
    await p.screenshot({ path: '/tmp/claude-0/roster-day-panel.png' });
    await p.click('button.filter-chip:has-text("Housekeeping")'); await p.waitForTimeout(1200);
    await p.waitForSelector('#rsDayPanel');
    const hkNames = (await p.$$eval('#rsDayPanel .rs-who', els => els.map(e => e.textContent).join(', '))).split(', ');
    const hk = deptStaff('Housekeeping');
    log('Day card: switching to Housekeeping updates the list', hkNames.length === hk.length && hk.every(n => hkNames.includes(n)), JSON.stringify(hkNames));
    log('Day card: Housekeeping custom shift listed with its times "8:30AM–12:30PM"', (await p.textContent('#rsDayPanel')).includes('8:30AM–12:30PM'));
    await p.click('#rsDayPanel button[aria-label="Close"]'); await p.waitForTimeout(300);
    log('Day card: ✕ closes it', !(await p.isVisible('#rsDayPanel')));
    await ph.ctx.close();

    // ================================================== employee (read only) also gets the readable view
    const emp = await pageFor(sessionOf('saudi'), { ...devices['iPhone 13'] });
    await openMonth(emp.page);
    const eLegend = await emp.page.$$eval('#rsLegend .rs-lg', els => els.map(e => e.textContent.trim()));
    log('Employee: legend shows named shifts for their department', eLegend.includes('3PM–11PM') && eLegend.includes('11PM–7AM (next day)'), JSON.stringify(eLegend));
    const eLeave = await emp.page.$$eval('table.rs-month td .rs-mc[data-code="LEAVE"]', els => els.map(e => e.textContent));
    log('Employee: a colleague\'s leave still reads "Leave" (reason stays private)', eLeave.length > 0 && eLeave.every(t => t === 'Leave'));
    await emp.page.click(`table.rs-month th.rs-dh[data-day="${T}"]`); await emp.page.waitForSelector('#rsDayPanel');
    const eNames = (await emp.page.$$eval('#rsDayPanel .rs-who', els => els.map(e => e.textContent).join(', '))).split(', ');
    log('Employee: day card lists only their own department', eNames.length === recep.length && recep.every(n => eNames.includes(n)));
    await emp.ctx.close();

    // ================================================== desktop Manager: edit flow still taps cells (unchanged behaviour)
    const mk = await call('POST', '/api/users', { name: 'Read Manager', username: 'rmgr', role: 'Manager' }, OWNER);
    const mg = await pageFor(sessionOf('rmgr'));
    await openMonth(mg.page);
    const d2 = add(T, 1);
    const tap = await mg.page.$(`table.rs-month td.rs-tap[onclick*="'saudi','${d2}'"]`);
    if (tap) { await tap.click(); await mg.page.waitForSelector('.rs-sheet', { timeout: 5000 }); }
    log('Manager: tapping a box in the Month view still opens the change sheet', mk.status === 201 && (!tap || await mg.page.isVisible('.rs-sheet')));
    if (tap) { await mg.page.click('.rs-sheet button:has-text("✕")'); }
    await mg.ctx.close();

    log('No JavaScript errors on any page', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    await browser.close();
    const failed = summarize();
    process.exit(failed ? 1 : 0);
  }
})();
