#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { inflateRawSync } from 'node:zlib';

import { base58Address, isUsableEd25519PublicKey } from './tooling/ed25519-key.mjs';
import { ANDROID_DIR, LOCK, ROOT, checkOssBuildTools, staticToolPaths } from './tooling/toolchain.mjs';
import { readZip, storedEntry, writeZip } from './tooling/zip.mjs';
import { networkSecurityConfigStub, siteConfigText, siteFileRecords } from './tooling/site-bundle.mjs';
import { iconSvgs } from './twa-oss/icons.mjs';

const USAGE = `Usage: node android/build-apk-oss.mjs [options]

Release build (unsigned, then signed on another machine so the key never touches the build machine):
  node android/build-apk-oss.mjs --unsigned --origin https://zkfun.sns --package-id <id> --version-name 1.0.0 --version-code 1 \\
       --publisher <base58 public key> --sequence <n> [--dist <site build dir, default ./dist>] --out <new dir>
  ZKFUN_KEYSTORE_PASSWORD=... ZKFUN_KEY_PASSWORD=... \\
  node android/build-apk-oss.mjs --sign-apk <unsigned.apk> --package-id <id> --keystore <file> --key-alias <alias> --out <new dir>

Release build signed in one step: the same options as --unsigned, plus --keystore <file> --key-alias <alias> (instead of --unsigned).
  The keystore must be outside the project folder and outside the output folder. Passwords come only from the two environment
  variables above, never from the command line.

Test build (throwaway key, test package id fun.zkfun.testbuild, cannot be mistaken for a release):
  node android/build-apk-oss.mjs --test --origin https://test.zkfun.sns --version-name 0.0.1-test.1 --version-code 1 [--dist <dir>] [--out <new dir>]
  Add --debuggable for an emulator-only test build.

Options:
  --origin <https://host>   the site's bare origin (required, except with --sign-apk)
  --package-id <id>         Android application id (required for a release build)
  --version-name <text>     letters, digits and . + - only
  --version-code <integer>  1..2100000000; must grow with every release
  --publisher <base58>      public key whose signature the app requires on site updates (required for a release build)
  --sequence <integer>      sequence number of the bundled site (required for a release build)
  --bundled-record <id[/path]>  Arweave id of the published site bundled in this APK
  --sns-name <name>.sns     test builds only: the name the app looks up
  --start-path <path>       page to open, default /
  --dist <dir>              site build output to bundle, default ./dist
  --out <dir>               output folder; must be new or empty
  --work <dir>              scratch folder, must be inside .tmp-apk
  --unsigned | --sign-apk <apk> | --keystore <file> | --key-alias <alias> | --test | --debuggable | --help
`;

const TEST_PACKAGE_ID = 'fun.zkfun.testbuild';
const TEST_APP_NAME = 'zkfun test build';
const RELEASE_APP_NAME = 'zkfun';
const MIN_SDK = 29;
const TARGET_SDK = 36;
const TMP_APK = join(ROOT, '.tmp-apk');
const SRC = join(ANDROID_DIR, 'twa-oss');

const argv = process.argv.slice(2);
const VALUE_OPTS = ['--origin', '--version-name', '--version-code', '--keystore', '--key-alias', '--package-id', '--out', '--start-path', '--sign-apk', '--work', '--dist', '--publisher', '--bundled-record', '--sns-name', '--sequence'];
const flags = new Set(argv.filter((a) => a.startsWith('--') && !VALUE_OPTS.includes(a)));
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
function fail(msg) { console.error(`REFUSED: ${msg}`); process.exit(2); }
if (flags.has('--help')) { console.log(USAGE); process.exit(0); }
for (const f of flags) if (!['--test', '--unsigned', '--debuggable', '--help'].includes(f)) fail(`unknown option ${f} (see --help)`);

const TEST = flags.has('--test');
const UNSIGNED = flags.has('--unsigned');
const DEBUGGABLE = flags.has('--debuggable');
if (DEBUGGABLE && !TEST) fail('--debuggable is only allowed together with --test (a release build is never debuggable)');
const SIGN_APK = opt('--sign-apk');
let publisher = '', bundledRecord = '', snsName = '';
let sequence = 0;
const packageId = TEST ? (opt('--package-id') ?? TEST_PACKAGE_ID) : opt('--package-id');
const keyAlias = opt('--key-alias') ?? (TEST ? 'zkfun-test-throwaway' : undefined);
const inside = (child, parent) => { const c = resolve(child); const p = resolve(parent); return c === p || c.startsWith(p + sep); };
const realOrResolved = (f) => { try { return realpathSync(f); } catch { return resolve(f); } };

if (!packageId) fail('--package-id is required for a release build (freeze it first)');
if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(packageId)) fail(`package id "${packageId}" is not a valid Android application id`);
if (TEST && packageId !== TEST_PACKAGE_ID) fail(`--test always uses the test package id ${TEST_PACKAGE_ID}`);
if (!TEST && /test/i.test(packageId)) fail('a release package id must not contain "test" (that id is reserved for test builds)');
if (UNSIGNED && SIGN_APK) fail('use either --unsigned or --sign-apk, not both');

let origin, host, startPath, versionName, versionCode, distDir;
if (!SIGN_APK) {
  const o = opt('--origin');
  if (!o) fail('--origin https://<host> is required');
  let u;
  try { u = new URL(o); } catch { fail(`--origin "${o}" is not a URL`); }
  if (u.protocol !== 'https:') fail('--origin must be https:// (the app serves its bundled site at https://<name>.sns)');
  if (u.port || u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) fail('--origin must be a bare origin: https://host (no port, path, query or login)');
  origin = u.origin; host = u.hostname;
  const testLike = /(^|[.-])(test|staging|stage|dev)([.-]|$)|\.invalid$|\.test$|\.localhost$|\.example$|\.trycloudflare\.com$/i.test(host) || /test/i.test(host);
  if (TEST && !testLike) fail(`a test build must point at a host that is obviously not production (contains "test"/"staging", ends in .invalid/.test, or is a temporary *.trycloudflare.com test tunnel); got ${host}`);
  if (!TEST && (testLike || host === 'localhost' || /^[\d.]+$/.test(host) || host.includes(':'))) fail(`a release build must point at the frozen production host, not ${host}`);
  startPath = opt('--start-path') ?? '/';
  if (!/^\/[\x21-\x7e]*$/.test(startPath) || /["\\<>&']/.test(startPath)) fail('--start-path must start with / and contain only plain URL characters');
  distDir = resolve(opt('--dist') ?? join(ROOT, 'dist'));
  versionName = opt('--version-name');
  versionCode = Number(opt('--version-code'));
  if (!versionName || !/^[0-9A-Za-z.+-]+$/.test(versionName)) fail('--version-name is required (letters, digits, . + -)');
  if (!Number.isInteger(versionCode) || versionCode < 1 || versionCode > 2100000000) fail('--version-code must be an integer 1..2100000000 and must grow with every release');
  if (TEST && !/test/i.test(versionName)) fail('a test build version name must contain "test", e.g. 0.0.1-test.1');
  if (!TEST && /test/i.test(versionName)) fail('a release version name must not contain "test"');
  publisher = opt('--publisher') ?? '';
  if (!publisher && !TEST) fail('--publisher <base58 public key of the zkfun deploy wallet> is required for a release build (the app only accepts site updates signed by it)');
  if (publisher) {
    const key = base58Address(publisher);
    if (!key) fail('--publisher must be a base58 Solana public key (32 bytes)');
    if (!isUsableEd25519PublicKey(key)) fail('--publisher is not a usable key: it is not a point on the ed25519 curve, or it is a small-order point (such as the all-zero System Program address 111...1), which would let anyone forge site updates');
  }
  if (opt('--sequence') === undefined && !TEST) fail('--sequence <integer> is required for a release build (the sequence number of the bundled site; the upload must use a higher one)');
  sequence = opt('--sequence') === undefined ? 0 : Number(opt('--sequence'));
  if (!Number.isSafeInteger(sequence) || sequence < 0) fail('--sequence must be a non-negative integer');
  snsName = opt('--sns-name') ?? host;
  if (opt('--sns-name') && !TEST) fail('--sns-name is only for --test builds (a release looks up its own origin name)');
  if (!/^([a-z0-9_-]{1,63}\.){1,2}sns$/.test(snsName)) fail('--sns-name must be a plain ascii .sns name');
  bundledRecord = opt('--bundled-record') ?? '';
  if (bundledRecord && !/^[A-Za-z0-9_-]{43}(\/[\x21-\x7e]+)?$/.test(bundledRecord)) fail('--bundled-record must be "<43-char Arweave id>[/path]" (the id of the site bundled in this APK)');
}

const t = staticToolPaths();
const toolProblems = checkOssBuildTools(t);
if (toolProblems.length) fail(`open-source build tools are missing:\n- ${toolProblems.join('\n- ')}\nRun once (no licence, no account, ~240 MB): node android/setup-static-tools.mjs`);
const env = { PATH: process.env.PATH, HOME: process.env.HOME, JAVA_HOME: t.jdk, LC_ALL: 'C', TZ: 'UTC', SOURCE_DATE_EPOCH: '347155200' };

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.status !== 0) throw new Error(`${basename(cmd)} ${args.join(' ')} exited ${r.status}\n${r.stdout ?? ''}${r.stderr ?? ''}`);
  return `${r.stdout ?? ''}${r.stderr ?? ''}`;
}
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const sha256File = (f) => sha256(readFileSync(f));

let keystore, ksPass, keyPass;
if (!UNSIGNED) {
  keystore = opt('--keystore') ?? (TEST ? join(TMP_APK, 'test-keystore', 'zkfun-test-THROWAWAY.p12') : undefined);
  if (!keystore) fail('--keystore is required (or use --unsigned and sign later on the offline machine with --sign-apk)');
  keystore = resolve(keystore);
  const real = realOrResolved(keystore);
  if (TEST) {
    if (!inside(real, TMP_APK)) fail(`the test build's throwaway keystore must live under ${TMP_APK} (never a real key)`);
    const pwFile = join(TMP_APK, 'test-keystore', 'THROWAWAY-PASSWORD.txt');
    if (!existsSync(keystore)) {
      mkdirSync(join(TMP_APK, 'test-keystore'), { recursive: true });
      const pw = randomBytes(18).toString('hex');
      writeFileSync(pwFile, `${pw}\n`, { mode: 0o600 });
      console.log(`Creating a THROWAWAY test signing key: ${keystore}`);
      run(t.keytool, ['-genkeypair', '-keystore', keystore, '-storetype', 'PKCS12', '-alias', keyAlias, '-keyalg', 'RSA', '-keysize', '3072',
        '-validity', '3650', '-dname', 'CN=zkfun test build THROWAWAY KEY, O=TEST ONLY - NOT A RELEASE KEY', '-storepass:env', 'ZKFUN_KS_PASS', '-keypass:env', 'ZKFUN_KS_PASS'],
      { env: { ...env, ZKFUN_KS_PASS: pw } });
    }
    if (!existsSync(pwFile)) fail(`throwaway keystore exists but ${pwFile} is missing; delete the keystore to recreate both`);
    ksPass = keyPass = readFileSync(pwFile, 'utf8').trim();
  } else {
    if (inside(real, ROOT)) fail(`the signing key must not be inside the project folder (${ROOT}); keep it on offline media`);
    if (!existsSync(keystore)) fail(`keystore not found: ${keystore}`);
    ksPass = process.env.ZKFUN_KEYSTORE_PASSWORD; keyPass = process.env.ZKFUN_KEY_PASSWORD;
    if (!ksPass || !keyPass) fail('set ZKFUN_KEYSTORE_PASSWORD and ZKFUN_KEY_PASSWORD in the environment (they are never passed on a command line)');
  }
}

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
const outDir = resolve(opt('--out') ?? join(TMP_APK, 'out-oss', `${packageId}-${versionName ?? 'signed'}-${stamp}`));
if (existsSync(outDir) && readdirSync(outDir).length) fail(`output folder ${outDir} is not empty (choose a new one)`);
if (!UNSIGNED && !TEST && inside(realOrResolved(keystore), outDir)) fail(`the signing key must not be inside the output folder (${outDir})`);
mkdirSync(outDir, { recursive: true });
const logLines = [];
const log = (s = '') => { console.log(s); logLines.push(s); };

function sign(unsignedApk, signedApk) {
  run(t.apksigner, ['sign', '--ks', keystore, '--ks-key-alias', keyAlias, '--ks-pass', 'env:ZKFUN_KS_PASS', '--key-pass', 'env:ZKFUN_KEY_PASS',
    '--min-sdk-version', String(MIN_SDK), '--v1-signing-enabled', 'false', '--v2-signing-enabled', 'true', '--v3-signing-enabled', 'true', '--v4-signing-enabled', 'false',
    '--out', signedApk, unsignedApk], { env: { ...env, ZKFUN_KS_PASS: ksPass, ZKFUN_KEY_PASS: keyPass } });
}
function analyse(apk, signed) {
  const badging = run(t.aapt2, ['dump', 'badging', apk]);
  const permissions = run(t.aapt2, ['dump', 'permissions', apk]);
  const certs = signed ? [
    "# apksigner verify --verbose --print-certs (as for the APK's own minSdk)",
    run(t.apksigner, ['verify', '--verbose', '--print-certs', apk]),
    '# apksigner verify --verbose --min-sdk-version 24 (lists every signature scheme present)',
    run(t.apksigner, ['verify', '--verbose', '--min-sdk-version', '24', apk]),
  ].join('\n') : null;
  const certSha = certs ? (certs.match(/Signer #1 certificate SHA-256 digest: ([0-9a-f]{64})/) || [])[1] : undefined;
  return {
    badging, permissions, certs,
    packageId: badging.match(/package: name='([^']+)'/)?.[1], versionCode: badging.match(/versionCode='(\d+)'/)?.[1], versionName: badging.match(/versionName='([^']*)'/)?.[1],
    minSdk: (badging.match(/^(?:sdkVersion|minSdkVersion):'(\d+)'/m) || [])[1], targetSdk: (badging.match(/^targetSdkVersion:'(\d+)'/m) || [])[1],
    label: (badging.match(/^application-label:'([^']*)'/m) || [])[1],
    usesPermissions: [...badging.matchAll(/^uses-permission: name='([^']+)'/gm)].map((m) => m[1]),
    declaredPermissions: [...permissions.matchAll(/^permission: (\S+)/gm)].map((m) => m[1]),
    schemes: certs ? [...certs.slice(certs.indexOf('--min-sdk-version 24')).matchAll(/^Verified using (v[\d.]+ scheme[^:]*): (true|false)/gm)].map((m) => `${m[1]}=${m[2]}`) : undefined,
    certSha256Colon: certSha ? certSha.toUpperCase().match(/../g).join(':') : undefined,
    certSubject: certs ? (certs.match(/Signer #1 certificate DN: (.*)/) || [])[1] : undefined,
  };
}
const fill = (text, values) => text.replace(/\{\{(\w+)\}\}/g, (_, k) => { if (!(k in values)) throw new Error(`unknown placeholder ${k}`); return values[k]; });
const xmlText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '\\"').replace(/'/g, "\\'");
function listFiles(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const f = join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(f)); else out.push(f);
  }
  return out;
}

const started = Date.now();
const work = resolve(opt('--work') ?? join(TMP_APK, 'build-oss', packageId));
if (!inside(work, TMP_APK)) fail(`--work must be inside ${TMP_APK}`);
const summary = { kind: TEST ? 'test build (throwaway key, not a release)' : (UNSIGNED ? 'unsigned release build' : 'release build'), builder: 'android/build-apk-oss.mjs', builtAt: new Date().toISOString() };
let finalApk, unsignedSha, siteFiles;
try {
  if (SIGN_APK) {
    const src = resolve(SIGN_APK);
    if (!existsSync(src)) fail(`--sign-apk file not found: ${src}`);
    const pre = run(t.aapt2, ['dump', 'packagename', src]).trim();
    if (pre !== packageId) fail(`APK package id is ${pre}, expected --package-id ${packageId}`);
    run(t.zipalign, ['-c', '4', src]);
    finalApk = join(outDir, basename(src).replace(/(-unsigned)?(\.apk)$/, '-signed$2'));
    unsignedSha = sha256File(src);
    sign(src, finalApk);
  } else {
    const iconRecord = JSON.parse(readFileSync(join(SRC, 'icons.json'), 'utf8'));
    for (const icon of await iconSvgs()) {
      const rec = iconRecord.icons[`${icon.dir}/${icon.name}.png`];
      if (!rec || rec.svgSha256 !== sha256(icon.svg)) fail(`the logo in src/app/brand.ts changed since the launcher icons were rendered: run node android/twa-oss/render-icons.mjs, review the PNGs, then build again`);
      if (sha256File(join(SRC, 'res', icon.dir, `${icon.name}.png`)) !== rec.pngSha256) fail(`icon ${icon.dir}/${icon.name}.png differs from android/twa-oss/icons.json (re-render it)`);
    }
    rmSync(work, { recursive: true, force: true });
    for (const d of ['java', 'res', 'flat', 'classes', 'dex']) mkdirSync(join(work, d), { recursive: true });
    const appName = TEST ? TEST_APP_NAME : RELEASE_APP_NAME;
    const startUrl = `${origin}${startPath}`;

    writeFileSync(join(work, 'AndroidManifest.xml'), fill(readFileSync(join(SRC, 'AndroidManifest.template.xml'), 'utf8'), { PACKAGE_ID: packageId, HOST: host }));
    cpSync(join(SRC, 'res'), join(work, 'res'), { recursive: true });
    rmSync(join(work, 'res', 'values', 'strings.template.xml'));
    writeFileSync(join(work, 'res', 'values', 'strings.xml'), fill(readFileSync(join(SRC, 'res', 'values', 'strings.template.xml'), 'utf8'), { APP_NAME: xmlText(appName) }));
    cpSync(join(SRC, 'java'), join(work, 'java'), { recursive: true });
    rmSync(join(work, 'java', 'fun', 'zkfun', 'app', 'Config.template.java'));
    siteFiles = siteFileRecords(distDir);
    const bundleKey = `${versionCode}:${sha256(JSON.stringify(siteFiles))}`;
    writeFileSync(join(work, 'java', 'fun', 'zkfun', 'app', 'Config.java'), fill(readFileSync(join(SRC, 'java', 'fun', 'zkfun', 'app', 'Config.template.java'), 'utf8'), {
      ORIGIN_JAVA: JSON.stringify(origin), HOST_JAVA: JSON.stringify(host), START_URL_JAVA: JSON.stringify(startUrl),
      SNS_NAME_JAVA: JSON.stringify(snsName), PUBLISHER_JAVA: JSON.stringify(publisher), BUNDLED_SEQUENCE_JAVA: String(sequence), BUNDLED_RECORD_JAVA: JSON.stringify(bundledRecord), BUNDLE_KEY_JAVA: JSON.stringify(bundleKey),
    }));
    for (const f of siteFiles) {
      mkdirSync(dirname(join(work, 'assets', 'site', f.path)), { recursive: true });
      copyFileSync(join(distDir, f.path), join(work, 'assets', 'site', f.path));
    }
    writeFileSync(join(work, 'assets', 'zkfun-site.json'), siteConfigText(distDir, { sequence, origin }));
    const attrStub = networkSecurityConfigStub(t.aapt2, join(work, 'nsc-stub'), env);
    log('[1/5] javac');
    const javaFiles = listFiles(join(work, 'java')).filter((f) => f.endsWith('.java'));
    run(t.javac, ['-source', '8', '-target', '8', '-bootclasspath', t.androidJar, '-encoding', 'UTF-8', '-implicit:none', '-Xlint:-options', '-d', join(work, 'classes'), ...javaFiles]);
    log('[2/5] dx');
    run(t.dx, ['--dex', `--output=${join(work, 'dex', 'classes.dex')}`, join(work, 'classes')]);
    log('[3/5] aapt2 compile + link');
    for (const f of listFiles(join(work, 'res'))) run(t.aapt2, ['compile', '--no-crunch', '-o', join(work, 'flat'), f]);
    const flats = readdirSync(join(work, 'flat')).sort().map((f) => join(work, 'flat', f));
    run(t.aapt2, ['link', '-I', t.androidJar, '-I', attrStub, '-A', join(work, 'assets'), '--manifest', join(work, 'AndroidManifest.xml'), '--min-sdk-version', String(MIN_SDK), '--target-sdk-version', String(TARGET_SDK),
      '--version-code', String(versionCode), '--version-name', versionName, '--no-auto-version', ...(DEBUGGABLE ? ['--debug-mode'] : []), '-o', join(work, 'resources.apk'), ...flats]);
    log('[4/5] assemble (deterministic ZIP) + zipalign');
    const linked = readZip(readFileSync(join(work, 'resources.apk')));
    const raw = (e) => (e.method === 0 ? Buffer.from(e.data) : e.method === 8 ? inflateRawSync(e.data) : (() => { throw new Error(`unsupported compression ${e.method} in ${e.name}`); })());
    const sorted = [...linked].sort((a, b) => (a.name === 'AndroidManifest.xml' ? -1 : b.name === 'AndroidManifest.xml' ? 1 : a.name < b.name ? -1 : 1));
    const entries = [...sorted.map((e) => storedEntry(e.name, raw(e))), storedEntry('classes.dex', readFileSync(join(work, 'dex', 'classes.dex')))];
    writeFileSync(join(work, 'unaligned.apk'), writeZip(entries));
    const aligned = join(work, 'app-release-unsigned-aligned.apk');
    run(t.zipalign, ['-f', '4', join(work, 'unaligned.apk'), aligned]);
    run(t.zipalign, ['-c', '4', aligned]);
    unsignedSha = sha256File(aligned);
    summary.entries = entries.map((e) => ({ name: e.name, bytes: e.size, sha256: sha256(e.data) }));
    summary.sourceSha256 = Object.fromEntries(listFiles(SRC).filter((f) => !f.endsWith('.mjs')).map((f) => [relative(ANDROID_DIR, f), sha256File(f)]));
    summary.toolchain = {
      googleComponents: 'none (no Google SDK package, sdkmanager, licence acceptance, Gradle, Maven download or account)',
      jdk: LOCK.jdk.name,
      ubuntuPackages: [...LOCK.ossBuildTools.packages, ...LOCK.staticVerificationTools.packages].map((p) => p.file),
      minSdk: MIN_SDK, targetSdk: TARGET_SDK, compileAgainst: 'android.jar API 23 (AOSP source build, Ubuntu libandroid-23-java)',
    };
    const base = `zkfun-${packageId}-${versionName}`;
    if (UNSIGNED) {
      finalApk = join(outDir, `${base}-unsigned.apk`);
      copyFileSync(aligned, finalApk);
    } else {
      log('[5/5] apksigner sign (passwords from environment variables)');
      finalApk = join(outDir, `${base}.apk`);
      sign(aligned, finalApk);
    }
    writeFileSync(join(outDir, 'build-inputs.json'), `${JSON.stringify({ origin, host, startUrl, distDir, site: siteFiles, snsName, sequence, publisher: publisher || null, bundledRecord: bundledRecord || null, packageId, appName, versionName, versionCode, minSdk: MIN_SDK, targetSdk: TARGET_SDK }, null, 2)}\n`);
  }

  const a = analyse(finalApk, !UNSIGNED);
  const apkSha = sha256File(finalApk);
  const size = statSync(finalApk).size;
  const name = basename(finalApk);
  writeFileSync(join(outDir, `${name}.sha256`), `${apkSha}  ${name}\n`);
  writeFileSync(join(outDir, `${name}.badging.txt`), a.badging);
  writeFileSync(join(outDir, `${name}.permissions.txt`), a.permissions);
  if (a.certs) writeFileSync(join(outDir, `${name}.signature.txt`), a.certs);
  if (a.packageId !== packageId) throw new Error(`built APK has package id ${a.packageId}, expected ${packageId}`);
  Object.assign(summary, {
    apk: name, apkSha256: apkSha, apkBytes: size, unsignedAlignedApkSha256: unsignedSha,
    packageId: a.packageId, appLabel: a.label, versionName: a.versionName, versionCode: a.versionCode, minSdk: a.minSdk, targetSdk: a.targetSdk,
    usesPermissions: a.usesPermissions, declaredPermissions: a.declaredPermissions,
    signed: !UNSIGNED, signatureSchemes: a.schemes, signingCertSha256: a.certSha256Colon, signingCertSubject: a.certSubject,
    origin, startUrl: origin ? `${origin}${startPath}` : undefined,
    behaviour: origin ? `standalone: one WebView serves ${siteFiles ? siteFiles.length : 'the'} bundled site files at ${origin}${startPath} (no browser needed); other origins never load in it` : undefined,
    siteFiles: siteFiles ? siteFiles.length : undefined,
    seconds: Math.round((Date.now() - started) / 1000),
  });
  writeFileSync(join(outDir, 'build-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  log('');
  log(`== ${summary.kind} — built without Google's SDK ==`);
  log(`APK            ${join(outDir, name)}`);
  log(`SHA-256        ${apkSha}`);
  log(`unsigned       ${unsignedSha} (aligned content before signing)`);
  log(`size           ${size} bytes (${(size / 1024).toFixed(1)} KiB)`);
  log(`package id     ${a.packageId}    label: ${a.label}`);
  log(`version        ${a.versionName} (code ${a.versionCode})`);
  log(`min / target   SDK ${a.minSdk} / ${a.targetSdk}`);
  log(`permissions    ${a.usesPermissions.length ? a.usesPermissions.join(', ') : '(none requested)'}`);
  if (a.certs) log(`signing cert   SHA-256 ${a.certSha256Colon}\n               ${a.certSubject}\n               ${a.schemes.join(', ')}`);
  if (origin) log(`opens          ${origin}${startPath}`);
  log(`outputs        ${outDir}`);
  writeFileSync(join(outDir, 'build-console-summary.txt'), `${logLines.join('\n')}\n`);
} catch (e) {
  writeFileSync(join(outDir, 'BUILD-FAILED.txt'), `${e.stack ?? e}\n`);
  console.error(`\nBUILD FAILED: ${e.message}\n(kept: ${outDir}/BUILD-FAILED.txt and the work folder ${work})`);
  process.exit(1);
}
