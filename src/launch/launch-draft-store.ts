import { isAddress, type Address } from '@solana/kit';

import { verifyDataItem, type SignedDataItem } from '../arweave/ans104';

export const DRAFT_DB_NAME = 'zkfun-launch-drafts';
export const DRAFT_STORE_NAME = 'drafts';
export const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const DRAFT_MAX_TOTAL_BYTES = 512 * 1024;

export type StoredLaunchDraft = Readonly<{
  v: 1;
  mint: Address;
  creator: Address;
  network: string;
  createdAt: number;
  items: readonly Uint8Array[];
  envelope: Uint8Array;
}>;

export interface LaunchDraftStore {
  readonly kind: 'memory' | 'indexeddb';
  put(draft: StoredLaunchDraft): Promise<void>;
  get(mint: Address): Promise<StoredLaunchDraft | null>;
  remove(mint: Address): Promise<void>;
  list(): Promise<readonly StoredLaunchDraft[]>;
}

export function parseStoredDraft(value: unknown, now: number = Date.now()): StoredLaunchDraft | null {
  if (typeof value !== 'object' || value === null) return null;
  const d = value as Record<string, unknown>;
  if (d.v !== 1 || typeof d.mint !== 'string' || !isAddress(d.mint) || typeof d.creator !== 'string' || !isAddress(d.creator)) return null;
  if (typeof d.network !== 'string' || d.network.length === 0 || d.network.length > 256) return null;
  if (typeof d.createdAt !== 'number' || !Number.isSafeInteger(d.createdAt) || d.createdAt <= 0 || now - d.createdAt > DRAFT_MAX_AGE_MS || d.createdAt > now + 10 * 60 * 1000) return null;
  if (!Array.isArray(d.items) || d.items.length === 0 || d.items.length > 3 || !d.items.every((b) => b instanceof Uint8Array)) return null;
  if (!(d.envelope instanceof Uint8Array)) return null;
  const total = (d.items as Uint8Array[]).reduce((n, b) => n + b.length, 0) + d.envelope.length;
  if (total > DRAFT_MAX_TOTAL_BYTES) return null;
  return { v: 1, mint: d.mint, creator: d.creator, network: d.network, createdAt: d.createdAt, items: d.items as Uint8Array[], envelope: d.envelope };
}

export async function itemsOfDraft(draft: StoredLaunchDraft): Promise<readonly SignedDataItem[]> {
  const out: SignedDataItem[] = [];
  for (const bytes of draft.items) {
    const verified = await verifyDataItem(bytes);
    if (!verified.ok) continue;
    out.push({ id: verified.id, bytes, owner: verified.item.owner, signature: verified.item.signature, tags: verified.item.tags, data: verified.item.data });
  }
  return out;
}

export function createMemoryDraftStore(now: () => number = Date.now): LaunchDraftStore {
  const drafts = new Map<string, StoredLaunchDraft>();
  return {
    kind: 'memory',
    async put(draft) {
      drafts.set(draft.mint, { ...draft, items: draft.items.map((b) => b.slice()), envelope: draft.envelope.slice() });
    },
    async get(mint) {
      const d = drafts.get(mint);
      return d === undefined ? null : parseStoredDraft(d, now());
    },
    async remove(mint) {
      drafts.delete(mint);
    },
    async list() {
      return [...drafts.values()].flatMap((d) => parseStoredDraft(d, now()) ?? []);
    },
  };
}

const idbRequest = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });

export function createIndexedDbDraftStore(factory: IDBFactory | undefined = typeof indexedDB === 'undefined' ? undefined : indexedDB, now: () => number = Date.now): LaunchDraftStore {
  let opened: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> => {
    if (factory === undefined) return Promise.reject(new Error('IndexedDB is not available'));
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DRAFT_DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(DRAFT_STORE_NAME)) request.result.createObjectStore(DRAFT_STORE_NAME, { keyPath: 'mint' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB could not be opened'));
      request.onblocked = () => reject(new Error('IndexedDB is blocked'));
    }).catch((error: unknown) => {
      opened = null;
      throw error;
    });
    return opened;
  };
  const store = async (mode: IDBTransactionMode) => (await open()).transaction(DRAFT_STORE_NAME, mode).objectStore(DRAFT_STORE_NAME);
  return {
    kind: 'indexeddb',
    async put(draft) {
      await idbRequest((await store('readwrite')).put(draft));
    },
    async get(mint) {
      return parseStoredDraft(await idbRequest((await store('readonly')).get(mint)), now());
    },
    async remove(mint) {
      await idbRequest((await store('readwrite')).delete(mint));
    },
    async list() {
      const all = (await idbRequest((await store('readonly')).getAll())) as unknown[];
      return all.flatMap((d) => parseStoredDraft(d, now()) ?? []);
    },
  };
}

const envStores = new WeakMap<object, LaunchDraftStore>();

export function draftsOf(env: Readonly<{ drafts?: LaunchDraftStore }>): LaunchDraftStore {
  if (env.drafts !== undefined) return env.drafts;
  let store = envStores.get(env);
  if (store === undefined) envStores.set(env, (store = createMemoryDraftStore()));
  return store;
}

let browserStore: LaunchDraftStore | null = null;
export function browserDraftStore(): LaunchDraftStore {
  return (browserStore ??= createIndexedDbDraftStore());
}
