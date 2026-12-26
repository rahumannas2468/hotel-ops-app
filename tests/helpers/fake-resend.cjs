// Test only (loaded with node --require): emails are written to FAKE_RESEND_FILE instead of being sent.
const fs = require('fs');
const real = globalThis.fetch;
globalThis.fetch = async (url, opt) => {
  if(!String(url).startsWith('https://api.resend.com/')) return real(url, opt);
  fs.appendFileSync(process.env.FAKE_RESEND_FILE, opt.body + '\n');
  return new Response('{"id":"fake"}', { status: 200 });
};
