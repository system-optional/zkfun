#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { LOCK, checkOssBuildTools, staticToolPaths } from './tooling/toolchain.mjs';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const s = staticToolPaths(opt('--dir'));
for (const d of [s.dir, s.downloads, join(s.dir, 'jdk'), s.unpacked, join(s.dir, 'bin')]) mkdirSync(d, { recursive: true });

async function hashFile(file, algo) {
  const h = createHash(algo);
  await pipeline(createReadStream(file), h);
  return h.digest('hex');
}
async function download({ url, file, sha256, sha512, size }) {
  const dest = join(s.downloads, file);
  const [algo, want] = sha512 ? ['sha512', sha512] : ['sha256', sha256];
  if (existsSync(dest) && (await hashFile(dest, algo)) === want) return dest;
  console.log(`downloading ${file} (${(size / 1e6).toFixed(1)} MB)`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`download failed ${res.status} ${url}`);
  const tmp = `${dest}.part`;
  await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
  const got = await hashFile(tmp, algo);
  if (got !== want) { rmSync(tmp); throw new Error(`CHECKSUM MISMATCH for ${file}: ${algo} ${got}, expected ${want}. Nothing unpacked.`); }
  renameSync(tmp, dest);
  console.log(`  ${algo} OK`);
  return dest;
}
const run = (cmd, a) => { const r = spawnSync(cmd, a, { stdio: 'inherit' }); if (r.status !== 0) throw new Error(`${cmd} ${a.join(' ')} exited ${r.status}`); };

if (!existsSync(join(s.jdk, 'release'))) {
  const tar = await download(LOCK.jdk);
  const stage = mkdtempSync(join(s.dir, '.unpack-'));
  run('tar', ['-xzf', tar, '-C', stage]);
  renameSync(join(stage, LOCK.jdk.dir), s.jdk);
  rmSync(stage, { recursive: true, force: true });
}

for (const pkg of [...LOCK.staticVerificationTools.packages, ...LOCK.ossBuildTools.packages]) run('dpkg-deb', ['-x', await download(pkg), s.unpacked]);

const lib = join(s.unpacked, 'usr', 'lib', 'x86_64-linux-gnu', 'android');
const java = join(s.unpacked, 'usr', 'share', 'java');
writeFileSync(s.aapt2, `#!/bin/sh\n# zkfun APK tools (android/setup-static-tools.mjs): AOSP aapt2 2.19 with this folder's libraries only.\nLD_LIBRARY_PATH='${lib}' exec '${join(s.unpacked, 'usr', 'bin', 'aapt2')}' "$@"\n`);
writeFileSync(s.apksigner, `#!/bin/sh\n# zkfun APK tools (android/setup-static-tools.mjs): AOSP apksigner 31.0.2 on the pinned Temurin JDK 17.\nexec '${join(s.jdk, 'bin', 'java')}' -cp '${join(java, 'apksigner.jar')}:${join(java, 'apksig.jar')}' com.android.apksigner.ApkSignerTool "$@"\n`);
chmodSync(s.aapt2, 0o755);
chmodSync(s.apksigner, 0o755);
const zlib = join(s.unpacked, 'usr', 'lib');
writeFileSync(s.zipalign, `#!/bin/sh\n# zkfun APK tools (android/setup-static-tools.mjs): AOSP zipalign 10.0.0 with this folder's libraries only.\nLD_LIBRARY_PATH='${lib}:${zlib}' exec '${join(s.unpacked, 'usr', 'bin', 'zipalign')}' "$@"\n`);
writeFileSync(s.dx, `#!/bin/sh\n# zkfun APK tools (android/setup-static-tools.mjs): AOSP dx 10.0.0 on the pinned Temurin JDK 17.\nexec '${join(s.jdk, 'bin', 'java')}' -Xmx1g -cp '${join(java, 'com.android.dx-10.0.0.jar')}' com.android.dx.command.Main "$@"\n`);
for (const f of [s.zipalign, s.dx]) chmodSync(f, 0o755);

const problems = checkOssBuildTools(s);
const versions = {
  aapt2: spawnSync(s.aapt2, ['version'], { encoding: 'utf8' }).stdout.trim() || spawnSync(s.aapt2, ['version'], { encoding: 'utf8' }).stderr.trim(),
  apksigner: spawnSync(s.apksigner, ['version'], { encoding: 'utf8' }).stdout.trim(),
  java: spawnSync(join(s.jdk, 'bin', 'java'), ['-version'], { encoding: 'utf8' }).stderr.split('\n')[0],
  dx: (({ stdout, stderr }) => `${stdout}${stderr}`.trim())(spawnSync(s.dx, ['--version'], { encoding: 'utf8' })),
  zipalign: /Zip alignment utility/.test(spawnSync(s.zipalign, [], { encoding: 'utf8' }).stderr) ? 'zipalign 10.0.0 (runs)' : 'zipalign did not run',
};
const ok = problems.length === 0 && !!versions.apksigner && /aapt/i.test(versions.aapt2) && /dx version/i.test(versions.dx) && /runs/.test(versions.zipalign);
console.log(JSON.stringify({ ok, dir: s.dir, versions, problems }, null, 2));
process.exit(ok ? 0 : 1);
