import {
  createSolanaRpcFromTransport,
  getBase64Encoder,
  isAddress,
  type Address,
  type RpcTransport,
} from '@solana/kit';

import { plainHttpMessage, scrubKitWording } from './rpc-plain-error';
import { defaultTransportFor } from './rpc-backoff';
import type { RpcJob } from './rpc-routing';
import type { AccountSnapshot, RawAccount } from './types';

export type RpcEndpoint = Readonly<{
  label: string;
  url: string;
  wsUrl?: string;
  kind?: 'relay' | 'public' | 'user' | 'local';
  jobs?: readonly RpcJob[];
  maxAccountsPerCall?: number;
}>;

export const DEFAULT_RPC_ENDPOINTS: readonly RpcEndpoint[] = Object.freeze([
  { label: 'PublicNode public mainnet', url: 'https://solana-rpc.publicnode.com', kind: 'public', jobs: ['reads', 'history', 'live', 'simulation', 'send'], maxAccountsPerCall: 10 },
  { label: 'Pocket Network public mainnet', url: 'https://solana.api.pocket.network', kind: 'public', jobs: ['reads', 'wallet', 'simulation', 'send'] },
]);

export const DEFAULT_MAX_CONTEXT_LAG_SECONDS = 120;
export const DEFAULT_RPC_TIMEOUT_MS = 15_000;
export const MAX_ACCOUNTS_PER_READ = 100;

export interface ReadOnlyChain {
  getAccounts(addresses: readonly Address[], options?: Readonly<{ dataSlice?: Readonly<{ offset: number; length: number }> }>): Promise<readonly AccountSnapshot[]>;
}

export type RpcFailureKind = 'unavailable' | 'malformed' | 'stale';

export class RpcFailure extends Error {
  constructor(
    readonly kind: RpcFailureKind,
    readonly endpoint: string,
    detail: string,
    cause?: unknown,
  ) {
    const plain = cause === undefined ? null : plainHttpMessage(endpoint, cause);
    super(plain ?? scrubKitWording(`${endpoint}: ${kind}: ${detail}`), cause === undefined ? undefined : { cause });
    this.plain = plain !== null;
    this.name = 'RpcFailure';
  }
  readonly plain: boolean;
}

export class AllRpcProvidersFailed extends Error {
  constructor(readonly failures: readonly RpcFailure[]) {
    super(failures.length > 0 && failures.every((f) => f.plain) ? [...new Set(failures.map((f) => f.message))].join(' ') : `all RPC providers failed: ${failures.map((f) => f.message).join('; ')}`);
    this.name = 'AllRpcProvidersFailed';
  }
}

export type RpcEvent = Readonly<{ type: 'success'; endpoint: string } | { type: 'failure'; failure: RpcFailure }>;

export async function getAccount(chain: ReadOnlyChain, address: Address): Promise<AccountSnapshot> {
  const [snapshot] = await chain.getAccounts([address]);
  return snapshot!;
}

export type RpcProviderOptions = Readonly<{
  label: string;
  transport: RpcTransport;
  now?: () => number;
  maxContextLagSeconds?: number;
  timeoutMs?: number;
  blockTimeAnchorSlots?: number;
}>;

export const ANCHOR_SLACK_SECONDS_PER_100_SLOTS = 60;
export const DEFAULT_BLOCK_TIME_ANCHOR_SLOTS = 100n;

export function createRpcProvider(options: RpcProviderOptions): ReadOnlyChain {
  const rpc = createSolanaRpcFromTransport(options.transport);
  const label = options.label;
  const now = options.now ?? Date.now;
  const maxLag = BigInt(options.maxContextLagSeconds ?? DEFAULT_MAX_CONTEXT_LAG_SECONDS);
  const timeoutMs = options.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  const anchor = options.blockTimeAnchorSlots === undefined ? null : BigInt(options.blockTimeAnchorSlots);
  const slack = anchor === null ? 0n : BigInt(Math.ceil((Number(anchor) / 100) * ANCHOR_SLACK_SECONDS_PER_100_SLOTS));
  const anchored = new Map<bigint, bigint>();
  const failedAnchors = new Set<bigint>();
  const askTime = async (slot: bigint): Promise<bigint | null> => {
    try {
      const t: unknown = await rpc.getBlockTime(slot).send({ abortSignal: AbortSignal.timeout(timeoutMs) });
      return typeof t === 'bigint' && t > 0n ? t : null;
    } catch {
      return null;
    }
  };

  return {
    async getAccounts(addresses, readOptions = {}) {
      assertAddressCount(addresses);
      let response: unknown;
      try {
        response = await rpc
          .getMultipleAccounts([...addresses], { commitment: 'finalized', encoding: 'base64', ...(readOptions.dataSlice ? { dataSlice: readOptions.dataSlice } : {}) })
          .send({ abortSignal: AbortSignal.timeout(timeoutMs) });
      } catch (error) {
        throw new RpcFailure('unavailable', label, describe(error), error);
      }
      const { slot, accounts } = parseMultipleAccounts(response, addresses.length, label);

      let blockTime: unknown;
      let usedAnchor = false;
      if (anchor !== null) {
        const base = slot - (slot % anchor);
        for (let k = 0n; k <= 4n && base + k <= slot && blockTime === undefined; k++) {
          if (failedAnchors.has(base + k)) continue;
          const known = anchored.get(base + k);
          const t = known ?? (await askTime(base + k));
          if (t === null) {
            failedAnchors.add(base + k);
            while (failedAnchors.size > 32) failedAnchors.delete(failedAnchors.values().next().value as bigint);
          } else {
            blockTime = t;
            usedAnchor = true;
            anchored.set(base + k, t);
            while (anchored.size > 8) anchored.delete(anchored.keys().next().value as bigint);
          }
        }
      }
      if (blockTime === undefined) {
        try {
          blockTime = await rpc.getBlockTime(slot).send({ abortSignal: AbortSignal.timeout(timeoutMs) });
        } catch (error) {
          throw new RpcFailure('unavailable', label, `getBlockTime(${slot}): ${describe(error)}`, error);
        }
      }
      if (typeof blockTime !== 'bigint' || blockTime <= 0n) {
        throw new RpcFailure('malformed', label, `no valid block time for context slot ${slot}`);
      }
      const lag = BigInt(Math.floor(now() / 1000)) - blockTime;
      if (lag > maxLag + (usedAnchor ? slack : 0n)) {
        throw new RpcFailure('stale', label, `context slot ${slot} block time is ${lag}s behind local time`);
      }
      return addresses.map((address, i) => ({
        address,
        contextSlot: slot,
        contextBlockTime: blockTime,
        account: accounts[i]!,
      }));
    },
  };
}

export function createFailoverChain(
  providers: readonly Readonly<{ label: string; chain: ReadOnlyChain; maxAccountsPerCall?: number }>[],
  observer?: (event: RpcEvent) => void,
): ReadOnlyChain {
  if (providers.length === 0) throw new Error('at least one RPC provider is required');
  return {
    async getAccounts(addresses, readOptions) {
      assertAddressCount(addresses);
      const failures: RpcFailure[] = [];
      for (const provider of providers) {
        if (provider.maxAccountsPerCall !== undefined && addresses.length > provider.maxAccountsPerCall) {
          failures.push(new RpcFailure('unavailable', provider.label, `not capable of a ${addresses.length}-account read (at most ${provider.maxAccountsPerCall} per call)`));
          continue;
        }
        try {
          const snapshots = await provider.chain.getAccounts(addresses, readOptions);
          observer?.({ type: 'success', endpoint: provider.label });
          return snapshots;
        } catch (error) {
          const failure =
            error instanceof RpcFailure ? error : new RpcFailure('unavailable', provider.label, describe(error), error);
          failures.push(failure);
          observer?.({ type: 'failure', failure });
        }
      }
      throw new AllRpcProvidersFailed(failures);
    },
  };
}

export type ReadOnlyChainConfig = Readonly<{
  userRpcUrl?: string;
  endpoints?: readonly RpcEndpoint[];
  transportFor?: (url: string) => RpcTransport;
  now?: () => number;
  maxContextLagSeconds?: number;
  timeoutMs?: number;
  observer?: (event: RpcEvent) => void;
  blockTimeAnchorSlots?: number;
}>;

export function createReadOnlyChain(config: ReadOnlyChainConfig = {}): ReadOnlyChain {
  const endpoints: RpcEndpoint[] = [];
  if (config.userRpcUrl !== undefined) {
    const parsed = parseUserRpcUrl(config.userRpcUrl);
    if (!parsed.ok) throw new Error(parsed.error);
    endpoints.push({ label: 'User RPC', url: parsed.url });
  }
  endpoints.push(...(config.endpoints ?? DEFAULT_RPC_ENDPOINTS));
  const transportFor = config.transportFor ?? defaultTransportFor;
  return createFailoverChain(
    endpoints.map((endpoint) => ({
      label: endpoint.label,
      maxAccountsPerCall: endpoint.maxAccountsPerCall,
      chain: createRpcProvider({
        label: endpoint.label,
        transport: transportFor(endpoint.url),
        now: config.now,
        maxContextLagSeconds: config.maxContextLagSeconds,
        timeoutMs: config.timeoutMs,
        blockTimeAnchorSlots: config.blockTimeAnchorSlots,
      }),
    })),
    config.observer,
  );
}

export function parseUserRpcUrl(input: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = input.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return { ok: false, error: 'RPC URL must be 1-2048 characters' };
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: 'RPC URL is not a valid URL' };
  }
  const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && localHost)) {
    return { ok: false, error: 'RPC URL must use https (http is allowed only for localhost)' };
  }
  if (url.username || url.password) return { ok: false, error: 'RPC URL must not contain a username or password' };
  if (url.hash) return { ok: false, error: 'RPC URL must not contain a #fragment' };
  return { ok: true, url: url.toString() };
}

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function parseMultipleAccounts(
  response: unknown,
  expected: number,
  label: string,
): { slot: bigint; accounts: (RawAccount | null)[] } {
  const malformed = (detail: string) => new RpcFailure('malformed', label, detail);
  if (!isRecord(response)) throw malformed('response is not an object');
  const context = response.context;
  if (!isRecord(context) || typeof context.slot !== 'bigint' || context.slot < 0n) {
    throw malformed('missing or invalid context.slot');
  }
  const value = response.value;
  if (!Array.isArray(value) || value.length !== expected) throw malformed('value is not an array of the requested length');
  const accounts = value.map((entry, i) => {
    if (entry === null) return null;
    if (!isRecord(entry)) throw malformed(`account ${i} is not an object`);
    const { owner, lamports, executable, data, space } = entry;
    if (typeof owner !== 'string' || !isAddress(owner)) throw malformed(`account ${i} owner is not an address`);
    if (typeof lamports !== 'bigint' || lamports < 0n) throw malformed(`account ${i} lamports invalid`);
    if (typeof executable !== 'boolean') throw malformed(`account ${i} executable invalid`);
    if (!Array.isArray(data) || data.length !== 2 || data[1] !== 'base64' || typeof data[0] !== 'string') {
      throw malformed(`account ${i} data is not base64-encoded`);
    }
    if (!BASE64.test(data[0])) throw malformed(`account ${i} data is not valid base64`);
    const bytes = new Uint8Array(getBase64Encoder().encode(data[0]));
    if (space !== undefined && space !== BigInt(bytes.length)) throw malformed(`account ${i} space != data length`);
    return { owner, lamports, executable, data: bytes } satisfies RawAccount;
  });
  return { slot: context.slot, accounts };
}

function assertAddressCount(addresses: readonly Address[]): void {
  if (addresses.length === 0 || addresses.length > MAX_ACCOUNTS_PER_READ) {
    throw new RangeError(`read 1-${MAX_ACCOUNTS_PER_READ} accounts at a time`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
