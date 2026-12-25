'use strict';
// QR code per room: each room has a random scan token that resolves back to its
// room number. Regenerating the token cancels the old sticker.
// The Admin screen gives the plain scan link, not a QR image.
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