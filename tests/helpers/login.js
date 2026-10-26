// Shared helpers for the NAS Hotel Ops Playwright regression suite.
//
// These scripts use the plain `playwright` library directly (not the
// `@playwright/test` test-runner package) on purpose: this repo's own
// automation sandbox has no npm registry egress, so `@playwright/test`
// could not be installed or verified locally. `playwright` itself is
// already available. This exact pattern (chromium.launch + a hand-rolled
// pass/fail log) is what was proven reliable — 59/59 assertions passing
// — across category_test.js, admin_test.js, and regression_test.js
// during manual testing this session, so it's kept as-is here rather
// than switched to an unverified dependency. GitHub Actions runners have
// full registry access, so `@playwright/test` can be adopted later
// without this constraint if a richer test runner (parallelism, HTML
// reports, retries) is wanted.

const fs = require('fs');

const BASE_URL = process.env.HOTEL_BASE_URL || 'http://localhost:8080';
const SERVER_LOG_PATH = process.env.HOTEL_SERVER_LOG || '/tmp/hotel_test_server.log';
// Undefined by default so Playwright resolves its own installed browser
// (the normal case in CI after `npx playwright install --with-deps
// chromium`). Set HOTEL_CHROMIUM_PATH to pin a specific binary, as this
// sandbox does (its pre-installed Chromium lives outside Playwright's
// usual cache path).
const CHROMIUM_PATH = process.env.HOTEL_CHROMIUM_PATH || undefined;

// Launch args for chromium.launch(), spreading in executablePath only
// when one is actually configured.
function launchOpts(extra = {}) {
  return { args: ['--no-sandbox'], ...(CHROMIUM_PATH ? { executablePath: CHROMIUM_PATH } : {}), ...extra };
}

// Reads a username's seeded temp password out of the server's boot log
// (see server.js's `database created & seeded` block, which prints
// "  <username>   <tempPassword>   <name> (<role>)" per account).
function readSeedPassword(username, logPath = SERVER_LOG_PATH) {
  const logText = fs.readFileSync(logPath, 'utf8');
  const match = logText.match(new RegExp(username + '\\s+(\\S+)'));
  if (!match) throw new Error(`No seeded password found for "${username}" in ${logPath}`);
  return match[1];
}

// Logs a page in with a seeded temp password, and — if the app forces a
// password change on first login (as every seeded account does) — sets
// it to `newPw`.
async function login(page, username, password, newPw) {
  await page.goto(BASE_URL + '/', { waitUntil: 'networkidle' });
  await page.fill('#loginUsername', username);
  await page.fill('#loginPassword', password);
  await page.click('button:has-text("LOGIN")');
  // Wait for the outcome instead of a fixed pause: slow CI runners can take
  // well over 700 ms. One of these appears: the forced password change, the
  // app shell, or (for a refused login) neither — then we give up after 10 s.
  await page.waitForSelector('#fcPass1:visible, #appShell:visible', { timeout: 10000 }).catch(() => {});
  const forcedChange = await page.locator('#fcPass1').isVisible().catch(() => false);
  if (forcedChange) {
    await page.fill('#fcPass1', newPw || 'TestPass123');
    await page.fill('#fcPass2', newPw || 'TestPass123');
    await page.click('button:has-text("SET PASSWORD")');
    await page.waitForSelector('#appShell:visible', { timeout: 10000 }).catch(() => {});
  }
}

// Small pass/fail logger shared by every spec so console output and the
// final summary line stay identical across files (CI greps for the
// "---SUMMARY---" marker and the "X/Y passed" line).
function makeLog() {
  const results = [];
  function log(name, ok, extra) {
    results.push({ name, ok, extra });
    console.log((ok ? 'PASS' : 'FAIL') + ' - ' + name + (extra ? ' :: ' + extra : ''));
  }
  function summarize() {
    console.log('---SUMMARY---');
    const failed = results.filter(r => !r.ok);
    console.log(`${results.length - failed.length}/${results.length} passed`);
    if (failed.length) console.log('FAILURES:', JSON.stringify(failed, null, 2));
    return failed.length;
  }
  return { log, summarize, results };
}

module.exports = { BASE_URL, SERVER_LOG_PATH, CHROMIUM_PATH, launchOpts, readSeedPassword, login, makeLog };
