import { getBase58Decoder, getBase58Encoder, getBase64Encoder, isAddress, type Address } from '@solana/kit';

import { DEFAULT_MAX_CONTEXT_LAG_SECONDS, DEFAULT_RPC_TIMEOUT_MS, parseUserRpcUrl, type RpcEndpoint } from './rpc';

export type ProgramAccountFilter = Readonly<{ dataSize: number }> | Readonly<{ memcmp: Readonly<{ offset: number; bytes: Uint8Array }> }>;

export type ProgramAccount = Readonly<{ address: Address; owner: Address; lamports: bigint; executable: boolean; data: Uint8Array }>;

export type ProgramAccountsResult = Readonly<{ endpoint: string; contextSlot: bigint; contextBlockTime: bigint; accounts: readonly ProgramAccount[] }>;

export type ProgramAccountsCallOptions = Readonly<{
  blockTime?: boolean;
  minContextSlot?: bigint;
}>;

export interface ProgramAccountsChain {
  getProgramAccounts(program: Address, filters: readonly ProgramAccountFilter[], options?: ProgramAccountsCallOptions): Promise<ProgramAccountsResult>;
  getBlockTime?(slot: bigint, options?: Readonly<{ maxAgeSeconds?: number; anchorSlots?: number }>): Promise<Readonly<{ endpoint: string; blockTime: bigint }>>;
}

export class ProgramAccountsUnsupported extends Error {
  constructor(readonly details: readonly string[]) {
    super(`No configured RPC provider supports program-account queries (getProgramAccounts): ${details.join('; ')}`);
    this.name = 'ProgramAccountsUnsupported';
  }
}

export class ProgramAccountsUnavailable extends Error {
  constructor(readonly details: readonly string[]) {
    super(`Program-account queries are unavailable right now: ${details.join('; ')}`);
    this.name = 'ProgramAccountsUnavailable';
  }
}

export const MAX_RATE_LIMIT_RETRIES = 3;
const MAX_BACKOFF_MS = 8_000;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const UNSUPPORTED_HTTP = new Set([401, 403, 404, 405, 410, 501]);

type FetchImpl = (input: string, init?: RequestInit) => Promise<Response>;

class Unsupported extends Error {}
class RateLimited extends Error {
  constructor(readonly retryAfterMs: number | null) {
    super('HTTP 429 rate limited');
  }
}

export const REFUSAL_MEMORY_MS = 10 * 60_000;
const refusedEndpoints = new Map<string, Readonly<{ detail: string; until: number }>>();
const refusalKey = (url: string, program: Address): string => `${url}\n${program}`;

export function resetProgramAccountsCapabilityMemory(): void {
  refusedEndpoints.clear();
}

export type ProgramAccountsChainConfig = Readonly<{
  endpoints: readonly RpcEndpoint[];
  userRpcUrl?: string;
  fetchImpl?: FetchImpl;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  maxContextLagSeconds?: number;
}>;

export function createProgramAccountsChain(config: ProgramAccountsChainConfig): ProgramAccountsChain {
  const endpoints: RpcEndpoint[] = [];
  if (config.userRpcUrl !== undefined) {
    const parsed = parseUserRpcUrl(config.userRpcUrl);
    if (!parsed.ok) throw new Error(parsed.error);
    endpoints.push({ label: 'User RPC', url: parsed.url });
  }
  endpoints.push(...config.endpoints);
  if (endpoints.length === 0) throw new Error('at least one RPC endpoint is required');
  const doFetch: FetchImpl = config.fetchImpl ?? ((input, init) => fetch(input, init));
  const now = config.now ?? Date.now;
  const sleep = config.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = config.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  const maxLag = BigInt(config.maxContextLagSeconds ?? DEFAULT_MAX_CONTEXT_LAG_SECONDS);

  async function call(endpoint: RpcEndpoint, method: string, params: unknown[]): Promise<unknown> {
    let networkRetried = false;
    for (let attempt = 0; ; attempt++) {
      try {
        return await callOnce(endpoint, method, params);
      } catch (error) {
        if (!networkRetried && error instanceof TypeError) {
          networkRetried = true;
          continue;
        }
        if (!(error instanceof RateLimited) || attempt >= MAX_RATE_LIMIT_RETRIES) throw error;
        const backoff = Math.min(MAX_BACKOFF_MS, error.retryAfterMs ?? 500 * 2 ** attempt) + Math.floor(Math.random() * 250);
        await sleep(backoff);
      }
    }
  }

  async function callOnce(endpoint: RpcEndpoint, method: string, params: unknown[]): Promise<unknown> {
    const response = await doFetch(endpoint.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after') ?? Number.NaN);
      await response.body?.cancel().catch(() => undefined);
      throw new RateLimited(Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null);
    }
    if (UNSUPPORTED_HTTP.has(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      throw new Unsupported(`HTTP ${response.status}`);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`HTTP ${response.status}`);
    }
    const json = (await response.json()) as { result?: unknown; error?: { code?: unknown; message?: unknown } };
    if (json.error !== undefined && json.error !== null) {
      const message = `${String(json.error.code ?? '')} ${String(json.error.message ?? '')}`.trim().slice(0, 160);
      if (json.error.code === -32005 || json.error.code === -32603) throw new Error(message);
      throw new Unsupported(message);
    }
    return json.result;
  }

  return {
    async getBlockTime(slot, options = {}) {
      const unavailable: string[] = [];
      const anchor = options.anchorSlots === undefined ? null : BigInt(options.anchorSlots);
      const candidates: bigint[] = [];
      if (anchor !== null) {
        const base = slot - (slot % anchor);
        for (let k = 0n; k <= 4n && base + k <= slot; k++) candidates.push(base + k);
      }
      if (candidates[candidates.length - 1] !== slot) candidates.push(slot);
      const limit = BigInt(options.maxAgeSeconds ?? config.maxContextLagSeconds ?? DEFAULT_MAX_CONTEXT_LAG_SECONDS) + (anchor === null ? 0n : BigInt(Math.ceil(Number(anchor) * 0.6)));
      for (const endpoint of endpoints) {
        for (const candidate of candidates) {
          try {
            const blockTime = await call(endpoint, 'getBlockTime', [Number(candidate)]);
            if (typeof blockTime !== 'number' || !Number.isSafeInteger(blockTime) || blockTime <= 0) throw new Error(`no block time for slot ${candidate}`);
            const lag = BigInt(Math.floor(now() / 1000)) - BigInt(blockTime);
            if (lag > limit) throw new Error(`stale: context slot ${slot} is ${lag}s behind local time`);
            return { endpoint: endpoint.label, blockTime: BigInt(blockTime) };
          } catch (error) {
            unavailable.push(`${endpoint.label}: ${error instanceof Error ? error.message : String(error)}`);
            if (error instanceof Error && error.message.startsWith('stale')) break;
          }
        }
      }
      throw new ProgramAccountsUnavailable(unavailable);
    },

    async getProgramAccounts(program, filters, callOptions = {}) {
      const unsupported: string[] = [];
      const unavailable: string[] = [];
      const wire = filters.map((f) => ('dataSize' in f ? { dataSize: f.dataSize } : { memcmp: { offset: f.memcmp.offset, bytes: base58(f.memcmp.bytes), encoding: 'base58' } }));
      for (const endpoint of endpoints) {
        const refused = refusedEndpoints.get(refusalKey(endpoint.url, program));
        if (refused !== undefined && refused.until > now()) {
          unsupported.push(`${endpoint.label}: ${refused.detail}`);
          continue;
        }
        if (refused !== undefined) refusedEndpoints.delete(refusalKey(endpoint.url, program));
        try {
          const result = await call(endpoint, 'getProgramAccounts', [program, { commitment: 'finalized', encoding: 'base64', withContext: true, filters: wire, ...(callOptions.minContextSlot !== undefined ? { minContextSlot: Number(callOptions.minContextSlot) } : {}) }]);
          const { contextSlot, accounts } = parseProgramAccounts(result, program);
          if (callOptions.blockTime === false) return { endpoint: endpoint.label, contextSlot, contextBlockTime: 0n, accounts };
          const blockTime = await call(endpoint, 'getBlockTime', [Number(contextSlot)]);
          if (typeof blockTime !== 'number' || !Number.isSafeInteger(blockTime) || blockTime <= 0) throw new Error(`no block time for context slot ${contextSlot}`);
          const lag = BigInt(Math.floor(now() / 1000)) - BigInt(blockTime);
          if (lag > maxLag) throw new Error(`stale: context slot ${contextSlot} is ${lag}s behind local time`);
          return { endpoint: endpoint.label, contextSlot, contextBlockTime: BigInt(blockTime), accounts };
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          if (error instanceof Unsupported) {
            refusedEndpoints.set(refusalKey(endpoint.url, program), { detail, until: now() + REFUSAL_MEMORY_MS });
            unsupported.push(`${endpoint.label}: ${detail}`);
          } else unavailable.push(`${endpoint.label}: ${detail}`);
        }
      }
      if (unavailable.length > 0) throw new ProgramAccountsUnavailable([...unavailable, ...unsupported]);
      throw new ProgramAccountsUnsupported(unsupported);
    },
  };
}

const base58 = (bytes: Uint8Array): string => getBase58Decoder().decode(bytes);

export function parseProgramAccounts(result: unknown, program: Address): { contextSlot: bigint; accounts: ProgramAccount[] } {
  const r = result as { context?: { slot?: unknown }; value?: unknown } | null;
  const slot = r?.context?.slot;
  if (typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot < 0) throw new Error('malformed: missing context slot');
  if (!Array.isArray(r?.value)) throw new Error('malformed: value is not an array');
  const seen = new Set<string>();
  const accounts = (r.value as { pubkey?: unknown; account?: { owner?: unknown; lamports?: unknown; executable?: unknown; data?: unknown } }[]).map((entry, i) => {
    const a = entry?.account;
    if (typeof entry?.pubkey !== 'string' || !isAddress(entry.pubkey)) throw new Error(`malformed: account ${i} pubkey`);
    if (seen.has(entry.pubkey)) throw new Error(`malformed: duplicate account ${entry.pubkey}`);
    seen.add(entry.pubkey);
    if (a?.owner !== program) throw new Error(`malformed: account ${i} is not owned by the queried program`);
    if (typeof a.lamports !== 'number' || !Number.isSafeInteger(a.lamports) || a.lamports < 0) throw new Error(`malformed: account ${i} lamports`);
    if (typeof a.executable !== 'boolean') throw new Error(`malformed: account ${i} executable`);
    const data = a.data;
    if (!Array.isArray(data) || data.length !== 2 || data[1] !== 'base64' || typeof data[0] !== 'string' || !BASE64.test(data[0])) throw new Error(`malformed: account ${i} data`);
    return { address: entry.pubkey, owner: program, lamports: BigInt(a.lamports), executable: a.executable, data: new Uint8Array(getBase64Encoder().encode(data[0])) };
  });
  return { contextSlot: BigInt(slot), accounts };
}

export const addressBytes = (value: Address): Uint8Array => new Uint8Array(getBase58Encoder().encode(value));
