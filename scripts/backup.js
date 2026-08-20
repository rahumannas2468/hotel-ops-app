'use strict';
/*
 * Hot backup for the Hotel Ops SQLite database.
 *
 * Because the database runs in WAL mode (see db.js), it's always safe to
 * back up while the server is running and staff are actively using the
 * app — no downtime, no risk of copying a half-written file. This uses
 * SQLite's own VACUUM INTO, which produces a single consistent snapshot
 * file (also more compact than a raw file copy, since it drops WAL/free
 * space along the way).
 *
 * Usage:
 *   node scripts/backup.js
 *
 * Respects the same HOTEL_DB_PATH env var the server uses, so pointing
 * this at the production database is just a matter of running it with
 * the same environment as the server (or from the same host/container).
 *
 * Run this on a schedule (cron, systemd timer, or your host's scheduled
 * jobs feature) — e.g. hourly or nightly depending on how much task
 * history you're comfortable losing between backups. Old backups beyond
 * KEEP_LAST are pruned automatically so this doesn't slowly fill the disk.
 */
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.HOTEL_DB_PATH
  ? path.resolve(process.env.HOTEL_DB_PATH)
  : path.join(__dirname, '..', 'hotel.db');

const BACKUP_DIR = process.env.HOTEL_BACKUP_DIR
  ? path.resolve(process.env.HOTEL_BACKUP_DIR)
  : path.join(__dirname, '..', 'backups');

const KEEP_LAST = Number(process.env.HOTEL_BACKUP_KEEP || 30);

function timestamp(){
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function main(){
  if(!fs.existsSync(DB_PATH)){
    console.error(`No database found at ${DB_PATH} — nothing to back up.`);
    process.exit(1);
  }
  fs.mkdirSync(BACKUP_DIR, { recursive: true });

  const outPath = path.join(BACKUP_DIR, `hotel-${timestamp()}.db`);
  const db = new DatabaseSync(DB_PATH);
  try{
    // VACUUM INTO takes a consistent snapshot without blocking readers/
    // writers for more than a moment, and without requiring the server
    // to be stopped.
    db.exec(`VACUUM INTO '${outPath.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }

  const sizeKb = (fs.statSync(outPath).size / 1024).toFixed(1);
  console.log(`Backup written: ${outPath} (${sizeKb} KB)`);

  // Prune old backups beyond KEEP_LAST.
  const files = fs.readdirSync(BACKUP_DIR)
    .filter(f => /^hotel-\d{8}-\d{6}\.db$/.test(f))
    .map(f => ({ f, t: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);

  const toRemove = files.slice(KEEP_LAST);
  for(const { f } of toRemove){
    fs.unlinkSync(path.join(BACKUP_DIR, f));
    console.log(`Pruned old backup: ${f}`);
  }
}

main();
