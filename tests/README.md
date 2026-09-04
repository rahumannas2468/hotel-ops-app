# NAS Hotel Ops — Automated Regression Suite

Formalized from the Playwright scripts proven this session (59/59
assertions passing: `category.spec.js` 18/18, `admin.spec.js` 21/21,
`regression.spec.js` 20/20). Uses the `playwright` library directly
rather than the `@playwright/test` runner — see the note at the top of
`helpers/login.js` for why.

## Running locally / in CI

**Preferred: `node tests/run-all.js`.** It is fully self-contained — for
each spec it starts its own `node server.js` against a fresh throwaway
database (`/tmp/hotel_ci_<n>.db`), waits for boot, confirms the log says
"database created & seeded" (never runs a spec against a stale/reused
DB), runs that one spec, then kills the server before moving to the
next. This isolation matters: every seeded account is forced to change
its one-time temp password on first login, and category/admin/regression
specs all log in as the same shared accounts (saudi, nasser, ...) — if
they shared one database, the second spec would hit the now-stale
original temp password and fail.

```
node tests/run-all.js
```

To run a single spec directly instead (e.g. while iterating on one),
start the server yourself first:

```
HOTEL_DB_PATH=/tmp/ci-hotel.db node server.js > /tmp/hotel_test_server.log 2>&1 &
sleep 2
curl -sf http://localhost:8080/api/constants > /dev/null   # wait for boot
grep -q "database created & seeded" /tmp/hotel_test_server.log   # confirm fresh seed
node tests/category.spec.js
```

Environment variables (all optional, sensible defaults for local use):
   - `HOTEL_BASE_URL` — default `http://localhost:8080`
   - `HOTEL_SERVER_LOG` — default `/tmp/hotel_test_server.log`
   - `HOTEL_CHROMIUM_PATH` — unset by default, so Playwright resolves its
     own installed browser (the normal CI case after
     `npx playwright install --with-deps chromium`). Set this only when
     pinning a specific pre-installed binary, e.g.
     `/opt/pw-browsers/chromium-1194/chrome-linux/chrome` in this
     automation sandbox.

Exit code is non-zero if any spec fails, matching normal CI conventions.
