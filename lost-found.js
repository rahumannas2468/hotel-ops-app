'use strict';
// Lost & Found Register (Feature Expansion Plan, Phase 2 #5, 2026-09-20).
// The "Lost & Found" task type already existed and still covers the
// original guest-facing workflow (a task assigned to Housekeeping/Reception
// to go find/return an item) — this is the separate, dedicated register the
// plan calls for: a persistent log of found items with claim tracking,
// independent of any one task's lifecycle. Photo evidence reuses the
// general-purpose Attachments module (#26) with entityType='lost_found_item'
// rather than adding its own photo column.
//
// Additive only (CREATE TABLE IF NOT EXISTS).
const { db } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS lost_found_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  description TEXT NOT NULL,
  found_location TEXT,
  found_by TEXT NOT NULL,
  found_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'UNCLAIMED',
  claimed_by_guest TEXT,
  claimed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_lost_found_status ON lost_found_items(status);
`);

function itemObj(r){
  return {
    id:r.id, description:r.description, foundLocation:r.found_location || '', foundBy:r.found_by, foundAt:r.found_at,
    status:r.status, claimedByGuest:r.claimed_by_guest || null, claimedAt:r.claimed_at || null,
  };
}
function create({ description, foundLocation, foundBy }){
  description = String(description||'').trim().slice(0, 500);
  if(!description) return { error:'A description of the item is required.' };
  const now = Date.now();
  const info = db.prepare(`INSERT INTO lost_found_items (description,found_location,found_by,found_at,status)
    VALUES (?,?,?,?,'UNCLAIMED')`).run(description, foundLocation ? String(foundLocation).slice(0,200) : null, foundBy, now);
  return { item: itemObj(db.prepare('SELECT * FROM lost_found_items WHERE id=?').get(info.lastInsertRowid)) };
}
function listAll({ status } = {}){
  let sql = 'SELECT * FROM lost_found_items WHERE 1=1';
  const args = [];
  if(status){ sql += ' AND status=?'; args.push(status); }
  sql += ' ORDER BY found_at DESC';
  return db.prepare(sql).all(...args).map(itemObj);
}
function claim(id, claimedByGuest){
  const row = db.prepare('SELECT * FROM lost_found_items WHERE id=?').get(id);
  if(!row) return { error:'Item not found.', code:404 };
  if(row.status === 'CLAIMED') return { error:'This item has already been claimed.', code:409 };
  claimedByGuest = String(claimedByGuest||'').trim().slice(0, 200);
  if(!claimedByGuest) return { error:'A claimant name/description is required.', code:400 };
  db.prepare(`UPDATE lost_found_items SET status='CLAIMED', claimed_by_guest=?, claimed_at=? WHERE id=?`)
    .run(claimedByGuest, Date.now(), id);
  return { item: itemObj(db.prepare('SELECT * FROM lost_found_items WHERE id=?').get(id)) };
}
// Unclaimed-items aging report: how many days each unclaimed item has sat.
function unclaimedAging(){
  const now = Date.now();
  return listAll({ status:'UNCLAIMED' }).map(i => ({ ...i, ageDays: Math.floor((now - i.foundAt) / 86400000) }));
}

module.exports = { create, listAll, claim, unclaimedAging, itemObj };