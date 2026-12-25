'use strict';
// Shared background scheduler: features register a tick function and
// startScheduler() runs them all on one timer.
// An error in one tick is logged and does not stop the others.
const TICK_INTERVAL_MS = Number(process.env.SCHEDULER_TICK_MS) || 60 * 1000; // 1 minute

const tickFns = [];
let started = false;

function registerTick(name, fn){
  tickFns.push({ name, fn });
}
function runTickOnce(){
  for(const { name, fn } of tickFns){
    try{ fn(); }
    catch(e){ console.error(`[scheduler] tick "${name}" failed:`, e); }
  }
}
function startScheduler(){
  if(started) return; // idempotent — a test harness or hot-reload can call this more than once safely
  started = true;
  // unref() so this timer never keeps the process alive on its own,
  // matching the existing rate-limit cleanup interval in server.js.
  setInterval(runTickOnce, TICK_INTERVAL_MS).unref();
}

module.exports = { registerTick, runTickOnce, startScheduler };