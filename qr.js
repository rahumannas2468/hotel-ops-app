'use strict';
// QR Code per Room (Phase 1 Feature Expansion, 2026-09-20). Each room gets a
// stable random scan token; scanning resolves it back to a room number for
// a quick-action flow (e.g. jump straight to "New Task" pre-filled with that
// room). Revocable per room (regenerating invalidates the old sticker).
//
// Scope note for this rollout: this ships the full backend (token issuance +
// scan resolution) and an Admin screen listing every room's scan link. It
// deliberately does NOT render a scannable QR barcode image in this pass —
// generating a spec-correct QR bitmap from scratch (Reed-Solomon error
// correction, mask pattern selection, format/version info) carries a real
// risk of producing a code that LOOKS right but doesn't actually scan, and
// this sandbox has no way to verify a rendered code against a real scanner.
// Rather than ship something that might silently fail at the front desk,
// the Admin screen gives each room's plain scan link/token to paste into
// any QR-sticker print tool the property already uses. A verified in-app QR
// renderer is a safe, fast follow-up once it can be tested against a real
// device.
//
// rooms.qr_token: added via guarded ALTER TABLE on the `rooms` table (owned
// by config.js) — the same cross-file-safe pattern already proven by every
// other guarded ALTER in this app: PRAGMA table_info() + conditional ALTER
// works against any table on the shared db handle regardless of which file
// originally created it, and is a no-op on every boot after the first.
const crypto = require('crypto');
const { db } = require('./db');

const roomCols = db.prepare("PRAGMA table_info(rooms)").all().map(c => c.name);
if(!roomCols.includes('qr_token')){
  db.exec('ALTER TABLE rooms ADD COLUMN qr_token TEXT');
}

function genToken(){ return crypto.randomBytes(16).toString('hex'); }

// Returns the room's existing token, generating one on first request.
function getOrCreateToken(roomNumber){
  const row = db.prepare('SELECT * FROM rooms WHERE number=?').get(roomNumber);
  if(!row) return { error:'Room not found.', code:404 };
  if(row.qr_token) return { number: row.number, token: row.qr_token };
  const token = genToken();
  db.prepare('UPDATE rooms SET qr_token=? WHERE number=?').run(token, roomNumber);
  return { number: row.number, token };
}
function regenerateToken(roomNumber){
  const row = db.prepare('SELECT * FROM rooms WHERE number=?').get(roomNumber);
  if(!row) return { error:'Room not found.', code:404 };
  const token = genToken();
  db.prepare('UPDATE rooms SET qr_token=? WHERE number=?').run(token, roomNumber);
  return { number: row.number, token };
}
function resolveToken(token){
  const row = db.prepare('SELECT * FROM rooms WHERE qr_token=?').get(token);
  if(!row) return { error:'This QR code is not recognized.', code:404 };
  if(!row.enabled) return { error:'This room is not currently active.', code:410 };
  return { number: row.number };
}
// Every enabled room with its token (generating any missing ones on the
// fly) — backs the Admin "Room QR Codes" list screen.
function listAllWithTokens(){
  const rooms = db.prepare('SELECT * FROM rooms WHERE enabled=1 ORDER BY number').all();
  return rooms.map(r => {
    let token = r.qr_token;
    if(!token){
      token = genToken();
      db.prepare('UPDATE rooms SET qr_token=? WHERE number=?').run(token, r.number);
    }
    return { number: r.number, token };
  });
}

module.exports = { getOrCreateToken, regenerateToken, resolveToken, listAllWithTokens };