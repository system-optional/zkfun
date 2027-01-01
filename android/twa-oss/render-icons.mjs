#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { headlessChromium } from '../tooling/toolchain.mjs';
import { iconSvgs } from './icons.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const chrome = headlessChromium();
const work = mkdtempSync(join(tmpdir(), 'zkfun-icons-'));
const record = { renderedAt: new Date().toISOString(), renderer: chrome.replace(/^.*ms-playwright\//, 'ms-playwright/'), serifFont: spawnSync('fc-match', ['Georgia'], { encoding: 'utf8' }).stdout.trim() || 'unknown', icons: {} };
try {
  for (const icon of await iconSvgs()) {
    const html = join(work, `${icon.name}.html`);
    const png = join(work, `${icon.name}.png`);
    writeFileSync(html, `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:${icon.px}px;height:${icon.px}px;background:transparent;display:flex;align-items:center;justify-content:center;overflow:hidden}svg{display:block}</style></head><body>${icon.svg}</body></html>`);
    const r = spawnSync(chrome, ['--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--default-background-color=00000000',
      `--user-data-dir=${join(work, 'profile')}`, `--window-size=${icon.px},${icon.px}`, `--screenshot=${png}`, `file://${html}`], { encoding: 'utf8' });
    if (r.status !== 0 || !existsSync(png)) throw new Error(`render failed for ${icon.name}: ${r.stderr}`);
    const dest = join(HERE, 'res', icon.dir, `${icon.name}.png`);
    mkdirSync(join(HERE, 'res', icon.dir), { recursive: true });
    const bytes = readFileSync(png);
    writeFileSync(dest, bytes);
    record.icons[`${icon.dir}/${icon.name}.png`] = { px: icon.px, markPx: icon.markPx, svgSha256: sha256(icon.svg), pngSha256: sha256(bytes) };
    console.log(`${icon.dir}/${icon.name}.png  ${icon.px}x${icon.px}  ${sha256(bytes)}`);
  }
  writeFileSync(join(HERE, 'icons.json'), `${JSON.stringify(record, null, 2)}\n`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
