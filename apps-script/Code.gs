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
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const action = body.action || 'key';
    if (action === 'key') out = handle_(body);
    else if (action === 'loc-put') out = locPut_(body);
    else if (action === 'loc-get') out = locGet_(body);
    else out = { ok: false, error: 'bad-action' };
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

// ---------------------------------------------------------------- live location
// Phones that have "Share our location" switched on send their position here; every unlocked
// device reads it back for the map. Requests carry a token: an HMAC of the site key, which only
// devices that have the key can compute. The latest point is kept in LOC_LAST and a trail per day
// (UTC) in LOC_T_<date>. To wipe all location data, run clearLocations() from the editor.

const LOC_MOVE_KM = 0.3;          // add a trail point after moving 300 m…
const LOC_EVERY_MS = 30 * 60e3;   // …or after 30 minutes
const LOC_DAY_MAX_CHARS = 8500;   // Script Properties allow ~9 KB per value

function locAuthorised_(body) {
  const siteKey = PropertiesService.getScriptProperties().getProperty('SITE_KEY');
  if (!siteKey || !body.token) return false;
  const sig = Utilities.computeHmacSha256Signature(
    Utilities.newBlob('fs-location-v1').getBytes(),
    Utilities.base64Decode(siteKey),
  );
  return Utilities.base64Encode(sig) === String(body.token);
}

function km_(a, b) {
  const r = Math.PI / 180;
  const x = Math.sin((b[0] - a[0]) * r / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin((b[1] - a[1]) * r / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(x));
}

function locPut_(body) {
  if (!locAuthorised_(body)) return { ok: false, error: 'not-allowed' };
  const nowMs = Date.now();
  const points = (Array.isArray(body.points) ? body.points : []).slice(0, 100)
    .map((p) => ({ lat: Number(p.lat), lng: Number(p.lng), acc: Math.round(Number(p.acc) || 0), ts: Math.round(Number(p.ts)) }))
    .filter((p) => isFinite(p.lat) && isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180
      && p.ts > nowMs - 21 * 864e5 && p.ts < nowMs + 10 * 60e3)
    .sort((a, b) => a.ts - b.ts);
  if (!points.length) return { ok: true, saved: 0 };

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const props = PropertiesService.getScriptProperties();
    let last = JSON.parse(props.getProperty('LOC_LAST') || 'null');
    const days = {};
    points.forEach((p) => {
      if (!last || p.ts >= last.ts) last = p;
      const day = new Date(p.ts).toISOString().slice(0, 10);
      if (!days[day]) days[day] = JSON.parse(props.getProperty('LOC_T_' + day) || '[]');
      const trail = days[day];
      const pt = [Math.round(p.lat * 1e4) / 1e4, Math.round(p.lng * 1e4) / 1e4, Math.round(p.ts / 60e3)];
      const prev = trail[trail.length - 1];
      if (prev && km_(prev, pt) < LOC_MOVE_KM && (pt[2] - prev[2]) * 60e3 < LOC_EVERY_MS) return;
      if (JSON.stringify(trail).length + 30 > LOC_DAY_MAX_CHARS) return;
      trail.push(pt);
    });
    const write = { LOC_LAST: JSON.stringify(last) };
    Object.keys(days).forEach((d) => { write['LOC_T_' + d] = JSON.stringify(days[d]); });
    props.setProperties(write);
  } finally {
    lock.releaseLock();
  }
  return { ok: true, saved: points.length };
}

function locGet_(body) {
  if (!locAuthorised_(body)) return { ok: false, error: 'not-allowed' };
  const all = PropertiesService.getScriptProperties().getProperties();
  const trail = Object.keys(all).filter((k) => k.indexOf('LOC_T_') === 0).sort()
    .reduce((list, k) => list.concat(JSON.parse(all[k])), []);
  return { ok: true, last: JSON.parse(all.LOC_LAST || 'null'), trail: trail };
}

// Run this from the Apps Script editor (select it, then ▶ Run) to delete all stored locations.
function clearLocations() {
  const props = PropertiesService.getScriptProperties();
  Object.keys(props.getProperties())
    .filter((k) => k === 'LOC_LAST' || k.indexOf('LOC_T_') === 0)
    .forEach((k) => props.deleteProperty(k));
}
