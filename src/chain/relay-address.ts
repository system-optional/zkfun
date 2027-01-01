import { getAddressDecoder, getAddressEncoder, isAddress } from '@solana/kit';

import { DEFAULT_RPC_ENDPOINTS, type RpcEndpoint } from './rpc';
import { routeFor } from './rpc-routing';

export const RECORD_PROGRAM = 'recr1L3PCGKLbckBqMNcJhuuyU1zgo8nBhfLVsJNwr5';
export const RECORD_SEED = 'zkfun-relay-v1';
export const HEADER_LEN = 33;
export const TEXT_PREFIX = 'zkfun-relay:v1:';
export const URL_PATTERN = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/;
export const REREAD_INTERVAL_MS = 60_000;
export const READ_TIMEOUT_MS = 10_000;

type FetchImpl = (input: string, init?: RequestInit) => Promise<Response>;

export async function relayRecordAddress(wallet: string): Promise<string> {
  const seed = new TextEncoder().encode(RECORD_SEED);
  const base = new Uint8Array(getAddressEncoder().encode(wallet as never));
  const owner = new Uint8Array(getAddressEncoder().encode(RECORD_PROGRAM as never));
  const input = new Uint8Array(base.length + seed.length + owner.length);
  input.set(base, 0);
  input.set(seed, base.length);
  input.set(owner, base.length + seed.length);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  return getAddressDecoder().decode(hash);
}

export function parseRelayText(text: string): string | null {
  if (!text.startsWith(TEXT_PREFIX)) return null;
  const url = text.slice(TEXT_PREFIX.length);
  return URL_PATTERN.test(url) ? url : null;
}

function fromBase64(b64: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export function relayAddressFromAccount(info: unknown, wallet: string): string | null {
  try {
    if (typeof info !== 'object' || info === null) return null;
    const { owner, data } = info as { owner?: unknown; data?: unknown };
    if (owner !== RECORD_PROGRAM) return null;
    if (!Array.isArray(data) || data[1] !== 'base64' || typeof data[0] !== 'string') return null;
    const bytes = fromBase64(data[0]);
    if (bytes === null || bytes.length < HEADER_LEN || bytes[0] !== 1) return null;
    if (getAddressDecoder().decode(bytes.subarray(1, HEADER_LEN)) !== wallet) return null;
    let end = bytes.length;
    while (end > HEADER_LEN && bytes[end - 1] === 0) end--;
    return parseRelayText(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(HEADER_LEN, end)));
  } catch {
    return null;
  }
}

export type ReadRelayOptions = Readonly<{
  fetchImpl?: FetchImpl;
  endpoints?: readonly RpcEndpoint[];
  timeoutMs?: number;
}>;

export async function readRelayAddress(wallet: string, options: ReadRelayOptions = {}): Promise<string | null> {
  try {
    if (!isAddress(wallet)) return null;
    const doFetch: FetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    const endpoints = (options.endpoints ?? routeFor(DEFAULT_RPC_ENDPOINTS, 'reads').endpoints).filter((e) => e.kind === 'public');
    const record = await relayRecordAddress(wallet);
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [record, { encoding: 'base64', commitment: 'confirmed' }] });
    for (const endpoint of endpoints) {
      try {
        const res = await doFetch(endpoint.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(options.timeoutMs ?? READ_TIMEOUT_MS) });
        if (!res.ok) continue;
        const json = (await res.json()) as { error?: unknown; result?: { value?: unknown } };
        if (json.error) continue;
        return relayAddressFromAccount(json.result?.value ?? null, wallet);
      } catch {
        continue;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export type RelayDiscovery = Readonly<{
  url(): string | null;
  refresh(): Promise<void>;
  noteFailure(): void;
  settled(): Promise<void>;
  version(): number;
  subscribe(listener: () => void): () => void;
}>;

export function createRelayDiscovery(options: Readonly<{ read: () => Promise<string | null>; now?: () => number }>): RelayDiscovery {
  const now = options.now ?? Date.now;
  let address: string | null = null;
  let down = false;
  let lastReadAt: number | null = null;
  let inflight: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let version = 0;
  let markSettled!: () => void;
  const firstRead = new Promise<void>((resolve) => (markSettled = resolve));
  const listeners = new Set<() => void>();
  const changed = () => {
    version++;
    for (const l of [...listeners]) l();
  };
  const schedule = () => {
    if (timer !== null || !down) return;
    const wait = lastReadAt === null ? 0 : Math.max(0, REREAD_INTERVAL_MS - (now() - lastReadAt));
    timer = setTimeout(() => {
      timer = null;
      void refresh();
    }, wait);
  };
  const refresh = (): Promise<void> => {
    if (inflight) return inflight;
    lastReadAt = now();
    inflight = options
      .read()
      .catch(() => null)
      .then((url) => {
        if (url !== null && (url !== address || down)) {
          address = url;
          down = false;
          changed();
        }
      })
      .finally(() => {
        inflight = null;
        markSettled();
        schedule();
      });
    return inflight;
  };
  return {
    url: () => (down ? null : address),
    refresh,
    noteFailure() {
      if (address === null || down) return;
      down = true;
      changed();
      schedule();
    },
    settled: () => firstRead,
    version: () => version,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const configured = import.meta.env.VITE_ZKFUN_RELAY_WALLET;
const wallet = typeof configured === 'string' && isAddress(configured) ? configured : null;

export const relayDiscovery: RelayDiscovery | null = wallet === null ? null : createRelayDiscovery({ read: () => readRelayAddress(wallet) });

function sameOrigin(requested: string, target: string): boolean {
  try {
    return new URL(requested).origin === new URL(target).origin;
  } catch {
    return false;
  }
}

export const DISCOVERY_WAIT_MS = 4_000;
export const SLOW_ABORT_MS = 10_000;

export type StartRelayDiscoveryOptions = Readonly<{
  backupOrigins?: readonly string[];
  waitMs?: number;
  slowAbortMs?: number;
}>;

function backupOriginsFromBuild(): string[] {
  const configured = import.meta.env.VITE_ZKFUN_RELAY_URL;
  if (typeof configured !== 'string') return [];
  try {
    return [new URL(configured).origin];
  } catch {
    return [];
  }
}

export function startRelayDiscovery(discovery: RelayDiscovery | null = relayDiscovery, options: StartRelayDiscoveryOptions = {}): void {
  if (discovery === null || typeof globalThis.fetch !== 'function') return;
  const original = globalThis.fetch.bind(globalThis);
  const backups = (options.backupOrigins ?? backupOriginsFromBuild()).map((o) => new URL(o).origin);
  const waitMs = options.waitMs ?? DISCOVERY_WAIT_MS;
  const slowAbortMs = options.slowAbortMs ?? SLOW_ABORT_MS;
  let firstSettled = false;
  void discovery.settled().then(() => {
    firstSettled = true;
  });
  const signalOf = (input: RequestInfo | URL, init: RequestInit | undefined): AbortSignal | null => init?.signal ?? (typeof input === 'object' && 'signal' in input ? input.signal : null);
  const isTimeout = (x: unknown): boolean => typeof x === 'object' && x !== null && (x as { name?: unknown }).name === 'TimeoutError';
  const isCallerAbort = (error: unknown, signal: AbortSignal | null): boolean => {
    if (isTimeout(error) || (signal?.aborted === true && isTimeout(signal.reason))) return false;
    return signal?.aborted === true || (typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError');
  };
  const watched = (input: RequestInfo | URL, init: RequestInit | undefined) => {
    const started = Date.now();
    return original(input, init).then(
      (res) => {
        if (res.status >= 500) discovery.noteFailure();
        return res;
      },
      (error: unknown) => {
        if (!isCallerAbort(error, signalOf(input, init)) || Date.now() - started >= slowAbortMs) discovery.noteFailure();
        throw error;
      },
    );
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const requested = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (backups.some((b) => sameOrigin(requested, b))) {
      if (!firstSettled) {
        const signal = signalOf(input, init);
        if (signal?.aborted) throw signal.reason;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let onAbort: (() => void) | undefined;
        const aborted = new Promise<never>((_, reject) => {
          onAbort = () => reject(signal!.reason);
          signal?.addEventListener('abort', onAbort, { once: true });
        });
        try {
          await Promise.race([discovery.settled(), new Promise<void>((r) => (timer = setTimeout(r, waitMs))), aborted]);
        } finally {
          clearTimeout(timer);
          if (onAbort) signal?.removeEventListener('abort', onAbort);
        }
      }
      const main = discovery.url();
      const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
      if (main !== null && method === 'POST') {
        try {
          const rerouted = new URL(requested);
          rerouted.protocol = new URL(main).protocol;
          rerouted.host = new URL(main).host;
          const res = await watched(typeof input === 'object' && !(input instanceof URL) ? new Request(rerouted.href, input.clone()) : rerouted.href, init);
          if (res.status < 500) return res;
        } catch (error) {
          if (signalOf(input, init)?.aborted === true || isCallerAbort(error, null)) throw error;
        }
      }
    }
    const target = discovery.url();
    if (target === null || !sameOrigin(requested, target)) return original(input, init);
    return watched(input, init);
  }) as typeof fetch;
  void discovery.refresh();
}
