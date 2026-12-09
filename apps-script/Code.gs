// F&S Honeymoon: key server for "Sign in with Google".
//
// The site's data is encrypted. This web app hands out the decryption key, but only to
// Google accounts on the allowlist. It checks the Google ID token the site sends, then
// returns the key. Nothing secret lives in this code: the allowlist and the key are in
// Script Properties, which only the script's owner can see.
//
// Script Properties (Project Settings → Script properties):
//   CLIENT_ID       the OAuth client ID from Google Cloud (ends in .apps.googleusercontent.com)
//   ALLOWED_EMAILS  comma-separated, e.g. a@example.com,b@example.com
//   SITE_KEY        the output of `node tools/site-key.mjs`
//
// Deploy → New deployment → Web app · Execute as: Me · Who has access: Anyone.
// Every attempt is logged under Executions, with the email that tried.

const ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];

function doPost(e) {
  let out;
  try {
    out = handle_(JSON.parse((e && e.postData && e.postData.contents) || '{}'));
  } catch (err) {
    out = { ok: false, error: 'bad-request' };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput('F&S key server is running.');
}

function handle_(body) {
  const props = PropertiesService.getScriptProperties();
  const clientId = props.getProperty('CLIENT_ID');
  const siteKey = props.getProperty('SITE_KEY');
  const allowed = String(props.getProperty('ALLOWED_EMAILS') || '')
    .toLowerCase().split(',').map((s) => s.trim()).filter(String);
  if (!clientId || !siteKey || !allowed.length) return { ok: false, error: 'not-configured' };

  const token = String(body.credential || '');
  if (!token) return { ok: false, error: 'no-token' };

  // Google checks the token's signature and expiry; we check it was issued for our site.
  const res = UrlFetchApp.fetch(
    'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token),
    { muteHttpExceptions: true },
  );
  if (res.getResponseCode() !== 200) return { ok: false, error: 'bad-token' };
  const info = JSON.parse(res.getContentText());

  if (info.aud !== clientId || ISSUERS.indexOf(info.iss) < 0) return { ok: false, error: 'bad-token' };
  if (Number(info.exp) * 1000 < Date.now()) return { ok: false, error: 'expired' };
  if (String(info.email_verified) !== 'true') return { ok: false, error: 'unverified' };

  const email = String(info.email || '').toLowerCase();
  if (allowed.indexOf(email) < 0) {
    console.log('Denied: ' + email);
    return { ok: false, error: 'not-allowed', email: email };
  }
  console.log('Key released to: ' + email);
  return { ok: true, key: siteKey, email: email };
}
