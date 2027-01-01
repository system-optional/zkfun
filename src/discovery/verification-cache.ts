import { isAddress, type Address, type Signature } from '@solana/kit';
import { isSignatureText } from '../chain/signature';

export const VERIFICATION_CACHE_DB = 'zkfun-verification';
export const VERIFICATION_CACHE_SCHEMA = 2;
const STORE = 'facts';
const BY_AT = 'by-at';
export const MAX_CACHED_FACTS = 20_000;
const PRUNE_TO = 0.9;
export const MAX_RECORD_BYTES = 64 * 1024;
export const IMPORTED_VERIFIER = 'imported';

export type CachedLaunchRecord = Readonly<{ bytes: Uint8Array; sha256: string; verifier: string; creation?: Readonly<{ slot: string; blockTime: string }> }>;

export type CacheStats = Readonly<{ kind: 'device' | 'memory'; facts: number; records: number; migrations: number; imported: number; approxBytes: number }>;

export type PortableFact =
  | Readonly<{ k: string; bytes: string; sha256: string; verifier: string; at: number }>
  | Readonly<{ k: string; signature: string; at: number }>;

export type ImportReport = Readonly<{ accepted: number; rejected: number; skippedExisting: number; reasons: Readonly<Record<string, number>> }>;

export interface VerificationCache {
  readonly kind: 'device' | 'memory';
  launchRecord(policySha256: string, mint: Address): Promise<CachedLaunchRecord | null>;
  rememberLaunchRecord(policySha256: string, mint: Address, record: CachedLaunchRecord): Promise<void>;
  migrationSignature(policySha256: string, dbcPool: Address): Promise<Signature | null>;
  rememberMigration(policySha256: string, dbcPool: Address, signature: Signature): Promise<void>;
  clear(): Promise<void>;
  stats(): Promise<CacheStats>;
  exportFacts(): Promise<readonly PortableFact[]>;
  importFacts(facts: readonly unknown[]): Promise<ImportReport>;
  prune(maxFacts?: number): Promise<number>;
  knownMints?(policySha256: string): Promise<readonly Address[]>;
}

export type StoredFact = Readonly<{
  k: string;
  at: number;
  sha256?: string;
  verifier?: string;
  signature?: string;
  z?: Uint8Array;
  raw?: Uint8Array;
  bytes?: string;
  creation?: Readonly<{ slot: string; blockTime: string }>;
  src?: 'device' | 'imported';
}>;

const toBase64 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const KEY = /^(rec|mig):[0-9a-f]{64}:([1-9A-HJ-NP-Za-km-z]{32,44})$/;

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

const hasCompression = () => typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';

async function pipeThrough(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = await new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream)).arrayBuffer();
  return new Uint8Array(out);
}

const DECIMAL = /^(0|[1-9]\d{0,19})$/;
function validCreation(value: unknown): value is { slot: string; blockTime: string } {
  const c = value as { slot?: unknown; blockTime?: unknown } | null | undefined;
  return typeof c === 'object' && c !== null && typeof c.slot === 'string' && DECIMAL.test(c.slot) && typeof c.blockTime === 'string' && DECIMAL.test(c.blockTime);
}

async function packRecord(k: string, record: CachedLaunchRecord, src: 'device' | 'imported'): Promise<StoredFact> {
  const base = {
    k,
    at: src === 'imported' ? 1 : Date.now(),
    sha256: record.sha256,
    verifier: record.verifier,
    src,
    ...(src === 'device' && validCreation(record.creation) ? { creation: { slot: record.creation.slot, blockTime: record.creation.blockTime } } : {}),
  };
  if (hasCompression()) {
    try {
      return { ...base, z: await pipeThrough(record.bytes, new CompressionStream('deflate-raw')) };
    } catch {}
  }
  return { ...base, raw: record.bytes.slice() };
}

async function unpackRecord(fact: StoredFact | undefined): Promise<CachedLaunchRecord | null> {
  if (!fact || typeof fact.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(fact.sha256) || typeof fact.verifier !== 'string') return null;
  try {
    let bytes: Uint8Array;
    if (fact.z instanceof Uint8Array) bytes = await pipeThrough(fact.z, new DecompressionStream('deflate-raw'));
    else if (fact.raw instanceof Uint8Array) bytes = fact.raw;
    else if (typeof fact.bytes === 'string') bytes = fromBase64(fact.bytes);
    else return null;
    if (bytes.length === 0 || bytes.length > MAX_RECORD_BYTES || (await sha256Hex(bytes)) !== fact.sha256) return null;
    const imported = fact.src === 'imported';
    return {
      bytes,
      sha256: fact.sha256,
      verifier: imported ? IMPORTED_VERIFIER : fact.verifier,
      ...(!imported && validCreation(fact.creation) ? { creation: { slot: fact.creation.slot, blockTime: fact.creation.blockTime } } : {}),
    };
  } catch {
    return null;
  }
}

const approxSize = (f: StoredFact) => f.k.length + 40 + (f.z?.length ?? f.raw?.length ?? f.bytes?.length ?? 0) + (f.signature?.length ?? 0) + (f.sha256 ? 64 : 0) + (f.verifier?.length ?? 0);

export interface FactStore {
  readonly kind: 'device' | 'memory';
  get(k: string): Promise<StoredFact | undefined>;
  put(fact: StoredFact): Promise<void>;
  delete(k: string): Promise<void>;
  all(): Promise<StoredFact[]>;
  count(): Promise<number>;
  deleteOldest(n: number): Promise<number>;
  clear(): Promise<void>;
}

export function createMemoryFactStore(): FactStore {
  const facts = new Map<string, StoredFact>();
  return {
    kind: 'memory',
    get: async (k) => facts.get(k),
    put: async (f) => void facts.set(f.k, f),
    delete: async (k) => void facts.delete(k),
    all: async () => [...facts.values()],
    count: async () => facts.size,
    async deleteOldest(n) {
      const victims = [...facts.values()].sort((a, b) => a.at - b.at || (a.k < b.k ? -1 : 1)).slice(0, Math.max(0, n));
      for (const v of victims) facts.delete(v.k);
      return victims.length;
    },
    clear: async () => facts.clear(),
  };
}

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export function browserIndexedDB(): IDBFactory | undefined {
  try {
    return typeof indexedDB === 'undefined' ? undefined : indexedDB;
  } catch {
    return undefined;
  }
}

export function createIndexedDbFactStore(idb: IDBFactory | undefined, onUnavailable?: (reason: string) => void): FactStore {
  const memory = createMemoryFactStore();
  if (idb === undefined) {
    onUnavailable?.('IndexedDB is not available in this browser context');
    return memory;
  }
  let opened: Promise<IDBDatabase | null> | null = null;
  const db = () =>
    (opened ??= new Promise<IDBDatabase | null>((resolve) => {
      try {
        const open = idb.open(VERIFICATION_CACHE_DB, VERIFICATION_CACHE_SCHEMA);
        open.onupgradeneeded = (event) => {
          const database = open.result;
          const store = database.objectStoreNames.contains(STORE) ? open.transaction!.objectStore(STORE) : database.createObjectStore(STORE, { keyPath: 'k' });
          if ((event.oldVersion ?? 0) < 2 && !store.indexNames.contains(BY_AT)) store.createIndex(BY_AT, 'at');
        };
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => {
          onUnavailable?.(open.error?.name ?? 'open failed');
          resolve(null);
        };
        open.onblocked = () => {
          onUnavailable?.('blocked by another open zkfun tab');
          resolve(null);
        };
      } catch (error) {
        onUnavailable?.(error instanceof Error ? error.name : 'open failed');
        resolve(null);
      }
    }));
  async function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>, fallback: () => Promise<T>): Promise<T> {
    const d = await db();
    if (d === null) return fallback();
    try {
      return await request(fn(d.transaction(STORE, mode).objectStore(STORE)));
    } catch {
      return fallback();
    }
  }
  return {
    kind: 'device',
    get: (k) => tx('readonly', (s) => s.get(k) as IDBRequest<StoredFact | undefined>, () => memory.get(k)),
    async put(f) {
      await tx<IDBValidKey | void>('readwrite', (s) => s.put(f) as IDBRequest<IDBValidKey | void>, () => memory.put(f));
    },
    async delete(k) {
      await tx<undefined | void>('readwrite', (s) => s.delete(k) as IDBRequest<undefined | void>, () => memory.delete(k));
    },
    all: () => tx('readonly', (s) => s.getAll() as IDBRequest<StoredFact[]>, () => memory.all()),
    count: () => tx('readonly', (s) => s.count(), () => memory.count()),
    async deleteOldest(n) {
      const d = await db();
      if (d === null) return memory.deleteOldest(n);
      if (n <= 0) return 0;
      try {
        return await new Promise<number>((resolve, reject) => {
          const t = d.transaction(STORE, 'readwrite');
          const store = t.objectStore(STORE);
          let deleted = 0;
          const cursor = (store.indexNames.contains(BY_AT) ? store.index(BY_AT) : store).openCursor();
          cursor.onsuccess = () => {
            const c = cursor.result;
            if (c === null || deleted >= n) return;
            c.delete();
            deleted++;
            c.continue();
          };
          t.oncomplete = () => resolve(deleted);
          t.onerror = () => reject(t.error);
        });
      } catch {
        return 0;
      }
    },
    async clear() {
      await memory.clear();
      const d = await db();
      if (d === null) {
        try {
          await request(idb.deleteDatabase(VERIFICATION_CACHE_DB) as unknown as IDBRequest<undefined>);
          opened = null;
        } catch {}
        return;
      }
      try {
        await request(d.transaction(STORE, 'readwrite').objectStore(STORE).clear());
      } catch {}
    },
  };
}

export function createVerificationCache(store: FactStore, options: Readonly<{ maxFacts?: number }> = {}): VerificationCache {
  const maxFacts = options.maxFacts ?? MAX_CACHED_FACTS;
  let writesSincePrune = 0;
  async function prune(limit = maxFacts): Promise<number> {
    const n = await store.count();
    if (n <= limit) return 0;
    return store.deleteOldest(n - Math.floor(limit * PRUNE_TO));
  }
  const maybePrune = async () => {
    if (++writesSincePrune < 100) return;
    writesSincePrune = 0;
    await prune(maxFacts);
  };
  const recKey = (policy: string, mint: string) => `rec:${policy}:${mint}`;
  const migKey = (policy: string, pool: string) => `mig:${policy}:${pool}`;
  return {
    get kind() {
      return store.kind;
    },
    async launchRecord(policy, mint) {
      const fact = await store.get(recKey(policy, mint)).catch(() => undefined);
      const record = await unpackRecord(fact);
      if (fact !== undefined && record === null) await store.delete(fact.k).catch(() => undefined);
      return record;
    },
    async rememberLaunchRecord(policy, mint, record) {
      await store.put(await packRecord(recKey(policy, mint), record, 'device')).catch(() => undefined);
      await maybePrune().catch(() => undefined);
    },
    async migrationSignature(policy, pool) {
      const fact = await store.get(migKey(policy, pool)).catch(() => undefined);
      return typeof fact?.signature === 'string' && isSignatureText(fact.signature) ? (fact.signature as Signature) : null;
    },
    async rememberMigration(policy, pool, signature) {
      await store.put({ k: migKey(policy, pool), signature, at: Date.now(), src: 'device' }).catch(() => undefined);
      await maybePrune().catch(() => undefined);
    },
    async knownMints(policy) {
      const prefix = `rec:${policy}:`;
      return (await store.all().catch(() => [] as StoredFact[])).flatMap((f) => (f.k.startsWith(prefix) && KEY.test(f.k) && f.src !== 'imported' ? [f.k.slice(prefix.length) as Address] : [])).sort();
    },
    clear: () => store.clear(),
    async stats() {
      const all = await store.all().catch(() => [] as StoredFact[]);
      return {
        kind: store.kind,
        facts: all.length,
        records: all.filter((f) => f.k.startsWith('rec:')).length,
        migrations: all.filter((f) => f.k.startsWith('mig:')).length,
        imported: all.filter((f) => f.src === 'imported').length,
        approxBytes: all.reduce((n, f) => n + approxSize(f), 0),
      };
    },
    async exportFacts() {
      const out: PortableFact[] = [];
      const day = (at: number) => Math.floor(at / 86_400_000) * 86_400_000;
      for (const f of (await store.all().catch(() => [] as StoredFact[])).sort((a, b) => (a.k < b.k ? -1 : 1))) {
        if (f.k.startsWith('mig:')) {
          if (typeof f.signature === 'string') out.push({ k: f.k, signature: f.signature, at: day(f.at) });
          continue;
        }
        const r = await unpackRecord(f);
        if (r !== null) out.push({ k: f.k, bytes: toBase64(r.bytes), sha256: r.sha256, verifier: typeof f.verifier === 'string' ? f.verifier : IMPORTED_VERIFIER, at: day(f.at) });
      }
      return out;
    },
    async importFacts(facts) {
      const reasons: Record<string, number> = {};
      const reject = (why: string) => void (reasons[why] = (reasons[why] ?? 0) + 1);
      let accepted = 0;
      let skippedExisting = 0;
      for (const raw of facts) {
        const f = raw as Record<string, unknown> | null;
        const m = f !== null && typeof f === 'object' && typeof f.k === 'string' ? KEY.exec(f.k) : null;
        if (f === null || m === null || !isAddress(m[2]!)) {
          reject('bad-key');
          continue;
        }
        const k = f.k as string;
        if ((await store.get(k).catch(() => undefined)) !== undefined) {
          skippedExisting++;
          continue;
        }
        if (m[1] === 'mig') {
          if (typeof f.signature !== 'string' || !isSignatureText(f.signature)) {
            reject('bad-signature');
            continue;
          }
          await store.put({ k, signature: f.signature, at: 1, src: 'imported' });
          accepted++;
          continue;
        }
        if (typeof f.bytes !== 'string' || f.bytes.length > Math.ceil((MAX_RECORD_BYTES * 4) / 3) + 4 || typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) {
          reject('bad-record');
          continue;
        }
        let bytes: Uint8Array;
        try {
          bytes = fromBase64(f.bytes);
        } catch {
          reject('bad-record');
          continue;
        }
        if (bytes.length === 0 || (await sha256Hex(bytes)) !== f.sha256) {
          reject('hash-mismatch');
          continue;
        }
        await store.put(await packRecord(k, { bytes, sha256: f.sha256, verifier: IMPORTED_VERIFIER }, 'imported'));
        accepted++;
      }
      await prune(maxFacts).catch(() => 0);
      return { accepted, rejected: Object.values(reasons).reduce((a, b) => a + b, 0), skippedExisting, reasons };
    },
    prune,
  };
}

export function createMemoryVerificationCache(options: Readonly<{ maxFacts?: number }> = {}): VerificationCache {
  return createVerificationCache(createMemoryFactStore(), options);
}

export function createDeviceVerificationCache(idb: IDBFactory | undefined = browserIndexedDB(), onUnavailable?: (reason: string) => void): VerificationCache {
  return createVerificationCache(createIndexedDbFactStore(idb, onUnavailable));
}

let shared: VerificationCache | null = null;
let sharedProblem: string | null = null;

export function sharedVerificationCache(): VerificationCache {
  return (shared ??= createDeviceVerificationCache(browserIndexedDB(), (reason) => (sharedProblem = reason)));
}

export function sharedVerificationCacheProblem(): string | null {
  return sharedProblem;
}
