import { readFileSync } from 'node:fs';

import react from '@vitejs/plugin-react';
import { loadEnv, type Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

import { chartLogoStyleText, metaCsp, mwaModalStyleTexts, mwaStyleAttributeValues, sha256Source } from './deploy/security-headers.mjs';
import { faviconDataUri, markSvg } from './src/app/brand';
import { releaseFeeAccountProblems, releasePolicyProblems, releaseProblems, resolveBuildEnv } from './src/release/guard';
import { MAINNET_RELEASE_SETTINGS } from './src/release/mainnet-settings';

export function rootRelativeEntryLoader(html: string): string {
  const scripts = [...html.matchAll(/<script type="module" crossorigin src="\.\/(assets\/[A-Za-z0-9_.-]+\.js)"><\/script>\s*/g)];
  if (scripts.length !== 1) throw new Error(`expected exactly one built module entry script, found ${scripts.length}`);
  if (/<(?:link|script)[^>]+(?:href|src)="\.\//.test(html.replace(scripts[0]![0], ''))) {
    throw new Error('unexpected relative asset tag; extend the root loader before shipping it');
  }
  const asset = JSON.stringify(scripts[0]![1]);
  const loader =
    `<script>(function(){if(typeof window!=='undefined'&&window.top!==window.self){document.addEventListener('DOMContentLoaded',function(){document.body.textContent='zkfun cannot be shown inside another website. Open it directly in its own tab.';});return;}var p=location.pathname;var m=p.match(/^(.*\\/)(?:token\\/[^/]*|docs\\/[a-z]+|terminal|launch|trenches|trending|positions|launches|verify|stats|docs|privacy|faq|network|dev)\\/?$/);` +
    `var a=m?null:p.match(/^(.*\\/[A-Za-z0-9_-]{43})$/);` +
    `var root=m?m[1]:a?a[1]+'/':p.replace(/[^/]*$/,'');var s=document.createElement('script');s.type='module';s.crossOrigin='';` +
    `s.src=root+${asset};document.head.appendChild(s);})();</script>\n`;
  return html.replace(scripts[0]![0], loader);
}

const rootRelativeEntry: Plugin = {
  name: 'zkfun-root-relative-entry',
  apply: 'build',
  enforce: 'post',
  transformIndexHtml: { order: 'post', handler: (html) => rootRelativeEntryLoader(html) },
};

export function securityMeta(html: string, bundleCode: string): string {
  const scriptHashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => sha256Source(m[1]!));
  if (scriptHashes.length !== 1) throw new Error(`expected exactly one inline script (the entry loader), found ${scriptHashes.length}`);
  if (/<style[\s>]|\sstyle="/.test(html)) throw new Error('index.html has inline styles; the CSP allows none');
  const logo = chartLogoStyleText(bundleCode);
  const mwa = mwaModalStyleTexts(bundleCode).map(sha256Source);
  const mwaAttributes = mwaStyleAttributeValues(bundleCode).map(sha256Source);
  const policy = metaCsp({ scriptHashes, styleHashes: [...(logo === null ? [] : [sha256Source(logo)]), ...mwa, ...(mwaAttributes.length > 0 ? ["'unsafe-hashes'", ...mwaAttributes] : [])] });
  const tags = `\n    <meta http-equiv="Content-Security-Policy" content="${policy.replace(/"/g, '&quot;')}" />\n    <meta name="referrer" content="no-referrer" />`;
  const charset = /<meta charset="UTF-8" \/>/.exec(html);
  if (!charset || html.indexOf('<script') < charset.index) throw new Error('index.html must start its <head> with <meta charset="UTF-8" /> before any script');
  return html.slice(0, charset.index + charset[0].length) + tags + html.slice(charset.index + charset[0].length);
}

export function faviconLink(html: string): string {
  if (/<link[^>]+rel="icon"/.test(html)) return html;
  return html.replace('</title>', `</title>\n    <link rel="icon" type="image/svg+xml" href="${faviconDataUri()}" />`);
}

const favicon: Plugin = {
  name: 'zkfun-favicon',
  transformIndexHtml: { order: 'pre', handler: (html) => faviconLink(html) },
};

export const APP_ICON_FILE = 'zkfun-icon.svg';
const appIcon: Plugin = {
  name: 'zkfun-app-icon',
  apply: 'build',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: APP_ICON_FILE, source: markSvg(undefined, { size: 192 }) });
  },
};

const securityMetaTags: Plugin = {
  name: 'zkfun-security-meta',
  apply: 'build',
  enforce: 'post',
  transformIndexHtml: {
    order: 'post',
    handler: (html, ctx) => {
      const code = Object.values(ctx.bundle ?? {})
        .map((c) => (c.type === 'chunk' ? c.code : ''))
        .join('\n');
      return securityMeta(html, code);
    },
  },
};

const releaseGuard = (buildEnv: Readonly<Record<string, string | undefined>>): Plugin => ({
  name: 'zkfun-release-guard',
  apply: 'build',
  async buildStart() {
    if (process.env.ZKFUN_RELEASE_BUILD !== '1') return;
    let relayText: string | null = null;
    try {
      relayText = readFileSync(new URL('./relay/relay.config.production.json', import.meta.url), 'utf8');
    } catch {
      relayText = null;
    }
    const problems = releaseProblems({
      settings: MAINNET_RELEASE_SETTINGS,
      env: { VITE_ZKFUN_RELAY_URL: buildEnv.VITE_ZKFUN_RELAY_URL, VITE_ZKFUN_RELAY_WALLET: buildEnv.VITE_ZKFUN_RELAY_WALLET },
      relayProductionConfigText: relayText,
    });
    problems.push(...(await releasePolicyProblems()));
    problems.push(...(await releaseFeeAccountProblems({ settings: MAINNET_RELEASE_SETTINGS, relayProductionConfigText: relayText })));
    if (problems.length > 0) throw new Error(`RELEASE BUILD REFUSED. ${problems.length} thing(s) still missing:\n - ${problems.join('\n - ')}`);
  },
});

export default defineConfig(({ mode }) => {
  const buildEnv = resolveBuildEnv(loadEnv(mode, process.cwd(), 'VITE_'), process.env);
  return {
    base: './',
    plugins: [releaseGuard(buildEnv), react(), favicon, appIcon, rootRelativeEntry, securityMetaTags],
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts'],
    },
  };
});
