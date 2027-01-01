import type { Signature } from '@solana/kit';

import { ORCA_ZEC_USDC_POOL } from '../chain/constants';
import type { ChainTransaction, LaunchChain, SignatureInfo } from '../chain/launch-rpc';
import { chainTail, changesPrice, evaluateOrcaZecUsd, ORCA_ORACLE_SOURCE, scanPoolUpdate, type OracleSelection, type OrcaPoolUpdate, type OrcaScan } from '../oracle/orca';
import { isBlockNotAvailableError, isRateLimitedError } from '../chain/rpc-error-codes';
import { MAX_SELECTION_TO_CREATION_SLOTS } from './constants';

const MAX_HISTORY_PAGES = 5;
const FIRST_PAGE_LIMIT = 100;
const MAX_SEARCH_PAGES = 6;
export const MAX_SAME_SLOT_ENTRIES = 1000;
const SAME_SLOT_PAGE = 100;
const MAX_BOUND_PAGES = 10;
export const MAX_STEP_BACK_SLOTS = 32n;

export type OrcaEntries = readonly Readonly<{ signature: Signature; slot: bigint; err: unknown }>[];

export type OracleEvidence = Readonly<{
  source: typeof ORCA_ORACLE_SOURCE;
  pool: string;
  contextSlot: string;
  contextBlockTime: string;
  update: Readonly<{ signature: string; slot: string; preSqrtPrice: string; postSqrtPrice: string }>;
  selection: Readonly<{ status: 'healthy' | 'stale-grace' | 'fallback'; reason: string | null; thresholdAtoms: string; ageSeconds: string | null }>;
}>;

export function updateEvidence(update: OrcaPoolUpdate): OracleEvidence['update'] {
  return { signature: update.signature, slot: update.slot.toString(), preSqrtPrice: update.preSqrtPrice.toString(), postSqrtPrice: update.postSqrtPrice.toString() };
}

export function selectionEvidence(selection: OracleSelection): OracleEvidence['selection'] {
  return selection.status === 'fallback'
    ? { status: 'fallback', reason: selection.reason, thresholdAtoms: selection.thresholdAtoms.toString(), ageSeconds: null }
    : { status: selection.status, reason: null, thresholdAtoms: selection.thresholdAtoms.toString(), ageSeconds: selection.ageSeconds.toString() };
}

function sameSelection(selection: OracleSelection, claimed: OracleEvidence['selection']): boolean {
  const replayed = selectionEvidence(selection);
  return (
    replayed.status === claimed.status &&
    replayed.reason === claimed.reason &&
    replayed.thresholdAtoms === claimed.thresholdAtoms &&
    replayed.ageSeconds === claimed.ageSeconds
  );
}

async function reachesUntil(chain: LaunchChain, entries: OrcaEntries, before: Signature | undefined, until: Signature, minContextSlot?: bigint): Promise<boolean> {
  const from = entries.length > 0 ? entries[entries.length - 1]!.signature : before;
  const next = await chain.getSignaturesForAddress(ORCA_ZEC_USDC_POOL, { ...(from ? { before: from } : {}), limit: 1, ...(minContextSlot !== undefined ? { minContextSlot } : {}) });
  return next[0]?.signature === until;
}

async function signaturesBetween(chain: LaunchChain, range: Readonly<{ before?: Signature; until: Signature; minContextSlot?: bigint }>): Promise<Readonly<{ entries: OrcaEntries; complete: boolean }>> {
  const entries: { signature: Signature; slot: bigint; err: unknown }[] = [];
  let before = range.before;
  for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
    const batch = await chain.getSignaturesForAddress(ORCA_ZEC_USDC_POOL, { until: range.until, ...(before ? { before } : {}), limit: 1000, ...(range.minContextSlot !== undefined ? { minContextSlot: range.minContextSlot } : {}) });
    entries.push(...batch);
    if (batch.length < 1000) return { entries, complete: await reachesUntil(chain, entries, range.before, range.until, range.minContextSlot) };
    before = batch[batch.length - 1]!.signature;
  }
  return { entries, complete: false };
}

type Failure = Readonly<{ ok: false; failure: string }>;

type TxFacts = Readonly<{ slot: bigint; scan: OrcaScan }>;
const factsOf = (tx: ChainTransaction): TxFacts => ({ slot: tx.slot, scan: scanPoolUpdate(tx) });

class ListingGuard {
  private last: bigint | null;
  private readonly seen = new Set<string>();
  constructor(startSlot: bigint | null = null, alreadySeen: readonly string[] = []) {
    this.last = startSlot;
    for (const s of alreadySeen) this.seen.add(s);
  }
  pageInOrder(entries: readonly Readonly<{ slot: bigint }>[]): boolean {
    for (const entry of entries) {
      if (this.last !== null && entry.slot > this.last) return false;
      this.last = entry.slot;
    }
    return true;
  }
  isDuplicate(entry: Readonly<{ signature: string }>): boolean {
    if (this.seen.has(entry.signature)) return true;
    this.seen.add(entry.signature);
    return false;
  }
}

const SLOT_MISMATCH = 'orca-history-unavailable';
const LISTING_UNORDERED = 'orca-history-incomplete';

async function scanEntries(access: TxAccess, entries: OrcaEntries, contextSlot: bigint): Promise<Readonly<{ ok: true; updates: readonly OrcaPoolUpdate[] }> | Failure> {
  const guard = new ListingGuard();
  if (!guard.pageInOrder(entries)) return { ok: false, failure: LISTING_UNORDERED };
  const list = (entries as readonly SignatureInfo[]).filter((entry) => !guard.isDuplicate(entry));
  const updates: OrcaPoolUpdate[] = [];
  for (const [index, entry] of list.entries()) {
    if (entry.err !== null || entry.slot > contextSlot) continue;
    access.ahead?.(list, index, { contextSlot, foundSlot: null });
    const facts = await access.get(entry.signature);
    if (!facts) return { ok: false, failure: 'orca-history-unavailable' };
    if (facts.slot !== entry.slot) return { ok: false, failure: SLOT_MISMATCH };
    const scan = facts.scan;
    if (scan.unavailable) return { ok: false, failure: 'orca-history-unavailable' };
    if (scan.unrecognizedWrite) return { ok: false, failure: 'orca-history-unrecognized-write' };
    if (scan.update !== null && changesPrice(scan.update)) updates.push(scan.update);
  }
  return { ok: true, updates };
}

function slotTail(updates: readonly OrcaPoolUpdate[], slot: bigint): OrcaPoolUpdate | null {
  return chainTail(updates.filter((u) => u.slot === slot));
}

export type LatestUpdate = Readonly<{ ok: true; update: OrcaPoolUpdate } | { ok: false; failure: string; slot?: bigint }>;

type TxAccess = Readonly<{
  ahead?: (entries: readonly SignatureInfo[], index: number, state: Readonly<{ contextSlot: bigint; foundSlot: bigint | null }>) => void;
  get: (signature: Signature) => Promise<TxFacts | null>;
  list?: (options: Readonly<{ before?: Signature; limit: number; minContextSlot?: bigint }>) => Promise<readonly SignatureInfo[]>;
}>;

async function searchLatest(
  chain: LaunchChain,
  contextSlot: bigint,
  access: TxAccess,
  firstPage?: Promise<readonly SignatureInfo[]>,
): Promise<LatestUpdate> {
  let before: Signature | undefined;
  let foundSlot: bigint | null = null;
  let sameSlotAfterFirst = 0;
  const found: OrcaPoolUpdate[] = [];
  const guard = new ListingGuard();
  for (let page = 0; page < MAX_SEARCH_PAGES; page++) {
    const limit = page === 0 ? FIRST_PAGE_LIMIT : 1000;
    const batch = page === 0 && firstPage ? await firstPage : await (access.list ?? ((o) => chain.getSignaturesForAddress(ORCA_ZEC_USDC_POOL, o)))({ ...(before ? { before } : {}), limit, minContextSlot: contextSlot });
    if (!guard.pageInOrder(batch)) return { ok: false, failure: LISTING_UNORDERED };
    for (const [index, entry] of batch.entries()) {
      if (guard.isDuplicate(entry)) continue;
      if (entry.slot > contextSlot) continue;
      if (foundSlot !== null && entry.slot < foundSlot) return pickTail(found, foundSlot);
      if (foundSlot !== null && ++sameSlotAfterFirst > MAX_SAME_SLOT_ENTRIES) return { ok: false, failure: 'orca-history-incomplete', slot: foundSlot };
      if (entry.err !== null) continue;
      access.ahead?.(batch, index, { contextSlot, foundSlot });
      const facts = await access.get(entry.signature);
      if (!facts) return { ok: false, failure: 'orca-history-unavailable' };
      if (facts.slot !== entry.slot) return { ok: false, failure: SLOT_MISMATCH };
      const scan = facts.scan;
      if (scan.unavailable) return { ok: false, failure: 'orca-history-unavailable' };
      if (scan.unrecognizedWrite) return { ok: false, failure: 'orca-history-unrecognized-write' };
      if (scan.update !== null && changesPrice(scan.update)) {
        found.push(scan.update);
        foundSlot = scan.update.slot;
      }
    }
    if (batch.length < limit) break;
    before = batch[batch.length - 1]!.signature;
  }
  return foundSlot === null ? { ok: false, failure: 'orca-no-recent-update' } : { ok: false, failure: 'orca-history-incomplete', slot: foundSlot };
}

export function findLatestUpdate(chain: LaunchChain, contextSlot: bigint): Promise<LatestUpdate> {
  return searchLatest(chain, contextSlot, { get: async (signature) => {
    const tx = await chain.getTransaction(signature);
    return tx === null ? null : factsOf(tx);
  } });
}

function pickTail(found: readonly OrcaPoolUpdate[], slot: bigint): LatestUpdate {
  const tail = slotTail(found, slot);
  return tail === null ? { ok: false, failure: 'orca-slot-order-ambiguous', slot } : { ok: true, update: tail };
}

export async function findFirstPoolTouchAfter(chain: LaunchChain, afterSlot: bigint, chunk = 1_000n): Promise<Signature | null> {
  const tip = await chain.getSlot();
  for (let start = afterSlot + 1n; start <= tip; start += chunk) {
    const end = start + chunk - 1n < tip ? start + chunk - 1n : tip;
    for (const slot of await chain.getBlocks(start, end)) {
      const touching = await chain.getBlockTransactionsTouching(slot, ORCA_ZEC_USDC_POOL);
      if (touching !== null && touching.length > 0) return touching[0]!;
    }
  }
  return null;
}

export class OracleReadError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'OracleReadError';
  }
}

export type OrcaOracleRead = Readonly<{
  contextSlot: bigint;
  contextBlockTime: bigint;
  update: OrcaPoolUpdate;
  updateBlockTime: bigint;
  selection: OracleSelection;
}>;

export const RETRY_MESSAGE = 'The ZEC price could not be read right now. Nothing was sent. Try again in a moment.';

export const ORACLE_FETCH_BATCH = 8;
export const ORACLE_CACHE_CAP = 2000;
export const ORACLE_NULL_RETRIES = 3;
export const ORACLE_RETRY_DELAY_MS = 500;
export const ORACLE_RECHECK_CREATION_LAG_SLOTS = 40n;

export const ORACLE_ERROR_RETRY_DELAYS_MS: readonly number[] = [400, 1200];
export const ORACLE_THROTTLED_BATCH = 3;

export type OracleReaderOptions = Readonly<{
  retryDelayMs?: number;
  nullRetries?: number;
  batch?: number;
  cacheCap?: number;
  errorRetryDelaysMs?: readonly number[];
}>;

export type OracleRecheck = Readonly<{ ok: true } | { ok: false; failures: readonly string[] }>;

export interface OracleReader {
  read(): Promise<OrcaOracleRead>;
  recheck(evidence: OracleEvidence, options?: Readonly<{ currentSlot?: bigint }>): Promise<OracleRecheck>;
}

type Settled = Readonly<{ ok: true; facts: TxFacts | null } | { ok: false; error: unknown }>;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function remember<K, V>(map: Map<K, V>, key: K, value: V, cap: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > cap) map.delete(map.keys().next().value as K);
}

export function createOracleReader(chain: LaunchChain, options: OracleReaderOptions = {}): OracleReader {
  return buildReader(chain, options).reader;
}

function buildReader(chain: LaunchChain, options: OracleReaderOptions): Readonly<{ reader: OracleReader; accessFor: () => TxAccess }> {
  const retryDelayMs = options.retryDelayMs ?? ORACLE_RETRY_DELAY_MS;
  const nullRetries = options.nullRetries ?? ORACLE_NULL_RETRIES;
  const batchSize = options.batch ?? ORACLE_FETCH_BATCH;
  const cap = options.cacheCap ?? ORACLE_CACHE_CAP;
  const errorDelays = options.errorRetryDelaysMs ?? ORACLE_ERROR_RETRY_DELAYS_MS;
  let throttled = false;
  const windowSize = () => (throttled ? Math.min(ORACLE_THROTTLED_BATCH, batchSize) : batchSize);

  async function guarded<T>(call: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await call();
      } catch (error) {
        if (isBlockNotAvailableError(error)) throw error;
        if (isRateLimitedError(error)) throttled = true;
        if (attempt >= errorDelays.length) throw error;
        await sleep(errorDelays[attempt]! * (0.8 + 0.4 * Math.random()));
      }
    }
  }
  const txCache = new Map<Signature, TxFacts>();
  const timeCache = new Map<bigint, bigint>();
  const inflight = new Map<Signature, Promise<Settled>>();

  async function fetchTx(signature: Signature): Promise<TxFacts | null> {
    for (let attempt = 0; ; attempt++) {
      const tx = await guarded(() => chain.getTransaction(signature));
      if (tx !== null) return factsOf(tx);
      if (attempt >= nullRetries) return null;
      await sleep(retryDelayMs);
    }
  }

  function start(signature: Signature): Promise<Settled> {
    const existing = inflight.get(signature);
    if (existing) return existing;
    const promise: Promise<Settled> = fetchTx(signature).then(
      (facts): Settled => {
        if (facts !== null && !facts.scan.unavailable) remember(txCache, signature, facts, cap);
        return { ok: true, facts };
      },
      (error: unknown): Settled => ({ ok: false, error }),
    );
    inflight.set(signature, promise);
    void promise.then(() => inflight.delete(signature));
    return promise;
  }

  function accessFor(): TxAccess {
    const pending = new Map<Signature, Promise<Settled>>();
    return {
      list: (o) => guarded(() => chain.getSignaturesForAddress(ORCA_ZEC_USDC_POOL, o)),
      ahead(entries, index, { contextSlot, foundSlot }) {
        let inWindow = 0;
        for (let j = index, size = windowSize(); j < entries.length && inWindow < size; j++) {
          const entry = entries[j]!;
          if (entry.err !== null || entry.slot > contextSlot) continue;
          if (foundSlot !== null && entry.slot < foundSlot) break;
          inWindow++;
          if (txCache.has(entry.signature) || pending.has(entry.signature)) continue;
          pending.set(entry.signature, start(entry.signature));
        }
      },
      async get(signature) {
        const hit = txCache.get(signature);
        if (hit) return hit;
        const started = pending.get(signature) ?? start(signature);
        pending.delete(signature);
        const result = await started;
        if (!result.ok) throw result.error;
        return result.facts;
      },
    };
  }

  async function blockTime(slot: bigint, retryNull: boolean, fresh = false): Promise<bigint | null> {
    const hit = fresh ? undefined : timeCache.get(slot);
    if (hit !== undefined) return hit;
    for (let attempt = 0; ; attempt++) {
      let time: bigint | null = null;
      let notYet = false;
      try {
        time = await guarded(() => chain.getBlockTime(slot));
      } catch (error) {
        if (!isBlockNotAvailableError(error)) throw error;
        notYet = true;
      }
      if (time !== null) {
        remember(timeCache, slot, time, cap);
        return time;
      }
      if (!(retryNull || notYet) || attempt >= nullRetries) return null;
      await sleep(retryDelayMs);
    }
  }

  async function blockTimeAtOrBefore(slot: bigint): Promise<Readonly<{ slot: bigint; time: bigint }> | null> {
    for (let i = 0n; i < 5n && slot - i > 0n; i++) {
      const time = await blockTime(slot - i, false);
      if (time !== null) return { slot: slot - i, time };
    }
    return null;
  }

  const firstPageOf = (minContextSlot: bigint) => {
    const page = guarded(() => chain.getSignaturesForAddress(ORCA_ZEC_USDC_POOL, { limit: FIRST_PAGE_LIMIT, minContextSlot }));
    page.catch(() => undefined);
    return page;
  };

  const reader: OracleReader = {
    async read() {
      throttled = false;
      const firstSlot = await guarded(() => chain.getSlot());
      const firstPage = firstPageOf(firstSlot);
      let slot = firstSlot;
      for (let attempt = 0; attempt < 4; attempt++) {
        const contextBlockTime = await blockTimeAtOrBefore(slot);
        if (contextBlockTime === null) throw new OracleReadError('orca-context-block-time-unavailable', RETRY_MESSAGE);
        const latest = await searchLatest(chain, contextBlockTime.slot, accessFor(), firstPage);
        if (!latest.ok) {
          if (latest.failure === 'orca-slot-order-ambiguous' && latest.slot !== undefined) {
            if (firstSlot - (latest.slot - 1n) > MAX_STEP_BACK_SLOTS) break;
            slot = latest.slot - 1n;
            continue;
          }
          throw new OracleReadError(latest.failure, RETRY_MESSAGE);
        }
        const updateBlockTime = await blockTime(latest.update.slot, true);
        if (updateBlockTime === null) throw new OracleReadError('orca-update-block-time-unavailable', RETRY_MESSAGE);
        const selection = evaluateOrcaZecUsd({ update: latest.update, updateBlockTime, contextSlot: contextBlockTime.slot, contextBlockTime: contextBlockTime.time });
        if (selection.status === 'fallback' && selection.reason !== 'too-old') throw new OracleReadError(`orca-fallback-${selection.reason}`, RETRY_MESSAGE);
        return { contextSlot: contextBlockTime.slot, contextBlockTime: contextBlockTime.time, update: latest.update, updateBlockTime, selection };
      }
      throw new OracleReadError('orca-slot-order-ambiguous', RETRY_MESSAGE);
    },

    async recheck(evidence, recheckOptions = {}) {
      throttled = false;
      const fail = (...failures: string[]): OracleRecheck => ({ ok: false, failures });
      if (evidence.source !== ORCA_ORACLE_SOURCE || evidence.pool !== ORCA_ZEC_USDC_POOL) return fail('oracle-wrong-source');
      try {
        const contextSlot = BigInt(evidence.contextSlot);
        const currentSlot = recheckOptions.currentSlot ?? (await guarded(() => chain.getSlot()));
        if (currentSlot < contextSlot) return fail('oracle-context-after-current-slot');
        if (currentSlot + ORACLE_RECHECK_CREATION_LAG_SLOTS - contextSlot > MAX_SELECTION_TO_CREATION_SLOTS) return fail('oracle-context-too-old');
        const firstPage = firstPageOf(contextSlot);
        const contextTime = await blockTime(contextSlot, true, true);
        if (contextTime === null) return fail('oracle-context-block-time-unavailable');
        if (contextTime.toString() !== evidence.contextBlockTime) return fail('oracle-context-block-time-mismatch');
        const latest = await searchLatest(chain, contextSlot, accessFor(), firstPage);
        if (!latest.ok) return fail(latest.failure);
        const claimed = updateEvidence(latest.update);
        const recorded = evidence.update;
        if (claimed.signature !== recorded.signature || claimed.slot !== recorded.slot || claimed.preSqrtPrice !== recorded.preSqrtPrice || claimed.postSqrtPrice !== recorded.postSqrtPrice) {
          return fail('orca-update-not-latest');
        }
        const updateTime = await blockTime(latest.update.slot, true, true);
        if (updateTime === null) return fail('orca-update-block-time-unavailable');
        const selection = evaluateOrcaZecUsd({ update: latest.update, updateBlockTime: updateTime, contextSlot, contextBlockTime: contextTime });
        if (!sameSelection(selection, evidence.selection)) return fail('oracle-selection-mismatch');
        return { ok: true };
      } catch {
        return fail('oracle-recheck-unavailable');
      }
    },
  };
  return { reader, accessFor };
}

const readers = new WeakMap<LaunchChain, OracleReader>();

export function oracleReaderFor(chain: LaunchChain): OracleReader {
  let reader = readers.get(chain);
  if (!reader) {
    reader = createOracleReader(chain);
    readers.set(chain, reader);
  }
  return reader;
}

export function readOrcaOracle(chain: LaunchChain): Promise<OrcaOracleRead> {
  return oracleReaderFor(chain).read();
}

export type OracleReplay = Readonly<{ ok: true; selection: OracleSelection } | { ok: false; failures: readonly string[] }>;

export type OracleReplayOptions = Readonly<{
  nextFeedTouchHint?: Signature;
  fetchBatch?: number;
}>;

export type OracleCreation = Readonly<{ slot: bigint; signature: Signature | null }>;

export async function replayOracleSelection(chain: LaunchChain, evidence: OracleEvidence, creation: OracleCreation, options: OracleReplayOptions = {}): Promise<OracleReplay> {
  const creationSlot = creation.slot;
  const fail = (...failures: string[]): OracleReplay => ({ ok: false, failures });
  const access = buildReader(chain, { nullRetries: 0, errorRetryDelaysMs: [], batch: options.fetchBatch }).accessFor();
  if (evidence.source !== ORCA_ORACLE_SOURCE || evidence.pool !== ORCA_ZEC_USDC_POOL) return fail('oracle-wrong-source');
  const contextSlot = BigInt(evidence.contextSlot);
  if (contextSlot > creationSlot) return fail('oracle-context-after-creation');
  if (creationSlot - contextSlot > MAX_SELECTION_TO_CREATION_SLOTS) return fail('oracle-context-too-old');
  const contextBlockTime = await chain.getBlockTime(contextSlot);
  if (contextBlockTime === null) return fail('oracle-context-block-time-unavailable');
  if (contextBlockTime.toString() !== evidence.contextBlockTime) return fail('oracle-context-block-time-mismatch');

  const updateTx = await chain.getTransaction(evidence.update.signature as Signature);
  if (updateTx === null) return fail('orca-update-unavailable');
  const scanned = scanPoolUpdate(updateTx);
  if (scanned.unavailable) return fail('orca-update-unavailable');
  const update = scanned.update;
  if (!update || scanned.unrecognizedWrite) return fail('orca-update-not-found');
  const recorded = evidence.update;
  const claimed = updateEvidence(update);
  if (claimed.signature !== recorded.signature || claimed.slot !== recorded.slot || claimed.preSqrtPrice !== recorded.preSqrtPrice || claimed.postSqrtPrice !== recorded.postSqrtPrice) {
    return fail('orca-update-mismatch');
  }
  if (update.slot > contextSlot) return fail('orca-update-after-context');

  let entries: OrcaEntries | null = null;
  if (creation.signature !== null) entries = await historyBeforeCreation(chain, update, creation.signature, creationSlot);
  if (entries !== null) {
  } else {
    const bounded = await historyUpToContext(chain, update, contextSlot, options.nextFeedTouchHint);
    if (!bounded.ok) return fail(bounded.failure);
    entries = bounded.entries;
  }
  const later = await scanEntries(access, entries!, contextSlot);
  if (!later.ok) return fail(later.failure);
  if (later.updates.some((u) => u.slot > update.slot)) return fail('orca-update-not-latest');

  const older = await sameSlotOlder(chain, update, access);
  if (!older.ok) return fail(older.failure);

  const tail = slotTail([update, ...later.updates, ...older.updates], update.slot);
  if (tail === null) return fail('orca-slot-order-ambiguous');
  if (tail.signature !== update.signature) return fail('orca-update-not-latest');

  const updateBlockTime = await chain.getBlockTime(update.slot);
  if (updateBlockTime === null) return fail('orca-update-block-time-unavailable');
  const selection = evaluateOrcaZecUsd({ update, updateBlockTime, contextSlot, contextBlockTime });
  if (!sameSelection(selection, evidence.selection)) return fail('oracle-selection-mismatch');
  return { ok: true, selection };
}

async function sameSlotOlder(chain: LaunchChain, update: OrcaPoolUpdate, access: TxAccess): Promise<Readonly<{ ok: true; updates: readonly OrcaPoolUpdate[] }> | Failure> {
  const updates: OrcaPoolUpdate[] = [];
  let before: Signature = update.signature;
  let seen = 0;
  const guard = new ListingGuard(update.slot, [update.signature]);
  for (let page = 0; page <= MAX_SAME_SLOT_ENTRIES / SAME_SLOT_PAGE; page++) {
    const batch = await chain.getSignaturesForAddress(ORCA_ZEC_USDC_POOL, { before, limit: SAME_SLOT_PAGE });
    if (!guard.pageInOrder(batch)) return { ok: false, failure: LISTING_UNORDERED };
    for (const [index, entry] of batch.entries()) {
      if (guard.isDuplicate(entry)) continue;
      if (entry.slot < update.slot) return { ok: true, updates };
      if (entry.slot > update.slot || ++seen > MAX_SAME_SLOT_ENTRIES) return { ok: false, failure: 'orca-history-incomplete' };
      if (entry.err !== null) continue;
      access.ahead?.(batch, index, { contextSlot: update.slot, foundSlot: update.slot });
      const facts = await access.get(entry.signature);
      if (!facts) return { ok: false, failure: 'orca-history-unavailable' };
      if (facts.slot !== entry.slot) return { ok: false, failure: SLOT_MISMATCH };
      const scan = facts.scan;
      if (scan.unavailable) return { ok: false, failure: 'orca-history-unavailable' };
      if (scan.unrecognizedWrite) return { ok: false, failure: 'orca-history-unrecognized-write' };
      if (scan.update !== null && changesPrice(scan.update)) updates.push(scan.update);
    }
    if (batch.length < SAME_SLOT_PAGE) break;
    before = batch[batch.length - 1]!.signature;
  }
  return { ok: false, failure: 'orca-history-incomplete' };
}

async function historyBeforeCreation(chain: LaunchChain, update: OrcaPoolUpdate, creationSignature: Signature, creationSlot: bigint): Promise<OrcaEntries | null> {
  try {
    const between = await signaturesBetween(chain, { before: creationSignature, until: update.signature, minContextSlot: creationSlot });
    if (!between.complete) return null;
    if (between.entries.some((entry) => entry.slot > creationSlot)) return null;
    return between.entries;
  } catch {
    return null;
  }
}

type Bounded = Readonly<{ ok: true; entries: OrcaEntries } | Failure>;

async function historyUpToContext(chain: LaunchChain, update: OrcaPoolUpdate, contextSlot: bigint, hint: Signature | undefined): Promise<Bounded> {
  if (hint !== undefined) {
    const viaHint = await boundedBy(chain, update, contextSlot, hint);
    if (viaHint !== null && (viaHint.ok || viaHint.failure !== 'orca-history-unbounded')) return viaHint;
  }
  const newest = await chain.getSignaturesForAddress(ORCA_ZEC_USDC_POOL, { until: update.signature, limit: 1000, minContextSlot: contextSlot });
  if (newest.length < 1000) return (await reachesUntil(chain, newest, undefined, update.signature, contextSlot)) ? { ok: true, entries: newest } : { ok: false, failure: 'orca-history-incomplete' };
  if (newest[0]!.slot <= contextSlot) return collectBeforeBound(chain, update, undefined, contextSlot);
  const found = await findFirstPoolTouchAfter(chain, contextSlot);
  if (found === null) return { ok: false, failure: 'orca-next-bound-unavailable' };
  return (await boundedBy(chain, update, contextSlot, found)) ?? { ok: false, failure: 'orca-next-bound-unavailable' };
}

async function boundedBy(chain: LaunchChain, update: OrcaPoolUpdate, contextSlot: bigint, bound: Signature): Promise<Bounded | null> {
  const tx = await chain.getTransaction(bound);
  if (tx === null || tx.slot <= contextSlot || !tx.accountKeys.includes(ORCA_ZEC_USDC_POOL)) return null;
  return collectBeforeBound(chain, update, bound, contextSlot);
}

async function collectBeforeBound(chain: LaunchChain, update: OrcaPoolUpdate, bound: Signature | undefined, contextSlot: bigint): Promise<Bounded> {
  const entries: { signature: Signature; slot: bigint; err: unknown }[] = [];
  let before = bound;
  for (let page = 0; page < MAX_BOUND_PAGES; page++) {
    const batch = await chain.getSignaturesForAddress(ORCA_ZEC_USDC_POOL, { until: update.signature, ...(before ? { before } : {}), limit: 1000, minContextSlot: contextSlot });
    entries.push(...batch);
    if (batch.length < 1000) return (await reachesUntil(chain, entries, bound, update.signature, contextSlot)) ? { ok: true, entries } : { ok: false, failure: 'orca-history-incomplete' };
    before = batch[batch.length - 1]!.signature;
  }
  return { ok: false, failure: 'orca-history-unbounded' };
}
