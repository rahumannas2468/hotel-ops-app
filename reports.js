'use strict';
// Daily Operations Report: shared between the web Reports tab (GET
// /api/reports) and the automatic daily email (not wired up yet — see
// README). Both read from the same buildDailyReport() so the numbers a
// manager sees in the app and in their inbox can never drift apart.
const fs = require('fs');
const path = require('path');

// Saudi Arabia has used a fixed UTC+3 offset (Arabia Standard Time) with no
// daylight saving since 1968, so "the Riyadh day" can be computed with
// plain arithmetic instead of a timezone database lookup.
const RIYADH_OFFSET_MS = 3 * 60 * 60 * 1000;
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function riyadhDateStr(ms){
  const s = new Date(ms + RIYADH_OFFSET_MS);
  return s.getUTCFullYear() + '-' + String(s.getUTCMonth()+1).padStart(2,'0') + '-' + String(s.getUTCDate()).padStart(2,'0');
}
function todayRiyadhStr(){ return riyadhDateStr(Date.now()); }

// [startMs, endMs) in real UTC epoch ms that correspond to 00:00–24:00 on
// dateStr in Riyadh local time.
function riyadhDayBounds(dateStr){
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr||''));
  if(!m) return null;
  const [, y, mo, d] = m.map(Number);
  const startMs = Date.UTC(y, mo-1, d, 0, 0, 0) - RIYADH_OFFSET_MS;
  return { startMs, endMs: startMs + 24*60*60*1000 };
}
function fmtDateOnly(ms){
  const s = new Date(ms + RIYADH_OFFSET_MS);
  return s.getUTCDate() + ' ' + MONTHS[s.getUTCMonth()] + ' ' + s.getUTCFullYear();
}
function fmtTimeOnly(ms){
  const s = new Date(ms + RIYADH_OFFSET_MS);
  let h = s.getUTCHours();
  const min = String(s.getUTCMinutes()).padStart(2,'0');
  const ap = h>=12 ? 'PM' : 'AM';
  h = h%12; if(h===0) h=12;
  return h+':'+min+' '+ap;
}
// e.g. "21 Aug 2026, 2:35 PM"
function fmtRiyadh(ms){
  if(ms===null || ms===undefined) return null;
  return fmtDateOnly(ms)+', '+fmtTimeOnly(ms);
}
function fmtDuration(mins){
  if(mins===null || mins===undefined) return null;
  if(mins < 60) return mins+' min';
  const h = Math.floor(mins/60), m = mins%60;
  return h+'h'+(m? ' '+m+'m' : '');
}
function dateLabelFor(dateStr){
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if(!m) return dateStr;
  return Number(m[3])+' '+MONTHS[Number(m[2])-1]+' '+m[1];
}

const OPERATIONAL_DEPTS = ['Reception','Housekeeping','Maintenance'];

/**
 * Build the full Daily Operations Report for one Riyadh calendar day.
 * Scope: every task CREATED that day, regardless of its current status —
 * so a task created yesterday but still open today keeps showing up in
 * *yesterday's* report (never silently drops off), and a report for a
 * past date is always reproducible the same way, forever (nothing here
 * deletes or mutates task rows).
 */
function buildDailyReport(db, dateStr){
  dateStr = dateStr || todayRiyadhStr();
  const bounds = riyadhDayBounds(dateStr);
  if(!bounds) throw new Error('Invalid date: '+dateStr);

  const rows = db.prepare('SELECT * FROM tasks WHERE created_at >= ? AND created_at < ? ORDER BY created_at ASC')
    .all(bounds.startMs, bounds.endMs);
  const users = db.prepare('SELECT id, name, department, role FROM users').all();
  const userMap = new Map(users.map(u => [u.id, u]));
  const nameOf = id => id && userMap.has(id) ? userMap.get(id).name : (id || null);

  const tasks = rows.map(r => {
    const durationMin = r.completed_at ? Math.round((r.completed_at - r.created_at)/60000) : null;
    return {
      id: r.id, room: r.room, type: r.type, dept: r.dept, priority: r.priority,
      description: r.description || '',
      status: r.status,
      createdAt: r.created_at,
      createdDateLabel: fmtDateOnly(r.created_at),
      createdTimeLabel: fmtTimeOnly(r.created_at),
      createdAtLabel: fmtRiyadh(r.created_at),
      createdByName: nameOf(r.created_by),
      assignedToId: r.assigned_id,
      assignedToName: r.assigned_id ? nameOf(r.assigned_id) : null,
      completedAt: r.completed_at,
      completedDateLabel: r.completed_at ? fmtDateOnly(r.completed_at) : null,
      completedTimeLabel: r.completed_at ? fmtTimeOnly(r.completed_at) : null,
      completedAtLabel: r.completed_at ? fmtRiyadh(r.completed_at) : null,
      completedByName: r.completed_by ? nameOf(r.completed_by) : null,
      durationMin,
      durationLabel: fmtDuration(durationMin),
    };
  });

  const completedTasks = tasks.filter(t => t.status === 'COMPLETED');
  const pendingTasks = tasks.filter(t => t.status === 'NEW');
  const inProgressTasks = tasks.filter(t => t.status === 'ACCEPTED' || t.status === 'IN_PROGRESS');
  const total = tasks.length;
  const completionRate = total ? Math.round((completedTasks.length/total)*100) : 0;

  const staffPerformance = users
    .filter(u => OPERATIONAL_DEPTS.includes(u.department))
    .sort((a,b) => a.department.localeCompare(b.department) || a.name.localeCompare(b.name))
    .map(u => {
      const mine = tasks.filter(t => t.assignedToId === u.id);
      return {
        id: u.id, name: u.name, dept: u.department,
        assigned: mine.length,
        completed: mine.filter(t => t.status==='COMPLETED').length,
        pending: mine.filter(t => t.status==='NEW').length,
        inProgress: mine.filter(t => t.status==='ACCEPTED'||t.status==='IN_PROGRESS').length,
      };
    });

  return {
    date: dateStr,
    dateLabel: dateLabelFor(dateStr),
    generatedAt: Date.now(),
    generatedAtLabel: fmtRiyadh(Date.now()),
    total,
    completed: completedTasks.length,
    pending: pendingTasks.length,
    inProgress: inProgressTasks.length,
    completionRate,
    staffPerformance,
    tasks, completedTasks, pendingTasks, inProgressTasks,
  };
}

function emailSubjectFor(report){
  return 'NAS Hotel Ops – Daily Operations Report | '+report.dateLabel;
}

function logoDataUri(){
  try{
    const buf = fs.readFileSync(path.join(__dirname, 'public', 'logo.png'));
    return 'data:image/png;base64,'+buf.toString('base64');
  }catch(e){ return null; }
}

function esc(s){
  if(s===null || s===undefined) return '';
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

/**
 * Render the report as a self-contained HTML email (inline styles only —
 * no external CSS/JS/fonts, so it renders consistently in Gmail/Outlook/
 * Apple Mail). Pure function of the report data; does not send anything.
 */
function renderReportEmailHtml(report){
  const logo = logoDataUri();
  const statCard = (label, value, color) =>
    '<td style="padding:6px;">'
      +'<div style="background:#f4f6fb;border:1px solid #e2e6f0;border-radius:10px;padding:14px 8px;text-align:center;">'
        +'<div style="font-size:24px;font-weight:800;color:'+color+';line-height:1.1;">'+value+'</div>'
        +'<div style="font-size:10.5px;font-weight:700;letter-spacing:.4px;color:#6b7690;text-transform:uppercase;margin-top:4px;">'+label+'</div>'
      +'</div>'
    +'</td>';

  const staffRows = report.staffPerformance.map(s =>
    '<tr>'
      +'<td style="padding:8px 10px;border-bottom:1px solid #e9ecf3;font-size:12.5px;font-weight:700;color:#1a2138;">'+esc(s.name)+'<div style="font-size:10.5px;font-weight:600;color:#8a93ab;">'+esc(s.dept)+'</div></td>'
      +'<td style="padding:8px 10px;border-bottom:1px solid #e9ecf3;text-align:center;font-size:12.5px;color:#1a2138;">'+s.assigned+'</td>'
      +'<td style="padding:8px 10px;border-bottom:1px solid #e9ecf3;text-align:center;font-size:12.5px;color:#1c9a56;font-weight:700;">'+s.completed+'</td>'
      +'<td style="padding:8px 10px;border-bottom:1px solid #e9ecf3;text-align:center;font-size:12.5px;color:#b5860a;font-weight:700;">'+s.pending+'</td>'
      +'<td style="padding:8px 10px;border-bottom:1px solid #e9ecf3;text-align:center;font-size:12.5px;color:#2f6fd6;font-weight:700;">'+s.inProgress+'</td>'
    +'</tr>'
  ).join('');

  const taskRow = (t, kind) =>
    '<tr>'
      +'<td style="padding:9px 10px;border-bottom:1px solid #e9ecf3;font-size:12px;color:#1a2138;">'
        +'<b>Room '+t.room+'</b> &middot; '+esc(t.type)
        +(t.priority==='Urgent' ? ' <span style="color:#c23a3a;font-weight:800;">URGENT</span>' : '')
        +(t.description ? '<div style="color:#6b7690;font-weight:500;margin-top:2px;">'+esc(t.description)+'</div>' : '')
      +'</td>'
      +'<td style="padding:9px 10px;border-bottom:1px solid #e9ecf3;font-size:11.5px;color:#1a2138;">'
        +'Created by <b>'+esc(t.createdByName||'—')+'</b><br>Assigned to <b>'+esc(t.assignedToName||'Unassigned')+'</b>'
      +'</td>'
      +'<td style="padding:9px 10px;border-bottom:1px solid #e9ecf3;font-size:11.5px;color:#1a2138;">'+esc(t.createdAtLabel)+'</td>'
      +(kind==='completed'
        ? '<td style="padding:9px 10px;border-bottom:1px solid #e9ecf3;font-size:11.5px;color:#1a2138;">'+esc(t.completedAtLabel)+'</td>'
          +'<td style="padding:9px 10px;border-bottom:1px solid #e9ecf3;font-size:11.5px;color:#1a2138;">'+esc(t.durationLabel)+'</td>'
        : '<td colspan="2" style="padding:9px 10px;border-bottom:1px solid #e9ecf3;font-size:11.5px;color:#b5860a;font-weight:700;">STILL PENDING</td>')
    +'</tr>';

  const completedSection = report.completedTasks.length
    ? '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:8px;">'
      +'<thead><tr style="background:#f4f6fb;">'
        +'<th style="padding:8px 10px;text-align:left;font-size:10.5px;color:#6b7690;text-transform:uppercase;">Task</th>'
        +'<th style="padding:8px 10px;text-align:left;font-size:10.5px;color:#6b7690;text-transform:uppercase;">Created By / Assigned To</th>'
        +'<th style="padding:8px 10px;text-align:left;font-size:10.5px;color:#6b7690;text-transform:uppercase;">Created</th>'
        +'<th style="padding:8px 10px;text-align:left;font-size:10.5px;color:#6b7690;text-transform:uppercase;">Completed</th>'
        +'<th style="padding:8px 10px;text-align:left;font-size:10.5px;color:#6b7690;text-transform:uppercase;">Duration</th>'
      +'</tr></thead><tbody>'+report.completedTasks.map(t=>taskRow(t,'completed')).join('')+'</tbody></table>'
    : '<div style="font-size:12.5px;color:#8a93ab;padding:10px 2px;">No tasks were completed on this date.</div>';

  const pendingSection = report.pendingTasks.length
    ? '<div style="background:#fdf3e3;border:1px solid #f0d38f;border-radius:8px;padding:9px 12px;font-size:12px;font-weight:700;color:#8a6416;margin:8px 0;">'
        +'⚠ '+report.pendingTasks.length+' task'+(report.pendingTasks.length===1?'':'s')+' from this date '+(report.pendingTasks.length===1?'is':'are')+' still pending as of this report — carried forward until resolved.'
      +'</div>'
      +'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">'
      +'<thead><tr style="background:#f4f6fb;">'
        +'<th style="padding:8px 10px;text-align:left;font-size:10.5px;color:#6b7690;text-transform:uppercase;">Task</th>'
        +'<th style="padding:8px 10px;text-align:left;font-size:10.5px;color:#6b7690;text-transform:uppercase;">Created By / Assigned To</th>'
        +'<th style="padding:8px 10px;text-align:left;font-size:10.5px;color:#6b7690;text-transform:uppercase;">Created</th>'
        +'<th colspan="2" style="padding:8px 10px;text-align:left;font-size:10.5px;color:#6b7690;text-transform:uppercase;">Status</th>'
      +'</tr></thead><tbody>'+report.pendingTasks.map(t=>taskRow(t,'pending')).join('')+'</tbody></table>'
    : '<div style="font-size:12.5px;color:#8a93ab;padding:10px 2px;">No pending tasks remain from this date. ✅</div>';

  return '<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>'
  +'<body style="margin:0;padding:0;background:#eef1f7;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;">'
  +'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef1f7;padding:24px 0;">'
  +'<tr><td align="center">'
  +'<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="width:640px;max-width:94%;background:#ffffff;border-radius:14px;overflow:hidden;box-shadow:0 2px 10px rgba(20,30,60,.08);">'

  +'<tr><td style="background:#0f1420;padding:22px 26px;">'
    +'<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>'
      +'<td style="vertical-align:middle;">'
        +(logo ? '<img src="'+logo+'" width="34" height="38" alt="NAS Hotel Ops" style="display:inline-block;vertical-align:middle;margin-right:10px;">' : '')
        +'<span style="color:#fff;font-size:17px;font-weight:800;vertical-align:middle;">NAS Hotel Ops</span>'
      +'</td>'
      +'<td style="text-align:right;vertical-align:middle;color:#9aa5bd;font-size:11.5px;font-weight:700;">DAILY OPERATIONS REPORT</td>'
    +'</tr></table>'
  +'</td></tr>'

  +'<tr><td style="padding:20px 26px 4px;">'
    +'<div style="font-size:20px;font-weight:800;color:#0f1420;">'+esc(report.dateLabel)+'</div>'
    +'<div style="font-size:11.5px;color:#8a93ab;margin-top:2px;">Generated '+esc(report.generatedAtLabel)+' (Saudi Arabia time)</div>'
  +'</td></tr>'

  +'<tr><td style="padding:14px 20px 4px;">'
    +'<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>'
      +statCard('Total', report.total, '#1a2138')
      +statCard('Completed', report.completed, '#1c9a56')
      +statCard('Pending', report.pending, '#b5860a')
      +statCard('In Progress', report.inProgress, '#2f6fd6')
      +statCard('Completion', report.completionRate+'%', '#7a4de0')
    +'</tr></table>'
  +'</td></tr>'

  +'<tr><td style="padding:18px 26px 4px;">'
    +'<div style="font-size:13px;font-weight:800;color:#1a2138;letter-spacing:.3px;text-transform:uppercase;border-bottom:2px solid #eef1f7;padding-bottom:6px;">Staff Performance</div>'
    +(report.staffPerformance.length
      ? '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:6px;">'
        +'<thead><tr style="background:#f4f6fb;">'
          +'<th style="padding:8px 10px;text-align:left;font-size:10.5px;color:#6b7690;text-transform:uppercase;">Staff</th>'
          +'<th style="padding:8px 10px;text-align:center;font-size:10.5px;color:#6b7690;text-transform:uppercase;">Assigned</th>'
          +'<th style="padding:8px 10px;text-align:center;font-size:10.5px;color:#6b7690;text-transform:uppercase;">Completed</th>'
          +'<th style="padding:8px 10px;text-align:center;font-size:10.5px;color:#6b7690;text-transform:uppercase;">Pending</th>'
          +'<th style="padding:8px 10px;text-align:center;font-size:10.5px;color:#6b7690;text-transform:uppercase;">In Prog.</th>'
        +'</tr></thead><tbody>'+staffRows+'</tbody></table>'
      : '<div style="font-size:12.5px;color:#8a93ab;padding:10px 2px;">No active staff on record.</div>')
  +'</td></tr>'

  +'<tr><td style="padding:18px 26px 4px;">'
    +'<div style="font-size:13px;font-weight:800;color:#1a2138;letter-spacing:.3px;text-transform:uppercase;border-bottom:2px solid #eef1f7;padding-bottom:6px;">Completed Tasks ('+report.completed+')</div>'
    +completedSection
  +'</td></tr>'

  +'<tr><td style="padding:18px 26px 24px;">'
    +'<div style="font-size:13px;font-weight:800;color:#1a2138;letter-spacing:.3px;text-transform:uppercase;border-bottom:2px solid #eef1f7;padding-bottom:6px;">Pending Tasks ('+report.pending+')</div>'
    +pendingSection
  +'</td></tr>'

  +'<tr><td style="background:#f4f6fb;padding:14px 26px;text-align:center;">'
    +'<div style="font-size:10.5px;color:#8a93ab;">This is an automated report from NAS Hotel Ops. Historical reports remain available by date in the app under Reports.</div>'
  +'</td></tr>'

  +'</table>'
  +'</td></tr></table>'
  +'</body></html>';
}

module.exports = {
  RIYADH_OFFSET_MS, riyadhDateStr, todayRiyadhStr, riyadhDayBounds,
  fmtRiyadh, fmtDateOnly, fmtTimeOnly, fmtDuration,
  buildDailyReport, emailSubjectFor, renderReportEmailHtml,
  logoDataUri, esc,
};
