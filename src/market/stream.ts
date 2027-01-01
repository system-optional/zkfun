import type { Address } from '@solana/kit';

import { WRAPPED_ZEC_MINT } from '../chain/constants';
import type { RpcEndpoint } from '../chain/rpc';
import type { RawAccount } from '../chain/types';
import { parseRawAccount } from './rpc';

export type PoolAccountUpdate = Readonly<{ slot: bigint; account: RawAccount | null }>;

export type StreamHandlers = Readonly<{
  onReady(): void;
  onAccount(update: PoolAccountUpdate): void;
  onClosed(reason: string): void;
}>;

export interface StreamConnection {
  close(): void;
}

export interface MarketStream {
  readonly label: string;
  watchAccount(address: Address, handlers: StreamHandlers): StreamConnection;
}

export type SocketLike = {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
};

export const SUBSCRIBE_TIMEOUT_MS = 10_000;
const OPEN = 1;

export function webSocketUrlFor(endpoint: RpcEndpoint): string {
  if (endpoint.wsUrl) return endpoint.wsUrl;
  const url = new URL(endpoint.url);
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
  return url.toString();
}

export function createSolanaWebSocketStream(
  options: Readonly<{
    url: string;
    label: string;
    createSocket?: (url: string) => SocketLike;
    subscribeTimeoutMs?: number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
  }>,
): MarketStream {
  const createSocket = options.createSocket ?? ((url: string) => new WebSocket(url) as unknown as SocketLike);
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  return {
    label: options.label,
    watchAccount(address, handlers) {
      let closed = false;
      let subscription: number | null = null;
      const socket = createSocket(options.url);
      const timer = setTimer(() => end('subscription was not confirmed in time'), options.subscribeTimeoutMs ?? SUBSCRIBE_TIMEOUT_MS);
      const detach = () => {
        socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      };
      function end(reason: string) {
        if (closed) return;
        closed = true;
        clearTimer(timer);
        detach();
        try {
          socket.close();
        } catch {}
        handlers.onClosed(reason);
      }
      socket.onopen = () => {
        socket.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'accountSubscribe', params: [address, { encoding: 'base64', commitment: 'confirmed' }] }));
      };
      socket.onmessage = (event) => {
        if (closed) return;
        let message: { id?: unknown; result?: unknown; error?: unknown; method?: unknown; params?: { subscription?: unknown; result?: { context?: { slot?: unknown }; value?: unknown } } };
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return end('malformed message');
        }
        if (message.id === 1) {
          if (typeof message.result !== 'number' || message.error !== undefined) return end(`subscription refused: ${JSON.stringify(message.error ?? message.result)}`);
          subscription = message.result;
          clearTimer(timer);
          handlers.onReady();
          return;
        }
        if (message.method !== 'accountNotification' || subscription === null || message.params?.subscription !== subscription) return;
        const slot = message.params.result?.context?.slot;
        if (typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot < 0) return end('malformed notification slot');
        try {
          handlers.onAccount({ slot: BigInt(slot), account: parseRawAccount(message.params.result?.value, options.label) });
        } catch {
          end('malformed account notification');
        }
      };
      socket.onerror = () => end('connection error');
      socket.onclose = (event) => end(`connection closed${event?.code ? ` (${event.code})` : ''}`);
      return {
        close() {
          if (closed) return;
          if (subscription !== null && socket.readyState === OPEN) {
            try {
              socket.send(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'accountUnsubscribe', params: [subscription] }));
            } catch {}
          }
          closed = true;
          clearTimer(timer);
          detach();
          try {
            socket.close();
          } catch {}
        },
      };
    },
  };
}

export const LIVE_PROBE_TIMEOUT_MS = 6_000;

export function probeLiveStream(url: string, options: Readonly<{ createSocket?: (url: string) => SocketLike; timeoutMs?: number }> = {}): Promise<boolean> {
  return new Promise((resolve) => {
    const stream = createSolanaWebSocketStream({ url, label: 'probe', createSocket: options.createSocket, subscribeTimeoutMs: options.timeoutMs ?? LIVE_PROBE_TIMEOUT_MS });
    let settled = false;
    const watch = stream.watchAccount(WRAPPED_ZEC_MINT, {
      onReady: () => {
        settled = true;
        watch.close();
        resolve(true);
      },
      onAccount: () => undefined,
      onClosed: () => {
        if (!settled) resolve(false);
        settled = true;
      },
    });
  });
}
