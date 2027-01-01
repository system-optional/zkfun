import { checkExpired } from './expiry';
import type { Address, Signature } from '@solana/kit';
import { isAddress } from '@solana/kit';

import type { ChainTransaction, LaunchChain } from './launch-rpc';
import { isSignatureText } from './signature';

export const PENDING_SENDS_KEY = 'zkfun.pendingSends';
export const PENDING_SENDS_VERSION = 1;
export const PENDING_SEND_KEY_PREFIX = 'zkfun.pendingSend:';
export const PENDING_SEND_RECORD_VERSION = 2;
export const MAX_BLOCKHASH_LIFETIME_BLOCKS = 1_000n;
export const PENDING_SEND_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_PENDING_SENDS = 32;

export type PendingSendKind = 'storage-payment' | 'launch' | 'trade' | 'boost';

export type PendingSend = Readonly<{
  kind: PendingSendKind;
  network: string;
  wallet: Address;
  signature: Signature;
  lastValidBlockHeight: bigint;
  blockhash?: string;
  createdAt: number;
  recipient?: Address;
  lamports?: bigint;
  target?: Address;
}>;

export interface PendingSendStore {
  readonly kind: 'local' | 'memory';
  list(): readonly PendingSend[];
  put(record: PendingSend): void;
  remove(signature: Signature): void;
  writable?(): boolean;
}

const KINDS: readonly PendingSendKind[] = ['storage-payment', 'launch', 'trade', 'boost'];
const DIGITS = /^(0|[1-9][0-9]{0,19})$/;
const BLOCKHASH_TEXT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function parsePendingSend(value: unknown, now: number = Date.now()): PendingSend | null {
  if (typeof value !== 'object' || value === null) return null;
  const r = value as Record<string, unknown>;
  if (!KINDS.includes(r.kind as PendingSendKind)) return null;
  if (typeof r.network !== 'string' || r.network.length === 0 || r.network.length > 256) return null;
  if (typeof r.wallet !== 'string' || !isAddress(r.wallet)) return null;
  if (typeof r.signature !== 'string' || !isSignatureText(r.signature)) return null;
  if (typeof r.lastValidBlockHeight !== 'string' || !DIGITS.test(r.lastValidBlockHeight)) return null;
  if (r.blockhash !== undefined && (typeof r.blockhash !== 'string' || !BLOCKHASH_TEXT.test(r.blockhash))) return null;
  if (typeof r.createdAt !== 'number' || !Number.isSafeInteger(r.createdAt) || r.createdAt <= 0) return null;
  if (r.createdAt > now + 10 * 60 * 1000 || now - r.createdAt > PENDING_SEND_MAX_AGE_MS) return null;
  const base = {
    kind: r.kind as PendingSendKind,
    network: r.network,
    wallet: r.wallet,
    signature: r.signature as Signature,
    lastValidBlockHeight: BigInt(r.lastValidBlockHeight),
    ...(r.blockhash !== undefined ? { blockhash: r.blockhash as string } : {}),
    createdAt: r.createdAt,
  };
  if (base.kind === 'storage-payment') {
    if (typeof r.recipient !== 'string' || !isAddress(r.recipient)) return null;
    if (typeof r.lamports !== 'string' || !DIGITS.test(r.lamports) || BigInt(r.lamports) <= 0n) return null;
    return { ...base, recipient: r.recipient, lamports: BigInt(r.lamports) };
  }
  if (typeof r.target !== 'string' || !isAddress(r.target)) return null;
  if (base.kind === 'boost') {
    if (typeof r.recipient !== 'string' || !isAddress(r.recipient)) return null;
    if (typeof r.lamports !== 'string' || !DIGITS.test(r.lamports) || BigInt(r.lamports) <= 0n) return null;
    return { ...base, recipient: r.recipient, lamports: BigInt(r.lamports), target: r.target };
  }
  return { ...base, target: r.target };
}

export const serializePendingSend = (r: PendingSend) => ({
  kind: r.kind,
  network: r.network,
  wallet: r.wallet,
  signature: r.signature,
  lastValidBlockHeight: r.lastValidBlockHeight.toString(),
  ...(r.blockhash !== undefined ? { blockhash: r.blockhash } : {}),
  createdAt: r.createdAt,
  ...(r.recipient !== undefined ? { recipient: r.recipient } : {}),
  ...(r.lamports !== undefined ? { lamports: r.lamports.toString() } : {}),
  ...(r.target !== undefined ? { target: r.target } : {}),
});

export function assertStorablePendingSend(record: PendingSend, now: number = Date.now()): void {
  if (parsePendingSend(serializePendingSend(record), now) === null) throw new Error('zkfun could not record this send safely, so nothing was sent.');
}

export const PENDING_SEND_UNSAVED_MESSAGE = "zkfun couldn't safely remember this pending transaction, so nothing was sent. Check browser storage permissions and try again.";

export class PendingSendUnsavedError extends Error {
  readonly code = 'pending-send-unsaved';
  constructor() {
    super(PENDING_SEND_UNSAVED_MESSAGE);
    this.name = 'PendingSendUnsavedError';
  }
}

const sameRecord = (a: PendingSend, b: PendingSend) => JSON.stringify(serializePendingSend(a)) === JSON.stringify(serializePendingSend(b));

export function persistPendingSend(store: PendingSendStore, record: PendingSend, now: number = Date.now()): void {
  try {
    assertStorablePendingSend(record, now);
    store.put(record);
    const back = store.list().filter((r) => r.signature === record.signature);
    if (back.length === 1 && sameRecord(back[0]!, record)) return;
  } catch {}
  throw new PendingSendUnsavedError();
}

export function requirePendingSendsWritable(store: PendingSendStore): void {
  let ok = false;
  try {
    ok = store.writable === undefined || store.writable();
  } catch {
    ok = false;
  }
  if (!ok) throw new PendingSendUnsavedError();
}

export function parsePendingSends(text: string | null, now: number = Date.now()): PendingSend[] {
  if (text === null) return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  const v = value as { v?: unknown; records?: unknown } | null;
  if (typeof v !== 'object' || v === null || v.v !== PENDING_SENDS_VERSION || !Array.isArray(v.records)) return [];
  return v.records.slice(0, MAX_PENDING_SENDS).flatMap((record) => parsePendingSend(record, now) ?? []);
}

export function createMemoryPendingSends(now: () => number = Date.now): PendingSendStore {
  let records: PendingSend[] = [];
  return {
    kind: 'memory',
    list: () => (records = records.filter((r) => parsePendingSend(serializePendingSend(r), now()) !== null)),
    put(record) {
      assertStorablePendingSend(record, now());
      records = [...records.filter((r) => r.signature !== record.signature), record].slice(-MAX_PENDING_SENDS);
    },
    remove: (signature) => void (records = records.filter((r) => r.signature !== signature)),
    writable: () => true,
  };
}

const envStores = new WeakMap<object, PendingSendStore>();

export function pendingSendsOf(env: Readonly<{ pendingSends?: PendingSendStore }>): PendingSendStore {
  if (env.pendingSends !== undefined) return env.pendingSends;
  let store = envStores.get(env);
  if (store === undefined) envStores.set(env, (store = createMemoryPendingSends()));
  return store;
}

export function findPendingSend(store: PendingSendStore, match: Readonly<{ kind: PendingSendKind; network: string; wallet: Address; target?: Address }>): PendingSend | null {
  return (
    store
      .list()
      .filter((r) => r.kind === match.kind && r.network === match.network && r.wallet === match.wallet && (match.target === undefined || r.target === match.target))
      .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
  );
}

export type PendingSendCheck = Readonly<{ state: 'landed'; tx: ChainTransaction }> | Readonly<{ state: 'not-landed' | 'invalid' | 'unknown' }>;

export const ODD_RECORD_GRACE_MS = 300_000;

export async function checkPendingSend(
  chain: Pick<LaunchChain, 'getBlockHeight' | 'getSignatureStatus' | 'getTransaction' | 'isBlockhashValid'>,
  record: PendingSend,
  matches: (tx: ChainTransaction) => boolean,
): Promise<PendingSendCheck> {
  try {
    const status = await chain.getSignatureStatus(record.signature);
    if (status !== null && status.err !== null && status.confirmationStatus === 'finalized') return { state: 'not-landed' };
    if (status?.confirmationStatus === 'finalized') {
      const tx = await chain.getTransaction(record.signature);
      if (tx === null) return { state: 'unknown' };
      if (tx.err !== null) return { state: 'not-landed' };
      if (tx.signature !== record.signature || tx.feePayer !== record.wallet || !matches(tx)) return { state: 'invalid' };
      return { state: 'landed', tx };
    }
    if (status !== null) return { state: 'unknown' };
    const height = await chain.getBlockHeight();
    if (record.lastValidBlockHeight > height + MAX_BLOCKHASH_LIFETIME_BLOCKS) {
      const ageMs = Date.now() - record.createdAt;
      return { state: ageMs >= 0 && ageMs < ODD_RECORD_GRACE_MS ? 'unknown' : 'invalid' };
    }
    return (await checkExpired(chain, record.signature, record.lastValidBlockHeight, record.blockhash)).state === 'expired' ? { state: 'not-landed' } : { state: 'unknown' };
  } catch {
    return { state: 'unknown' };
  }
}

const SYSTEM_PROGRAM = '11111111111111111111111111111111';

export function hasSystemTransfer(tx: ChainTransaction, from: Address, to: Address, lamports: bigint): boolean {
  return tx.instructions.some((ix) => {
    if (ix.programAddress !== SYSTEM_PROGRAM || ix.data.length !== 12 || ix.accounts[0] !== from || ix.accounts[1] !== to) return false;
    const view = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
    return view.getUint32(0, true) === 2 && view.getBigUint64(4, true) === lamports;
  });
}

export type SendIntent = Readonly<{ kind: PendingSendKind; network: string; wallet: Address; target?: Address }>;

export const intentOfPendingSend = (r: PendingSend): SendIntent => ({ kind: r.kind, network: r.network, wallet: r.wallet, ...(targetScoped(r.kind) ? { target: r.target! } : {}) });

const targetScoped = (kind: PendingSendKind) => kind === 'trade' || kind === 'boost';

export const sendIntentKey = (i: SendIntent): string => JSON.stringify([i.kind, i.network, i.wallet, targetScoped(i.kind) ? (i.target ?? null) : null]);

export const pendingSendStorageKey = (r: PendingSend): string => PENDING_SEND_KEY_PREFIX + sendIntentKey(intentOfPendingSend(r));

export const serializeStoredPendingSend = (r: PendingSend): string => JSON.stringify({ v: PENDING_SEND_RECORD_VERSION, record: serializePendingSend(r) });

export function parseStoredPendingSend(key: string, text: string | null, now: number = Date.now()): PendingSend | null {
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const v = value as { v?: unknown; record?: unknown } | null;
  if (typeof v !== 'object' || v === null || v.v !== PENDING_SEND_RECORD_VERSION) return null;
  const record = parsePendingSend(v.record, now);
  return record !== null && pendingSendStorageKey(record) === key ? record : null;
}

export const SEND_IN_PROGRESS_MESSAGE = 'Another tab is already sending or checking this transaction. Finish it there before trying again.';
export const SEND_LOCK_UNAVAILABLE_MESSAGE =
  "This browser can't make sure that only one zkfun tab sends a transaction at a time, so nothing was sent. Update your browser and try again.";

export class SendInProgressError extends Error {
  readonly code = 'send-in-progress';
  constructor() {
    super(SEND_IN_PROGRESS_MESSAGE);
    this.name = 'SendInProgressError';
  }
}

export class SendLockUnavailableError extends Error {
  readonly code = 'send-lock-unavailable';
  constructor() {
    super(SEND_LOCK_UNAVAILABLE_MESSAGE);
    this.name = 'SendLockUnavailableError';
  }
}

export type SendLockHandle = Readonly<{ release(): void }>;

export interface SendLocks {
  readonly kind: 'web-locks' | 'process';
  tryAcquire(name: string): Promise<SendLockHandle | null>;
  available?(): boolean;
}

export function createProcessSendLocks(): SendLocks {
  const held = new Set<string>();
  return {
    kind: 'process',
    tryAcquire: async (name) => {
      if (held.has(name)) return null;
      held.add(name);
      let released = false;
      return { release: () => void (released || ((released = true), held.delete(name))) };
    },
  };
}

const processLocks = createProcessSendLocks();

export const sendLocksOf = (env: Readonly<{ sendLocks?: SendLocks }>): SendLocks => env.sendLocks ?? processLocks;

export const sendLockName = (intent: SendIntent): string => `zkfun.send:${sendIntentKey(intent)}`;

export async function withSendLock<T>(env: Readonly<{ sendLocks?: SendLocks }>, intent: SendIntent, fn: () => Promise<T>): Promise<T> {
  let handle: SendLockHandle | null;
  try {
    handle = await sendLocksOf(env).tryAcquire(sendLockName(intent));
  } catch {
    throw new SendLockUnavailableError();
  }
  if (handle === null) throw new SendInProgressError();
  try {
    return await fn();
  } finally {
    handle.release();
  }
}
