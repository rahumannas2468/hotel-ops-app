// Test only (loaded with node --require): emails are written to FAKE_RESEND_FILE instead of being sent.
// With FAKE_GOOGLE_JWK set, Google's public sign-in keys are replaced by that test key.
const fs = require('fs');
const real = globalThis.fetch;
globalThis.fetch = async (url, opt) => {
  if(process.env.FAKE_GOOGLE_JWK && String(url) === 'https://www.googleapis.com/oauth2/v3/certs') return new Response(JSON.stringify({ keys: [JSON.parse(process.env.FAKE_GOOGLE_JWK)] }), { status: 200 });
  if(!String(url).startsWith('https://api.resend.com/')) return real(url, opt);
  fs.appendFileSync(process.env.FAKE_RESEND_FILE, opt.body + '\n');
  return new Response('{"id":"fake"}', { status: 200 });
};
