// Password hashing (Node's built-in scrypt KDF — a real, salted, slow hash,
// not plain text and not a fast general-purpose hash) + opaque session
// tokens persisted in SQLite. No third-party auth libraries required.
'use strict';
const crypto = require('crypto');

const SCRYPT_KEYLEN = 64;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours, sliding

function hashPassword(password){
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored){
  if(!stored || !stored.includes(':')) return false;
  const [salt, hashHex] = stored.split(':');
  const hashBuf = Buffer.from(hashHex, 'hex');
  const testBuf = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN);
  if(hashBuf.length !== testBuf.length) return false;
  return crypto.timingSafeEqual(hashBuf, testBuf);
}

function genToken(){
  return crypto.randomBytes(32).toString('hex');
}

function genTempPassword(){
  // human-relayable temp password: e.g. Temp-4821-73
  const n1 = crypto.randomInt(1000, 9999);
  const n2 = crypto.randomInt(10, 99);
  return `Temp-${n1}-${n2}`;
}

module.exports = { hashPassword, verifyPassword, genToken, genTempPassword, SESSION_TTL_MS };
