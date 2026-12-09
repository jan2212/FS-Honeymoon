#!/usr/bin/env node
// Prints the site's decryption key for the Apps Script key server (SITE_KEY).
//
//   node tools/site-key.mjs
//
// Run it after the first build and after every `--rotate`, then paste the output into
// Apps Script → Project Settings → Script properties → SITE_KEY.
// The key opens the site just like the passphrase does. Don't paste it anywhere else.

import { readFile } from 'node:fs/promises';
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';

const BUNDLE = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'data', 'bundle.json');

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); };
    rl.question(question, (answer) => { rl.close(); process.stdout.write('\n'); resolve(answer); });
  });
}

let bundle;
try { bundle = JSON.parse(await readFile(BUNDLE, 'utf8')); } catch {
  console.error('\n✖ No docs/data/bundle.json. Run `node tools/build.mjs` first.\n');
  process.exit(1);
}

let pass = process.env.SITE_PASSPHRASE;
if (!pass) {
  if (!process.stdin.isTTY) { console.error('\n✖ Set SITE_PASSPHRASE or run this in a terminal.\n'); process.exit(1); }
  pass = await ask('Site passphrase: ');
}

const key = pbkdf2Sync(pass, Buffer.from(bundle.kdf.salt, 'base64'), bundle.kdf.iter, 32, 'sha256');
try {
  const ct = Buffer.from(bundle.ct, 'base64');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(bundle.iv, 'base64'));
  d.setAuthTag(ct.subarray(ct.length - 16));
  Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
} catch {
  console.error('\n✖ That isn\'t the passphrase of the current build.\n');
  process.exit(1);
}

console.log('\nSITE_KEY (paste into Apps Script → Script properties):\n');
console.log(key.toString('base64'));
console.log('');
