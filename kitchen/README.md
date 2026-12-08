# NAS Kitchen Hub — module inside NAS Ops

Kitchen, coffee shop, purchasing, supplier invoices (photo/PDF reading), inventory, packing, reports — EN/AR.

## How it plugs in (additive)
- `kitchen.js` registers its routes the same way as the other modules: `KITCHEN.register({ route, authenticate, sendJSON, readBody })` in `server.js`.
- Uses the **NAS Ops login** — no separate users or passwords. The Kitchen page reads the same `hotelops_token` and every `/api/kc/*` call is checked with Ops `authenticate()`.
- Own tables only: `kc_records, kc_singles, kc_seq, kc_meta, kc_audit, kc_files, kc_roles` in the same SQLite file. No existing Ops table is changed.
- Invoice files: `KC_FILES_DIR`, default `kitchen-files/` next to `HOTEL_DB_PATH` (on the Railway volume).
- Open: `/kitchen.html` (redirects to `/api/kc/app`). Switch off: `KITCHEN_HUB=0`.

## Kitchen roles
| Ops role | Kitchen role |
|---|---|
| Owner / Admin | Admin (always) |
| Accounts | Accountant |
| a role or title containing Chef / Kitchen / Cook (or شيف / مطبخ) | Chef |
| anyone else | no access, until a Kitchen Admin sets a role in Kitchen Hub → Users |

## Server-side rules (every write)
Role permissions; Chef cannot change prices / VAT; nobody approves their own invoice or stock count; the approver is always the signed-in user; stock movements are append-only; records are not deleted; the audit log takes the user from the session; same-record conflicts are rejected (409) and the screen refreshes.

## Data
First start seeds the Excel data only (66 ingredients, 19 dishes, 65 coffee items). No sample customers or orders.

---
தமிழ்: இது NAS Ops-க்குள் சேர்க்கப்பட்ட சமையலறை module. உள்நுழைவு NAS Ops-இலேயே. புதிய `kc_*` அட்டவணைகள் மட்டும்; ஏற்கனவே உள்ள OPS அட்டவணைகள் மாற்றப்படவில்லை. திறக்க: `/kitchen.html`.
