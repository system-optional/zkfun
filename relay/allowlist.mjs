const BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
const ADDRESS = (v) => typeof v === 'string' && v.length >= 32 && v.length <= 44 && BASE58.test(v);
const SIGNATURE = (v) => typeof v === 'string' && v.length >= 64 && v.length <= 88 && BASE58.test(v);
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const SLOT = (v) => Number.isSafeInteger(v) && v >= 0;
const COMMITMENTS = new Set(['processed', 'confirmed', 'finalized']);

export const DBC_PROGRAM = 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN';
export const TOKEN_PROGRAMS = new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']);
export const MAX_TX_BASE64 = 5_464;

class Invalid extends Error {}
const need = (ok, what) => {
  if (!ok) throw new Invalid(what);
};
function options(value, allowed, required = false) {
  if (value === undefined) return need(!required, 'options object required');
  need(typeof value === 'object' && value !== null && !Array.isArray(value), 'options must be an object');
  for (const [k, v] of Object.entries(value)) {
    need(Object.hasOwn(allowed, k), `option "${k}" is not allowed`);
    need(allowed[k](v), `option "${k}" has an invalid value`);
  }
}
const commitment = (v) => COMMITMENTS.has(v);
const bool = (v) => typeof v === 'boolean';
const base64Only = (v) => v === 'base64';
const minContextSlot = (v) => SLOT(v);
function arity(params, min, max) {
  need(Array.isArray(params), 'params must be an array');
  need(params.length >= min && params.length <= max, `expected ${min}-${max} params`);
}

const finalizedCommitment = (options) => (options?.commitment ?? 'finalized') === 'finalized';
const isPoolSlice = (v) => v !== null && typeof v === 'object' && Object.keys(v).length === 2 && v.offset === 0 && v.length === 424;

export const METHODS = Object.freeze({
  getMultipleAccounts: {
    job: 'reads',
    cost: 2,
    check(p) {
      arity(p, 1, 2);
      need(Array.isArray(p[0]) && p[0].length >= 1 && p[0].length <= 100 && p[0].every(ADDRESS), '1-100 addresses');
      options(p[1], { commitment, encoding: base64Only, minContextSlot, dataSlice: isPoolSlice });
    },
    cacheFor(p) {
      const o = p?.[1];
      if (!o || !isPoolSlice(o.dataSlice) || !finalizedCommitment(o) || o.minContextSlot !== undefined || !Array.isArray(p[0]) || p[0].length > 10) return null;
      return { tier: 'shared', ttlMs: 5_000, staleMs: 5_000, accept: (_p, result) => Array.isArray(result?.value) && result.value.length === p[0].length };
    },
  },
  getGenesisHash: { job: 'reads', cost: 1, check: (p) => arity(p ?? [], 0, 0), cache: { tier: 'immutable', accept: (_p, result) => typeof result === 'string' && result.length > 0 } },
  getLatestBlockhash: { job: 'reads', cost: 1, check: (p) => (arity(p ?? [], 0, 1), options((p ?? [])[0], { commitment, minContextSlot })) },
  getBlockHeight: { job: 'reads', cost: 1, check: (p) => (arity(p ?? [], 0, 1), options((p ?? [])[0], { commitment, minContextSlot })) },
  getSlot: { job: 'reads', cost: 1, check: (p) => (arity(p ?? [], 0, 1), options((p ?? [])[0], { commitment, minContextSlot })) },
  getFirstAvailableBlock: { job: 'reads', cost: 1, check: (p) => arity(p ?? [], 0, 0) },
  getSignatureStatuses: {
    job: 'reads',
    cost: 2,
    check(p) {
      arity(p, 1, 2);
      need(Array.isArray(p[0]) && p[0].length >= 1 && p[0].length <= 256 && p[0].every(SIGNATURE), '1-256 signatures');
      options(p[1], { searchTransactionHistory: bool });
    },
  },
  isBlockhashValid: {
    job: 'verify',
    cost: 1,
    check: (p) => (arity(p, 1, 2), need(ADDRESS(p[0]), 'blockhash (base58, 32-44 characters)'), options(p[1], { commitment, minContextSlot })),
  },
  getTokenLargestAccounts: {
    job: 'reads',
    cost: 5,
    check: (p) => (arity(p, 1, 2), need(ADDRESS(p[0]), 'mint address'), options(p[1], { commitment })),
  },
  getProgramAccounts: {
    job: 'discovery',
    cost: 20,
    cache: { tier: 'sweep', ttlMs: 55 * 60_000, staleMs: 15 * 60_000 },
    check(p, policy) {
      arity(p, 2, 2);
      need(p[0] === DBC_PROGRAM, 'only the Meteora DBC program may be queried');
      options(p[1], { commitment, encoding: base64Only, withContext: bool, filters: Array.isArray, minContextSlot }, true);
      need(p[1].minContextSlot === undefined || p[1].minContextSlot % 3_000 === 0, 'minContextSlot must be a multiple of 3,000');
      need(p[1].encoding === 'base64', 'encoding must be base64');
      const f = p[1].filters;
      need(Array.isArray(f) && f.length === 2, 'exactly the zkfun filters are required');
      const size = f.find((x) => x && typeof x === 'object' && 'dataSize' in x);
      const mem = f.find((x) => x && typeof x === 'object' && 'memcmp' in x);
      need(size && Object.keys(size).length === 1 && size.dataSize === 424, 'dataSize 424 required');
      need(mem && Object.keys(mem).length === 1 && mem.memcmp && mem.memcmp.offset === 72 && ADDRESS(mem.memcmp.bytes) && (mem.memcmp.encoding === undefined || mem.memcmp.encoding === 'base58'), 'memcmp(72, config) required');
      need(policy.allowedConfigs === null || policy.allowedConfigs.has(mem.memcmp.bytes), 'config is not an approved zkfun config');
    },
  },
  getTransaction: {
    job: 'history',
    cost: 3,
    cache: { tier: 'immutable', onlyFinalizedNonNull: true },
    check(p) {
      arity(p, 1, 2);
      need(SIGNATURE(p[0]), 'signature');
      options(p[1], { commitment, encoding: (v) => v === 'json' || v === 'base64', maxSupportedTransactionVersion: (v) => v === 0 || v === 1 }, true);
      need(p[1].maxSupportedTransactionVersion !== undefined, 'maxSupportedTransactionVersion required');
    },
  },
  getSignaturesForAddress: {
    job: 'history',
    cost: 3,
    cache: {
      tier: 'immutable',
      ttlMs: 1_800_000,
      eligible: (p) => p?.[1]?.before !== undefined && finalizedCommitment(p[1]),
      accept: (p, result) => Array.isArray(result) && result.length > 0 && result.length >= (p?.[1]?.limit ?? 1000),
    },
    cacheFor(p, policy) {
      const o = p?.[1];
      if (!policy.feeAccounts || !policy.feeAccounts.has(p?.[0]) || !finalizedCommitment(o)) return null;
      if (o === undefined || o.before !== undefined || o.until !== undefined || o.minContextSlot !== undefined) return null;
      return { tier: 'shared', ttlMs: 20_000, staleMs: 10_000, accept: (_p, result) => Array.isArray(result) && result.length > 0 };
    },
    check(p) {
      arity(p, 1, 2);
      need(ADDRESS(p[0]), 'address');
      options(p[1], { commitment, limit: (v) => Number.isInteger(v) && v >= 1 && v <= 1000, before: SIGNATURE, until: SIGNATURE, minContextSlot });
    },
  },
  getBlockTime: { job: 'history', cost: 1, cache: { tier: 'immutable', onlyFinalizedNonNull: true }, check: (p) => (arity(p, 1, 1), need(SLOT(p[0]), 'slot')) },
  getBlocks: {
    job: 'history',
    cost: 3,
    costFor: (p) => 3 + Math.floor((p[1] - p[0]) / 50_000),
    check(p) {
      arity(p, 2, 3);
      need(SLOT(p[0]) && SLOT(p[1]) && p[1] >= p[0] && p[1] - p[0] <= 500_000, 'slot range of at most 500,000');
      options(p[2], { commitment });
    },
  },
  getBlock: {
    job: 'history',
    cost: 10,
    cache: { tier: 'immutable', onlyFinalizedNonNull: true },
    check(p) {
      arity(p, 2, 2);
      need(SLOT(p[0]), 'slot');
      options(p[1], { commitment, encoding: (v) => v === 'json', transactionDetails: (v) => v === 'accounts' || v === 'signatures' || v === 'none', rewards: (v) => v === false, maxSupportedTransactionVersion: (v) => v === 0 || v === 1 }, true);
      need(p[1].transactionDetails !== undefined && p[1].rewards === false, 'transactionDetails accounts/signatures/none and rewards false required');
    },
  },
  getTokenAccountsByOwner: {
    job: 'wallet',
    cost: 5,
    check(p) {
      arity(p, 2, 3);
      need(ADDRESS(p[0]), 'owner');
      const filter = p[1];
      need(filter && typeof filter === 'object' && Object.keys(filter).length === 1 && ((ADDRESS(filter.mint)) || TOKEN_PROGRAMS.has(filter.programId)), 'one mint or token-program filter');
      options(p[2], { commitment, encoding: base64Only, minContextSlot });
    },
  },
  getFeeForMessage: {
    job: 'wallet',
    cost: 1,
    check: (p) => (arity(p, 1, 2), need(typeof p[0] === 'string' && p[0].length <= MAX_TX_BASE64 && BASE64.test(p[0]), 'base64 message'), options(p[1], { commitment, minContextSlot })),
  },
  simulateTransaction: {
    job: 'simulation',
    cost: 5,
    check(p) {
      arity(p, 1, 2);
      need(typeof p[0] === 'string' && p[0].length <= MAX_TX_BASE64 && BASE64.test(p[0]), 'base64 transaction of at most 4,096 bytes');
      options(p[1], {
        encoding: base64Only,
        sigVerify: bool,
        replaceRecentBlockhash: bool,
        commitment,
        minContextSlot,
        accounts: (v) => typeof v === 'object' && v !== null && Object.keys(v).every((k) => k === 'addresses' || k === 'encoding') && Array.isArray(v.addresses) && v.addresses.length <= 64 && v.addresses.every(ADDRESS) && v.encoding === 'base64',
      }, true);
      need(p[1].encoding === 'base64', 'encoding must be base64');
    },
  },
  sendTransaction: {
    job: 'send',
    cost: 5,
    check(p) {
      arity(p, 1, 2);
      need(typeof p[0] === 'string' && p[0].length <= MAX_TX_BASE64 && BASE64.test(p[0]), 'base64 transaction of at most 4,096 bytes');
      options(p[1], { encoding: base64Only, skipPreflight: bool, preflightCommitment: commitment, maxRetries: (v) => Number.isInteger(v) && v >= 0 && v <= 10, minContextSlot }, true);
      need(p[1].encoding === 'base64', 'encoding must be base64');
    },
  },
});

export const PRIVATE_JOBS = new Set(['wallet', 'simulation', 'send', 'verify']);

export function checkCall(call, policy = { allowedConfigs: null, feeAccounts: null }) {
  if (call === null || typeof call !== 'object' || Array.isArray(call)) return { ok: false, code: -32600, message: 'invalid request' };
  if (call.jsonrpc !== '2.0' || typeof call.method !== 'string') return { ok: false, code: -32600, message: 'invalid request' };
  const spec = Object.hasOwn(METHODS, call.method) ? METHODS[call.method] : null;
  if (spec === null) return { ok: false, code: -32601, message: `method not allowed by the zkfun relay: ${call.method.slice(0, 64)}` };
  try {
    spec.check(call.params === undefined ? [] : call.params, policy);
  } catch (error) {
    if (error instanceof Invalid) return { ok: false, code: -32602, message: `invalid params for ${call.method}: ${error.message}` };
    return { ok: false, code: -32602, message: `invalid params for ${call.method}` };
  }
  const special = typeof spec.cacheFor === 'function' ? spec.cacheFor(call.params === undefined ? [] : call.params, policy) : null;
  return { ok: true, method: call.method, job: spec.job, cost: typeof spec.costFor === 'function' ? spec.costFor(call.params ?? []) : spec.cost, cache: special ?? spec.cache ?? null };
}
