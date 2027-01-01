#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

import { httpHeadersForBuild } from '../deploy/security-headers.mjs';
import { findSecrets, loadAllowlist } from '../scripts/lib/network-allowlist.mjs';
import { ROOT, verificationTools } from './tooling/toolchain.mjs';

const args = process.argv.slice(2);
const arg = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const allowlist = loadAllowlist(join(ROOT, 'deploy', 'network-allowlist.json'));
if (!arg('--apk') || !arg('--origin')) { console.error('usage: node android/apk-static-check.mjs --apk <file> --origin <https://expected.origin> [--dist <production build dir>] [--out <folder>]'); process.exit(2); }
const apk = resolve(arg('--apk'));
const origin = arg('--origin').replace(/\/$/, '');
const outDir = resolve(arg('--out') ?? 'apk-static-check-out');
const bytes = readFileSync(apk);
const results = [];
const record = (id, status, detail) => {
  results.push({ id, status, detail });
  console.log(`${status.padEnd(10)} ${id}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
};

const sha256 = createHash('sha256').update(bytes).digest('hex');
record('sha256', 'PASS', sha256);

function signingCertificates(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('no zip end-of-central-directory');
  const cd = buf.readUInt32LE(eocd + 16);
  if (buf.toString('latin1', cd - 16, cd) !== 'APK Sig Block 42') return { schemes: {}, note: 'no APK Signing Block (v1-only or unsigned)' };
  const size = Number(buf.readBigUInt64LE(cd - 24));
  const start = cd - size - 8;
  const schemes = {};
  for (let p = start + 8; p < cd - 24; ) {
    const len = Number(buf.readBigUInt64LE(p));
    const id = buf.readUInt32LE(p + 8);
    const value = buf.subarray(p + 12, p + 8 + len);
    const name = { 0x7109871a: 'v2', 0xf05368c0: 'v3', 0x1b93ad61: 'v3.1' }[id];
    if (name) schemes[name] = certsOf(value);
    p += 8 + len;
  }
  return { schemes };
}
function lp(buf, o) {
  const n = buf.readUInt32LE(o);
  return [buf.subarray(o + 4, o + 4 + n), o + 4 + n];
}
function seq(buf) {
  const out = [];
  for (let o = 0; o < buf.length; ) {
    const [item, next] = lp(buf, o);
    out.push(item);
    o = next;
  }
  return out;
}
function certsOf(value) {
  const [signers] = lp(value, 0);
  return seq(signers).map((signer) => {
    const [signedData] = lp(signer, 0);
    const [, afterDigests] = lp(signedData, 0);
    const [certs] = lp(signedData, afterDigests);
    return seq(certs).map((der) => ({ sha256: createHash('sha256').update(der).digest('hex'), subject: printable(der) }));
  });
}
const printable = (der) => (der.toString('latin1').match(/[ -~]{6,}/g) ?? []).filter((s) => /CN=|TEST|zkfun|KEY/i.test(s) || /^[A-Za-z0-9 .,'-]{6,}$/.test(s)).slice(0, 6).join(' | ');
const certs = signingCertificates(bytes);
const certList = Object.entries(certs.schemes).flatMap(([s, signers]) => signers.flat().map((c) => ({ scheme: s, ...c })));
const certHashes = [...new Set(certList.map((c) => c.sha256))];
record('signing-certificate', certHashes.length === 1 ? 'PASS' : 'FAIL', { schemes: Object.keys(certs.schemes), certificateSha256: certHashes, subjectStrings: certList[0]?.subject ?? null, note: 'certificate identity only; not a signature verification' });
const testKey = certList.some((c) => /TEST/i.test(c.subject));
record('test-key-marker', 'INFO', testKey ? 'certificate is the throwaway test key (expected for a test build; a release APK must NOT have it)' : 'certificate carries no test marker');

const unzip = (entry) => execFileSync('unzip', ['-p', apk, entry], { maxBuffer: 256 * 1024 * 1024 });
const entries = execFileSync('unzip', ['-Z1', apk], { encoding: 'utf8' }).split('\n').filter(Boolean);

function parseAxml(buf) {
  let strings = [];
  const elements = [];
  const stack = [];
  const str = (i) => (i === 0xffffffff ? null : strings[i] ?? null);
  for (let o = buf.readUInt16LE(2); o < buf.length; ) {
    const type = buf.readUInt16LE(o);
    const headerSize = buf.readUInt16LE(o + 2);
    const size = buf.readUInt32LE(o + 4);
    if (type === 0x0001) {
      const count = buf.readUInt32LE(o + 8);
      const utf8 = (buf.readUInt32LE(o + 16) & 0x100) !== 0;
      const stringsStart = buf.readUInt32LE(o + 20);
      strings = [];
      for (let i = 0; i < count; i++) {
        let p = o + stringsStart + buf.readUInt32LE(o + headerSize + i * 4);
        if (utf8) {
          p += buf[p] & 0x80 ? 2 : 1;
          let n = buf[p];
          if (n & 0x80) n = ((n & 0x7f) << 8) | buf[p + 1], p += 2;
          else p += 1;
          strings.push(buf.toString('utf8', p, p + n));
        } else {
          let n = buf.readUInt16LE(p);
          if (n & 0x8000) n = ((n & 0x7fff) << 16) | buf.readUInt16LE(p + 2), p += 4;
          else p += 2;
          strings.push(buf.toString('utf16le', p, p + n * 2));
        }
      }
    } else if (type === 0x0102) {
      const ext = o + headerSize;
      const name = str(buf.readUInt32LE(ext + 4));
      const attrStart = buf.readUInt16LE(ext + 8);
      const attrSize = buf.readUInt16LE(ext + 10);
      const attrCount = buf.readUInt16LE(ext + 12);
      const attrs = {};
      for (let a = 0; a < attrCount; a++) {
        const p = ext + attrStart + a * attrSize;
        const key = str(buf.readUInt32LE(p + 4));
        const raw = buf.readUInt32LE(p + 8);
        const dataType = buf[p + 15];
        const data = buf.readUInt32LE(p + 16);
        attrs[key] = raw !== 0xffffffff ? str(raw) : dataType === 0x03 ? str(data) : dataType === 0x12 ? data !== 0 : dataType === 0x01 ? `@0x${data.toString(16)}` : data;
      }
      const el = { name, attrs, path: [...stack.map((s) => s.name), name].join('/') };
      elements.push(el);
      stack.push(el);
    } else if (type === 0x0103) stack.pop();
    o += size;
  }
  return elements;
}

function readStringPool(buf, o) {
  const headerSize = buf.readUInt16LE(o + 2);
  const count = buf.readUInt32LE(o + 8);
  const utf8 = (buf.readUInt32LE(o + 16) & 0x100) !== 0;
  const stringsStart = buf.readUInt32LE(o + 20);
  const out = [];
  for (let i = 0; i < count; i++) {
    let p = o + stringsStart + buf.readUInt32LE(o + headerSize + i * 4);
    if (utf8) {
      p += buf[p] & 0x80 ? 2 : 1;
      let n = buf[p];
      if (n & 0x80) (n = ((n & 0x7f) << 8) | buf[p + 1]), (p += 2);
      else p += 1;
      out.push(buf.toString('utf8', p, p + n));
    } else {
      let n = buf.readUInt16LE(p);
      if (n & 0x8000) (n = ((n & 0x7fff) << 16) | buf.readUInt16LE(p + 2)), (p += 4);
      else p += 2;
      out.push(buf.toString('utf16le', p, p + n * 2));
    }
  }
  return out;
}
function stringResources(buf) {
  const values = new Map();
  let global = [];
  for (let o = buf.readUInt16LE(2); o < buf.length; ) {
    const type = buf.readUInt16LE(o);
    const size = buf.readUInt32LE(o + 4);
    if (type === 0x0001) global = readStringPool(buf, o);
    else if (type === 0x0200) {
      const pkgId = buf.readUInt32LE(o + 8);
      for (let c = o + buf.readUInt16LE(o + 2); c < o + size; ) {
        const ct = buf.readUInt16LE(c);
        const ch = buf.readUInt16LE(c + 2);
        const cs = buf.readUInt32LE(c + 4);
        if (ct === 0x0201) {
          const typeId = buf[c + 8];
          const flags = buf[c + 9];
          const count = buf.readUInt32LE(c + 12);
          const entriesStart = buf.readUInt32LE(c + 16);
          const slots = [];
          for (let i = 0; i < count; i++) {
            if (flags & 0x01) slots.push([buf.readUInt16LE(c + ch + i * 4), buf.readUInt16LE(c + ch + i * 4 + 2) * 4]);
            else if (flags & 0x02) { const v = buf.readUInt16LE(c + ch + i * 2); if (v !== 0xffff) slots.push([i, v * 4]); }
            else { const v = buf.readUInt32LE(c + ch + i * 4); if (v !== 0xffffffff) slots.push([i, v]); }
          }
          for (const [index, off] of slots) {
            const e = c + entriesStart + off;
            const eflags = buf.readUInt16LE(e + 2);
            let dataType, data;
            if (eflags & 0x0008) (dataType = eflags >> 8), (data = buf.readUInt32LE(e + 4));
            else if (eflags & 0x0001) continue;
            else (dataType = buf[e + 8 + 3]), (data = buf.readUInt32LE(e + 8 + 4));
            const id = `@0x${((pkgId << 24) | (typeId << 16) | index).toString(16)}`;
            if (dataType === 0x03 && !values.has(id)) values.set(id, global[data]);
          }
        }
        c += cs;
      }
    }
    o += size;
  }
  return values;
}
const resources = stringResources(unzip('resources.arsc'));
const resolve_ = (v) => (typeof v === 'string' && resources.has(v) ? resources.get(v) : v);

const manifest = parseAxml(unzip('AndroidManifest.xml'));
const root = manifest.find((e) => e.name === 'manifest');
const pkg = root?.attrs.package;
const isApp = manifest.some((e) => e.name === 'activity' && e.attrs.name === 'fun.zkfun.app.MainActivity');
record('build-kind', isApp ? 'INFO' : 'FAIL', isApp ? 'zkfun app built by android/build-apk-oss.mjs (no Google SDK), site bundled in the APK' : 'not a zkfun app APK: fun.zkfun.app.MainActivity is missing');
const usesPermissions = manifest.filter((e) => e.name === 'uses-permission' || e.name === 'uses-permission-sdk-23').map((e) => e.attrs.name);
const expectedPermissions = allowlist.apk.expectedUsesPermissionsStandalone.map((p) => p.replace('{{PACKAGE}}', pkg));
const unexpected = usesPermissions.filter((p) => !expectedPermissions.includes(p));
const missing = expectedPermissions.filter((p) => !usesPermissions.includes(p));
const application = manifest.find((e) => e.name === 'application');
const usesSdk = manifest.find((e) => e.name === 'uses-sdk');
record('manifest-identity', pkg ? 'PASS' : 'FAIL', { package: pkg, versionCode: root?.attrs.versionCode, versionName: root?.attrs.versionName, minSdk: usesSdk?.attrs.minSdkVersion, targetSdk: usesSdk?.attrs.targetSdkVersion });
record('uses-permissions', unexpected.length === 0 && missing.length === 0 ? 'PASS' : 'FAIL', { found: usesPermissions, expected: expectedPermissions, unexpected, missing });
const declared = manifest.filter((e) => e.name === 'permission').map((e) => ({ name: e.attrs.name, protectionLevel: e.attrs.protectionLevel }));
record('declared-permissions', declared.every((d) => d.protectionLevel === 2 || d.protectionLevel === 'signature') ? 'PASS' : 'FAIL', { declared, note: 'protectionLevel 2 = signature (only same-key apps)' });
const flags = { debuggable: application?.attrs.debuggable ?? false, usesCleartextTraffic: application?.attrs.usesCleartextTraffic ?? null, allowBackup: application?.attrs.allowBackup ?? null };
record('application-flags', flags.debuggable !== true && flags.usesCleartextTraffic !== true ? 'PASS' : 'FAIL', flags);
record('allow-backup', flags.allowBackup === false ? 'PASS' : 'FAIL', { allowBackup: flags.allowBackup, note: 'the app keeps the wallet session and the person\'s zkfun data in the page\'s local storage: it must not be backed up' });
const exported = manifest.filter((e) => ['activity', 'activity-alias', 'service', 'receiver', 'provider'].includes(e.name) && e.attrs.exported === true).map((e) => ({ type: e.name, name: e.attrs.name, permission: e.attrs.permission ?? null }));
record('exported-components', 'INFO', exported);
const dexUrls = () => [...new Set([...unzip('classes.dex').toString('latin1').matchAll(/https?:\/\/[A-Za-z0-9.-]+(?::\d+)?[\x21-\x7e]*/g)].map((m) => m[0]))];
const metaUrls = dexUrls();
const hosts = manifest.filter((e) => e.name === 'data' && e.attrs.host).map((e) => `${resolve_(e.attrs.scheme) ?? '?'}://${resolve_(e.attrs.host)}`);
const expectedHost = new URL(origin).host;
const badHosts = hosts.filter((h) => h !== `https://${expectedHost}`);
const isUpdateUrl = (u) => (allowlist.apk.standaloneUpdateHosts ?? []).some((h) => String(u).startsWith(`https://${h}/`));
const badDefault = metaUrls.filter((u) => !String(u).startsWith(origin) && !isUpdateUrl(u));
record('app-origin', badHosts.length === 0 && badDefault.length === 0 && metaUrls.length > 0 ? 'PASS' : 'FAIL', { expectedOrigin: origin, defaultUrl: metaUrls, intentFilterHosts: hosts });

const URL_RE = /\b(https?|wss?):\/\/[A-Za-z0-9.-]+(?::\d+)?[^\s"'`<>\\\x00-\x1f\x7f-\xff]*/g;
const found = new Map();
const secretHits = [];
const siteEntry = (e) => e.startsWith('assets/site/') || e === 'assets/zkfun-site.json';
for (const entry of entries) {
  if (entry.endsWith('/')) continue;
  const data = unzip(entry);
  for (const text of [data.toString('latin1'), data.toString('utf16le')]) {
    if (!siteEntry(entry)) for (const m of text.matchAll(URL_RE)) {
      const url = m[0];
      const ok = url.startsWith(origin) || allowlist.apk.inertUrlPrefixes.some((p) => url.startsWith(p))
        || (allowlist.apk.standaloneUpdateHosts ?? []).some((h) => url.startsWith(`https://${h}/`));
      const key = url.replace(/^((?:https?|wss?):\/\/[^/]+).*/, '$1');
      const e = found.get(key) ?? { origin: key, ok: true, examples: new Set(), entries: new Set() };
      if (!ok) e.ok = false;
      if (e.examples.size < 3) e.examples.add(url.slice(0, 100));
      e.entries.add(entry);
      found.set(key, e);
    }
    for (const s of findSecrets(text, allowlist)) secretHits.push({ entry, ...s });
  }
}
const distDir = resolve(arg('--dist') ?? join(ROOT, 'dist'));
if (!existsSync(join(distDir, 'index.html'))) record('bundled-site-equals-dist', 'UNVERIFIED', `no production build at ${distDir} to compare with (pass --dist)`);
else {
  const inApk = new Map(entries.filter((e) => e.startsWith('assets/site/') && !e.endsWith('/')).map((e) => [e.slice('assets/site/'.length), createHash('sha256').update(unzip(e)).digest('hex')]));
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  const inDist = new Map(walk(distDir).map((f) => [relative(distDir, f).split('\\').join('/'), createHash('sha256').update(readFileSync(f)).digest('hex')]));
  const missing = [...inDist.keys()].filter((k) => !inApk.has(k));
  const extra = [...inApk.keys()].filter((k) => !inDist.has(k));
  const different = [...inDist.keys()].filter((k) => inApk.has(k) && inApk.get(k) !== inDist.get(k));
  record('bundled-site-equals-dist', missing.length + extra.length + different.length === 0 ? 'PASS' : 'FAIL', { files: inApk.size, missing, extra, different });
  const cfg = JSON.parse(unzip('assets/zkfun-site.json').toString('utf8'));
  const want = httpHeadersForBuild(readFileSync(join(distDir, 'index.html'), 'utf8'), { https: true });
  record('bundled-headers-equal-site-headers', JSON.stringify(cfg.headers) === JSON.stringify(want) && /(^|; )frame-ancestors 'none'/.test(want['Content-Security-Policy']) ? 'PASS' : 'FAIL', { headerNames: Object.keys(cfg.headers), cspStartsWith: String(cfg.headers['Content-Security-Policy']).slice(0, 60) });
}
const domains = [...found.values()].map((e) => ({ ...e, examples: [...e.examples], entries: [...e.entries].slice(0, 5) }));
const unexpectedDomains = domains.filter((d) => !d.ok);
const deny = (allowlist.deny?.hostPatterns ?? []).map((p) => new RegExp(p, 'i'));
const denied = domains.filter((d) => deny.some((re) => re.test(d.origin.replace(/^[a-z]+:\/\//, ''))));
record('embedded-domains', unexpectedDomains.length === 0 && denied.length === 0 ? 'PASS' : 'FAIL', { scannedEntries: entries.length, origins: domains.map((d) => `${d.ok ? 'ok' : 'UNEXPECTED'} ${d.origin}`), unexpected: unexpectedDomains });
record('secret-scan', secretHits.length === 0 ? 'PASS' : 'FAIL', secretHits.length === 0 ? `0 hits in ${entries.length} entries` : secretHits.slice(0, 10));

const tools = verificationTools();
if (tools.problems.length === 0) {
  const env = tools.env;
  let sig;
  try {
    sig = execFileSync(tools.apksigner, ['verify', '--verbose', '--print-certs', apk], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    sig = `${e.stdout ?? ''}${e.stderr ?? ''}` || String(e.message);
  }
  record('apksigner-verify', /^Verifies/m.test(sig) ? 'PASS' : 'FAIL', `[${tools.kind}] ${sig.split('\n').slice(0, 12).join(' / ')}`);
  const perms = execFileSync(tools.aapt2, ['dump', 'permissions', apk], { encoding: 'utf8', env });
  record('aapt2-permissions', 'INFO', `[${tools.kind}] ${perms.trim()}`);
} else {
  record('apksigner-verify', 'UNVERIFIED', `no APK verification tools here (${relative(ROOT, tools.dir)} is missing or incomplete: run node android/setup-static-tools.mjs, no licence needed)`);
  record('aapt2-dump', 'UNVERIFIED', 'same reason; the binary-manifest parse above covers permissions, flags and origin independently');
}

const failed = results.filter((r) => r.status === 'FAIL');
mkdirSync(outDir, { recursive: true });
const summary = { at: new Date().toISOString(), apk: relative(ROOT, apk), sizeBytes: bytes.length, sha256, expectedOrigin: origin, results, pass: failed.length === 0, unverified: results.filter((r) => r.status === 'UNVERIFIED').map((r) => r.id) };
writeFileSync(join(outDir, `${basename(apk)}.static-check.json`), `${JSON.stringify(summary, null, 2)}\n`);
console.log(`${summary.pass ? 'PASS' : 'FAIL'} (${results.length} checks, ${failed.length} failed, ${summary.unverified.length} unverified) → ${relative(ROOT, join(outDir, `${basename(apk)}.static-check.json`))}`);
process.exit(summary.pass ? 0 : 1);
