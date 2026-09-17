// Runs every *.spec.js in this folder, each against its OWN freshly
// seeded database and server process.
//
// Why per-spec isolation: every seeded account is forced to change its
// one-time temp password on first login (see server.js / db.js
// seedIfEmpty()). category.spec.js, admin.spec.js, and regression.spec.js
// all log in as the same shared accounts (saudi, nasser, ...) — if they
// ran back-to-back against one shared database, the second spec would
// try the now-stale original temp password and fail. This mirrors the
// exact local testing pattern already proven reliable this session:
// kill -> verify dead -> delete DB -> verify deleted -> start fresh ->
// verify seeded -> run test -> repeat, each step awaited in sequence
// rather than combined, which was found to be flaky when compounded.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const REPO_ROOT = path.join(__dirname, '..');
const SPECS = ['category.spec.js', 'admin.spec.js', 'regression.spec.js', 'admin-config.spec.js', 'task-timer.spec.js', 'dashboard-image.spec.js', 'leave.spec.js', 'multi-staff.spec.js'];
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
    env: { ...process.env, HOTEL_DB_PATH: dbPath, PORT: String(PORT) },
    stdio: ['ignore', logFd, logFd],
    detached: true,
  });

  let exitCode = 1;
  try {
    await waitForServer(`${BASE_URL}/api/constants`);
    await sleep(300); // let the seed-log write flush before specs read it
    const logText = fs.readFileSync(logPath, 'utf8');
    if (!/database created & seeded/.test(logText)) {
      throw new Error(`Server at ${dbPath} did not report a fresh seed — refusing to run ${specName} against a stale/reused DB.\nLog:\n${logText}`);
    }

    console.log(`\n=== Running ${specName} (fresh DB: ${dbPath}) ===`);
    // HOTEL_DB_PATH/HOTEL_REPO_ROOT/HOTEL_PORT are only consumed by
    // dashboard-image.spec.js, which needs to spawn a SECOND, independent
    // server process against this exact same database file (on a
    // different port) to prove the Dashboard Image survives a real
    // process restart — not just an in-memory cache within one process.
    const result = spawnSync(process.execPath, [path.join(__dirname, specName)], {
      stdio: 'inherit',
      env: { ...process.env, HOTEL_BASE_URL: BASE_URL, HOTEL_SERVER_LOG: logPath, HOTEL_DB_PATH: dbPath, HOTEL_REPO_ROOT: REPO_ROOT, HOTEL_PORT: String(PORT) },
    });
    exitCode = result.status;
  } catch (e) {
    console.error(`FAIL - ${specName} setup :: ${e.message}`);
    exitCode = 1;
  } finally {
    try { process.kill(-server.pid, 'SIGKILL'); } catch (e) { /* already dead */ }
    fs.closeSync(logFd);
    await sleep(500); // let the port free up before the next spec's server binds it
  }
  return exitCode === 0;
}

(async () => {
  let allPassed = true;
  for (let i = 0; i < SPECS.length; i++) {
    const ok = await runSpec(SPECS[i], i);
    if (!ok) allPassed = false;
  }
  console.log(`\n=== tests/run-all.js: ${allPassed ? 'ALL SPECS PASSED' : 'ONE OR MORE SPECS FAILED'} ===`);
  process.exit(allPassed ? 0 : 1);
})();
