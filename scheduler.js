'use strict';
// Shared background scheduler (Feature Expansion Plan, Phase 2, 2026-09-20).
// First scheduler/background-job infrastructure in this codebase (confirmed
// by grep before this rollout — the only pre-existing setInterval is the
// unrelated rate-limit-map cleanup in server.js). Recurring Tasks (#20) and
// SLA Escalation (#21) both need a periodic tick; Airport Pickup/Drop (#29)
// reminders reuse the same tick. Rather than each feature starting its own
// setInterval, every feature registers a tick function here and
// startScheduler() (called once from server.js) runs them all on one timer.
//
// No schema of its own — purely in-process. A registered tick function
// throwing never kills the timer or any other feature's tick; the error is
// logged and the loop continues on the next interval.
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