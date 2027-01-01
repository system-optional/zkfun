import { useEffect, useState } from 'react';

import {
  PENDING_SENDS_KEY,
  PENDING_SEND_KEY_PREFIX,
  PENDING_SEND_MAX_AGE_MS,
  parsePendingSends,
  parseStoredPendingSend,
  pendingSendStorageKey,
  serializePendingSend,
  serializeStoredPendingSend,
  type PendingSend,
  type PendingSendStore,
  requirePendingSendsWritable,
  type SendLocks,
} from '../chain/pending-sends';
import { FEE_RIGHT_TRANSFER_KEY_PREFIX, type PendingTransferRecord, type PendingTransferStore } from '../graduation/transfer';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key'> & Readonly<{ length: number }>;

export const PENDING_SENDS_PROBE_KEY = 'zkfun.pendingSends.check';

export function createBrowserPendingSends(options: Readonly<{ storage?: StorageLike | null; now?: () => number }> = {}): PendingSendStore {
  const storage = options.storage !== undefined ? options.storage : browserStorage();
  const now = options.now ?? Date.now;
  if (storage === null) {
    return {
      kind: 'local',
      list: () => [],
      put() {
        throw new Error('pending sends: browser storage is unavailable');
      },
      remove() {},
      writable: () => false,
    };
  }
  const recordKeys = (): string[] => {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k !== null && k.startsWith(PENDING_SEND_KEY_PREFIX)) keys.push(k);
    }
    return keys;
  };
  const moveLegacy = (): PendingSend[] => {
    const legacy = parsePendingSends(storage.getItem(PENDING_SENDS_KEY), now());
    if (storage.getItem(PENDING_SENDS_KEY) === null) return [];
    try {
      for (const r of legacy) if (storage.getItem(pendingSendStorageKey(r)) === null) storage.setItem(pendingSendStorageKey(r), serializeStoredPendingSend(r));
      storage.removeItem(PENDING_SENDS_KEY);
      return [];
    } catch {
      return legacy;
    }
  };
  const read = (): PendingSend[] => {
    const out = new Map<string, PendingSend>(moveLegacy().map((r) => [r.signature, r]));
    for (const k of recordKeys()) {
      const r = parseStoredPendingSend(k, storage.getItem(k), now());
      if (r !== null) out.set(r.signature, r);
      else {
        try {
          storage.removeItem(k);
        } catch {}
      }
    }
    return [...out.values()];
  };
  return {
    kind: 'local',
    list() {
      try {
        return read();
      } catch {
        return [];
      }
    },
    put(record) {
      storage.setItem(pendingSendStorageKey(record), serializeStoredPendingSend(record));
    },
    remove(signature) {
      try {
        for (const k of recordKeys()) if (parseStoredPendingSend(k, storage.getItem(k), now())?.signature === signature) storage.removeItem(k);
        const legacy = storage.getItem(PENDING_SENDS_KEY);
        if (legacy !== null) {
          const rest = parsePendingSends(legacy, now()).filter((r) => r.signature !== signature);
          if (rest.length === 0) storage.removeItem(PENDING_SENDS_KEY);
          else storage.setItem(PENDING_SENDS_KEY, JSON.stringify({ v: 1, records: rest.map(serializePendingSend) }));
        }
      } catch {}
    },
    writable() {
      try {
        storage.setItem(PENDING_SENDS_PROBE_KEY, '1');
        const ok = storage.getItem(PENDING_SENDS_PROBE_KEY) === '1';
        storage.removeItem(PENDING_SENDS_PROBE_KEY);
        return ok;
      } catch {
        return false;
      }
    },
  };
}

export function createBrowserFeeRightTransferStore(storage: StorageLike | null = browserStorage(), now: () => number = Date.now): PendingTransferStore | null {
  if (storage === null) return null;
  const parse = (text: string | null): PendingTransferRecord | null => {
    if (text === null) return null;
    try {
      const v = JSON.parse(text) as { signature?: unknown; lastValidBlockHeight?: unknown; blockhash?: unknown; destination?: unknown; savedAtMs?: unknown };
      if (typeof v.signature !== 'string' || typeof v.lastValidBlockHeight !== 'string' || !/^\d+$/.test(v.lastValidBlockHeight) || typeof v.destination !== 'string' || typeof v.savedAtMs !== 'number') return null;
      if (v.blockhash !== undefined && (typeof v.blockhash !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v.blockhash))) return null;
      return { signature: v.signature as PendingTransferRecord['signature'], lastValidBlockHeight: BigInt(v.lastValidBlockHeight), ...(v.blockhash !== undefined ? { blockhash: v.blockhash } : {}), destination: v.destination as PendingTransferRecord['destination'], savedAtMs: v.savedAtMs };
    } catch {
      return null;
    }
  };
  return {
    get(key) {
      try {
        const text = storage.getItem(key);
        const record = parse(text);
        if (text !== null && (record === null || record.savedAtMs > now() + 10 * 60 * 1000 || now() - record.savedAtMs > PENDING_SEND_MAX_AGE_MS)) {
          storage.removeItem(key);
          return null;
        }
        return record;
      } catch {
        return null;
      }
    },
    set(key, record) {
      const text = JSON.stringify({ signature: record.signature, lastValidBlockHeight: record.lastValidBlockHeight.toString(), ...(record.blockhash !== undefined ? { blockhash: record.blockhash } : {}), destination: record.destination, savedAtMs: record.savedAtMs });
      storage.setItem(key, text);
      if (storage.getItem(key) !== text) throw new Error('pending transfer record was not stored');
    },
    remove(key) {
      try {
        storage.removeItem(key);
      } catch {}
    },
  };
}

export function clearExpiredFeeRightTransfers(storage: (StorageLike & Readonly<{ length: number }>) | null = browserStorage(), now: () => number = Date.now): number {
  if (storage === null) return 0;
  const store = createBrowserFeeRightTransferStore(storage, now)!;
  let removed = 0;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k !== null && k.startsWith(FEE_RIGHT_TRANSFER_KEY_PREFIX)) keys.push(k);
    }
    for (const k of keys) {
      store.get(k);
      if (storage.getItem(k) === null) removed++;
    }
  } catch {}
  return removed;
}

let pageStore: PendingSendStore | null = null;

export const browserPendingSends = (): PendingSendStore => (pageStore ??= createBrowserPendingSends());

function browserStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export const PENDING_STORAGE_BLOCKED_TEXT =
  "This browser isn't letting zkfun save data for this site right now (site data is blocked, or storage is full). zkfun has to remember a payment, launch or trade until it has a final result, so sending is turned off here. Allow site data for this site, or free some space, then try again.";
export const SEND_LOCKS_MISSING_TEXT =
  "This browser can't make sure that only one zkfun tab sends a transaction at a time, so sending is turned off here. Update your browser, or use a current Chrome, Firefox, Safari or Brave.";

export type SendReadiness = 'ok' | 'storage' | 'tabs';

const readiness = (store: PendingSendStore, locks: SendLocks | undefined): SendReadiness => {
  try {
    requirePendingSendsWritable(store);
  } catch {
    return 'storage';
  }
  return locks?.available?.() === false ? 'tabs' : 'ok';
};

export function useSendReadiness(env: Readonly<{ pendingSends?: PendingSendStore; sendLocks?: SendLocks }>, store: PendingSendStore): SendReadiness {
  const [state, setState] = useState(() => readiness(store, env.sendLocks));
  useEffect(() => {
    const recheck = () => setState(readiness(store, env.sendLocks));
    recheck();
    window.addEventListener('focus', recheck);
    return () => window.removeEventListener('focus', recheck);
  }, [store, env.sendLocks]);
  return state;
}
