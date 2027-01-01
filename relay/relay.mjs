import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';

import { PRIVATE_JOBS, checkCall } from './allowlist.mjs';

export function clientAddress(forwardedFor, socketAddress, trustProxy, hops = 1) {
  let address = socketAddress ?? 'unknown';
  if (trustProxy && typeof forwardedFor === 'string') {
    const entries = forwardedFor.split(',').map((e) => e.trim()).filter(Boolean);
    if (entries.length > 0) address = entries[Math.max(0, entries.length - hops)];
  }
  address = String(address).replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');
  if (address.includes(':')) {
    const bare = address.replace(/^\[|\](:\d+)?$/g, '').split('%')[0];
    const [head, tail = ''] = bare.split('::');
    const left = head ? head.split(':') : [];
    const right = tail ? tail.split(':') : [];
    const groups = bare.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
    if (groups.length === 8 && groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return `${groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64`;
  }
  return address;
}

export function providerSecretParts(urls) {
  const parts = new Set();
  for (const raw of urls) {
    parts.add(raw);
    try {
      const u = new URL(raw);
      for (const v of u.searchParams.values()) if (v.length >= 6) parts.add(v);
      for (const seg of u.pathname.split('/')) if (seg.length >= 6) parts.add(seg);
      parts.add(`${u.host}${u.pathname}${u.search}`);
      for (const label of u.hostname.split('.')) if (label.length >= 16) parts.add(label);
      if (u.search.length > 1) parts.add(u.search.slice(1));
    } catch {}
  }
  return [...parts].sort((a, b) => b.length - a.length);
}

function redactedJson(value, redact) {
  try {
    return JSON.parse(redact(JSON.stringify(value)));
  } catch {
    return null;
  }
}

async function readBounded(response, max) {
  const declared = Number(response.headers?.get?.('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > max) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('response too large');
  }
  if (!response.body?.getReader) return response.text();
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw new Error('response too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export const DEFAULT_LIMITS = Object.freeze({
  maxBodyBytes: 64 * 1024,
  maxBatch: 10,
  bucketSize: 2_000,
  refillPerSecond: 200,
  clientIdleMs: 60_000,
  maxClients: 100_000,
  maxInFlightPerClient: 16,
  maxInFlight: 256,
  maxQueue: 2_048,
  upstreamTimeoutMs: 15_000,
  maxResponseBytes: 32 * 1024 * 1024,
  cacheMaxBytes: 64 * 1024 * 1024,
  immutableCacheMaxBytes: 96 * 1024 * 1024,
  sweepCacheMaxBytes: 64 * 1024 * 1024,
  cacheHitCost: 0.1,
  immutableTtlMs: 24 * 3_600_000,
  backoffBaseMs: 1_000,
  backoffMaxMs: 60_000,
});

const JOBS = ['reads', 'discovery', 'history', 'wallet', 'simulation', 'send', 'verify'];
const DEFAULT_JOBS = JOBS.filter((j) => j !== 'verify');
const PACE_PRIORITY = Object.freeze({ send: 0, simulation: 0, wallet: 0, verify: 0, reads: 0, history: 1, discovery: 2 });
const METHOD_SCOPED_429 = /specific rpc call|specific method|per.?method/i;

function parseRateLimit(label, r) {
  if (r === undefined || r === null) return null;
  const posInt = (v, name) => {
    if (!(Number.isSafeInteger(v) && v >= 1)) throw new Error(`provider ${label}: rateLimit.${name} must be a positive integer`);
    return v;
  };
  const optInt = (v, name, d) => (v === undefined ? d : posInt(v, name));
  const perMethod = {};
  for (const [m, n] of Object.entries(r.perMethod ?? {})) perMethod[m] = posInt(n, `perMethod.${m}`);
  const cooldownBaseMs = r.cooldownBaseMs === undefined ? null : posInt(r.cooldownBaseMs, 'cooldownBaseMs');
  return {
    windowMs: optInt(r.windowMs, 'windowMs', 10_000),
    limit: r.requestsPerWindow === undefined ? null : posInt(r.requestsPerWindow, 'requestsPerWindow'),
    perMethodLimit: r.perMethodPerWindow === undefined ? null : posInt(r.perMethodPerWindow, 'perMethodPerWindow'),
    perMethod,
    maxWaitMs: optInt(r.maxWaitMs, 'maxWaitMs', 700),
    maxWaitLastMs: optInt(r.maxWaitLastMs, 'maxWaitLastMs', 5_000),
    cooldownBaseMs,
    cooldownMaxMs: optInt(r.cooldownMaxMs, 'cooldownMaxMs', 60_000),
    grants: [],
    byMethod: new Map(),
    waiters: [],
    timer: null,
    seq: 0,
  };
}

export const RELAY_SECURITY_HEADERS = Object.freeze({
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
});

function isRateLimitError(error) {
  if (!error || typeof error !== 'object') return false;
  if (error.code === 429 || error.code === -32005) return true;
  return typeof error.message === 'string' && /rate.?limit|too many requests|compute units per second|capacity/i.test(error.message);
}

export function createRelay(config) {
  const limits = { ...DEFAULT_LIMITS, ...(config.limits ?? {}) };
  const providers = (config.providers ?? []).map((p) => {
    if (typeof p.label !== 'string' || !/^[a-z0-9-]{1,32}$/.test(p.label)) throw new Error('provider label must be 1-32 chars a-z0-9-');
    if (typeof p.url !== 'string' || !/^https?:\/\//.test(p.url)) throw new Error(`provider ${p.label}: url missing or invalid`);
    const jobs = (p.jobs ?? DEFAULT_JOBS).filter((j) => JOBS.includes(j));
    if (p.methods !== undefined && !(Array.isArray(p.methods) && p.methods.every((m) => typeof m === 'string'))) throw new Error(`provider ${p.label}: methods must be a list of method names`);
    const cooldown = p.rateLimitCooldownMs ?? 0;
    if (!Number.isSafeInteger(cooldown) || cooldown < 0) throw new Error(`provider ${p.label}: rateLimitCooldownMs must be a non-negative integer`);
    if (p.maxAccountsPerCall !== undefined && !(Number.isSafeInteger(p.maxAccountsPerCall) && p.maxAccountsPerCall >= 1)) throw new Error(`provider ${p.label}: maxAccountsPerCall must be a positive integer`);
    const pace = parseRateLimit(p.label, p.rateLimit);
    return { label: p.label, url: p.url, jobs: new Set(jobs), methods: p.methods ? new Set(p.methods) : null, maxAccounts: p.maxAccountsPerCall ?? null, rateLimitCooldownMs: cooldown, failures: 0, openUntil: 0, coolUntil: 0, refused: new Map(), sliceRefusedUntil: 0, pace, cool: new Map(), coolSteps: new Map() };
  });
  if (providers.length === 0) throw new Error('at least one provider is required');
  const providerSecrets = providerSecretParts(providers.map((p) => p.url));
  const redactSecrets = (text) => providerSecrets.reduce((t, secret) => t.split(secret).join('[redacted]'), String(text));
  const allowedOrigins = Array.isArray(config.allowedOrigins) ? config.allowedOrigins : [];
  const allowedConfigs = Array.isArray(config.allowedConfigs) ? new Set(config.allowedConfigs) : null;
  const feeAccounts = Array.isArray(config.launchFeeAccounts) && config.launchFeeAccounts.length > 0 ? new Set(config.launchFeeAccounts) : null;
  const now = config.now ?? Date.now;
  const fetchImpl = config.fetchImpl ?? ((url, init) => fetch(url, init));
  const schedule = config.schedule ?? ((fn, ms) => {
    const h = setTimeout(fn, ms);
    h.unref?.();
    return () => clearTimeout(h);
  });
  const cachePolicy = config.cachePolicy ?? {};
  const salt = randomBytes(32);
  const trustProxy = config.trustProxy === true;
  const metricsToken = config.metricsToken ?? null;
  const trustedProxyHops = config.trustedProxyHops ?? 1;
  if (!Number.isSafeInteger(trustedProxyHops) || trustedProxyHops < 1) throw new Error('trustedProxyHops must be a positive integer');

  const LAT_BUCKETS = [25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, Infinity];
  const metrics = {
    startedAt: new Date(now()).toISOString(),
    requests: {},
    responses: { ok: 0, rpcError: 0, rejected: 0, rateLimited: 0, overloaded: 0, upstreamFailed: 0 },
    rejectedBy: {},
    upstream: {},
    failovers: 0,
    cache: { hits: 0, misses: 0, staleServed: 0, refreshes: 0, dedupJoins: 0, bytes: 0, entries: 0, evictions: 0, byMethod: {} },
    latencyMs: Object.fromEntries(LAT_BUCKETS.map((b) => [String(b), 0])),
    latencyByJob: {},
    inFlight: 0,
    queued: 0,
    peakInFlight: 0,
    peakQueued: 0,
    clientsTracked: 0,
    batchCalls: 0,
  };
  const inc = (obj, key, n = 1) => (obj[key] = (obj[key] ?? 0) + n);
  const up = (label) => (metrics.upstream[label] ??= { requests: 0, errors: {}, byJob: {}, byMethod: {}, errorsByMethod: {}, spill: {}, paced: { waits: 0, waitMs: 0 } });
  const cacheStat = (method, field) => {
    inc((metrics.cache.byMethod[method] ??= { hits: 0, misses: 0, staleServed: 0, dedupJoins: 0 }), field);
  };
  const recordLatency = (job, ms) => {
    metrics.latencyMs[String(LAT_BUCKETS.find((b) => ms <= b))]++;
    const j = (metrics.latencyByJob[job] ??= { count: 0, totalMs: 0 });
    j.count++;
    j.totalMs += ms;
  };

  const clients = new Map();
  const clientKey = (address) => createHmac('sha256', salt).update(String(address)).digest('base64url').slice(0, 22);
  function client(key) {
    let c = clients.get(key);
    const t = now();
    if (c === undefined) {
      if (clients.size >= limits.maxClients) {
        const oldest = clients.keys().next().value;
        clients.delete(oldest);
      }
      c = { tokens: limits.bucketSize, at: t, inFlight: 0, seen: t };
    } else {
      clients.delete(key);
      c.tokens = Math.min(limits.bucketSize, c.tokens + ((t - c.at) / 1000) * limits.refillPerSecond);
      c.at = t;
      c.seen = t;
    }
    clients.set(key, c);
    metrics.clientsTracked = clients.size;
    return c;
  }
  const sweep = setInterval(() => {
    const t = now();
    for (const [k, c] of clients) if (c.inFlight === 0 && t - c.seen > limits.clientIdleMs) clients.delete(k);
    metrics.clientsTracked = clients.size;
  }, Math.max(1_000, Math.floor(limits.clientIdleMs / 2)));
  sweep.unref?.();

  let inFlight = 0;
  const queue = [];
  const acquire = () =>
    new Promise((resolve, reject) => {
      if (inFlight < limits.maxInFlight) {
        inFlight++;
        metrics.inFlight = inFlight;
        metrics.peakInFlight = Math.max(metrics.peakInFlight, inFlight);
        return resolve();
      }
      if (queue.length >= limits.maxQueue) return reject(new Error('overloaded'));
      queue.push(resolve);
      metrics.queued = queue.length;
      metrics.peakQueued = Math.max(metrics.peakQueued, queue.length);
    });
  const release = () => {
    const next = queue.shift();
    metrics.queued = queue.length;
    if (next) next();
    else {
      inFlight--;
      metrics.inFlight = inFlight;
    }
  };

  function makeCache(maxBytes) {
    const map = new Map();
    const self = {
      bytes: 0,
      get size() {
        return map.size;
      },
      get(key) {
        const e = map.get(key);
        if (!e) return null;
        const t = now();
        if (e.until <= t) {
          map.delete(key);
          self.bytes -= e.bytes;
          return null;
        }
        map.delete(key);
        map.set(key, e);
        return { body: e.body, stale: e.fresh <= t, entry: e };
      },
      put(key, body, ttlMs, staleMs = 0) {
        const bytes = body.length + 64;
        if (bytes > maxBytes / 16) return;
        const old = map.get(key);
        if (old) self.bytes -= old.bytes;
        map.delete(key);
        const t = now();
        map.set(key, { body, bytes, fresh: t + ttlMs, until: t + ttlMs + staleMs, retryAt: 0 });
        self.bytes += bytes;
        while (self.bytes > maxBytes) {
          const [k, e] = map.entries().next().value;
          map.delete(k);
          self.bytes -= e.bytes;
          metrics.cache.evictions++;
        }
      },
    };
    return self;
  }
  const caches = { shared: makeCache(limits.cacheMaxBytes), immutable: makeCache(limits.immutableCacheMaxBytes), sweep: makeCache(limits.sweepCacheMaxBytes) };
  const tierOf = (spec) => (spec.tier === 'immutable' ? 'immutable' : spec.tier === 'sweep' ? 'sweep' : 'shared');
  const syncCacheMetrics = () => {
    metrics.cache.bytes = caches.shared.bytes + caches.immutable.bytes + caches.sweep.bytes;
    metrics.cache.entries = caches.shared.size + caches.immutable.size + caches.sweep.size;
  };
  const skippedSlots = new Map();
  const inflightShared = new Map();
  const cacheKey = (method, params) => createHash('sha256').update(method).update('\0').update(JSON.stringify(params ?? [])).digest('base64url');
  function cacheSpecFor(method, spec) {
    if (!spec) return null;
    const o = cachePolicy[method];
    if (o === null) return null;
    const merged = { tier: 'shared', ...spec, ...(o ?? {}) };
    if (merged.ttlMs === undefined) merged.ttlMs = merged.tier === 'immutable' ? limits.immutableTtlMs : 0;
    return merged;
  }
  function storable(spec, params, result) {
    if (spec.eligible && !spec.eligible(params)) return false;
    if (spec.onlyFinalizedNonNull && !(((params?.[1]?.commitment ?? 'finalized') === 'finalized') && result !== null)) return false;
    if (spec.accept && !spec.accept(params, result)) return false;
    return true;
  }
  function cacheStore(spec, key, payload) {
    caches[tierOf(spec)].put(key, JSON.stringify(payload), spec.ttlMs, spec.tier === 'immutable' ? 0 : spec.staleMs ?? 0);
    syncCacheMetrics();
  }

  const NULL_RETRY_METHODS = new Set(['getTransaction', 'getBlock', 'getBlockTime']);
  const FAILOVER_RPC_CODES = new Set([-32601, -32603, -32005, -32004, -32007, -32009, -32010, -32011, -32014, -32015, -32016]);
  function backoff(p, retryAfterMs) {
    p.failures++;
    const ms = retryAfterMs ?? Math.min(limits.backoffMaxMs, limits.backoffBaseMs * 2 ** Math.min(10, p.failures - 1));
    p.openUntil = now() + ms;
  }
  function rateLimited(p, u, kind, retryAfterMs, method, bodyText) {
    inc(u.errors, kind);
    inc((u.errorsByMethod[method] ??= {}), kind);
    const pc = p.pace;
    if (pc && pc.cooldownBaseMs !== null) {
      const scope = bodyText && METHOD_SCOPED_429.test(bodyText) ? method : '*';
      const n = p.coolSteps.get(scope) ?? 0;
      p.coolSteps.set(scope, n + 1);
      const ms = retryAfterMs ?? Math.min(pc.cooldownMaxMs, pc.cooldownBaseMs * 2 ** Math.min(10, n));
      if (scope === '*') {
        p.failures++;
        p.openUntil = now() + Math.min(ms, limits.backoffMaxMs);
        p.coolUntil = Math.max(p.coolUntil, now() + ms);
      } else {
        p.cool.set(scope, Math.max(p.cool.get(scope) ?? 0, now() + ms));
      }
      return;
    }
    backoff(p, retryAfterMs);
    const ms = Math.max(retryAfterMs ?? 0, p.rateLimitCooldownMs);
    if (ms > 0) p.coolUntil = Math.max(p.coolUntil, now() + ms);
  }
  function rateLimitRecovered(p, method) {
    if (p.coolSteps.size === 0) return;
    p.coolSteps.delete('*');
    p.coolSteps.delete(method);
  }

  const windowPrune = (arr, t, windowMs) => {
    while (arr.length > 0 && arr[0] + windowMs <= t) arr.shift();
    while (arr.length > 0 && arr[arr.length - 1] > t) arr.pop();
  };
  function paceDelay(p, method, t) {
    const pc = p.pace;
    let d = 0;
    windowPrune(pc.grants, t, pc.windowMs);
    if (pc.limit !== null && pc.grants.length >= pc.limit) d = pc.grants[pc.grants.length - pc.limit] + pc.windowMs - t;
    const ml = pc.perMethod[method] ?? pc.perMethodLimit;
    if (ml !== null && ml !== undefined) {
      const g = pc.byMethod.get(method) ?? [];
      windowPrune(g, t, pc.windowMs);
      if (g.length >= ml) d = Math.max(d, g[g.length - ml] + pc.windowMs - t);
    }
    return d;
  }
  function paceGrant(p, method, t) {
    p.pace.grants.push(t);
    let g = p.pace.byMethod.get(method);
    if (!g) p.pace.byMethod.set(method, (g = []));
    g.push(t);
  }
  function pump(p) {
    const pc = p.pace;
    pc.timer?.();
    pc.timer = null;
    const t = now();
    let wake = Infinity;
    for (const w of [...pc.waiters]) {
      if (t >= w.deadline) {
        pc.waiters.splice(pc.waiters.indexOf(w), 1);
        w.resolve({ go: false, waited: t - w.t0 });
        continue;
      }
      const d = paceDelay(p, w.method, t);
      if (d <= 0) {
        paceGrant(p, w.method, t);
        pc.waiters.splice(pc.waiters.indexOf(w), 1);
        w.resolve({ go: true, waited: t - w.t0 });
      } else {
        wake = Math.min(wake, t + d, w.deadline);
      }
    }
    if (pc.waiters.length > 0) pc.timer = schedule(() => pump(p), Math.max(1, Math.ceil(wake - now())));
  }
  function paceAcquire(p, method, job, budgetMs) {
    const pc = p.pace;
    const t = now();
    const d = paceDelay(p, method, t);
    if (d <= 0 && pc.waiters.length === 0) {
      paceGrant(p, method, t);
      return Promise.resolve({ go: true, waited: 0 });
    }
    if (d > budgetMs) return Promise.resolve({ go: false, waited: 0 });
    return new Promise((resolve) => {
      const w = { method, prio: PACE_PRIORITY[job] ?? 1, seq: pc.seq++, t0: t, deadline: t + budgetMs, resolve };
      pc.waiters.push(w);
      pc.waiters.sort((x, y) => x.prio - y.prio || x.seq - y.seq);
      pump(p);
    });
  }
  async function forward(method, job, params) {
    const t = now();
    const accountCount = method === 'getMultipleAccounts' && Array.isArray(params?.[0]) ? params[0].length : 0;
    const sliced = method === 'getMultipleAccounts' && params?.[1]?.dataSlice !== undefined;
    let capable = providers.filter((p) => p.jobs.has(job) && (p.methods === null || p.methods.has(method)) && !(p.refused.get(method) > t) && (p.maxAccounts === null || accountCount <= p.maxAccounts));
    if (sliced) {
      const sliceOk = capable.filter((p) => !(p.sliceRefusedUntil > t));
      if (sliceOk.length > 0) capable = sliceOk;
    }
    if (capable.length === 0) return { status: 'unsupported' };
    const candidates = capable.filter((p) => p.coolUntil <= t && !(p.cool.get(method) > t));
    let sent = 0;
    let skippedAnswers = 0;
    let skippedCode = null;
    for (const p of capable) {
      if (p.coolUntil > t || p.cool.get(method) > t) {
        inc(up(p.label), 'skippedCooldown');
        inc(up(p.label).spill, p.coolUntil > t ? 'cooldown' : 'cooldownMethod');
      }
    }
    if (candidates.length === 0) return { status: 'failed', kind: 'rate-limited' };
    const ready = candidates.filter((p) => p.openUntil <= t);
    for (const p of candidates) if (p.openUntil > t && ready.length > 0) inc(up(p.label).spill, 'backoff');
    const order = ready.length > 0 ? ready : [candidates.reduce((a, b) => (a.openUntil <= b.openUntil ? a : b))];
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params ?? [] });
    let lastKind = 'unavailable';
    let sendMayHaveReached = false;
    const unasked = capable.some((q) => !order.includes(q));
    let nullAnswer = null;
    for (let i = 0; i < order.length; i++) {
      const p = order[i];
      if (i > 0) metrics.failovers++;
      const u = up(p.label);
      const err = (kind) => {
        inc(u.errors, kind);
        inc((u.errorsByMethod[method] ??= {}), kind);
      };
      if (p.pace) {
        const last = i === order.length - 1;
        const slot = await paceAcquire(p, method, job, last ? p.pace.maxWaitLastMs : p.pace.maxWaitMs);
        if (slot.waited > 0) {
          u.paced.waits++;
          u.paced.waitMs += slot.waited;
        }
        if (!slot.go) {
          inc(u.spill, 'paced');
          lastKind = 'rate-limited';
          continue;
        }
      }
      u.requests++;
      sent++;
      inc(u.byJob, job);
      inc(u.byMethod, method);
      let response;
      try {
        response = await fetchImpl(p.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, redirect: 'error', signal: AbortSignal.timeout(limits.upstreamTimeoutMs) });
      } catch (error) {
        const kind = error?.name === 'TimeoutError' ? 'timeout' : 'network';
        err(kind);
        backoff(p, null);
        inc(u.spill, kind);
        lastKind = kind;
        if (job === 'send' && kind === 'timeout') return { status: 'failed', kind: sendMayHaveReached ? 'ambiguous' : kind };
        if (job === 'send') sendMayHaveReached = true;
        continue;
      }
      if (response.status === 429) {
        const s = Number(response.headers.get('retry-after'));
        const bodyText = p.pace ? await readBounded(response, 4096).catch(() => '') : '';
        rateLimited(p, u, 'http429', response.headers.get('retry-after') !== null && Number.isFinite(s) && s >= 0 ? Math.min(limits.backoffMaxMs, s * 1000) : null, method, bodyText);
        await response.body?.cancel().catch(() => undefined);
        inc(u.spill, 'http429');
        lastKind = 'rate-limited';
        continue;
      }
      if (response.status === 401 || response.status === 403 || response.status === 404 || response.status === 405) {
        err(`http${response.status}`);
        p.refused.set(method, now() + 10 * 60_000);
        await response.body?.cancel().catch(() => undefined);
        inc(u.spill, 'refused');
        lastKind = 'refused';
        continue;
      }
      if (!response.ok) {
        err(`http${response.status >= 500 ? '5xx' : response.status}`);
        backoff(p, null);
        await response.body?.cancel().catch(() => undefined);
        inc(u.spill, 'unavailable');
        lastKind = 'unavailable';
        if (job === 'send') return { status: 'failed', kind: 'ambiguous' };
        continue;
      }
      let json;
      try {
        json = JSON.parse(await readBounded(response, limits.maxResponseBytes));
      } catch {
        json = undefined;
      }
      if (json === null || typeof json !== 'object' || Array.isArray(json) || !(Object.hasOwn(json, 'result') || Object.hasOwn(json, 'error'))) {
        err('malformed');
        backoff(p, null);
        inc(u.spill, 'malformed');
        lastKind = 'malformed';
        if (job === 'send') sendMayHaveReached = true;
        continue;
      }
      if (json && json.error && isRateLimitError(json.error) && job !== 'send') {
        rateLimited(p, u, 'rpcRateLimited', null, method, String(json.error.message ?? ''));
        inc(u.spill, 'rpcRateLimited');
        lastKind = 'rate-limited';
        continue;
      }
      const providerUnavailable = json?.error?.code === -32602 && /not available|not supported|not served|personal token|indexed requests|declined/i.test(String(json.error.message ?? ''));
      if (sliced && json && json.error && json.error.code === -32602) {
        err('rpc-32602-dataSlice');
        p.sliceRefusedUntil = now() + 60_000;
        inc(u.spill, 'sliceRefused');
        lastKind = 'provider-error';
        continue;
      }
      if (method === 'getBlockTime' && json && json.error && (json.error.code === -32009 || json.error.code === -32007 || json.error.code === -32004)) {
        err(`rpc${json.error.code}`);
        if (json.error.code !== -32004) skippedAnswers++;
        if (json.error.code !== -32004) skippedCode ??= json.error.code;
        inc(u.spill, 'slotSkipped');
        lastKind = 'provider-error';
        continue;
      }
      if (json && json.error && (FAILOVER_RPC_CODES.has(json.error.code) || providerUnavailable) && job !== 'send') {
        err(`rpc${json.error.code}`);
        if (json.error.code === -32601) p.refused.set(method, now() + 10 * 60_000);
        else backoff(p, null);
        inc(u.spill, 'providerError');
        lastKind = 'provider-error';
        continue;
      }
      p.failures = 0;
      p.openUntil = 0;
      if (sliced && !json.error) p.sliceRefusedUntil = 0;
      rateLimitRecovered(p, method);
      if (job === 'history' && NULL_RETRY_METHODS.has(method) && json.result === null && !json.error && (i < order.length - 1 || unasked)) {
        err('nullRetried');
        inc(u.spill, 'nullRetried');
        nullAnswer = json;
        lastKind = null;
        continue;
      }
      if (job === 'send' && sendMayHaveReached && json.error) return { status: 'failed', kind: 'ambiguous' };
      return { status: 'ok', json };
    }
    if (nullAnswer !== null && lastKind === null && !unasked) return { status: 'ok', json: nullAnswer };
    return { status: 'failed', kind: job === 'send' && sendMayHaveReached ? 'ambiguous' : lastKind ?? 'unavailable', ...(method === 'getBlockTime' && sent >= 2 && skippedAnswers === sent ? { skipped: true, skippedCode } : {}) };
  }

  function startShared(checked, key, params) {
    const shared = (async () => {
      try {
        await acquire();
      } catch {
        return { status: 'overloaded' };
      }
      try {
        return await forward(checked.method, checked.job, params);
      } finally {
        release();
      }
    })();
    if (key) {
      inflightShared.set(key, shared);
      shared.finally(() => inflightShared.delete(key));
    }
    return shared;
  }
  function refreshInBackground(checked, spec, key, params, entry) {
    if (inflightShared.has(key) || entry.retryAt > now()) return;
    metrics.cache.refreshes++;
    startShared(checked, key, params)
      .then((r) => {
        const json = r.status === 'ok' ? r.json : null;
        if (json && !json.error && storable(spec, params, json.result ?? null)) cacheStore(spec, key, { result: json.result ?? null });
        else entry.retryAt = now() + 5_000;
      })
      .catch(() => {
        entry.retryAt = now() + 5_000;
      });
  }

  function chargeHit(c, bytes = 0, cap = Infinity) {
    const cost = Math.min(cap, limits.cacheHitCost + Math.max(0, bytes - 65_536) / 65_536);
    c.tokens -= cost;
    if (c.tokens < 0) {
      c.tokens += cost;
      metrics.responses.rateLimited++;
      return false;
    }
    return true;
  }
  async function handleCall(call, c) {
    const id = call && typeof call === 'object' && 'id' in call ? call.id : null;
    const checked = checkCall(call, { allowedConfigs, feeAccounts });
    if (!checked.ok) {
      metrics.responses.rejected++;
      inc(metrics.rejectedBy, checked.code === -32601 ? 'method-not-allowed' : checked.code === -32602 ? 'invalid-params' : 'invalid-request');
      return { jsonrpc: '2.0', id, error: { code: checked.code, message: checked.message } };
    }
    inc(metrics.requests, checked.method);
    const started = now();
    const spec = cacheSpecFor(checked.method, checked.cache);
    const shareable = spec !== null || !PRIVATE_JOBS.has(checked.job);
    const key = shareable ? cacheKey(checked.method, call.params) : null;
    const cacheable = spec !== null && key !== null && (!spec.eligible || spec.eligible(call.params));
    if (cacheable) {
      const tier = caches[tierOf(spec)];
      const hit = tier.get(key);
      if (hit) {
        if (!chargeHit(c, hit.body.length, checked.cost)) return { rateLimited: true };
        metrics.cache.hits++;
        cacheStat(checked.method, 'hits');
        if (hit.stale) {
          metrics.cache.staleServed++;
          cacheStat(checked.method, 'staleServed');
          refreshInBackground(checked, spec, key, call.params, hit.entry);
        }
        metrics.responses.ok++;
        recordLatency(checked.job, now() - started);
        return { jsonrpc: '2.0', id, ...JSON.parse(hit.body) };
      }
      metrics.cache.misses++;
      cacheStat(checked.method, 'misses');
    }
    const remembered = checked.method === 'getBlockTime' ? skippedSlots.get(String(call.params?.[0])) : undefined;
    if (remembered !== undefined && remembered.until > now()) {
      if (!chargeHit(c, 0, checked.cost)) return { rateLimited: true };
      metrics.responses.rpcError++;
      return { jsonrpc: '2.0', id, error: { code: remembered.code, message: 'slot was skipped (remembered by the relay)' } };
    }
    c.tokens -= checked.cost;
    if (c.tokens < 0) {
      c.tokens += checked.cost;
      metrics.responses.rateLimited++;
      return { rateLimited: true };
    }
    let shared = key ? inflightShared.get(key) : undefined;
    if (shared) {
      metrics.cache.dedupJoins++;
      cacheStat(checked.method, 'dedupJoins');
    } else shared = startShared(checked, key, call.params);
    c.inFlight++;
    let r;
    try {
      r = await shared;
    } finally {
      c.inFlight--;
    }
    recordLatency(checked.job, now() - started);
    if (r.status === 'failed' && r.skipped === true) {
      skippedSlots.set(String(call.params?.[0]), { until: now() + 10 * 60_000, code: Number.isSafeInteger(r.skippedCode) ? r.skippedCode : -32007 });
      while (skippedSlots.size > 10_000) skippedSlots.delete(skippedSlots.keys().next().value);
    }
    if (r.status === 'overloaded') {
      metrics.responses.overloaded++;
      return { overloaded: true };
    }
    if (r.status === 'unsupported') {
      metrics.responses.upstreamFailed++;
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `no configured provider serves ${checked.job} requests (${checked.method})` } };
    }
    if (r.status !== 'ok') {
      metrics.responses.upstreamFailed++;
      return { jsonrpc: '2.0', id, error: { code: -32603, message: `upstream ${r.kind}: every capable provider failed for ${checked.method}` } };
    }
    const { result, error } = r.json ?? {};
    if (error) metrics.responses.rpcError++;
    else metrics.responses.ok++;
    const safeError = error
      ? {
          code: Number.isSafeInteger(error.code) ? error.code : -32603,
          message: redactSecrets(String(error.message ?? '')).slice(0, 500),
          ...(error.data !== undefined && (checked.job === 'simulation' || checked.job === 'send') ? { data: redactedJson(error.data, redactSecrets) } : {}),
        }
      : null;
    const payload = safeError ? { error: safeError } : { result: result ?? null };
    if (cacheable && !error && storable(spec, call.params, result ?? null)) cacheStore(spec, key, payload);
    return { jsonrpc: '2.0', id, ...payload };
  }

  const corsOrigin = (origin) => (allowedOrigins.includes('*') ? '*' : origin && allowedOrigins.includes(origin) ? origin : null);
  const send = (res, status, body, origin, extra = {}) => {
    const o = corsOrigin(origin);
    const headers = { 'content-type': 'application/json', 'cache-control': 'no-store', ...RELAY_SECURITY_HEADERS, ...extra };
    if (o) headers['access-control-allow-origin'] = o;
    if (o && o !== '*') headers.vary = 'Origin';
    res.writeHead(status, headers);
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const remote = (req) => clientAddress(req.headers['x-forwarded-for'], req.socket.remoteAddress, trustProxy, trustedProxyHops);
  const PROXY_HEADER = /^(cf-|x-forwarded-|x-real-ip$|forwarded$|via$|cdn-loop$|true-client-ip$)/;
  const isLoopback = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') && !Object.keys(req.headers).some((k) => PROXY_HEADER.test(k));
  const tokenMatches = (auth) => {
    if (typeof auth !== 'string') return false;
    const a = createHash('sha256').update(auth).digest();
    const b = createHash('sha256').update(`Bearer ${metricsToken}`).digest();
    return timingSafeEqual(a, b);
  };
  const isOperator = (req) => (metricsToken ? tokenMatches(req.headers.authorization) : isLoopback(req));

  const providerState = (p, t) => (p.coolUntil > t ? 'cooldown' : p.openUntil > t ? 'backoff' : [...p.refused.values()].some((until) => until > t) ? 'refusing' : 'ok');
  function relayStatus(t) {
    const states = providers.map((p) => providerState(p, t));
    if (states.every((s) => s === 'ok')) return 'operational';
    return states.some((s) => s === 'ok' || s === 'refusing') ? 'degraded' : 'unavailable';
  }
  function healthDetail(t) {
    const list = providers.map((p) => ({ label: p.label, jobs: [...p.jobs], methods: p.methods ? [...p.methods] : null, state: providerState(p, t), retryInMs: Math.max(0, p.coolUntil - t, p.openUntil - t), cooledMethods: [...p.cool].filter(([, until]) => until > t).map(([m]) => m), refusedMethods: [...p.refused].filter(([, until]) => until > t).map(([m]) => m) }));
    const jobs = Object.fromEntries(JOBS.map((job) => {
      const configured = list.filter((p) => p.jobs.includes(job));
      return [job, { configured: configured.map((p) => p.label), usable: configured.filter((p) => p.state === 'ok' || p.state === 'refusing').map((p) => p.label) }];
    }));
    return { status: relayStatus(t), providers: list, jobs };
  }

  async function handle(req, res) {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const url = new URL(req.url ?? '/', 'http://relay.local');
    if (req.method === 'OPTIONS') {
      const o = corsOrigin(origin);
      res.writeHead(o ? 204 : 403, o ? { ...RELAY_SECURITY_HEADERS, 'access-control-allow-origin': o, 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': 'content-type, solana-client', 'access-control-max-age': '600', ...(o !== '*' ? { vary: 'Origin' } : {}) } : { ...RELAY_SECURITY_HEADERS });
      return void res.end();
    }
    if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true, status: relayStatus(now()) }, origin);
    if (req.method === 'GET' && url.pathname === '/health/detail') {
      if (!isOperator(req)) return send(res, 403, { error: 'relay detail is for the operator only' }, undefined);
      return send(res, 200, healthDetail(now()), undefined);
    }
    if (req.method === 'GET' && url.pathname === '/metrics') {
      if (!isOperator(req)) return send(res, 403, { error: 'metrics are for the operator only' }, undefined);
      return send(res, 200, snapshot(), undefined);
    }
    if (req.method !== 'POST' || (url.pathname !== '/' && url.pathname !== '/rpc')) return send(res, 404, { error: 'not found' }, origin);
    if (origin && !corsOrigin(origin)) {
      inc(metrics.rejectedBy, 'origin');
      metrics.responses.rejected++;
      return send(res, 403, { error: 'origin not allowed' }, undefined);
    }
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > limits.maxBodyBytes) {
      inc(metrics.rejectedBy, 'body-too-large');
      metrics.responses.rejected++;
      req.resume();
      return send(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: `request body larger than ${limits.maxBodyBytes} bytes` } }, origin);
    }
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limits.maxBodyBytes) {
        tooLarge = true;
        break;
      }
      chunks.push(chunk);
    }
    if (tooLarge) {
      inc(metrics.rejectedBy, 'body-too-large');
      metrics.responses.rejected++;
      return send(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: `request body larger than ${limits.maxBodyBytes} bytes` } }, origin, { connection: 'close' });
    }
    let parsed;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      inc(metrics.rejectedBy, 'parse-error');
      metrics.responses.rejected++;
      return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }, origin);
    }
    const r = await runBody(parsed, remote(req));
    return send(res, r.status, r.body, origin, r.extra);
  }

  async function runBody(parsed, address) {
    const batch = Array.isArray(parsed);
    const calls = batch ? parsed : [parsed];
    if (batch) metrics.batchCalls++;
    if (calls.length === 0 || calls.length > limits.maxBatch) {
      inc(metrics.rejectedBy, 'batch-size');
      metrics.responses.rejected++;
      return { status: 400, body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: `batches must have 1-${limits.maxBatch} calls` } } };
    }
    const c = client(clientKey(address));
    if (c.inFlight >= limits.maxInFlightPerClient) {
      metrics.responses.rateLimited++;
      inc(metrics.rejectedBy, 'client-concurrency');
      return { status: 429, body: { jsonrpc: '2.0', id: null, error: { code: -32005, message: 'too many concurrent requests from this client' } }, extra: { 'retry-after': '1' } };
    }
    const results = await Promise.all(calls.map((call) => handleCall(call, c)));
    if (results.some((r) => r.rateLimited)) {
      const wait = Math.max(1, Math.ceil(((-Math.min(0, c.tokens) + 20) / limits.refillPerSecond)));
      return { status: 429, body: { jsonrpc: '2.0', id: null, error: { code: -32005, message: 'rate limited by the zkfun relay; retry shortly' } }, extra: { 'retry-after': String(wait) } };
    }
    if (results.some((r) => r.overloaded)) return { status: 503, body: { jsonrpc: '2.0', id: null, error: { code: -32005, message: 'relay busy; retry shortly' } }, extra: { 'retry-after': '2' } };
    return { status: 200, body: batch ? results : results[0] };
  }

  function snapshot() {
    syncCacheMetrics();
    const lookups = metrics.cache.hits + metrics.cache.misses;
    const byMethod = Object.fromEntries(Object.entries(metrics.cache.byMethod).map(([m, c]) => [m, { ...c, hitRate: c.hits + c.misses > 0 ? Number((c.hits / (c.hits + c.misses)).toFixed(3)) : null }]));
    return JSON.parse(JSON.stringify({ ...metrics, cache: { ...metrics.cache, hitRate: lookups > 0 ? Number((metrics.cache.hits / lookups).toFixed(3)) : null, byMethod }, status: relayStatus(now()), providers: providers.map((p) => ({ label: p.label, jobs: [...p.jobs], methods: p.methods ? [...p.methods] : null, backoff: p.openUntil > now(), cooldown: p.coolUntil > now(), cooledMethods: [...p.cool].filter(([, until]) => until > now()).map(([m]) => m), pacingWaiting: p.pace ? p.pace.waiters.length : 0, refusedMethods: [...p.refused].filter(([, until]) => until > now()).map(([m]) => m) })) }));
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'relay error' } }, undefined);
      else res.destroy();
    });
  });
  server.keepAliveTimeout = 5_000;
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;

  return {
    server,
    listen: (port = 0, host = '127.0.0.1') => new Promise((resolve) => server.listen(port, host, () => resolve(`http://${host}:${server.address().port}`))),
    close: () =>
      new Promise((resolve) => {
        clearInterval(sweep);
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
    metrics: snapshot,
    rpc: (parsed, address = 'test-client') => runBody(parsed, address),
    clientCount: () => clients.size,
  };
}
