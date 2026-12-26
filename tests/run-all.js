// Runs every *.spec.js in this folder, each against its own freshly seeded
// database and server process. Specs log in as the same seeded accounts and must
// change the temporary password on first login, so they cannot share a database.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const REPO_ROOT = path.join(__dirname, '..');
const SPECS = ['category.spec.js', 'admin.spec.js', 'regression.spec.js', 'admin-config.spec.js', 'task-timer.spec.js', 'dashboard-image.spec.js', 'leave.spec.js', 'multi-staff.spec.js', 'phase1-ops.spec.js', 'phase2-ops.spec.js', 'whatsapp.spec.js', 'roster.spec.js', 'leave2.spec.js', 'guestqr.spec.js', 'guestqr-v2.spec.js', 'guestqr-menu.spec.js', 'guest-host.spec.js', 'guestqr-hardening.spec.js', 'guestlaundry.spec.js', 'guesttv.spec.js', 'guestassist.spec.js', 'guestassist-gemini.spec.js', 'permissions.spec.js', 'roster-readable.spec.js'];
// WhatsApp Guest Services (2026-10): only whatsapp.spec.js's server gets the
// WhatsApp feature switched on — in MOCK mode (nothing is ever sent to Meta)
// with test-only secrets. Every other spec runs with WhatsApp OFF, proving the
// feature is fully inert unless WHATSAPP_ENABLED=1.
const SPEC_ENV = {
  // 3-Month Roster (Phase 1): only this spec's server may enable the feature.
  'roster.spec.js': { ROSTER_V2_ALLOWED: '1' },
  'leave2.spec.js': { ROSTER_V2_ALLOWED: '1' },
  'roster-readable.spec.js': { ROSTER_V2_ALLOWED: '1' },
  // Guest QR Services: only this spec's server has the public guest routes on.
  'guestqr.spec.js': { GUEST_QR_ENABLED: '1', GUEST_QR_DEMO_MENU: '1' },
  'guestqr-v2.spec.js': { GUEST_QR_ENABLED: '1', GUEST_QR_DEMO_MENU: '1', TRUST_PROXY: '1' },
  'guestqr-menu.spec.js': { GUEST_QR_ENABLED: '1' },
  'guest-host.spec.js': { GUEST_QR_ENABLED: '1', GUEST_HOST: 'guest.test.local' },
  'guestqr-hardening.spec.js': { GUEST_QR_ENABLED: '1', GUEST_QR_PHOTO_BUDGET_MB: '1', GUEST_QR_PHOTO_TOTAL_MB: '2' },
  'guestlaundry.spec.js': { GUEST_QR_ENABLED: '1' },
  'guesttv.spec.js': { GUEST_QR_ENABLED: '1', GUEST_TV_ENABLED: '1' },
  'guestassist.spec.js': { GUEST_QR_ENABLED: '1', GUEST_ASSISTANT: '1', ANTHROPIC_API_KEY: 'test-key', ASSISTANT_API_URL: 'http://127.0.0.1:18765/v1/messages' },
  'guestassist-gemini.spec.js': { GUEST_QR_ENABLED: '1', GUEST_ASSISTANT: '1', ASSISTANT_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-gkey', GEMINI_API_BASE: 'http://127.0.0.1:18767/v1beta' },
  'whatsapp.spec.js': { WHATSAPP_ENABLED: '1', WA_SEND_MODE: 'mock', WA_SIM_ENABLED: '1', WA_APP_SECRET: 'ci-test-app-secret', WA_VERIFY_TOKEN: 'ci-test-verify-token' },
};
const PORT = process.env.PORT || 8080;
const BASE_URL = process.env.HOTEL_BASE_URL || `http://localhost:${PORT}`;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function rmIfExists(p) { try { fs.unlinkSync(p); } catch (e) { /* not present, fine */ } }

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

async function runSpec(specName, index) {
  const dbPath = path.join('/tmp', `hotel_ci_${index}.db`);
  const logPath = path.join('/tmp', `hotel_ci_${index}.log`);
  [dbPath, dbPath + '-shm', dbPath + '-wal', logPath].forEach(rmIfExists);

  const logFd = fs.openSync(logPath, 'a');
  const server = spawn(process.execPath, ['server.js'], {
    cwd: REPO_ROOT,
    env: { ...process.env, HOTEL_DB_PATH: dbPath, PORT: String(PORT), ...(SPEC_ENV[specName] || {}) },
    stdio: ['ignore', logFd, logFd],
    detached: true,
  });

  let exitCode = 1;
  try {
    await waitForServer(`${BASE_URL}/api/constants`);
    await sleep(300);
    const logText = fs.readFileSync(logPath, 'utf8');
    if (!/database created & seeded/.test(logText)) {
      throw new Error(`Server at ${dbPath} did not report a fresh seed — refusing to run ${specName} against a stale/reused DB.\nLog:\n${logText}`);
    }

    console.log(`\n=== Running ${specName} (fresh DB: ${dbPath}) ===`);
    const result = spawnSync(process.execPath, [path.join(__dirname, specName)], {
      // Output is captured (and echoed) so a spec that prints a FAIL line but
      // exits 0 can no longer report success (hardening, 2026-10).
      stdio: ['inherit', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, HOTEL_BASE_URL: BASE_URL, HOTEL_SERVER_LOG: logPath, HOTEL_DB_PATH: dbPath, HOTEL_REPO_ROOT: REPO_ROOT, HOTEL_PORT: String(PORT), ...(SPEC_ENV[specName] || {}) },
    });
    const out = result.stdout ? result.stdout.toString() : '';
    process.stdout.write(out);
    exitCode = result.status;
    const sum = /(\d+)\/(\d+) passed/.exec(out);
    if (exitCode === 0 && (/^FAIL - /m.test(out) || !sum || sum[1] !== sum[2])) {
      console.error(`FAIL - ${specName} printed failures or no summary, but exited 0 — treating as failed.`);
      exitCode = 1;
    }
  } catch (e) {
    console.error(`FAIL - ${specName} setup :: ${e.message}`);
    exitCode = 1;
  } finally {
    try { process.kill(-server.pid, 'SIGKILL'); } catch (e) { /* already dead */ }
    fs.closeSync(logFd);
    await sleep(500);
  }
  return exitCode === 0;
}

// User rename (2026-11): kept on its own line so it never clashes with other branches editing the list above.
SPECS.push('user-rename.spec.js');
// My Profile (2026-11): own line.
SPECS.push('my-profile.spec.js');
// Fresh Home photo + task alert sound (2026-11): own line.
SPECS.push('fresh-and-sound.spec.js');
// Roster Owner direct change (2026-11): own line + own env entry, same reason as above.
SPECS.push('roster-owner-direct.spec.js');
SPEC_ENV['roster-owner-direct.spec.js'] = { ROSTER_V2_ALLOWED: '1' };
SPECS.push('roster-weekly.spec.js');
SPEC_ENV['roster-weekly.spec.js'] = { ROSTER_V2_ALLOWED: '1' };
SPECS.push('roster-leave-types.spec.js');
SPEC_ENV['roster-leave-types.spec.js'] = { ROSTER_V2_ALLOWED: '1' };

// Hotel leave sheet on the Leave form (2026-11): own line.
SPECS.push('leave-sheet.spec.js');
SPEC_ENV['leave-sheet.spec.js'] = { ROSTER_V2_ALLOWED: '1' };
// Schedule rows in start-time order (2026-11): own line.
SPECS.push('roster-order.spec.js');
SPEC_ENV['roster-order.spec.js'] = { ROSTER_V2_ALLOWED: '1' };
// Lock-screen alerts + self-update (2026-11): throw-away VAPID keys made at run time (never committed).
SPECS.push('push-and-update.spec.js');
SPEC_ENV['push-and-update.spec.js'] = (() => {
  const c = require('crypto').createECDH('prime256v1'); c.generateKeys();
  const b = x => x.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return { VAPID_PUBLIC_KEY: b(c.getPublicKey()), VAPID_PRIVATE_KEY: b(c.getPrivateKey()), PUSH_ALLOW_LOCAL_TEST: '1', ALERT_REPEAT_MS: '600000' };
})();
// Uber-style task alerts (2026-11): own throw-away keys + fast repeats (test only).
SPECS.push('task-alert.spec.js');
SPEC_ENV['task-alert.spec.js'] = (() => {
  const c = require('crypto').createECDH('prime256v1'); c.generateKeys();
  const b = x => x.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return { VAPID_PUBLIC_KEY: b(c.getPublicKey()), VAPID_PRIVATE_KEY: b(c.getPrivateKey()), PUSH_ALLOW_LOCAL_TEST: '1', ALERT_REPEAT_MS: '2000', ALERT_MAX_SENDS: '3' };
})();

// Payments / Lite payment links (2026-11): points at the spec's FAKE Lite API with dummy test values (no real key).
SPECS.push('payments.spec.js');
SPEC_ENV['payments.spec.js'] = { LITE_API_KEY: 'sk_sandbox_ci_dummy', LITE_API_BASE: 'http://127.0.0.1:18761/api/v1', LITE_ALLOW_LOCAL_TEST: '1', LITE_WEBHOOK_SECRET: 'ci-webhook-secret', PAY_POLL_MS: '2000' };
// Coffee Shop menu + payment at checkout (2026-11): fake Lite on 127.0.0.1:18762, dummy key / secret (test only).
SPECS.push('guestpay.spec.js');
SPEC_ENV['guestpay.spec.js'] = { GUEST_QR_ENABLED: '1', GUEST_QR_BASE_URL: 'https://guest.test.local', LITE_API_KEY: 'sk_sandbox_ci_dummy', LITE_API_BASE: 'http://127.0.0.1:18762', LITE_ALLOW_LOCAL_TEST: '1', LITE_WEBHOOK_SECRET: 'ci-webhook-secret', PAY_POLL_MS: '2000' };
// Management Dashboard Phase 1 (2026-12): own line.
SPECS.push('management.spec.js');
SPECS.push('mgmt-import.spec.js');
// Guest reviews (2026-12): fake Google Business Profile API on 127.0.0.1:18763, dummy OAuth values (test only).
SPECS.push('mgmt-reviews.spec.js');
SPEC_ENV['mgmt-reviews.spec.js'] = { GOOGLE_CLIENT_ID: 'ci-client', GOOGLE_CLIENT_SECRET: 'ci-secret', GOOGLE_REFRESH_TOKEN: 'ci-refresh', GOOGLE_ACCOUNT_ID: 'acc1', GOOGLE_LOCATION_ID: 'loc1', GOOGLE_API_BASE: 'http://127.0.0.1:18763/v4', GOOGLE_TOKEN_URL: 'http://127.0.0.1:18763/token', GOOGLE_ALLOW_LOCAL_TEST: '1' };
// Social media (2026-12): fake Meta Graph API on 127.0.0.1:18764, dummy token (test only).
SPECS.push('mgmt-social.spec.js');
SPECS.push('plans.spec.js');   // Plans calendar (2026-12): Owner / Admin shared calendar at /plans
SPEC_ENV['mgmt-social.spec.js'] = { META_ACCESS_TOKEN: 'ci-meta-token', META_IG_USER_ID: 'ig1', META_PAGE_ID: 'pg1', META_API_BASE: 'http://127.0.0.1:18764/v21.0', META_ALLOW_LOCAL_TEST: '1' };
// Online Booking, pay at hotel (2026-12): fake Lite on 127.0.0.1:18768; emails go to a file, never to Resend.
SPECS.push('booking-pay-at-hotel.spec.js');
rmIfExists('/tmp/hotel_ci_fake_mail.jsonl');
SPEC_ENV['booking-pay-at-hotel.spec.js'] = { TRUST_PROXY: '1', BOOKING_ALLOWED_ORIGINS: 'https://site.test.local', LITE_API_KEY: 'sk_sandbox_ci_dummy', LITE_API_BASE: 'http://127.0.0.1:18768/api/v1', LITE_ALLOW_LOCAL_TEST: '1', PAY_POLL_MS: '600000',
  RESEND_API_KEY: 'ci-dummy', REPORT_EMAIL_FROM: 'ci@example.test', FAKE_RESEND_FILE: '/tmp/hotel_ci_fake_mail.jsonl', NODE_OPTIONS: '--require ' + JSON.stringify(path.join(__dirname, 'helpers', 'fake-resend.cjs')) };
// Sign-in required for online booking (2026-12): fake Lite on 127.0.0.1:18769, throw-away Google key made at run time.
SPECS.push('booking-sign-in.spec.js');
rmIfExists('/tmp/hotel_ci_fake_mail_signin.jsonl');
SPEC_ENV['booking-sign-in.spec.js'] = (() => {
  const { publicKey, privateKey } = require('crypto').generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { ...SPEC_ENV['booking-pay-at-hotel.spec.js'], LITE_API_BASE: 'http://127.0.0.1:18769/api/v1', FAKE_RESEND_FILE: '/tmp/hotel_ci_fake_mail_signin.jsonl', GOOGLE_CLIENT_ID: 'ci-client',
    FAKE_GOOGLE_JWK: JSON.stringify({ ...publicKey.export({ format: 'jwk' }), kid: 'ci', alg: 'RS256', use: 'sig' }), FAKE_GOOGLE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
})();

(async () => {
  let allPassed = true;
  // Optional: `node tests/run-all.js guestqr.spec.js` runs just the named spec(s).
  const only = process.argv.slice(2);
  for (let i = 0; i < SPECS.length; i++) {
    if (only.length && !only.includes(SPECS[i])) continue;
    const ok = await runSpec(SPECS[i], i);
    if (!ok) allPassed = false;
  }
  console.log(`\n=== tests/run-all.js: ${allPassed ? 'ALL SPECS PASSED' : 'ONE OR MORE SPECS FAILED'} ===`);
  process.exit(allPassed ? 0 : 1);
})();
