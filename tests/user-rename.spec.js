// User Management: Owner / Admin corrects an employee's display name (2026-11).
// Proves: only Owner / Admin can rename (others 403, no session 401), names are
// validated, the username / role / department / status and the user's tasks
// stay the same, the change is audited, and the "Edit Name" button in User
// Management saves the new spelling.
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');
const { BASE_URL, launchOpts, makeLog } = require('./helpers/login');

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
  // Test-only sessions written straight into the TEST database.
  const sessionOf = (userId) => {
    const t = 'test-' + crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(t, userId, Date.now() + 3600000);
    db.prepare('UPDATE users SET must_change_password=0 WHERE id=?').run(userId);
    return t;
  };
  const jsErrors = [];
  const user = (id) => db.prepare('SELECT * FROM users WHERE id=?').get(id);

  try {
    const OWNER = sessionOf('nasser'), RECEP = sessionOf('saudi'), HK = sessionOf('abdulhalim');
    const before = user('abdulhalim');
    const tk = await call('POST', '/api/tasks', { room: 105, type: 'Room Cleaning', priority: 'Normal', description: 'rename spec' }, OWNER);
    await call('POST', `/api/tasks/${tk.data.task.id}/accept`, null, HK);

    // ================================================== API
    log('No session → 401', (await call('PATCH', '/api/users/abdulhalim/name', { name: 'Abdul Halim' })).status === 401);
    log('Reception (non-admin) → 403', (await call('PATCH', '/api/users/abdulhalim/name', { name: 'Abdul Halim' }, RECEP)).status === 403);
    log('An employee cannot rename themselves → 403', (await call('PATCH', '/api/users/abdulhalim/name', { name: 'Abdul Halim' }, HK)).status === 403);
    log('Unknown user → 404', (await call('PATCH', '/api/users/ghost/name', { name: 'Ghost Person' }, OWNER)).status === 404);
    const bad = [];
    for (const n of ['', 'A', 'x'.repeat(61), '<b>Bad</b>']) bad.push((await call('PATCH', '/api/users/abdulhalim/name', { name: n }, OWNER)).status);
    log('Invalid names are refused (400)', bad.every(s => s === 400), bad.join(','));
    log('Refused attempts change nothing', user('abdulhalim').name === before.name);
    const ok = await call('PATCH', '/api/users/abdulhalim/name', { name: '  Abdul   Halim ' }, OWNER);
    const after = user('abdulhalim');
    log('Owner renames Abdulhalim → "Abdul Halim" (spaces tidied)', ok.status === 200 && ok.data.user.name === 'Abdul Halim' && after.name === 'Abdul Halim');
    log('Username, role, department and status are unchanged', after.username === before.username && after.role === before.role && after.department === before.department && after.status === before.status);
    log('The employee keeps their session and their task', (await call('GET', '/api/me', null, HK)).data.user.name === 'Abdul Halim'
      && db.prepare('SELECT assigned_id FROM tasks WHERE id=?').get(tk.data.task.id).assigned_id === 'abdulhalim');
    log('Staff list shows the new name', (await call('GET', '/api/staff', null, RECEP)).data.staff.some(s => s.id === 'abdulhalim' && s.name === 'Abdul Halim'));
    log('Audit row records old → new', !!db.prepare("SELECT 1 FROM audit_log WHERE action='user.rename' AND entity_id='abdulhalim' AND actor_id='nasser' AND detail=?").get(before.name + ' → Abdul Halim'));
    const same = await call('PATCH', '/api/users/abdulhalim/name', { name: 'Abdul Halim' }, OWNER);
    log('Saving the same name is fine and writes no extra audit row', same.status === 200 && db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action='user.rename' AND entity_id='abdulhalim'").get().n === 1);

    // ================================================== UI
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => jsErrors.push(e.message));
    await page.addInitScript(t => localStorage.setItem('hotelops_token', t), OWNER);
    await page.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#appShell:visible', { timeout: 10000 });
    await page.evaluate(() => App.switchTab('admin'));
    await page.evaluate(async () => { AdminState.section = 'users'; AdminState.view = 'list'; await App.loadAdminUsers(); renderAdminScreen(); });
    await page.waitForSelector('#adminEditName-juwel', { timeout: 10000 });
    log('UI: every user card has an "Edit Name" button', await page.locator('[id^="adminEditName-"]').count() >= 5);
    await page.click('#adminEditName-juwel');
    await page.waitForSelector('#adminNameInput');
    log('UI: the field starts with the current name', (await page.inputValue('#adminNameInput')) === user('juwel').name);
    await page.fill('#adminNameInput', 'Juel');
    await page.click('#adminNameSave');
    await page.waitForFunction(() => !document.getElementById('adminNameInput'), null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(400);
    log('UI: saving updates the database and the card', user('juwel').name === 'Juel' && (await page.textContent('#mainArea')).includes('Juel'));
    log('UI: username unchanged after the UI rename', user('juwel').username === 'juwel');
    await ctx.close();
    log('No JavaScript errors', jsErrors.length === 0, jsErrors.join(' | '));
  } catch (e) {
    log('Spec crashed', false, e.stack);
  } finally {
    await browser.close();
    const failed = summarize();
    process.exit(failed ? 1 : 0);
  }
})();
