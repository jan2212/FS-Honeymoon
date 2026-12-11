#!/usr/bin/env node
// Builds the encrypted site data from content/ into docs/data/.
//
//   node tools/build.mjs            prompts for the passphrase
//   node tools/build.mjs --rotate   change the passphrase (everyone has to re-enter it)
//
// The passphrase can also come from the SITE_PASSPHRASE environment variable.
// Only encrypted output is written to docs/. content/ never leaves this machine.

import { readFile, writeFile, readdir, mkdir, stat, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createCipheriv, createDecipheriv, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { join, extname, relative, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT = join(ROOT, 'content');
const OUT = join(ROOT, 'docs', 'data');
const FILES_OUT = join(OUT, 'f');
const BUNDLE = join(OUT, 'bundle.json');
const ITERATIONS = 310000;
const ROTATE = process.argv.includes('--rotate');

const MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.avif': 'image/avif', '.gif': 'image/gif', '.heic': 'image/heic', '.pdf': 'application/pdf',
};
const STATUSES = ['ok', 'warn', 'missing'];
const MB = 1024 * 1024;

const problems = [];
const warn = (m) => console.warn('  ⚠️  ' + m);

// ---------- helpers ----------

function ask(question, hidden = true) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); };
    }
    rl.question(question, (answer) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(answer); });
  });
}

function encrypt(key, buf) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(buf), c.final(), c.getAuthTag()]);
  return { iv, ct };
}

function decrypt(key, iv, ctWithTag) {
  const tag = ctWithTag.subarray(ctWithTag.length - 16);
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ctWithTag.subarray(0, ctWithTag.length - 16)), d.final()]);
}

async function walk(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

const toPosix = (p) => p.split(sep).join('/');

// ---------- 1. read and check trip.json ----------

let trip;
try {
  trip = JSON.parse(await readFile(join(CONTENT, 'trip.json'), 'utf8'));
} catch (e) {
  console.error(`\n✖ Could not read content/trip.json: ${e.message}\n`);
  process.exit(1);
}

console.log('\nChecking content/trip.json …');
const legIds = new Set((trip.legs || []).map((l) => l.id));
const placeIds = new Set((trip.places || []).map((p) => p.id));
const tzs = new Set(Object.keys(trip.timezones || {}));
const airports = new Set(Object.keys(trip.airports || {}));
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d);
const isTime = (t) => t == null || /^\d{2}:\d{2}$/.test(t);

const check = (cond, msg) => { if (!cond) problems.push(msg); };
for (const [name, list] of Object.entries({ flights: trip.flights, stays: trip.stays, transfers: trip.transfers, activities: trip.activities, documents: trip.documents })) {
  (list || []).forEach((item, i) => {
    const where = `${name}[${i}]${item.title || item.name || item.number ? ` (${item.title || item.name || item.number})` : ''}`;
    if (item.status !== undefined) check(STATUSES.includes(item.status), `${where}: status must be one of ${STATUSES.join(' / ')}`);
    if (item.leg && name !== 'documents') check(legIds.has(item.leg), `${where}: unknown leg "${item.leg}"`);
    if (item.date) check(isDate(item.date), `${where}: date must look like 2026-12-19`);
  });
}
(trip.flights || []).forEach((f, i) => {
  const w = `flights[${i}] (${f.number})`;
  check(airports.has(f.from) && airports.has(f.to), `${w}: from/to must be airport codes listed under "airports"`);
  check(!f.via || airports.has(f.via), `${w}: via must be an airport code`);
  check(tzs.has(f.depTz) && tzs.has(f.arrTz), `${w}: depTz/arrTz must be one of ${[...tzs].join(', ')}`);
  check(isTime(f.dep) && isTime(f.arr), `${w}: times must look like 09:30 (or null)`);
});
(trip.stays || []).forEach((s, i) => {
  check(isDate(s.checkIn) && isDate(s.checkOut) && s.checkIn < s.checkOut, `stays[${i}] (${s.name}): checkIn/checkOut dates are wrong`);
  check(s.place == null || placeIds.has(s.place), `stays[${i}] (${s.name}): unknown place "${s.place}" (use null for no map pin)`);
});
(trip.transfers || []).forEach((t, i) => check(isTime(t.time), `transfers[${i}]: time must look like 09:30 (or null)`));
(trip.places || []).forEach((p) => check(legIds.has(p.leg), `places (${p.name}): unknown leg "${p.leg}"`));
(trip.roads || []).forEach((r, i) => check(placeIds.has(r.from) && placeIds.has(r.to), `roads[${i}]: unknown place id`));

// ---------- 2. collect the files the site needs ----------

const referenced = new Set();
const ref = (f, where) => {
  if (!f) return;
  if (/^https?:/.test(f)) return; // external URLs are left alone
  if (!existsSync(join(CONTENT, f))) problems.push(`${where}: file not found: content/${f}`);
  else referenced.add(f);
};
(trip.photos || []).forEach((p, i) => ref(p.file, `photos[${i}]`));
(trip.legs || []).forEach((l) => ref(l.image, `legs (${l.id}).image`));
(trip.stays || []).forEach((s) => ref(s.image, `stays (${s.id}).image`));
// Documents saved as content/documents/<id>.pdf (or .jpg / .png) are attached automatically.
// Several files for one document: add a suffix, e.g. 16-klm-etickets-fredi.pdf and 16-klm-etickets-sophie.pdf.
// Files can also sit in a subfolder (e.g. a folder downloaded from Google Drive).
const DOC_EXTS = ['.pdf', '.jpg', '.jpeg', '.png', '.webp'];
const docDir = join(CONTENT, 'documents');
const docFiles = (await walk(docDir)).map((abs) => toPosix(relative(docDir, abs)))
  .filter((f) => DOC_EXTS.includes(extname(f).toLowerCase())).sort();
const baseName = (f) => f.split('/').pop().slice(0, -extname(f).length).toLowerCase();
const usedDocFiles = new Set();
(trip.documents || []).forEach((d) => {
  if (!d.id) return;
  // Match "<id>", "<id>-suffix" or "<id>suffix" (e.g. 26-insurance-wurzburger-sophie1).
  const mine = docFiles.filter((f) => baseName(f).startsWith(d.id));
  if (!mine.length) return;
  mine.forEach((f) => usedDocFiles.add(f));
  d.files = mine.map((f) => {
    const suffix = baseName(f).slice(d.id.length).replace(/^[-_ ]+/, '').replace(/[-_]/g, ' ');
    return { file: `documents/${f}`, label: /^\d+$/.test(suffix) ? `part ${suffix}` : suffix };
  });
  if (!d.file) d.file = d.files[0].file;
});
(trip.documents || []).forEach((d) => (d.files || [{ file: d.file }]).forEach((x) => ref(x.file, `documents (${d.title})`)));
(trip.documents || []).forEach((d) => { if (d.file) usedDocFiles.add(d.file.replace(/^documents\//, '')); });
// (walk() skips files starting with a dot, so .gitkeep and notes like CHECKLIST.md are ignored: only DOC_EXTS count.)
docFiles.filter((f) => !usedDocFiles.has(f)).forEach((f) => warn(`content/documents/${f} doesn't match any document id, so it isn't on the site. Rename it (see content/documents/CHECKLIST.md).`));

// Photos dropped into content/photos/trip/<leg>/ are added automatically.
const autoPhotos = [];
for (const abs of await walk(join(CONTENT, 'photos', 'trip'))) {
  const rel = toPosix(relative(CONTENT, abs));
  if (!MIME[extname(abs).toLowerCase()]?.startsWith('image/')) continue;
  const leg = rel.split('/')[2];
  if (!legIds.has(leg)) { warn(`${rel}: folder "${leg}" isn't a leg id (${[...legIds].join(', ')}), skipped`); continue; }
  if (!(trip.photos || []).some((p) => p.file === rel)) {
    autoPhotos.push({ file: rel, leg, caption: '', alt: `Photo from ${leg}` });
    referenced.add(rel);
  }
}
trip.photos = [...(trip.photos || []), ...autoPhotos.sort((a, b) => a.file.localeCompare(b.file))];

if (problems.length) {
  console.error('\n✖ Fix these in content/trip.json, then build again:\n');
  problems.forEach((p) => console.error('   • ' + p));
  console.error('');
  process.exit(1);
}
console.log(`  ✓ ${trip.legs.length} legs, ${trip.flights.length} flights, ${trip.stays.length} stays, ${trip.transfers.length} transfers, ${referenced.size} files`);
{
  const docs = (trip.documents || []).filter((d) => d.id);
  const missing = docs.filter((d) => !d.file);
  console.log(`  📄 Documents in the app: ${docs.length - missing.length} of ${docs.length}`);
  if (missing.length) {
    console.log('     Still to add (save into content/documents/ with this name):');
    missing.forEach((d) => console.log(`       ${(d.id + '.pdf').padEnd(36)} ${d.title}${d.where ? `  ·  ${d.where}` : ''}`));
  }
}

// ---------- 3. passphrase and key ----------

let existing = null;
if (existsSync(BUNDLE)) {
  try { existing = JSON.parse(await readFile(BUNDLE, 'utf8')); } catch { existing = null; }
}

let pass = process.env.SITE_PASSPHRASE;
if (!pass) {
  if (!process.stdin.isTTY) { console.error('\n✖ Set SITE_PASSPHRASE or run this in a terminal.\n'); process.exit(1); }
  pass = await ask('\nSite passphrase: ');
  if (!existing || ROTATE) {
    const again = await ask('Repeat passphrase: ');
    if (again !== pass) { console.error('\n✖ The passphrases don\'t match.\n'); process.exit(1); }
  }
}
if (!pass || pass.length < 12) {
  console.error('\n✖ Use a passphrase of at least 12 characters, e.g. four random words.\n');
  process.exit(1);
}

let salt;
if (existing && !ROTATE) {
  salt = Buffer.from(existing.kdf.salt, 'base64');
  const k = pbkdf2Sync(pass, salt, existing.kdf.iter, 32, 'sha256');
  try {
    decrypt(k, Buffer.from(existing.iv, 'base64'), Buffer.from(existing.ct, 'base64'));
  } catch {
    console.error('\n✖ That isn\'t the passphrase of the last build.');
    console.error('  To change the passphrase on purpose, run: node tools/build.mjs --rotate\n');
    process.exit(1);
  }
} else {
  salt = randomBytes(16);
}
const key = pbkdf2Sync(pass, salt, ITERATIONS, 32, 'sha256');

// ---------- 4. encrypt files ----------

await mkdir(FILES_OUT, { recursive: true });
const manifest = {};
const keep = new Set();
let written = 0;
for (const rel of [...referenced].sort()) {
  const abs = join(CONTENT, rel);
  const buf = await readFile(abs);
  const ext = extname(rel).toLowerCase();
  if (buf.length > 2 * MB && MIME[ext]?.startsWith('image/')) warn(`${rel} is ${(buf.length / MB).toFixed(1)} MB. Resize photos to about 1600 px so they load on bad signal.`);
  if (ext === '.heic') warn(`${rel} is HEIC, which most browsers can't show. Export it as JPEG.`);
  // The file name is an HMAC of key + content, so it changes when the content changes,
  // and outsiders can't tell which files are which.
  const id = createHmac('sha256', key).update(rel).update('\0').update(buf).digest('hex').slice(0, 32);
  const target = join(FILES_OUT, id + '.bin');
  keep.add(id + '.bin');
  if (!existsSync(target)) {
    const { iv, ct } = encrypt(key, buf);
    await writeFile(target, Buffer.concat([iv, ct]));
    written++;
  }
  manifest[rel] = { id, type: MIME[ext] || 'application/octet-stream', size: buf.length };
}
let removed = 0;
for (const f of await readdir(FILES_OUT)) {
  if (!keep.has(f)) { await unlink(join(FILES_OUT, f)); removed++; }
}

// ---------- 5. encrypt the bundle ----------

const builtAt = new Date().toISOString();
const payload = Buffer.from(JSON.stringify({ trip, manifest, builtAt }));
const { iv, ct } = encrypt(key, payload);
await writeFile(BUNDLE, JSON.stringify({
  v: 1,
  kdf: { name: 'PBKDF2', hash: 'SHA-256', iter: ITERATIONS, salt: salt.toString('base64') },
  iv: iv.toString('base64'),
  ct: ct.toString('base64'),
}));

const total = (await Promise.all([...keep].map((f) => stat(join(FILES_OUT, f)).then((s) => s.size)))).reduce((a, b) => a + b, 0);
console.log(`  ✓ Encrypted ${Object.keys(manifest).length} files (${written} new, ${removed} removed, ${(total / MB).toFixed(1)} MB in total)`);
console.log(`  ✓ Wrote docs/data/bundle.json · built ${builtAt}`);
if (ROTATE || !existing) console.log('\n  New passphrase in use. Share it with Fredi and Sophie in person or by Signal/WhatsApp, not by email.');
console.log('\nNext: preview with `node tools/serve.mjs`, then commit and push docs/.\n');
