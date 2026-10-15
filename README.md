# Hotel Ops — Staff Task Manager (with real login & role-based access)

A mobile-first hotel staff operations app with a genuine backend: SQLite database,
hashed passwords, server-side sessions, and role-based permissions enforced on
the server (not just hidden in the UI). Multiple phones/browsers can sign in
at the same time and see each other's changes.

## Zero install — just run it

This app has **no npm dependencies**. It uses only Node's built-in modules:
`node:sqlite` for the database, `node:crypto` (scrypt) for password hashing,
and `node:http` for the web server. There is nothing to `npm install`.

Requirements: **Node.js 22.5 or newer** (for the built-in `node:sqlite` module).
Check your version with `node -v`. If you're on an older Node, see "Using an
older Node version" below.

```bash
cd hotel-app
node server.js
```

You'll see something like:

```
=== Hotel Ops: database created & seeded ===
Each account below has its OWN randomly generated temporary password.
Every account is forced to set a new password on first login.

  nasser       Temp-1106-64   Nasser Ahmad (Owner / Admin)
  saudi        Temp-3962-29   SaUdi (Reception)
  ...
Hotel Ops server running at http://localhost:8080
```

Open `http://localhost:8080` in a browser. That first run also writes
`INITIAL_CREDENTIALS.txt` in this folder, listing every account's own
temporary password — **share each line with that one employee only, then
delete the file once everyone has logged in and set their own password.**
(`INITIAL_CREDENTIALS.txt` is already git-ignored so it can't be committed
by accident.)

The database lives in a single file, `hotel.db` by default (configurable —
see "Configuration" below), created next to `server.js`. It's created once;
every login, task, and shift edit after that persists there across
restarts. Delete `hotel.db` (and `INITIAL_CREDENTIALS.txt`) to reset the app
back to the seeded demo data.

## Logging in for the first time

Every seeded account gets its **own randomly generated temporary
password** (never a shared default — see "Configuration" for why this
matters in production). On first login, the app forces you to set a new
password before you can do anything else. Real employees you add later
through Admin → User Management each get their own randomly-generated
temporary password too, shown once to the Admin who creates them.

| Username | Name | Role |
|---|---|---|
| nasser | Nasser Ahmad | Owner / Admin |
| saudi | SaUdi | Reception |
| turkey | Turkey | Reception |
| amnah | Amnah Mam | Reception |
| omer | Adwani Omer | Reception |
| abdulhalim | Abdulhalim | Housekeeping |
| ridoy | Al amin Ridoy | Housekeeping |
| rane | Rane Nas Islam | Housekeeping |
| juwel | Juwel Mia | Housekeeping |
| lalmia | Md Lal Mia | Housekeeping |
| reyad | MD Reyad | Housekeeping |
| rahuman | RAHUMAN | Maintenance |
| sumon | SUMON | Maintenance |
| ahmad | Ahmad | Accounts |

(Each account's actual temporary password is generated fresh on first boot
— see the console output / `INITIAL_CREDENTIALS.txt`, not this table.)

## What's real here (not a visual mock)

- **Passwords are never stored in plain text.** Each password is hashed with
  scrypt (a slow, salted key-derivation function built into Node's `crypto`
  module) — the same category of algorithm as bcrypt/argon2, just without an
  extra dependency.
- **Sessions are server-side.** Login returns an opaque random token stored
  in a `sessions` table; every request is checked against it. Disabling a
  user's account immediately deletes their sessions, so they're kicked out
  of every device they're logged into within seconds — not just blocked on
  next login.
- **Permissions are enforced on the server**, not just hidden in the UI. A
  Housekeeping login physically cannot fetch another department's tasks or
  call the admin endpoints — the API rejects it (403), independent of what
  the browser shows. Reception can create tasks; Housekeeping/Maintenance
  cannot. Only Admin can reach `/api/users/*`.
- **Every task action is stamped server-side from the authenticated
  session** — `createdBy`, `acceptedBy`, `startedBy` (via `startedAt` +
  the assigned employee), and `completedBy` are always the logged-in user's
  ID, never a value the client sends. Nobody can complete a task "as"
  someone else.
- **Cross-device sync is real.** All clients hit the same SQLite database
  through the same API. A task Reception creates on one phone appears for
  the assigned Maintenance employee on a different phone/device the next
  time their app polls (every ~8 seconds) or refreshes — this was tested
  with two independent browser sessions hitting the same running server.
- **User-supplied text is escaped before it's rendered.** Task
  descriptions, completion notes, and names are HTML-escaped on the
  client before being inserted into the page, so one employee can't type
  something into a task that runs as code in another employee's browser
  (stored XSS).
- **Login is rate-limited.** After repeated failed attempts for the same
  username from the same device, the server temporarily rejects further
  attempts (HTTP 429) instead of allowing unlimited guesses.
- **Security response headers are set on every response** —
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, a
  Content-Security-Policy, and a strict `Referrer-Policy` — to reduce the
  blast radius of the classes of bugs described above even further.

## Accounts & roles

- **Owner / Admin** (Nasser Ahmad) — sees everything, can manage users
  (add logins, reset passwords, disable/enable accounts, change roles),
  edit shifts, and act on any task.
- **Reception** — can create tasks, assign them, see all tasks/Active Now/
  completed work and a Room Status view, but cannot manage users or edit
  shifts.
- **Housekeeping / Maintenance** — see a "My Tasks" home (Pending / Active /
  Completed Today), a prominent Active-Now card with a one-tap Complete
  button when they have a job in progress, and their own shift/on-call
  status. They only ever see tasks assigned to them or unassigned tasks in
  their own department's queue — the server enforces this, they can't fetch
  anyone else's task list.
- **Accounts** (Ahmad) — deliberately minimal for now, per the spec; no
  operational task access.

## Forgot Password

There's no email/SMS service wired up (this is a small internal tool with
no such infrastructure), so "Forgot Password" flags the account for the
Admin instead of emailing a reset link. The employee sees a generic
confirmation message (it never reveals whether a username exists). The
Admin sees a **RESET REQUESTED** badge on that person in User Management and
can issue a fresh temporary password from there.

## Configuration

The server reads all of its configuration from environment variables (see
`.env.example` for the full list with explanations). Locally, copy it to
`.env` and edit it — the server loads `.env` automatically on boot if
present, but real environment variables always take priority, so this
never conflicts with how a hosting platform injects its own config.

| Variable | Purpose | Default |
|---|---|---|
| `PORT` | Port the server listens on | `8080` |
| `HOTEL_DB_PATH` | Path to the SQLite database file — point this at a persistent volume in production | `./hotel.db` |
| `ALLOWED_ORIGIN` | The exact public HTTPS URL the app is served from, so the API only answers requests from your own site | `*` (open, dev only) |
| `TRUST_PROXY` | Set to `1` when running behind a reverse proxy/load balancer that terminates HTTPS, so rate-limiting sees the real client IP | `0` |
| `HOTEL_BACKUP_DIR` | Where `scripts/backup.js` writes snapshots | `./backups` |
| `HOTEL_BACKUP_KEEP` | How many recent backups to keep before pruning old ones | `30` |

**No secrets are hard-coded anywhere in this codebase** — not in
`server.js`, not in `db.js`, and nothing sensitive is shipped to the
browser in `public/app.js`. Session tokens are random per-login values
generated at runtime and stored server-side; there is no shared signing
key to leak. Each employee's password is hashed (never stored or logged in
plain text) and their one-time temporary password is generated fresh per
account rather than hard-coded.

## Backups

Because the database runs in WAL (Write-Ahead Logging) mode, it's safe to
back it up while the server is running — no downtime, no risk of copying a
half-written file:

```bash
npm run backup
# or directly: node scripts/backup.js
```

This writes a consistent snapshot to `./backups/hotel-<timestamp>.db`
(configurable via `HOTEL_BACKUP_DIR`) and automatically prunes old
snapshots beyond `HOTEL_BACKUP_KEEP` (default 30). Run it on a schedule —
cron, a systemd timer, or your hosting platform's scheduled-jobs feature —
e.g. hourly or nightly depending on how much task history you're
comfortable losing between backups. Restoring is just copying a backup
file back to the path `HOTEL_DB_PATH` points at while the server is
stopped.

## Using an older Node version

If you're stuck on Node < 22.5 and can't upgrade, the only file that uses a
built-in-only feature is `db.js` (via `node:sqlite`). Swap it for the
`better-sqlite3` npm package (`npm install better-sqlite3`) — it has a
nearly identical synchronous `prepare/run/get/all` API, so the change is
small and localized to that one file.

## Deploying for real multi-phone use

Running `node server.js` on your laptop only serves `http://localhost:8080`,
which is reachable from that machine alone. For staff to use this on their
own phones, the server needs to run somewhere reachable from the hotel's
Wi-Fi (or the internet). Two straightforward options:

1. **On the hotel's own network:** run the server on a always-on PC/mini-PC
   connected to the hotel Wi-Fi, then have staff open
   `http://<that-computer's-LAN-IP>:8080` on their phones (same Wi-Fi).
   `ipconfig`/`ifconfig` on that machine will show its LAN IP.
2. **On a small cloud host:** deploy this folder to any Node-capable host
   (a small VPS, Render, Railway, Fly.io, etc.) — it's a single
   `node server.js` process with no external services to configure beyond
   Node itself. Put it behind HTTPS (most of those platforms do this for
   you) before using it with real passwords over the open internet.

This sandbox session itself has no inbound internet access, so it can't
hand you a live public URL directly — but everything above was built and
tested end-to-end against a real running instance of this exact server, and
that same file set is what you deploy.

## Project layout

```
hotel-app/
  server.js        API + static file server (plain node:http, no framework)
  db.js            SQLite schema + seed data (node:sqlite)
  auth.js          Password hashing (scrypt) + session tokens
  shared-data.js   Room master / task types / departments (shared by server & client)
  package.json
  public/
    index.html     Login screen + app shell
    style.css      All styling (unchanged visual system from the original app)
    app.js         Client: auth flow, API calls, all screens/modals
```


## WhatsApp Guest Services (2026-10)

Guests message the hotel's official WhatsApp number (Meta WhatsApp Cloud
API). Verified requests become **ordinary Hotel Ops tasks** in the right
department; staff accept and complete them in the normal Tasks screens; the
guest gets a WhatsApp update when work starts and when it is completed.

**Trust model — no QR code, no stay code, no OTP.**
- Anyone can choose Arabic/English, read hotel information and message Reception.
- Housekeeping, Maintenance and Coffee Shop requests and "My requests" need a
  WhatsApp number that **Reception has linked to a room** (until a check-out
  date). A room number typed by the guest is never trusted on its own.
- Not linked yet → the guest sends the room number → the request is held and a
  **Guest Verification** request appears for Reception (with a notification).
  Reception confirms the guest (call the room / check the PMS) → *Approve &
  link* → the held requests become tasks. Paid Coffee Shop orders are never
  created automatically: the guest confirms the order again after approval.
- Reception can also link a number at check-in, reject a claim, revoke access,
  or check out a room. The link also ends automatically at the check-out time.

**Where it lives in the app:** Ops → *WhatsApp Guest Services* (Reception and
Owner/Admin act; Manager can view): Guest Verification, Linked WhatsApp
Numbers, WhatsApp Inbox, WhatsApp Settings (Owner/Admin: menu items mapped to
existing Task Types, hotel information, settings, masked message log) and a
WhatsApp Simulator (test mode only). WhatsApp tasks show a green **WHATSAPP**
badge and "Created by: WhatsApp guest".

**Conversations (Ops → WhatsApp Guest Services → Conversations):** every
message with each guest number in one thread — guest messages, bot replies,
Reception replies sent from Hotel Ops, and replies staff type in the
**WhatsApp Business phone app** on the same hotel number (Meta "coexistence":
webhook fields `smb_message_echoes` and, at onboarding, `history` for earlier
phone chats). Unread counts, delivery ticks (✓ / ✓✓ / read), search, reply
box (24-hour window), auto-refresh every 10 s. When staff reply from the phone
app the bot stays quiet for that guest's free text for
`phone_reply_pause_min` minutes (default 30, 0 = off; button taps still work;
Reception can *Resume bot now*). Photos/voice notes show as a label
(“📷 Photo: caption”) — the media itself stays on WhatsApp. Tables:
`wa_chat`, `wa_handoff`, `wa_chat_seen` (additive).

**Privacy & retention:** public policy page at `/privacy` (EN/AR,
`public/privacy.html`, linked from the Meta app settings). WhatsApp message
rows (`wa_chat`, `wa_messages`, `wa_message_log`, `wa_outbox`) are deleted
after `chat_retention_days` (default 365, 30–1095; hourly check and on every
settings save). Service requests and Hotel Ops tasks are not deleted.

**Go-live safety — pilot mode:** `pilot_mode` (default 1) + `pilot_numbers`
(Owner/Admin → WhatsApp Settings). While on, the bot only answers the listed
numbers (and the fake simulator numbers in mock mode); every other guest keeps
chatting with staff in the WhatsApp Business app, and their messages still
appear in Conversations. Reactions, edits and deletions are recorded but never
answered. `account_update` webhooks (e.g. the hotel number disconnected after
14 days without opening the phone app) alert Owner/Admin.

**Meta setup (coexistence, own business — no Tech Provider / App Review):**
the hotel number is already `is_on_biz_app=true, platform_type=CLOUD_API` in
the hotel's own verified WhatsApp account. Webhook fields to subscribe:
`messages`, `smb_message_echoes`, `history`, `account_update`.

**Code:** `whatsapp.js` (schema, conversation, Reception actions, task bridge,
webhook), `whatsapp-sender.js` (mock/live sending), `whatsapp-i18n.js`
(Arabic/English texts), `public/whatsapp-ui.js` (screens). `server.js` only
adds the `/api/whatsapp/*` routes, one status-update hook line in each task
route that can change a task's status, and a scheduler tick. Database changes
are additive `wa_*` tables only — no existing table is altered.

**Security:** the webhook verifies `X-Hub-Signature-256` (HMAC-SHA256 with the
App Secret) on the raw request body before parsing; every Meta message id is
processed once; per-number rate limit; Meta's 24-hour messaging window is
respected (outside it, only an approved template); phone numbers are masked in
logs; tokens only come from environment variables.

**Switching it on:** see the WhatsApp block in `.env.example`. Without
`WHATSAPP_ENABLED=1` the webhook answers 404 and nothing is received or sent.
Tests: `tests/whatsapp.spec.js` (run by `tests/run-all.js` with WhatsApp in
mock mode); every other spec runs with WhatsApp off.

**Before go-live:** confirm the Coffee Shop menu and prices (test values now),
enter the real Breakfast / Coffee Shop hours (hidden until confirmed), and
connect the hotel's real WhatsApp number in Meta.
