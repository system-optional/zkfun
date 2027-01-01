import { readFileSync } from 'node:fs';

const URL_RE = /\b(https?|wss?):\/\/(\[[0-9a-fA-F:]+\]|[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*)(:(?:\d{1,5}|\*|\$))?([^\s"'`<>)\\;,]*)/g;
const BARE_HOST_RE = /["'`]((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|io|net|org|ag|me|gg|dev|app|xyz|so|sh|co|ai|cloud|tech))["'`]/g;
const NETWORK_CALL_RE = /(fetch\(|new WebSocket\(|XMLHttpRequest|sendBeacon|new EventSource\(|importScripts\()[^;]{0,120}$/;

export function loadAllowlist(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function extractDestinations(text) {
  const out = [];
  for (const m of text.matchAll(URL_RE)) {
    const [url, scheme, host, port = ''] = m;
    out.push({ url, scheme: scheme.toLowerCase(), host: host.toLowerCase(), port, origin: `${scheme.toLowerCase()}://${host.toLowerCase()}${port}`, before: text.slice(Math.max(0, m.index - 160), m.index) });
  }
  return out;
}

export function extractBareHosts(text) {
  return [...new Set([...text.matchAll(BARE_HOST_RE)].map((m) => m[1]))];
}

const hostIn = (host, hosts = [], suffixes = []) => hosts.includes(host) || suffixes.some((s) => host.endsWith(s) && host.length > s.length);

export function runtimeHostAllowed(host, allowlist) {
  const c = allowlist.categories;
  const h = String(host).toLowerCase();
  for (const name of ['relay', 'rpc', 'arweave']) {
    if (c[name]?.fetched !== true) continue;
    if (hostIn(h, c[name].hosts, name === 'relay' ? c[name].hostSuffixes : [])) return true;
  }
  return false;
}

export function classifyDestination(dest, allowlist, options = {}) {
  const deny = (allowlist.deny?.hostPatterns ?? []).map((p) => new RegExp(p, 'i'));
  if (deny.some((re) => re.test(dest.host))) return { ok: false, category: 'deny', reason: `explicitly denied host ${dest.host}` };
  const c = allowlist.categories;
  if ((c.inert?.urlPrefixes ?? []).some((p) => dest.url.startsWith(p))) return { ok: true, category: 'inert' };
  for (const name of ['userConfiguredLocal', 'walletProtocol']) {
    const origins = c[name]?.origins ?? [];
    if (origins.includes(dest.origin)) return { ok: true, category: name };
  }
  if (dest.host === 'localhost' || dest.host === '127.0.0.1') return { ok: false, category: 'unknown', reason: `local origin ${dest.origin} is not on the allowlist` };
  const secure = dest.scheme === 'https' || dest.scheme === 'wss';
  const relayHosts = [...(c.relay?.hosts ?? []), ...(options.relayHosts ?? [])];
  for (const [name, hosts] of [['relay', relayHosts], ['rpc', c.rpc?.hosts], ['arweave', c.arweave?.hosts], ['linkOnly', c.linkOnly?.hosts]]) {
    if (!hostIn(dest.host, hosts, name === 'relay' ? c.relay?.hostSuffixes : [])) continue;
    if (!secure) return { ok: false, category: name, reason: `plain ${dest.scheme}:// to remote host ${dest.host}` };
    if (name === 'linkOnly' && NETWORK_CALL_RE.test(dest.before ?? '')) return { ok: false, category: name, reason: `link-only host ${dest.host} appears inside a network call` };
    if (name === 'rpc' || name === 'relay' || name === 'arweave' || dest.scheme === 'https') return { ok: true, category: name };
    return { ok: false, category: name, reason: `${dest.scheme}:// to link-only host ${dest.host}` };
  }
  return { ok: false, category: 'unknown', reason: `destination ${dest.origin} is not on the allowlist` };
}

export function classifyBareHost(host, allowlist, options = {}) {
  const deny = (allowlist.deny?.hostPatterns ?? []).map((p) => new RegExp(p, 'i'));
  if (deny.some((re) => re.test(host))) return { ok: false, category: 'deny', reason: `explicitly denied host ${host}` };
  const c = allowlist.categories;
  for (const [name, hosts] of [['relay', [...(c.relay?.hosts ?? []), ...(options.relayHosts ?? [])]], ['rpc', c.rpc?.hosts], ['arweave', c.arweave?.hosts], ['linkOnly', [...(c.linkOnly?.hosts ?? []), ...(c.linkOnly?.bareHosts ?? [])]]]) {
    if (hostIn(host, hosts, name === 'relay' ? c.relay?.hostSuffixes : [])) return { ok: true, category: name };
  }
  if ((c.inert?.bareHosts ?? []).includes(host)) return { ok: true, category: 'inert' };
  return { ok: false, category: 'unknown', reason: `bare host ${host} is not on the allowlist` };
}

export function findSecrets(text, allowlist) {
  const hits = [];
  for (const p of allowlist.secretPatterns?.patterns ?? []) {
    for (const m of text.matchAll(new RegExp(p, 'gi'))) hits.push({ pattern: p, sample: `${m[0].slice(0, 24)}…` });
  }
  return hits;
}

export function cspThirdPartySources(directives) {
  const problems = [];
  for (const name of ['script-src', 'style-src', 'font-src', 'img-src', 'default-src', 'object-src', 'base-uri', 'form-action']) {
    for (const s of directives[name] ?? []) {
      const firstParty = s === "'self'" || s === "'none'" || s === "'unsafe-hashes'" || /^'sha(256|384|512)-[A-Za-z0-9+/=]+'$/.test(s) || (name === 'img-src' && (s === 'data:' || s === 'blob:'));
      if (!firstParty) problems.push(`${name} ${s}`);
    }
  }
  return problems;
}

export function scanText(text, allowlist, options = {}) {
  const destinations = extractDestinations(text).map((d) => ({ ...d, ...classifyDestination(d, allowlist, options) }));
  const bareHosts = extractBareHosts(text).map((h) => ({ host: h, ...classifyBareHost(h, allowlist, options) }));
  return { destinations, bareHosts, secrets: findSecrets(text, allowlist) };
}
