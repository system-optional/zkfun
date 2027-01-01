import { createHash } from 'node:crypto';

export function sha256Source(text) {
  return `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
}

export function appCspDirectives({ scriptHashes = [], styleHashes = [] } = {}) {
  return {
    'default-src': ["'none'"],
    'script-src': ["'self'", ...scriptHashes],
    'style-src': styleHashes.length > 0 ? [...styleHashes] : ["'none'"],
    'font-src': ["'self'"],
    'img-src': ["'self'", 'data:', 'blob:'],
    'connect-src': ["'self'", 'https:', 'wss:', 'http://localhost:*', 'http://127.0.0.1:*', 'ws://localhost:*', 'ws://127.0.0.1:*'],
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'none'"],
  };
}

export function serializeCsp(directives) {
  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(' ')}`)
    .join('; ');
}

export function metaCsp(hashes) {
  return serializeCsp(appCspDirectives(hashes));
}

export const PERMISSIONS_POLICY = [
  'accelerometer=()',
  'autoplay=()',
  'browsing-topics=()',
  'camera=()',
  'clipboard-read=()',
  'clipboard-write=(self)',
  'display-capture=()',
  'encrypted-media=()',
  'fullscreen=()',
  'geolocation=()',
  'gyroscope=()',
  'magnetometer=()',
  'microphone=()',
  'midi=()',
  'payment=()',
  'picture-in-picture=()',
  'publickey-credentials-get=()',
  'screen-wake-lock=()',
  'usb=()',
  'xr-spatial-tracking=()',
].join(', ');

export const HSTS = 'max-age=31536000';

export function httpSecurityHeaders(hashes, { https = true } = {}) {
  const headers = {
    'Content-Security-Policy': serializeCsp({ ...appCspDirectives(hashes), 'frame-ancestors': ["'none'"] }),
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Permissions-Policy': PERMISSIONS_POLICY,
    'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
  };
  if (https) headers['Strict-Transport-Security'] = HSTS;
  return headers;
}

export function chartLogoStyleText(bundleCode) {
  if (!bundleCode.includes('tv-attr-logo')) return null;
  const m = /innerText=`(a#tv-attr-logo\{[^`]*)`/.exec(bundleCode);
  if (!m) throw new Error('the chart attribution-logo style changed shape: update chartLogoStyleText before shipping a CSP');
  return m[1];
}

export function mwaModalStyleTexts(bundleCode) {
  if (!bundleCode.includes('mobile-wallet-adapter-embedded-modal-styles')) return [];
  const fail = (what) => {
    throw new Error(`the Mobile Wallet Adapter dialog styles changed shape (${what}): update mwaModalStyleTexts before shipping a CSP`);
  };
  const literal = (name) => {
    const esc = name.replace(/[$]/g, '\\$');
    const m = new RegExp(`(?:^|[,;\\s{(])${esc}=\`([^\`]*)\``).exec(bundleCode);
    if (!m) fail(`no definition for ${name}`);
    if (m[1].includes('${') || m[1].includes('\\')) fail(`${name} is not a plain literal`);
    return m[1];
  };
  const base = /\.textContent=([\w$]+)\+this\.contentStyles/.exec(bundleCode);
  if (!base) fail('base stylesheet');
  const contents = [...new Set([...bundleCode.matchAll(/contentStyles=([\w$]+)[;,}]/g)].map((m) => m[1]))];
  const standalone = [...bundleCode.matchAll(/mobile-wallet-adapter-embedded-modal-styles`,[\w$]+\.textContent=([\w$]+)[;,]/g)].map((m) => m[1]);
  if (contents.length === 0) fail('dialog stylesheets');
  const texts = [...contents.map((c) => literal(base[1]) + literal(c)), ...standalone.map(literal)];
  return [...new Set(texts)];
}

export function mwaStyleAttributeValues(bundleCode) {
  if (!bundleCode.includes('mobile-wallet-adapter-embedded-modal-styles')) return [];
  const from = bundleCode.indexOf('mobile-wallet-adapter');
  const to = bundleCode.lastIndexOf('mobile-wallet-adapter');
  const values = new Set();
  for (const a of bundleCode.slice(from, to).matchAll(/\sstyle="([^"]*)"/g)) {
    if (a[1].includes('${')) throw new Error('the Mobile Wallet Adapter dialog markup changed shape (dynamic style attribute)');
    values.add(a[1]);
  }
  return [...values];
}

export function inlineHashes(html) {
  const scriptHashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => sha256Source(m[1]));
  const styleHashes = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => sha256Source(m[1]));
  return { scriptHashes, styleHashes };
}

export function builtMetaCsp(html) {
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html);
  return m ? m[1].replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&') : null;
}

export function httpHeadersForBuild(html, { https = true } = {}) {
  const meta = builtMetaCsp(html);
  if (meta === null) throw new Error('index.html has no Content-Security-Policy meta tag: build it with the production vite.config.ts');
  const headers = {
    'Content-Security-Policy': `${meta}; frame-ancestors 'none'`,
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Permissions-Policy': PERMISSIONS_POLICY,
  };
  if (https) headers['Strict-Transport-Security'] = HSTS;
  return headers;
}
