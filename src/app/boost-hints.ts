import type { Address, Signature } from '@solana/kit';

import { isSignatureText } from '../chain/signature';

export const BOOST_HINTS_KEY = 'zkfun.boostHints';
export const BOOST_HINTS_VERSION = 1;
export const MAX_BOOST_HINTS = 64;

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function parseBoostHints(text: string | null, network: string, recipient: Address): Signature[] {
  if (text === null || text.length > 16_384) return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  const v = value as { v?: unknown; network?: unknown; recipient?: unknown; signatures?: unknown } | null;
  if (typeof v !== 'object' || v === null || v.v !== BOOST_HINTS_VERSION || v.network !== network || v.recipient !== recipient || !Array.isArray(v.signatures)) return [];
  return [...new Set(v.signatures.slice(0, MAX_BOOST_HINTS).filter(isSignatureText))];
}

export function serializeBoostHints(network: string, recipient: Address, signatures: readonly Signature[]): string {
  return JSON.stringify({ v: BOOST_HINTS_VERSION, network, recipient, signatures: [...new Set(signatures)].slice(0, MAX_BOOST_HINTS) });
}

export type BoostHintStore = Readonly<{ read(network: string, recipient: Address): Signature[]; write(network: string, recipient: Address, signatures: readonly Signature[]): void }>;

export function createBoostHintStore(storage: StorageLike | null = browserStorage()): BoostHintStore {
  return {
    read(network, recipient) {
      try {
        return storage === null ? [] : parseBoostHints(storage.getItem(BOOST_HINTS_KEY), network, recipient);
      } catch {
        return [];
      }
    },
    write(network, recipient, signatures) {
      try {
        if (storage === null) return;
        if (signatures.length === 0) storage.removeItem(BOOST_HINTS_KEY);
        else storage.setItem(BOOST_HINTS_KEY, serializeBoostHints(network, recipient, signatures));
      } catch {}
    },
  };
}

function browserStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}
