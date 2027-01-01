#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { ROOT, checkOssBuildTools, staticToolPaths } from './tooling/toolchain.mjs';
import { readZip } from './tooling/zip.mjs';

const USAGE = `Usage: node android/verify-oss-build.mjs [--out <new folder>]

Builds a TEST version of the app (package fun.zkfun.testbuild, throwaway signing key under .tmp-apk/test-keystore, origin
https://test.zkfun.sns, site = the fixture android/fixtures/site so the recorded hash does not move when the real site is rebuilt)
and checks it. Never uses a release key; nothing is installed, published or uploaded. Needs the tools from
"node android/setup-static-tools.mjs" (open source, checksum-pinned, project-local; no licence, no account).
--out defaults to ./verify-out/<timestamp>; an --out folder that already holds a result is refused.

Checks:
  G0  open-source toolchain present and no Google licence file in it
  G1  clean build A (fresh work folder)
  G2  clean build B (different work folder): unsigned AND signed APK byte-identical to A
  G3  the unsigned content equals the RECORDED hash below (same inputs on any machine with the pinned tools = same bytes)
  G4  android/apk-static-check.mjs: manifest, permissions (INTERNET only), flags, origin, embedded domains, secret scan, apksigner
  G5  apksigner verify (minSdk and --min-sdk-version 24): "Verifies", v2 + v3 true, v1 false, certificate = the throwaway key
  G6  aapt2 dump badging/permissions: package, version, SDK 29/36, label, INTERNET only
  G7  tamper: a copy with one byte of classes.dex changed is refused
  G8  split signing: --unsigned build = the same unsigned bytes; --sign-apk with the same key = the same signed APK as A
  G9  no network during a build: every connect()/sendto() of a traced build (strace) is local; otherwise UNVERIFIED (never PASS)
  G10 app behaviour (static): one launcher activity; a VIEW filter for exactly the app's host; INTERNET only; the bundled site equals
      the fixture file for file; cleartext allowed only for localhost / 127.0.0.1; classes.dex has a WebView and no Custom Tabs /
      AndroidX / Google / OkHttp code and no JavaScript bridge
`;

const args = process.argv.slice(2);
const arg = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
if (args.includes('--help')) { console.log(USAGE); process.exit(0); }
const RECORDED = Object.freeze({ unsignedAlignedApkSha256: 'b0a25ace9e1429ddb16c4cf2a806fdc56f3262f2a85110dda85cb2a78323df82', packageId: 'fun.zkfun.testbuild', versionName: '0.0.1-test.4', versionCode: '4' });
const FIXTURE = join(ROOT, 'android', 'fixtures', 'site');
const BUILD_ARGS = ['--test', '--origin', 'https://test.zkfun.sns', '--version-name', RECORDED.versionName, '--version-code', RECORDED.versionCode, '--dist', FIXTURE];
const NAME = `zkfun-${RECORDED.packageId}-${RECORDED.versionName}.apk`;

const out = resolve(arg('--out') ?? join(ROOT, 'verify-out', new Date().toISOString().replace(/[:.]/g, '-')));
if (existsSync(join(out, 'verify-oss-build.json'))) { console.error(`REFUSED: ${out} already holds a result; pass a new --out folder.`); process.exit(2); }
mkdirSync(out, { recursive: true });
const t = staticToolPaths();
const results = [];
const record = (id, status, detail) => { results.push({ id, status, detail }); console.log(`${status.padEnd(10)} ${id}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`); };
const finish = () => {
  const pass = results.every((r) => r.status === 'PASS' || r.status === 'INFO');
  writeFileSync(join(out, 'verify-oss-build.json'), `${JSON.stringify({ tool: 'android/verify-oss-build.mjs', at: new Date().toISOString(), recorded: RECORDED, results, pass }, null, 2)}\n`);
  console.log(`\nAPK BUILD + VERIFICATION: ${pass ? 'PASS' : 'NOT PASS'} — ${join(out, 'verify-oss-build.json')}`);
  process.exit(pass ? 0 : 1);
};
const sha256 = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
const env = { ...process.env, JAVA_HOME: t.jdk };
const WORK = join(ROOT, '.tmp-apk', 'build-oss');
const build = (label, extra, { trace } = {}) => {
  const dir = join(out, label);
  const work = join(WORK, `verify-${label}`);
  rmSync(work, { recursive: true, force: true });
  const cmd = [join(ROOT, 'android/build-apk-oss.mjs'), ...extra, '--out', dir, '--work', work];
  const r = trace
    ? spawnSync('strace', ['-f', '-qq', '-e', 'trace=connect,sendto,sendmsg', '-o', join(out, `${label}.strace.txt`), process.execPath, ...cmd], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 })
    : spawnSync(process.execPath, cmd, { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
  writeFileSync(join(out, `${label}.log`), `${r.stdout}\n${r.stderr}`);
  const summary = existsSync(join(dir, 'build-summary.json')) ? JSON.parse(readFileSync(join(dir, 'build-summary.json'), 'utf8')) : null;
  return { r, dir, work, summary };
};

const problems = checkOssBuildTools(t);
if (problems.length) {
  record('G0-toolchain', 'UNVERIFIED', `open-source toolchain missing: ${problems.join('; ')}. Run once (no licence, no account): node android/setup-static-tools.mjs`);
  finish();
}
const licenceFiles = spawnSync('find', [t.dir, '-ipath', '*licenses*', '-name', 'android-sdk*'], { encoding: 'utf8' }).stdout.trim();
record('G0-toolchain', licenceFiles === '' ? 'PASS' : 'FAIL', { toolchain: t.dir, googleLicenceFiles: licenceFiles || 'none' });

const a = build('build-A', BUILD_ARGS);
record('G1-clean-build-A', a.r.status === 0 && a.summary?.packageId === RECORDED.packageId ? 'PASS' : 'FAIL', { exit: a.r.status, apkSha256: a.summary?.apkSha256, unsigned: a.summary?.unsignedAlignedApkSha256, bytes: a.summary?.apkBytes });
rmSync(a.work, { recursive: true, force: true });
const b = build('build-B', BUILD_ARGS);
const sameEntries = JSON.stringify(a.summary?.entries) === JSON.stringify(b.summary?.entries);
record('G2-clean-build-B-identical', b.r.status === 0 && a.summary && b.summary && a.summary.apkSha256 === b.summary.apkSha256 && a.summary.unsignedAlignedApkSha256 === b.summary.unsignedAlignedApkSha256 && sameEntries ? 'PASS' : 'FAIL',
  { signedA: a.summary?.apkSha256, signedB: b.summary?.apkSha256, unsignedA: a.summary?.unsignedAlignedApkSha256, unsignedB: b.summary?.unsignedAlignedApkSha256, sameEntries });
rmSync(b.work, { recursive: true, force: true });

record('G3-recorded-content', a.summary?.unsignedAlignedApkSha256 === RECORDED.unsignedAlignedApkSha256 ? 'PASS' : 'FAIL', { got: a.summary?.unsignedAlignedApkSha256, recorded: RECORDED.unsignedAlignedApkSha256 });

const APK = join(a.dir, NAME);
if (!existsSync(APK)) { record('G4..G8', 'FAIL', `no APK at ${APK}`); finish(); }
const st = spawnSync(process.execPath, [join(ROOT, 'android/apk-static-check.mjs'), '--apk', APK, '--origin', 'https://test.zkfun.sns', '--dist', FIXTURE, '--out', join(out, 'static')], { encoding: 'utf8', env });
writeFileSync(join(out, 'apk-static-check.log'), `${st.stdout}\n${st.stderr}`);
const sj = join(out, 'static', `${NAME}.static-check.json`);
const ss = existsSync(sj) ? JSON.parse(readFileSync(sj, 'utf8')) : null;
const kind = ss?.results?.find((r) => r.id === 'build-kind')?.detail ?? null;
record('G4-static-security-check', st.status === 0 && ss?.pass === true && (ss?.unverified ?? ['?']).length === 0 && /zkfun app/.test(kind ?? '') ? 'PASS' : 'FAIL',
  { exit: st.status, checks: ss?.results?.map((r) => `${r.status} ${r.id}`), buildKind: kind });

const v = spawnSync(t.apksigner, ['verify', '--verbose', '--print-certs', APK], { encoding: 'utf8', env });
const v24 = spawnSync(t.apksigner, ['verify', '--verbose', '--min-sdk-version', '24', APK], { encoding: 'utf8', env });
writeFileSync(join(out, `${NAME}.signature.txt`), `${v.stdout}\n# --min-sdk-version 24\n${v24.stdout}`);
const scheme = (txt, s) => new RegExp(`^Verified using ${s} scheme \\([^)]*\\): true$`, 'm').test(txt);
const cert = /Signer #1 certificate SHA-256 digest: ([0-9a-f]{64})/.exec(v.stdout)?.[1];
const wantCert = a.summary?.signingCertSha256?.replace(/:/g, '').toLowerCase();
const g5 = { verifies: /^Verifies$/m.test(v.stdout) && /^Verifies$/m.test(v24.stdout), v1: scheme(v24.stdout, 'v1'), v2: scheme(v24.stdout, 'v2'), v3: scheme(`${v.stdout}\n${v24.stdout}`, 'v3'), cert, throwaway: /THROWAWAY/.test(v.stdout) };
record('G5-apksigner', g5.verifies && !g5.v1 && g5.v2 && g5.v3 && cert === wantCert && g5.throwaway ? 'PASS' : 'FAIL', g5);

const badging = spawnSync(t.aapt2, ['dump', 'badging', APK], { encoding: 'utf8', env }).stdout;
const perms = spawnSync(t.aapt2, ['dump', 'permissions', APK], { encoding: 'utf8', env }).stdout;
writeFileSync(join(out, `${NAME}.badging.txt`), badging);
writeFileSync(join(out, `${NAME}.permissions.txt`), perms);
const g6 = {
  package: /package: name='([^']+)'/.exec(badging)?.[1], versionName: /versionName='([^']*)'/.exec(badging)?.[1], versionCode: /versionCode='(\d+)'/.exec(badging)?.[1],
  minSdk: /^(?:sdkVersion|minSdkVersion):'(\d+)'/m.exec(badging)?.[1], targetSdk: /^targetSdkVersion:'(\d+)'/m.exec(badging)?.[1], label: /^application-label:'([^']*)'/m.exec(badging)?.[1],
  usesPermission: [...badging.matchAll(/^uses-permission: name='([^']+)'/gm)].map((m) => m[1]), permissionsDump: perms.trim(),
};
record('G6-aapt2', g6.package === RECORDED.packageId && g6.versionName === RECORDED.versionName && g6.versionCode === RECORDED.versionCode && g6.minSdk === '29' && g6.targetSdk === '36' && g6.label === 'zkfun test build' && JSON.stringify(g6.usesPermission) === JSON.stringify(['android.permission.INTERNET']) && g6.permissionsDump === `package: ${RECORDED.packageId}\nuses-permission: name='android.permission.INTERNET'` ? 'PASS' : 'FAIL', g6);

const tampered = join(out, 'tampered-copy.apk');
copyFileSync(APK, tampered);
const buf = readFileSync(tampered);
const dex = readZip(buf).find((e) => e.name === 'classes.dex');
const at = dex.data.byteOffset + 200;
buf[at] ^= 0x01;
writeFileSync(tampered, buf);
const tv = spawnSync(t.apksigner, ['verify', tampered], { encoding: 'utf8', env });
record('G7-tamper-refused', tv.status !== 0 && /DOES NOT VERIFY/.test(`${tv.stdout}${tv.stderr}`) ? 'PASS' : 'FAIL', { exit: tv.status, message: `${tv.stdout}${tv.stderr}`.trim().split('\n').slice(0, 3).join(' / ') });
rmSync(tampered);

const u = build('build-unsigned', [...BUILD_ARGS, '--unsigned'], { trace: true });
const unsignedFile = join(u.dir, NAME.replace(/\.apk$/, '-unsigned.apk'));
const unsignedSame = existsSync(unsignedFile) && sha256(unsignedFile) === a.summary?.unsignedAlignedApkSha256;
const s = spawnSync(process.execPath, [join(ROOT, 'android/build-apk-oss.mjs'), '--test', '--sign-apk', unsignedFile, '--out', join(out, 'split-signed')], { encoding: 'utf8', env });
writeFileSync(join(out, 'split-signed.log'), `${s.stdout}\n${s.stderr}`);
const signedFile = existsSync(join(out, 'split-signed')) ? readdirSync(join(out, 'split-signed')).find((f) => f.endsWith('-signed.apk')) : undefined;
const splitSame = signedFile && sha256(join(out, 'split-signed', signedFile)) === a.summary?.apkSha256;
record('G8-split-signing', u.r.status === 0 && unsignedSame && s.status === 0 && splitSame ? 'PASS' : 'FAIL', { unsignedSameAsA: unsignedSame, signedLaterSameAsA: Boolean(splitSame), signedFile: signedFile ?? null });
rmSync(u.work, { recursive: true, force: true });

const traceFile = join(out, 'build-unsigned.strace.txt');
if (!existsSync(traceFile) || u.r.error) {
  record('G9-no-network', 'UNVERIFIED', 'strace not available here; the build code makes no network call (no fetch/http in android/build-apk-oss.mjs or its helpers)');
} else {
  const lines = readFileSync(traceFile, 'utf8').split('\n').filter((l) => /\b(connect|sendto|sendmsg)\(/.test(l));
  const remote = lines.filter((l) => /sa_family=AF_INET6?\b/.test(l));
  record('G9-no-network', remote.length === 0 ? 'PASS' : 'FAIL', { tracedCalls: lines.length, nonLocal: remote.slice(0, 5), localTargets: [...new Set(lines.map((l) => /sun_path="([^"]*)"/.exec(l)?.[1]).filter(Boolean))] });
}
{
  const unzipP = (e) => spawnSync('unzip', ['-p', APK, e], { maxBuffer: 64 * 1024 * 1024 }).stdout;
  const xml = spawnSync(t.aapt2, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', APK], { encoding: 'utf8', env }).stdout;
  writeFileSync(join(out, `${NAME}.manifest-xmltree.txt`), xml);
  const nsc = spawnSync(t.aapt2, ['dump', 'xmltree', '--file', 'res/xml/network_security_config.xml', APK], { encoding: 'utf8', env }).stdout;
  writeFileSync(join(out, `${NAME}.network-security-config.txt`), nsc);
  const dexText = unzipP('classes.dex').toString('latin1');
  const hosts = [...xml.matchAll(/A: [^\n]*:host\([^)]*\)="([^"]*)"/g)].map((m) => m[1]);
  const forbidden = ['androidx/', 'CustomTabsService', 'okhttp', 'com/google/', 'addJavascriptInterface', 'setJavaScriptInterface', 'java/net/Socket'].filter((x) => dexText.includes(x));
  const bundled = spawnSync('unzip', ['-Z1', APK], { encoding: 'utf8' }).stdout.split('\n').filter((e) => e.startsWith('assets/site/')).map((e) => e.slice('assets/site/'.length)).sort();
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)).map((f) => `${e.name}/${f}`) : [e.name]));
  const fixtureFiles = walk(FIXTURE).sort();
  const sameBytes = fixtureFiles.every((f) => bundled.includes(f) && spawnSync('unzip', ['-p', APK, `assets/site/${f}`], { maxBuffer: 1 << 24 }).stdout.equals(readFileSync(join(FIXTURE, f))));
  const nscDomains = [...nsc.matchAll(/T: '([^']*)'/g)].map((m) => m[1]);
  const g10 = {
    launcherCount: (xml.match(/^\s*A: .*="android\.intent\.category\.LAUNCHER"/gm) || []).length, viewHosts: hosts, forbiddenInDex: forbidden,
    hasWebView: dexText.includes('android/webkit/WebView'), hasInternet: /android\.permission\.INTERNET/.test(xml), noUsesCleartextTraffic: !/usesCleartextTraffic/.test(xml),
    networkSecurityConfigAttribute: /networkSecurityConfig\(0x01010527\)=@0x/.test(xml),
    dataExtractionRules: /dataExtractionRules\(0x0101063e\)=@0x/.test(xml), taskAffinityEmpty: /taskAffinity\(0x01010012\)=""/.test(xml), metricsOptOut: /android\.webkit\.WebView\.MetricsOptOut/.test(xml) && /value\(0x01010024\)=true/.test(xml),
    safeBrowsingOff: /WebView\.EnableSafeBrowsing[^\n]*\n[^\n]*value\(0x01010024\)=false/.test(xml),
    nscCleartext: { base: /<?E: base-config[^\n]*\n\s*A: cleartextTrafficPermitted=false/.test(nsc), localDomains: nscDomains, onlyDomainConfigIsTrue: (nsc.match(/cleartextTrafficPermitted=true/g) || []).length === 1 },
    bundledFiles: bundled.length, bundledEqualsFixture: JSON.stringify(bundled) === JSON.stringify(fixtureFiles) && sameBytes, hasSiteConfig: unzipP('assets/zkfun-site.json').length > 0,
  };
  record('G10-app-behaviour', g10.launcherCount === 1 && g10.viewHosts.length === 1 && g10.viewHosts[0] === 'test.zkfun.sns' && g10.forbiddenInDex.length === 0 && g10.hasWebView && g10.hasInternet && g10.noUsesCleartextTraffic
    && g10.networkSecurityConfigAttribute && g10.dataExtractionRules && g10.taskAffinityEmpty && g10.metricsOptOut && g10.safeBrowsingOff && g10.nscCleartext.base && JSON.stringify(g10.nscCleartext.localDomains) === JSON.stringify(['localhost', '127.0.0.1']) && g10.nscCleartext.onlyDomainConfigIsTrue
    && g10.bundledEqualsFixture && g10.hasSiteConfig ? 'PASS' : 'FAIL', g10);
}
finish();
