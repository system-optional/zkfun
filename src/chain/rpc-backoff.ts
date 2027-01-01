import { createDefaultRpcTransport, type RpcTransport } from '@solana/kit';

import { httpStatusOf, retryAfterMsOf } from './rpc-plain-error';

export const BACKOFF_BASE_MS = 2_000;
export const BACKOFF_CAP_MS = 30_000;
export const BACKOFF_MAX_WAIT_MS = 10_000;

type Gate = { blockedUntil: number; strikes: number; lastError: unknown; tail: Promise<void> };
const gates = new Map<string, Gate>();
const newGate = (): Gate => ({ blockedUntil: 0, strikes: 0, lastError: undefined, tail: Promise.resolve() });

export function resetRpcBackoff(): void {
  gates.clear();
}

function realSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function abortable(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      () => (signal.removeEventListener('abort', onAbort), resolve()),
      () => (signal.removeEventListener('abort', onAbort), resolve()),
    );
  });
}

export type BackoffOptions = Readonly<{ now?: () => number; sleep?: (ms: number, signal?: AbortSignal) => Promise<void> }>;

export function withRateLimitBackoff(url: string, inner: RpcTransport, options: BackoffOptions = {}): RpcTransport {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? realSleep;
  let gate: Gate;
  if (options.now !== undefined || options.sleep !== undefined) gate = newGate();
  else {
    gate = gates.get(url) ?? newGate();
    gates.set(url, gate);
  }

  async function settleBlock(signal?: AbortSignal): Promise<void> {
    const wait = gate.blockedUntil - now();
    if (wait <= 0) return;
    if (wait > BACKOFF_MAX_WAIT_MS) throw gate.lastError;
    await sleep(wait, signal);
  }

  const attempt = async <T>(request: Parameters<RpcTransport>[0]): Promise<T> => {
    try {
      const result = await inner<T>(request);
      gate.strikes = 0;
      return result;
    } catch (error) {
      if (httpStatusOf(error) === 429) {
        gate.strikes++;
        const delay = retryAfterMsOf(error) ?? Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** (gate.strikes - 1));
        gate.blockedUntil = now() + delay;
        gate.lastError = error;
      }
      throw error;
    }
  };

  return (async <T>(request: Parameters<RpcTransport>[0]): Promise<T> => {
    await settleBlock(request.signal);
    if (gate.strikes === 0) return attempt<T>(request);
    const previous = gate.tail;
    let release!: () => void;
    gate.tail = new Promise<void>((r) => (release = r));
    try {
      await abortable(previous, request.signal);
      await settleBlock(request.signal);
      return await attempt<T>(request);
    } finally {
      release();
    }
  }) as RpcTransport;
}

export function defaultTransportFor(url: string): RpcTransport {
  return withRateLimitBackoff(url, createDefaultRpcTransport({ url }));
}
