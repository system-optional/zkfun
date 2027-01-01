import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

import { httpHeadersForBuild } from '../../deploy/security-headers.mjs';
import { storedEntry, writeZip } from './zip.mjs';

export const MIME = Object.freeze({
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
});

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const extOf = (f) => { const i = f.lastIndexOf('.'); return i > f.lastIndexOf('/') ? f.slice(i).toLowerCase() : ''; };

export function siteFileList(dist) {
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`${dist} has no index.html: run the production build first (pnpm build)`);
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const f = join(dir, e.name);
      if (e.isSymbolicLink()) throw new Error(`${f} is a symbolic link; the bundle takes plain files only`);
      if (e.isDirectory()) walk(f);
      else {
        const rel = relative(dist, f).split(sep).join('/');
        const ext = extOf(rel);
        if (ext === '.map') throw new Error(`${rel} is a source map; a release bundle must not contain one`);
        if (!(ext in MIME)) throw new Error(`${rel}: no MIME type known for "${ext}" (add it to android/tooling/site-bundle.mjs on purpose)`);
        out.push(rel);
      }
    }
  };
  walk(dist);
  return out;
}

export function siteFileRecords(dist) {
  return siteFileList(dist).map((path) => { const b = readFileSync(join(dist, path)); return { path, bytes: b.length, sha256: sha256(b) }; });
}

export function siteConfig(dist, { sequence = 0, origin = 'https://zkfun.sns' } = {}) {
  if (!Number.isSafeInteger(sequence) || sequence < 0) throw new Error(`sequence must be a non-negative integer, got ${sequence}`);
  if (!/^https:\/\/[a-z0-9_-]+(\.[a-z0-9_-]+){1,2}$/.test(origin)) throw new Error(`origin must be a bare https origin, got ${origin}`);
  const headers = httpHeadersForBuild(readFileSync(join(dist, 'index.html'), 'utf8'), { https: true });
  const used = [...new Set(siteFileList(dist).map(extOf))].sort();
  return { index: 'index.html', origin, sequence, headers, mime: Object.fromEntries(Object.entries(MIME).sort(([a], [b]) => (a < b ? -1 : 1))), usedExtensions: used };
}

export function siteConfigText(dist, options) {
  return `${JSON.stringify(siteConfig(dist, options), null, 2)}\n`;
}

export function networkSecurityConfigStub(aapt2, dir, env) {
  mkdirSync(join(dir, 'res', 'values'), { recursive: true });
  writeFileSync(join(dir, 'res', 'values', 'attrs.xml'), '<resources><attr name="networkSecurityConfig" format="reference"/><public type="attr" name="networkSecurityConfig" id="0x7f010527"/>'
    + '<attr name="dataExtractionRules" format="reference"/><public type="attr" name="dataExtractionRules" id="0x7f01063e"/></resources>\n');
  writeFileSync(join(dir, 'AndroidManifest.xml'), '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="st.ub"/>\n');
  const run = (args) => {
    const r = spawnSync(aapt2, args, { encoding: 'utf8', env });
    if (r.status !== 0) throw new Error(`aapt2 ${args[0]} (network-security-config stub) failed: ${r.stdout}${r.stderr}`);
  };
  run(['compile', '-o', join(dir, 'flat.zip'), join(dir, 'res', 'values', 'attrs.xml')]);
  run(['link', '--manifest', join(dir, 'AndroidManifest.xml'), '-o', join(dir, 'stub-7f.apk'), join(dir, 'flat.zip')]);
  const unzipP = (e) => spawnSync('unzip', ['-p', join(dir, 'stub-7f.apk'), e], { maxBuffer: 1 << 20 }).stdout;
  const arsc = Buffer.from(unzipP('resources.arsc'));
  let o = arsc.readUInt16LE(2);
  while (o < arsc.length && arsc.readUInt16LE(o) !== 0x0200) o += arsc.readUInt32LE(o + 4);
  if (o >= arsc.length || arsc.readUInt32LE(o + 8) !== 0x7f) throw new Error('unexpected resources.arsc layout in the network-security-config stub');
  arsc.writeUInt32LE(1, o + 8);
  Buffer.alloc(256).copy(arsc, o + 12);
  Buffer.from('android', 'utf16le').copy(arsc, o + 12);
  const apk = join(dir, 'stub.apk');
  writeFileSync(apk, writeZip([storedEntry('AndroidManifest.xml', Buffer.from(unzipP('AndroidManifest.xml'))), storedEntry('resources.arsc', arsc)]));
  return apk;
}
