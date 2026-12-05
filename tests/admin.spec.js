// Admin Management dashboard: role-based access, password reset flow,
// role/department change, disable/enable, add-employee — end-to-end.
// Formalized from /tmp/admin_test.js (21/21 passing this session).
const { chromium } = require('playwright');
const { launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();

  try {
    // ---- Admin device: nasser ----
    const ctxA = await browser.newContext();
    const pageA = await ctxA.newPage();
    await login(pageA, 'nasser', readSeedPassword('nasser'), 'AdminTest123');
    log('Admin (nasser) logged in', await pageA.locator('#appShell').isVisible());

    const adminTabVisibleA = await pageA.locator('#navAdminBtn').isVisible().catch(() => false);
    log('Admin sees the ADMIN nav tab', adminTabVisibleA);

    // ---- Non-admin device: saudi (Reception) ----
    const ctxB = await browser.newContext();
    const pageB = await ctxB.newPage();
    await login(pageB, 'saudi', readSeedPassword('saudi'), 'AdminTest123');
    log('Reception (saudi) logged in', await pageB.locator('#appShell').isVisible());
    const adminTabVisibleB = await pageB.locator('#navAdminBtn').isVisible().catch(() => false);
    log('Reception does NOT see the ADMIN nav tab', !adminTabVisibleB);

    // Reception directly calling admin APIs must get 403 even though the tab is hidden
    const forbidden = await pageB.evaluate(async () => {
      try { await api('GET', '/api/users'); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Reception is blocked (403) from GET /api/users at the API level', forbidden === 403, 'got=' + forbidden);

    // ---- Seed a real password-reset request the way an employee would trigger it ----
    await pageA.evaluate(async () => {
      await fetch('/api/forgot-password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'rahuman' }),
      });
    });

    // ---- Admin opens the ADMIN tab: lands on the 6-section hub first ----
    await pageA.click('[data-tab="admin"]');
    await pageA.waitForTimeout(600);
    const hubBody = await pageA.textContent('#mainArea');
    log('Admin hub shows all 6 sections', ['User Management','Password Reset Requests','Reports','Dashboard Management','Task Type Management','Floor & Room Management'].every(s => hubBody.includes(s)));

    await pageA.click('.admin-hub-card:has-text("User Management")');
    await pageA.waitForTimeout(500);
    const dashboardVisible = await pageA.locator('.um-card').first().isVisible().catch(() => false);
    log('User Management section renders user cards', dashboardVisible);

    const bodyTextA = await pageA.textContent('#mainArea');
    log('Reset-request alert strip shows the pending count', bodyTextA.includes('password reset request'));
    log('RAHUMAN row shows the RESET REQUESTED badge', /RAHUMAN[\s\S]*?Reset Requested/i.test(bodyTextA));
    log('Dashboard shows Last Login for at least one user', /Last login/i.test(bodyTextA));

    // ---- Reset password for rahuman ----
    const rahumanCard = pageA.locator('.um-card', { hasText: 'RAHUMAN' });
    await rahumanCard.locator('button:has-text("Reset Password")').click();
    await pageA.waitForTimeout(500);
    const tempPassVisible = await pageA.locator('.temp-pass-box .v').isVisible().catch(() => false);
    const tempPassText = tempPassVisible ? await pageA.locator('.temp-pass-box .v').textContent() : null;
    log('One-time temporary password is shown to the admin', tempPassVisible && /Temp-/.test(tempPassText || ''), tempPassText);

    await pageA.click('button:has-text("DONE")');
    await pageA.waitForTimeout(500);
    const bodyTextA2 = await pageA.textContent('#mainArea');
    log('RESET REQUESTED clears immediately after the reset', !/RAHUMAN[\s\S]*?Reset Requested/i.test(bodyTextA2));

    // ---- rahuman must use the new temp password, and is forced to set a new one ----
    const ctxC = await browser.newContext();
    const pageC = await ctxC.newPage();
    await login(pageC, 'rahuman', tempPassText.trim(), 'RahumanNew123');
    log('rahuman logs in with the admin-issued temp password and is forced to set a new one', await pageC.locator('#appShell').isVisible());
    await ctxC.close();

    // ---- Change Role: juwel (Housekeeping) -> Maintenance, department must follow automatically ----
    await pageA.click('[data-tab="admin"]');
    await pageA.waitForTimeout(500);
    const juwelCard = pageA.locator('.um-card', { hasText: 'Juwel Mia' });
    await juwelCard.locator('button:has-text("Change Role")').click();
    await pageA.waitForTimeout(300);
    await pageA.locator('.um-role-edit .chip', { hasText: 'Maintenance' }).click();
    await pageA.locator('button:has-text("Save Role")').click();
    // Wait (up to 10 s) for the re-render instead of a fixed 600 ms pause (CI flake).
    await pageA.waitForFunction(() => /MAINTENANCE[\s\S]*?Juwel Mia[\s\S]*?Maintenance/i.test((document.querySelector('#mainArea') || {}).textContent || ''), null, { timeout: 10000 }).catch(() => {});
    const bodyTextA3 = await pageA.textContent('#mainArea');
    log('Changing Role to Maintenance moves Juwel into the Maintenance group with matching Department', /MAINTENANCE[\s\S]*?Juwel Mia[\s\S]*?Maintenance/i.test(bodyTextA3));

    // Try to force a conflicting role/department pair directly against the API — must be rejected/ignored
    const conflictCheck = await pageA.evaluate(async () => {
      const res = await api('PATCH', '/api/users/juwel/role', { role: 'Reception', department: 'Accounts' });
      return res.user.dept;
    });
    log('Server ignores a conflicting Department sent by the client and derives it from Role instead', conflictCheck === 'Reception', 'dept=' + conflictCheck);

    // revert juwel back to Housekeeping for cleanliness of the dataset
    await pageA.evaluate(async () => { await api('PATCH', '/api/users/juwel/role', { role: 'Housekeeping' }); });

    // ---- Disable / Enable ----
    await pageA.click('[data-tab="admin"]');
    await pageA.waitForTimeout(500);
    const turkeyCard = pageA.locator('.um-card', { hasText: 'Turkey' });
    await turkeyCard.locator('button:has-text("Disable")').click();
    // Wait for the re-render instead of a fixed 500 ms (slow CI runners were flaky here).
    await pageA.waitForFunction(() => /Turkey[\s\S]{0,40}DISABLED/.test(document.querySelector('#mainArea').textContent), null, { timeout: 8000 }).catch(() => {});
    const bodyTextA4 = await pageA.textContent('#mainArea');
    log('Turkey shows DISABLED after the admin disables the account', /Turkey[\s\S]{0,40}DISABLED/.test(bodyTextA4));

    const disabledLoginCtx = await browser.newContext();
    const pageD = await disabledLoginCtx.newPage();
    await pageD.goto((process.env.HOTEL_BASE_URL || 'http://localhost:8080') + '/', { waitUntil: 'networkidle' });
    await pageD.fill('#loginUsername', 'turkey');
    await pageD.fill('#loginPassword', 'whatever-not-checked');
    await pageD.click('button:has-text("LOGIN")');
    await pageD.waitForFunction(() => /disabled/i.test((document.querySelector('#loginCard') || {}).textContent || ''), null, { timeout: 8000 }).catch(() => {});
    const loginErrText = await pageD.textContent('#loginCard').catch(() => '');
    log('Disabled account is refused at login', /disabled/i.test(loginErrText));
    await disabledLoginCtx.close();

    const turkeyCard2 = pageA.locator('.um-card', { hasText: 'Turkey' });
    await turkeyCard2.locator('button:has-text("Enable")').click();
    await pageA.waitForFunction(() => /Turkey[\s\S]{0,40}ACTIVE/.test(document.querySelector('#mainArea').textContent), null, { timeout: 8000 }).catch(() => {});
    const bodyTextA5 = await pageA.textContent('#mainArea');
    log('Turkey shows ACTIVE again after the admin re-enables the account', /Turkey[\s\S]{0,40}ACTIVE/.test(bodyTextA5));

    // ---- Add Employee Login ----
    await pageA.click('button:has-text("+ ADD EMPLOYEE LOGIN")');
    await pageA.waitForTimeout(300);
    await pageA.fill('#adminFormName', 'Test Newperson');
    await pageA.fill('#adminFormUsername', 'testnewperson');
    await pageA.locator('.chip', { hasText: 'Maintenance' }).click();
    await pageA.waitForTimeout(200);
    const deptPreview = await pageA.textContent('#mainArea');
    log('Add-employee form previews the auto department before creating', /will be set to.*Maintenance/i.test(deptPreview));
    await pageA.click('button:has-text("CREATE LOGIN")');
    // Wait for the temp-password box itself (a fixed 0.5 s was too short on a slow CI runner).
    const newTempVisible = await pageA.locator('.temp-pass-box .v').waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false);
    log('New employee login is created with a one-time temp password', newTempVisible);
    await pageA.click('button:has-text("DONE")');
    await pageA.waitForTimeout(400);
    const bodyTextA6 = await pageA.textContent('#mainArea');
    log('New employee appears under MAINTENANCE with the right department', /MAINTENANCE[\s\S]*?Test Newperson/i.test(bodyTextA6));

    // ---- hotel banner photo present for a non-admin device too (NAS UI
    // Redesign, 2026-09: the old fixed #bgPhoto layer was replaced by a
    // single inline #hotelBanner <img>, defaulting to /hotel-bg.jpg until
    // an Admin uploads a custom Dashboard Image) ----
    const bgApplied = await pageB.evaluate(() => {
      const el = document.getElementById('hotelBanner');
      return !!el && !!el.src && el.src.length > 0;
    });
    log('Hotel banner photo is present for non-admin users too (branding, not admin-only)', bgApplied);

    await ctxA.close(); await ctxB.close();
  } catch (e) {
    log('UNEXPECTED ERROR', false, e.stack || e.message);
  }

  const failed = summarize();
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
