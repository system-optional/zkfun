import { isAddress, type Address } from '@solana/kit';

import { parseLaunchRecordEnvelope } from '../launch/record';
import { rememberPublishedLaunchRecord } from './launch-records';

const CHANNEL = 'zkfun-launches-v1';
const launches: Address[] = [];
const listeners = new Set<() => void>();
let channel: BroadcastChannel | null | undefined;

const toBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

function accept(mint: Address, recordBytes: Uint8Array | null): boolean {
  if (recordBytes !== null) {
    const parsed = parseLaunchRecordEnvelope(recordBytes);
    if (!parsed.ok || parsed.value.record.baseMint !== mint) return false;
    rememberPublishedLaunchRecord(recordBytes);
  }
  if (!launches.includes(mint)) launches.unshift(mint);
  for (const listener of listeners) listener();
  return true;
}

function getChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  try {
    channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
  } catch {
    channel = null;
  }
  if (channel !== null) {
    channel.onmessage = (event: MessageEvent) => {
      const data = event.data as { mint?: unknown; record?: unknown } | null;
      if (typeof data?.mint !== 'string' || !isAddress(data.mint)) return;
      let bytes: Uint8Array | null = null;
      if (typeof data.record === 'string' && data.record.length <= 32_768) {
        try {
          bytes = fromBase64(data.record);
        } catch {
          return;
        }
      }
      accept(data.mint, bytes);
    };
  }
  return channel;
}

export function noteFinalizedLaunch(mint: Address, recordBytes: Uint8Array | null = null): boolean {
  if (!accept(mint, recordBytes)) return false;
  try {
    getChannel()?.postMessage({ mint, record: recordBytes === null ? null : toBase64(recordBytes) });
  } catch {}
  return true;
}

const STORED_BYTES_MAX_ITEMS = 8;
const STORED_BYTES_MAX_TOTAL = 4 * 1024 * 1024;
const storedItems = new Map<string, Uint8Array>();

export function rememberStoredBytes(id: string, bytes: Uint8Array): void {
  if (!/^[A-Za-z0-9_-]{43}$/.test(id) || bytes.length > STORED_BYTES_MAX_TOTAL) return;
  storedItems.delete(id);
  storedItems.set(id, bytes.slice());
  let total = 0;
  for (const b of storedItems.values()) total += b.length;
  for (const key of [...storedItems.keys()]) {
    if (storedItems.size <= STORED_BYTES_MAX_ITEMS && total <= STORED_BYTES_MAX_TOTAL) break;
    total -= storedItems.get(key)!.length;
    storedItems.delete(key);
  }
}

export function storedBytes(id: string): Uint8Array | null {
  const bytes = storedItems.get(id);
  return bytes === undefined ? null : bytes.slice();
}

export function localLaunchMints(): readonly Address[] {
  return launches;
}

export function onLocalLaunch(listener: () => void): () => void {
  getChannel();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function clearLocalLaunches(): void {
  launches.length = 0;
  storedItems.clear();
}
