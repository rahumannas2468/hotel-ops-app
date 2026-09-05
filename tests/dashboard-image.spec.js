// NAS UI Redesign (2026-09) — Admin-controlled Dashboard Image feature.
// Covers: Admin can view/upload/preview/save a Home-screen hero photo;
// the new image is visible to normal staff (read-only); a non-admin is
// blocked both in the UI (no Admin tab) and directly at the API (403);
// invalid file types/oversized payloads are rejected (400); and the
// image survives a real server process restart against the SAME database
// file — proving it's stored in SQLite (config.js dashboard_image table),
// not in-memory or on a device-local path.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { chromium } = require('playwright');
const { BASE_URL, launchOpts, readSeedPassword, login, makeLog } = require('./helpers/login');

// A real, valid 1x1 transparent PNG — small enough to be a fast, reliable
// upload fixture while still exercising the real FileReader -> base64 ->
// PUT /api/admin/dashboard-image path end-to-end (not a mocked upload).
const ONE_PX_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const ONE_PX_PNG_DATAURI = 'data:image/png;base64,' + ONE_PX_PNG_BASE64;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function waitForServer(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    (function poll() {
      http.get(url, res => { res.resume(); resolve(true); })
        .on('error', () => {
          if (Date.now() > deadline) reject(new Error(`Server did not come up at ${url} within ${timeoutMs}ms`));
          else setTimeout(poll, 300);
        });
    })();
  });
}

(async () => {
  const browser = await chromium.launch(launchOpts());
  const { log, summarize } = makeLog();
  let restartServer = null;

  try {
    // ---- Admin: nasser ----
    const ctxA = await browser.newContext();
    const pageA = await ctxA.newPage();
    await login(pageA, 'nasser', readSeedPassword('nasser'), 'DashImgTest123');
    log('Admin (nasser) logged in', await pageA.locator('#appShell').isVisible());

    // ---- Non-admin: saudi ----
    const ctxS = await browser.newContext();
    const pageS = await ctxS.newPage();
    await login(pageS, 'saudi', readSeedPassword('saudi'), 'DashImgTest123');
    log('Non-admin (saudi) logged in', await pageS.locator('#appShell').isVisible());

    // ---- Every logged-in user (including non-admin) can read the current image ----
    const initialGet = await pageS.evaluate(async () => {
      try { const r = await api('GET', '/api/dashboard-image'); return { ok: true, image: r.image }; }
      catch (e) { return { ok: false, status: e.status }; }
    });
    log('Non-admin can GET /api/dashboard-image (read-only, not admin-gated)', initialGet.ok === true, JSON.stringify(initialGet));

    // ---- Non-admin is blocked from the admin hub entirely ----
    const adminTabVisibleForStaff = await pageS.locator('#navAdminBtn').isVisible().catch(() => false);
    log('Non-admin does not see the ADMIN tab at all', !adminTabVisibleForStaff);

    // ---- Non-admin calling the admin upload endpoint DIRECTLY gets 403 (server-side, not just hidden UI) ----
    const nonAdminPutStatus = await pageS.evaluate(async (dataUri) => {
      try { await api('PUT', '/api/admin/dashboard-image', { dataUri }); return 'allowed'; }
      catch (e) { return e.status; }
    }, ONE_PX_PNG_DATAURI);
    log('Non-admin PUT /api/admin/dashboard-image is blocked with 403', nonAdminPutStatus === 403, 'got=' + nonAdminPutStatus);

    // ---- Admin: invalid file type is rejected (400) ----
    const badTypeStatus = await pageA.evaluate(async () => {
      try { await api('PUT', '/api/admin/dashboard-image', { dataUri: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Admin uploading a non-JPG/PNG file type is rejected (400)', badTypeStatus === 400, 'got=' + badTypeStatus);

    // ---- Admin: malformed data (not a data: URI at all) is rejected (400) ----
    const malformedStatus = await pageA.evaluate(async () => {
      try { await api('PUT', '/api/admin/dashboard-image', { dataUri: 'not-a-real-image' }); return 'allowed'; }
      catch (e) { return e.status; }
    });
    log('Admin uploading malformed image data is rejected (400)', malformedStatus === 400, 'got=' + malformedStatus);

    // ---- Admin: valid PNG upload succeeds via the UI (Admin > Dashboard Image) ----
    await pageA.click('[data-tab="admin"]');
    await pageA.waitForTimeout(400);
    await pageA.click('.admin-hub-card:has-text("Dashboard Image")');
    await pageA.waitForTimeout(500);
    let dashImgBody = await pageA.textContent('#mainArea');
    log('Dashboard Image admin screen renders', /Dashboard Image/.test(dashImgBody));

    // Write the fixture PNG to a real temp file so this exercises the
    // actual <input type=file> -> FileReader -> base64 pipeline in app.js,
    // not just a raw API call.
    const tmpPngPath = path.join(require('os').tmpdir(), 'nas_dash_test.png');
    fs.writeFileSync(tmpPngPath, Buffer.from(ONE_PX_PNG_BASE64, 'base64'));
    await pageA.setInputFiles('#dashImgFileInput', tmpPngPath);
    await pageA.waitForTimeout(400);
    const previewVisible = await pageA.locator('img.dash-img-preview').isVisible().catch(() => false);
    log('Choosing a photo shows a live preview before saving', previewVisible);
    await pageA.click('button:has-text("SAVE & PUBLISH TO ALL STAFF")');
    await pageA.waitForTimeout(600);
    dashImgBody = await pageA.textContent('#mainArea');
    log('After saving, the admin screen shows "Last changed" metadata', /Last changed/.test(dashImgBody));

    // ---- The new image is now visible to normal staff too (read-only) ----
    const afterUploadForStaff = await pageS.evaluate(async () => (await api('GET', '/api/dashboard-image')).image);
    log('New dashboard image is visible to non-admin staff', !!(afterUploadForStaff && afterUploadForStaff.dataUri && afterUploadForStaff.dataUri.includes('base64')));

    // ---- The live Home screen banner updates for every session (not just the uploader) ----
    await pageS.click('[data-tab="home"]');
    await pageS.waitForTimeout(300);
    await pageS.evaluate(() => App.loadDashboardImagePublic());
    await pageS.waitForTimeout(300);
    const bannerSrcForStaff = await pageS.evaluate(() => document.getElementById('hotelBanner').src);
    log('Non-admin\'s Home banner <img> reflects the Admin-uploaded photo', bannerSrcForStaff.startsWith('data:image/png;base64'));

    // ---- Oversized upload is rejected outright (400), not silently truncated ----
    const hugeDataUri = 'data:image/png;base64,' + 'A'.repeat(6_500_000);
    const oversizedStatus = await pageA.evaluate(async (huge) => {
      try { await api('PUT', '/api/admin/dashboard-image', { dataUri: huge }); return 'allowed'; }
      catch (e) { return e.status; }
    }, hugeDataUri);
    log('Oversized image upload is rejected (400), not truncated', oversizedStatus === 400, 'got=' + oversizedStatus);

    // ---- Survives a real server process restart against the SAME database file ----
    // This is the strongest proof the image is stored in SQLite (the
    // Railway-persistent volume), not in-memory or anywhere device-local:
    // spin up a SECOND, completely independent server process bound to a
    // different port, pointed at the exact same HOTEL_DB_PATH, and confirm
    // it serves the identical image with no re-upload.
    const dbPath = process.env.HOTEL_DB_PATH;
    const repoRoot = process.env.HOTEL_REPO_ROOT;
    const basePort = Number(process.env.HOTEL_PORT || 8080);
    if (dbPath && repoRoot) {
      const restartPort = basePort + 500; // stay clear of any other spec's port
      const restartUrl = `http://localhost:${restartPort}`;
      restartServer = require('child_process').spawn(process.execPath, ['server.js'], {
        cwd: repoRoot,
        env: { ...process.env, HOTEL_DB_PATH: dbPath, PORT: String(restartPort) },
        stdio: 'ignore',
        detached: true,
      });
      await waitForServer(restartUrl + '/api/constants');
      await sleep(300);
      // Reuse the admin's existing bearer token — it's valid because the
      // sessions table lives in the same persistent database file.
      const adminToken = await pageA.evaluate(() => localStorage.getItem('hotelops_token'));
      const restartRes = await fetch(restartUrl + '/api/dashboard-image', {
        headers: { Authorization: 'Bearer ' + adminToken },
      });
      const restartJson = await restartRes.json();
      log('Dashboard image survives a fresh server process restart against the same DB file',
        restartRes.status === 200 && restartJson.image && restartJson.image.dataUri === afterUploadForStaff.dataUri,
        'status=' + restartRes.status);
    } else {
      log('Restart-persistence check skipped (HOTEL_DB_PATH/HOTEL_REPO_ROOT not provided by the test runner)', true, 'skipped');
    }

    await ctxA.close(); await ctxS.close();
  } catch (e) {
    log('UNEXPECTED ERROR', false, e.stack || e.message);
  } finally {
    if (restartServer) { try { process.kill(-restartServer.pid, 'SIGKILL'); } catch (e) { /* already dead */ } }
  }

  const failed = summarize();
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
