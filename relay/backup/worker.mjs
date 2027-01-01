import { METHODS, checkCall } from '../allowlist.mjs';
import { readRelayAddress } from './address-record.mjs';

export const MAX_BODY_BYTES = 65_536;
export const PRIMARY_TIMEOUT_MS = 2000;
export const ADDRESS_CACHE_MS = 60_000;
export const DOWN_BACKOFF_MS = 10_000;
export const MAINNET_BETA = 'https://api.mainnet-beta.solana.com';
export const PUBLICNODE = 'https://solana-rpc.publicnode.com';
export const POCKET = 'https://solana.api.pocket.network';
export const FALLBACK_MAX_ACCOUNTS = 10;
export const ADDRESS_RPCS = Object.freeze([POCKET, PUBLICNODE]);

async function readAddressFromAny(rpcs, walletPubkey, recordPubkey, fetchImpl) {
  let answered = false;
  let failure;
  for (const rpc of rpcs) {
    try {
      const url = await readRelayAddress(rpc, walletPubkey, recordPubkey, fetchImpl);
      if (url) return url;
      answered = true;
    } catch (error) { failure = error; }
  }
  if (answered) return null;
  throw failure;
}

export const ALLOWED_METHODS = new Set(Object.keys(METHODS));
export const DEFAULT_ALLOWED_ORIGINS = Object.freeze(['https://zkfun.sns']);
export const RATE_BUCKET = 2000;
export const RATE_REFILL_PER_SECOND = 50;
export const RATE_MAX_CLIENTS = 5_000;
export const RATE_CLIENT_IDLE_MS = 60_000;
const WRITE_OR_HEAVY = new Set(['sendTransaction', 'simulateTransaction', 'getProgramAccounts']);

const corsFor = (origin) => ({ 'access-control-allow-origin': origin, vary: 'Origin', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type' });

export function fallbackProviders(method, params) {
  if (method === 'isBlockhashValid') return null;
  if (method === 'getProgramAccounts') return [MAINNET_BETA];
  if (method === 'getMultipleAccounts' && !(Array.isArray(params?.[0]) && params[0].length <= FALLBACK_MAX_ACCOUNTS)) return null;
  return WRITE_OR_HEAVY.has(method) ? [PUBLICNODE] : [PUBLICNODE, POCKET];
}

async function readBodyBounded(request) {
  if (!request.body?.getReader) return request.text();
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(all);
}

export function createHandler({ walletPubkey, recordPubkey, readAddress, fetchImpl = fetch, now = () => Date.now(), chainRpcs = ADDRESS_RPCS, allowedOrigins = DEFAULT_ALLOWED_ORIGINS, allowedConfigs = null }) {
  const reader = readAddress ?? (() => readAddressFromAny(chainRpcs, walletPubkey, recordPubkey, fetchImpl));
  const origins = new Set(allowedOrigins);
  const configPolicy = { allowedConfigs: Array.isArray(allowedConfigs) ? new Set(allowedConfigs) : null };
  let cached = { at: -Infinity, url: null };
  let downUntil = 0;
  const buckets = new Map();
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const hmacKey = crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);

  async function relayAddress() {
    if (now() - cached.at < ADDRESS_CACHE_MS) return cached.url;
    try { cached = { at: now(), url: await reader() }; } catch { cached = { at: now(), url: cached.url }; }
    return cached.url;
  }

  async function post(url, body, timeoutMs) {
    return fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  }

  function rateLimit(key, cost) {
    const t = now();
    for (const [k, v] of buckets) { if (t - v.at > RATE_CLIENT_IDLE_MS) buckets.delete(k); else break; }
    let b = buckets.get(key);
    if (!b) {
      if (buckets.size >= RATE_MAX_CLIENTS) buckets.delete(buckets.keys().next().value);
      b = { tokens: RATE_BUCKET, at: t };
    } else {
      b.tokens = Math.min(RATE_BUCKET, b.tokens + ((t - b.at) / 1000) * RATE_REFILL_PER_SECOND);
      b.at = t;
      buckets.delete(key);
    }
    buckets.set(key, b);
    if (b.tokens < cost) return Math.max(1, Math.ceil((cost - b.tokens) / RATE_REFILL_PER_SECOND));
    b.tokens -= cost;
    return 0;
  }
  const clientKey = async (request) => {
    const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
    const grouped = ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
    const sig = await crypto.subtle.sign('HMAC', await hmacKey, new TextEncoder().encode(grouped));
    return btoa(String.fromCharCode(...new Uint8Array(sig).slice(0, 16)));
  };

  async function handle(request) {
    const { pathname } = new URL(request.url);
    const origin = request.headers.get('origin');
    const originOk = origin === null || origins.has(origin);
    const cors = origin !== null && originOk ? corsFor(origin) : {};
    const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...cors, ...extra } });
    const rpcError = (id, code, message, status = 200, extra = {}) => json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }, status, extra);
    if (request.method === 'OPTIONS') return new Response(null, { status: originOk ? 204 : 403, headers: cors });
    if (pathname === '/health') return json({ ok: true, role: 'zkfun-backup-relay' });
    if (pathname !== '/rpc' || request.method !== 'POST') return json({ error: 'POST /rpc only' }, 404);
    if (!originOk) return json({ error: 'origin not allowed' }, 403);
    if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return rpcError(null, -32600, 'request too large', 413);
    const body = await readBodyBounded(request);
    if (body === null || body.length > MAX_BODY_BYTES) return rpcError(null, -32600, 'request too large', 413);
    let call;
    try { call = JSON.parse(body); } catch { return rpcError(null, -32700, 'parse error', 400); }
    if (typeof call !== 'object' || call === null || Array.isArray(call) || typeof call.method !== 'string') return rpcError(call?.id, -32600, 'single JSON-RPC request object required', 400);
    const checked = checkCall(call, configPolicy);
    if (!checked.ok) return rpcError(call.id, checked.code, checked.message, 403);
    const wait = rateLimit(await clientKey(request), checked.cost);
    if (wait > 0) return rpcError(call.id, -32005, 'rate limited by the zkfun backup relay; retry shortly', 429, { 'retry-after': String(wait) });

    const isSend = call.method === 'sendTransaction';
    let mayHaveReached = false;
    const ambiguous = () => rpcError(call.id, -32603, 'upstream ambiguous: every capable provider failed for sendTransaction', 200);
    const home = await relayAddress();
    if (home && now() >= downUntil) {
      try {
        const r = await post(`${home}/rpc`, body, PRIMARY_TIMEOUT_MS);
        if (r.status < 500) return new Response(r.body, { status: r.status, headers: { 'content-type': 'application/json', 'x-zkfun-served-by': 'main', ...cors } });
        mayHaveReached = isSend;
      } catch { mayHaveReached = isSend; }
      downUntil = now() + DOWN_BACKOFF_MS;
      cached = { at: now() - ADDRESS_CACHE_MS + DOWN_BACKOFF_MS, url: home };
    }
    const providers = fallbackProviders(call.method, call.params);
    if (!providers && call.method === 'isBlockhashValid') return rpcError(call.id, -32005, 'the backup relay cannot answer isBlockhashValid (only Solana\'s own node may); the main relay is down', 503);
    if (!providers) return rpcError(call.id, -32602, `fallback cannot serve ${call.method} with more than ${FALLBACK_MAX_ACCOUNTS} accounts`, 503);
    for (const url of providers) {
      try {
        const r = await post(url, body, 8000);
        if (r.status === 401 || r.status === 403 || r.status === 429 || r.status >= 500) {
          if (isSend && r.status >= 500) mayHaveReached = true;
          continue;
        }
        if (isSend && mayHaveReached) {
          const text = await r.text();
          let parsed;
          try { parsed = JSON.parse(text); } catch { parsed = null; }
          if (parsed === null || typeof parsed !== 'object' || parsed.error) return ambiguous();
          return new Response(text, { status: r.status, headers: { 'content-type': 'application/json', 'x-zkfun-served-by': new URL(url).hostname, ...cors } });
        }
        return new Response(r.body, { status: r.status, headers: { 'content-type': 'application/json', 'x-zkfun-served-by': new URL(url).hostname, ...cors } });
      } catch { if (isSend) mayHaveReached = true; }
    }
    if (isSend && mayHaveReached) return ambiguous();
    return rpcError(call.id, -32005, 'all providers unavailable', 503);
  }
  handle.clientCount = () => buckets.size;
  handle.clientKeys = () => [...buckets.keys()];
  return handle;
}

let handler = null;
export default {
  fetch(request, env) {
    if (!env.RELAY_WALLET || !env.RELAY_RECORD) return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'RELAY_WALLET / RELAY_RECORD var not set' } }), { status: 500, headers: { 'content-type': 'application/json' } });
    const list = (v) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    handler ??= createHandler({
      walletPubkey: env.RELAY_WALLET,
      recordPubkey: env.RELAY_RECORD,
      chainRpcs: env.CHAIN_RPC ? [env.CHAIN_RPC] : ADDRESS_RPCS,
      allowedOrigins: env.ALLOWED_ORIGINS ? list(env.ALLOWED_ORIGINS) : DEFAULT_ALLOWED_ORIGINS,
      allowedConfigs: env.ALLOWED_CONFIGS ? list(env.ALLOWED_CONFIGS) : [],
    });
    return handler(request);
  },
};
