'use strict';
// Thin wrapper around the Resend HTTP API
// (https://resend.com/docs/api-reference/emails/send-email). Uses Node's
// built-in fetch — no new npm dependency, consistent with the rest of
// this app. Credentials come from environment variables only; nothing
// here ever hardcodes or logs a key.
const RESEND_API_URL = 'https://api.resend.com/emails';

function isConfigured(){
  return !!(process.env.RESEND_API_KEY && process.env.REPORT_EMAIL_FROM);
}

async function sendEmail({ to, subject, html }){
  if(!isConfigured()){
    const err = new Error('Email sending is not configured (RESEND_API_KEY / REPORT_EMAIL_FROM missing).');
    err.code = 'NOT_CONFIGURED';
    throw err;
  }
  let res;
  try{
    res = await fetch(RESEND_API_URL, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + process.env.RESEND_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: process.env.REPORT_EMAIL_FROM,
        to: [to],
        subject,
        html,
      }),
    });
  }catch(netErr){
    const err = new Error('Could not reach Resend: ' + netErr.message);
    err.code = 'NETWORK_ERROR';
    throw err;
  }
  let data = null;
  try{ data = await res.json(); }catch(e){ /* non-JSON error body */ }
  if(!res.ok){
    const msg = (data && (data.message || data.error)) || ('Resend API error (HTTP ' + res.status + ')');
    const err = new Error(msg);
    err.code = 'SEND_FAILED';
    err.status = res.status;
    throw err;
  }
  return data; // { id: '<resend-message-id>' } on success
}

module.exports = { isConfigured, sendEmail };
