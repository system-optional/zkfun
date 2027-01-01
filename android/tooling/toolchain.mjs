import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ANDROID_DIR = fileURLToPath(new URL('..', import.meta.url));
export const ROOT = resolve(ANDROID_DIR, '..');
export const LOCK = JSON.parse(readFileSync(join(ANDROID_DIR, 'tools.lock.json'), 'utf8'));

export function headlessChromium() {
  if (process.env.CHROMIUM_BIN) return process.env.CHROMIUM_BIN;
  const cache = join(homedir(), '.cache', 'ms-playwright');
  const dirs = existsSync(cache) ? readdirSync(cache).filter((d) => d.startsWith('chromium_headless_shell-')).sort().reverse() : [];
  for (const d of dirs) {
    const bin = join(cache, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
    if (existsSync(bin)) return bin;
  }
  throw new Error('No chrome-headless-shell in ~/.cache/ms-playwright (set CHROMIUM_BIN to a headless Chromium binary).');
}

export const DEFAULT_STATIC_TOOLS_DIR = join(ROOT, '.tmp-apk', 'static-tools');

export function staticToolPaths(dir = process.env.ZKFUN_APK_STATIC_TOOLS_DIR || DEFAULT_STATIC_TOOLS_DIR) {
  const root = resolve(dir);
  return {
    dir: root,
    downloads: join(root, 'downloads'),
    jdk: join(root, 'jdk', LOCK.jdk.dir),
    unpacked: join(root, 'root'),
    apksigner: join(root, 'bin', 'apksigner'),
    aapt2: join(root, 'bin', 'aapt2'),
    dx: join(root, 'bin', 'dx'),
    zipalign: join(root, 'bin', 'zipalign'),
    javac: join(root, 'jdk', LOCK.jdk.dir, 'bin', 'javac'),
    keytool: join(root, 'jdk', LOCK.jdk.dir, 'bin', 'keytool'),
    androidJar: join(root, 'root', 'usr', 'share', 'java', 'com.android.android-23.jar'),
  };
}

export function checkOssBuildTools(s) {
  const problems = checkStaticTools(s);
  for (const k of ['dx', 'zipalign', 'javac', 'keytool', 'androidJar']) if (!existsSync(s[k])) problems.push(`${k} missing (${s[k]})`);
  return problems;
}

export function checkStaticTools(s) {
  const problems = [];
  const release = join(s.jdk, 'release');
  if (!existsSync(release) || !readFileSync(release, 'utf8').includes('JAVA_RUNTIME_VERSION="17.0.20.1+1"')) problems.push(`Temurin JDK 17.0.20.1+1 missing at ${s.jdk}`);
  if (!existsSync(s.apksigner)) problems.push('apksigner wrapper missing');
  if (!existsSync(s.aapt2)) problems.push('aapt2 wrapper missing');
  return problems;
}

export function verificationTools(staticDir) {
  const s = staticToolPaths(staticDir);
  return { kind: 'static-oss', apksigner: s.apksigner, aapt2: s.aapt2, env: { ...process.env, JAVA_HOME: s.jdk }, problems: checkStaticTools(s), dir: s.dir };
}
