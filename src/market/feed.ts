import type { Address, Signature } from '@solana/kit';

import { DBC_PROGRAM, WRAPPED_ZEC_MINT } from '../chain/constants';
import type { RawAccount } from '../chain/types';
import type { ChainTransaction } from '../chain/launch-rpc';
import { decodeDammV2Pool, decodeDammV2PoolAccounting, decodeDbcPoolAccounting, decodeDbcPoolConfig, decodeDbcVirtualPool } from '../meteora';
import { dbcTradingState, type DbcTradingState } from '../trade/gate';
import { extractDammPoolTrades, provesCompleteDammHistory } from './damm-trades';
import type { MarketChain } from './rpc';
import type { MarketStream, StreamConnection } from './stream';
import {
  MarketDataError,
  compareTrades,
  extractPoolTrades,
  orderSignatures,
  provesCompleteHistory,
  reserveContinuityBreaks,
  type MarketSignature,
  type MarketTrade,
} from './trades';

export const HISTORY_PAGE_SIGNATURES = 250;
export const MAX_FEED_TRADES = 50_000;
export const OLDER_PAGES_PER_REQUEST = 4;
export const MAX_SYNC_PAGES = 4;
export const FALLBACK_POLL_MS = 10_000;
export const STREAM_SAFETY_SYNC_MS = 30_000;
export const STALE_AFTER_MS = 45_000;
export const RECONNECT_BASE_MS = 1_000;
export const RECONNECT_MAX_MS = 30_000;
export const STREAM_FAILURES_BEFORE_POLLING = 3;
export const SYNC_RETRY_MS = 500;
export const SYNC_RETRIES = 6;
export const RESYNC_MIN_INTERVAL_MS = 60_000;
export const FINALITY_POLL_MS = 3_000;
export const FINALITY_MAX_MISSES = 30;
export const MAX_STATUS_BATCH = 256;
export const OWN_TX_ATTEMPTS = 3;
export const OWN_TX_RETRY_MS = 1_500;
const TRANSACTION_CONCURRENCY = 6;
const OWN_TX_ORDER_AFTER_KNOWN = 1_000_000;

export type MarketTarget = Readonly<{ pool: Address; config: Address; baseMint: Address; thresholdAtoms: bigint }>;

export type LivePoolState = Readonly<{
  slot: bigint;
  sqrtPrice: bigint;
  quoteReserve: bigint;
  trading: DbcTradingState | null;
  progressBps: bigint;
  source: 'rpc' | 'stream' | 'trade';
}>;

export type FeedMode = 'idle' | 'loading' | 'connecting' | 'live' | 'polling' | 'paused' | 'stopped';

export type FeedStats = Readonly<{
  signaturePages: number;
  transactionsFetched: number;
  accountReads: number;
  syncRuns: number;
  streamConnections: number;
  streamNotifications: number;
  periodicRuns: number;
  reloads: number;
  statusReads: number;
}>;

export type MarketFeedState = Readonly<{
  mode: FeedMode;
  pool: LivePoolState | null;
  trades: readonly MarketTrade[];
  historyLoaded: boolean;
  complete: boolean;
  historyStartsAfter: bigint | null;
  canLoadOlder: boolean;
  loadingOlder: boolean;
  historyNote: string | null;
  error: string | null;
  lastSuccessAt: number | null;
  openingSqrtPrice: bigint | null;
  pendingSignatures: ReadonlySet<Signature>;
  stats: FeedStats;
}>;

export interface MarketFeed {
  getState(): MarketFeedState;
  subscribe(listener: () => void): () => void;
  start(): void;
  stop(): void;
  loadOlder(): Promise<void>;
  refresh(): Promise<void>;
  noteOwnTransaction?(signature: Signature, options?: Readonly<{ finalized?: boolean }>): Promise<void>;
  endLive?(): void;
}

export type FeedVisibility = Readonly<{ isVisible(): boolean; subscribe(listener: () => void): () => void }>;
export type FeedClock = Readonly<{ now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void }>;

export type MarketFeedOptions = Readonly<{
  target: MarketTarget;
  chain: MarketChain;
  stream: MarketStream | null;
  visibility?: FeedVisibility;
  clock?: FeedClock;
  historyPageSize?: number;
  maxTrades?: number;
}>;

export type DammMarketTarget = Readonly<{ pool: Address; baseMint: Address; migrationSignature: Signature; migrationSlot: bigint; initialSqrtPrice: bigint | null }>;

export type DammMarketFeedOptions = Omit<MarketFeedOptions, 'target'> & Readonly<{ target: DammMarketTarget }>;

type PoolObservation = Readonly<{ sqrtPrice: bigint; quoteReserve: bigint; trading: DbcTradingState | null; progressBps: bigint }>;

type FeedVenue = Readonly<{
  pool: Address;
  prepare(): Promise<void>;
  ready(): boolean;
  openingSqrtPrice(): bigint | null;
  decode(account: RawAccount | null, slot: bigint): PoolObservation;
  progressBps(quoteReserve: bigint): bigint;
  extract(tx: ChainTransaction, txOrder: number): MarketTrade[];
  complete(trades: readonly MarketTrade[], history: Readonly<{ capped: boolean; providerHistoryEnded: boolean; oldestSignature: Signature | null; poolQuoteReserve: bigint | null }>): boolean;
  continuityBreaks(trades: readonly MarketTrade[]): number;
  emptyHistoryBehind(pool: LivePoolState): boolean;
  observeListing?(page: readonly MarketSignature[]): void;
  reset?(): void;
}>;

const defaultVisibility: FeedVisibility = {
  isVisible: () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
  subscribe: (listener) => {
    if (typeof document === 'undefined') return () => {};
    document.addEventListener('visibilitychange', listener);
    return () => document.removeEventListener('visibilitychange', listener);
  },
};

const realClock: FeedClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const configCache = new Map<Address, Uint8Array>();

export function isMarketStale(state: MarketFeedState, nowMs: number): boolean {
  if (state.mode === 'paused' || state.mode === 'stopped') return false;
  return state.lastSuccessAt === null ? state.historyLoaded : nowMs - state.lastSuccessAt > STALE_AFTER_MS;
}

const EMPTY_STATS: FeedStats = { signaturePages: 0, transactionsFetched: 0, accountReads: 0, syncRuns: 0, streamConnections: 0, streamNotifications: 0, periodicRuns: 0, reloads: 0, statusReads: 0 };
const NO_SIGNATURES: ReadonlySet<Signature> = new Set();

export function createMarketFeed(options: MarketFeedOptions): MarketFeed {
  const { target, chain } = options;
  let opening: bigint | null = null;
  const progressBps = (quoteReserve: bigint) => {
    const progress = target.thresholdAtoms === 0n ? 0n : (quoteReserve * 10_000n) / target.thresholdAtoms;
    return progress > 10_000n ? 10_000n : progress;
  };
  return createFeed(options, (countRead) => ({
    pool: target.pool,
    ready: () => configCache.has(target.config),
    async prepare() {
      if (!configCache.has(target.config)) {
        countRead();
        const { account } = await chain.getAccount(target.config);
        if (account === null || account.owner !== DBC_PROGRAM) throw new MarketDataError('malformed', 'pool config account missing or not owned by the DBC program');
        configCache.set(target.config, account.data);
      }
      if (opening === null) {
        const decoded = decodeDbcPoolConfig({ address: target.config, contextSlot: 0n, contextBlockTime: 0n, account: { owner: DBC_PROGRAM, lamports: 0n, executable: false, data: configCache.get(target.config)! } });
        if (decoded.ok) opening = decoded.state.sqrtStartPrice;
      }
    },
    openingSqrtPrice: () => opening,
    decode(account, slot) {
      if (account === null) throw new MarketDataError('malformed', 'pool account missing');
      const decoded = decodeDbcVirtualPool({ address: target.pool, contextSlot: slot, contextBlockTime: 0n, account });
      if (!decoded.ok) throw new MarketDataError('malformed', `pool account unreadable: ${decoded.failure}`);
      if (decoded.state.baseMint !== target.baseMint || decoded.state.config !== target.config) throw new MarketDataError('malformed', 'pool account does not match the verified launch');
      const accounting = decodeDbcPoolAccounting(account.data, configCache.get(target.config)!);
      return { sqrtPrice: accounting.sqrtPrice, quoteReserve: accounting.quoteReserve, trading: dbcTradingState(decoded.state, target.thresholdAtoms), progressBps: progressBps(accounting.quoteReserve) };
    },
    progressBps,
    extract: (tx, txOrder) => extractPoolTrades(tx, target, txOrder),
    complete: (trades, h) => !h.capped && (provesCompleteHistory(trades) || (trades.length === 0 && h.providerHistoryEnded && h.poolQuoteReserve === 0n)),
    continuityBreaks: (trades) => reserveContinuityBreaks(trades).length,
    emptyHistoryBehind: (pool) => pool.quoteReserve !== 0n,
  }));
}

export function createDammMarketFeed(options: DammMarketFeedOptions): MarketFeed {
  const { target } = options;
  let reachedMigration = false;
  return createFeed(options, () => ({
    pool: target.pool,
    observeListing(page) {
      if (page.some((s) => s.signature === target.migrationSignature || s.slot < target.migrationSlot)) reachedMigration = true;
    },
    reset: () => void (reachedMigration = false),
    ready: () => true,
    prepare: async () => undefined,
    openingSqrtPrice: () => target.initialSqrtPrice,
    decode(account, slot) {
      if (account === null) throw new MarketDataError('malformed', 'DAMM v2 pool account missing');
      const decoded = decodeDammV2Pool({ address: target.pool, contextSlot: slot, contextBlockTime: 0n, account });
      if (!decoded.ok) throw new MarketDataError('malformed', `DAMM v2 pool account unreadable: ${decoded.failure}`);
      if (decoded.state.tokenAMint !== target.baseMint || decoded.state.tokenBMint !== WRAPPED_ZEC_MINT) throw new MarketDataError('malformed', 'DAMM v2 pool account does not match the verified graduated market');
      return { sqrtPrice: decoded.state.sqrtPrice, quoteReserve: decodeDammV2PoolAccounting(account.data).tokenBAmount, trading: 'migrated', progressBps: 10_000n };
    },
    progressBps: () => 10_000n,
    extract: (tx, txOrder) => extractDammPoolTrades(tx, target.pool, txOrder),
    complete: (_trades, h) => provesCompleteDammHistory({ reachedMigration, capped: h.capped }),
    continuityBreaks: () => 0,
    emptyHistoryBehind: () => false,
  }));
}

function createFeed(options: Omit<MarketFeedOptions, 'target'>, makeVenue: (countRead: () => void) => FeedVenue): MarketFeed {
  const { chain } = options;
  const visibility = options.visibility ?? defaultVisibility;
  const clock = options.clock ?? realClock;
  const pageSize = options.historyPageSize ?? HISTORY_PAGE_SIGNATURES;
  const maxTrades = options.maxTrades ?? MAX_FEED_TRADES;

  let state: MarketFeedState = {
    mode: 'idle',
    pool: null,
    trades: [],
    historyLoaded: false,
    complete: false,
    historyStartsAfter: null,
    canLoadOlder: false,
    loadingOlder: false,
    historyNote: null,
    error: null,
    lastSuccessAt: null,
    openingSqrtPrice: null,
    pendingSignatures: NO_SIGNATURES,
    stats: EMPTY_STATS,
  };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<MarketFeedState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const count = (key: keyof FeedStats, n = 1) => set({ stats: { ...state.stats, [key]: state.stats[key] + n } });
  const fail = (error: unknown) => set({ error: error instanceof Error ? error.message : String(error) });
  const succeeded = () => set({ error: null, lastSuccessAt: clock.now() });

  let started = false;
  let liveEnded = false;
  let generation = 0;
  let unsubscribeVisibility: (() => void) | null = null;
  let streamToken: object | null = null;
  let connection: StreamConnection | null = null;
  let streamFailures = 0;
  const timers = { reconnect: null as unknown, periodic: null as unknown, retry: null as unknown, initial: null as unknown, finality: null as unknown, reload: null as unknown };
  const statusMisses = new Map<Signature, number>();
  let syncing: Promise<void> | null = null;
  let syncAgain = false;
  let syncRetries = 0;
  let lastReloadAt = Number.NEGATIVE_INFINITY;

  let newestSignature: Signature | null = null;
  let oldestSignature: Signature | null = null;
  let providerHistoryEnded = false;
  let capped = false;
  const tradeIds = new Set<string>();
  const slotOrders = new Map<bigint, { min: number; max: number }>();

  const clearTimer = (name: keyof typeof timers) => {
    if (timers[name] !== null) clock.clearTimeout(timers[name]);
    timers[name] = null;
  };
  const clearAllTimers = () => (Object.keys(timers) as (keyof typeof timers)[]).forEach(clearTimer);

  const venue = makeVenue(() => count('accountReads'));

  function applyAccount(account: RawAccount | null, slot: bigint, source: 'rpc' | 'stream'): boolean {
    if (state.pool !== null && slot < state.pool.slot) return false;
    const observed = venue.decode(account, slot);
    const previous = state.pool;
    set({ pool: { slot, sqrtPrice: observed.sqrtPrice, quoteReserve: observed.quoteReserve, trading: observed.trading, progressBps: observed.progressBps, source } });
    return previous === null || previous.sqrtPrice !== observed.sqrtPrice || previous.quoteReserve !== observed.quoteReserve;
  }

  async function readPool(): Promise<boolean> {
    await venue.prepare();
    if (state.openingSqrtPrice === null) {
      const opening = venue.openingSqrtPrice();
      if (opening !== null) set({ openingSqrtPrice: opening });
    }
    count('accountReads');
    const { contextSlot, account } = await chain.getAccount(venue.pool);
    return applyAccount(account, contextSlot, 'rpc');
  }

  async function signaturesPage(query: Readonly<{ before?: Signature; until?: Signature }>): Promise<readonly MarketSignature[]> {
    count('signaturePages');
    return chain.getSignatures(venue.pool, { ...query, limit: pageSize });
  }

  const finalizedTransactions = new Map<Signature, ChainTransaction>();
  const ownTransactions = new Map<Signature, ChainTransaction>();
  const ownNoted = new Set<Signature>();
  async function transactionOf(s: MarketSignature): Promise<ChainTransaction | null> {
    const own = ownTransactions.get(s.signature);
    if (own !== undefined) {
      ownTransactions.delete(s.signature);
      return own;
    }
    const kept = finalizedTransactions.get(s.signature);
    if (kept !== undefined) return kept;
    if (s.confirmationStatus !== 'finalized') return chain.getTransaction(s.signature);
    const tx = (await chain.getTransaction(s.signature, { finalized: true })) ?? (await chain.getTransaction(s.signature));
    if (tx !== null) {
      finalizedTransactions.set(s.signature, tx);
      if (finalizedTransactions.size > 2 * (pageSize + 50)) finalizedTransactions.delete(finalizedTransactions.keys().next().value as Signature);
    }
    return tx;
  }

  async function tradesOf(ordered: readonly (MarketSignature & { txOrder: number })[]): Promise<MarketTrade[]> {
    const wanted = ordered.filter((s) => s.err === null);
    const results: MarketTrade[][] = new Array(wanted.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(TRANSACTION_CONCURRENCY, wanted.length) }, async () => {
        while (next < wanted.length) {
          const i = next++;
          const s = wanted[i]!;
          const tx = await transactionOf(s);
          count('transactionsFetched');
          if (tx === null) throw new MarketDataError('incomplete', `transaction ${s.signature} is not available from the RPC provider yet`);
          results[i] = venue.extract(tx, s.txOrder);
        }
      }),
    );
    return results.flat();
  }

  function recordOrders(ordered: readonly (MarketSignature & { txOrder: number })[]) {
    for (const s of ordered) {
      const entry = slotOrders.get(s.slot);
      if (!entry) slotOrders.set(s.slot, { min: s.txOrder, max: s.txOrder });
      else {
        entry.min = Math.min(entry.min, s.txOrder);
        entry.max = Math.max(entry.max, s.txOrder);
      }
    }
    if (slotOrders.size > 4 * (pageSize + maxTrades)) {
      const keep = new Set([...slotOrders.keys()].sort((a, b) => (a < b ? 1 : -1)).slice(0, 2 * (pageSize + maxTrades)));
      for (const slot of [...slotOrders.keys()]) if (!keep.has(slot)) slotOrders.delete(slot);
    }
  }
  const orderMap = (pick: 'min' | 'max') => new Map([...slotOrders].map(([slot, v]) => [slot, v[pick]]));

  function mergeTrades(incoming: readonly MarketTrade[]) {
    let trades = state.trades;
    const fresh: MarketTrade[] = [];
    const corrected = new Map<string, MarketTrade>();
    for (const t of incoming) {
      if (tradeIds.has(t.id)) {
        if (ownNoted.has(t.signature)) corrected.set(t.id, t);
        continue;
      }
      tradeIds.add(t.id);
      fresh.push(t);
    }
    if (corrected.size > 0) trades = trades.map((t) => corrected.get(t.id) ?? t).sort(compareTrades);
    if (fresh.length > 0) {
      trades = [...trades, ...fresh].sort(compareTrades);
      if (trades.length > maxTrades) {
        const cut = trades.length - maxTrades;
        for (const t of trades.slice(0, cut)) tradeIds.delete(t.id);
        trades = trades.slice(cut);
        capped = true;
        oldestSignature = trades[0]?.signature ?? oldestSignature;
      }
    }
    const complete = venue.complete(trades, { capped, providerHistoryEnded, oldestSignature, poolQuoteReserve: state.pool?.quoteReserve ?? null });
    const canLoadOlder = !complete && !capped && !providerHistoryEnded && oldestSignature !== null;
    const historyNote = complete
      ? null
      : capped
        ? `Showing the most recent ${maxTrades.toLocaleString('en-US')} trades (this page's memory limit per market); older trades are not loaded on this visit.`
        : providerHistoryEnded
          ? 'Older trades are not available from the current RPC provider (limited transaction history). The chart starts after the oldest available trade.'
          : null;
    let pool = state.pool;
    const newest = trades.at(-1);
    if (newest && (pool === null || newest.slot > pool.slot)) {
      pool = { slot: newest.slot, sqrtPrice: newest.sqrtPriceAfter, quoteReserve: newest.quoteReserveAfter, trading: pool?.trading ?? null, progressBps: venue.progressBps(newest.quoteReserveAfter), source: 'trade' };
    }
    set({ trades, complete, historyStartsAfter: complete ? null : (trades[0]?.timestamp ?? null), canLoadOlder, historyNote, pool });
    if (venue.continuityBreaks(trades) > 0) void reload('the loaded trades do not chain exactly (a transaction may be missing)');
  }

  function trackFinality(listed: readonly MarketSignature[]) {
    const loaded = new Set(state.trades.map((t) => t.signature));
    const pending = new Set([...state.pendingSignatures].filter((s) => loaded.has(s)));
    for (const s of listed) {
      if (!loaded.has(s.signature)) continue;
      if (s.confirmationStatus === 'finalized') pending.delete(s.signature);
      else pending.add(s.signature);
    }
    for (const s of [...statusMisses.keys()]) if (!pending.has(s)) statusMisses.delete(s);
    const changed = pending.size !== state.pendingSignatures.size || [...pending].some((s) => !state.pendingSignatures.has(s));
    if (changed) set({ pendingSignatures: pending });
    scheduleFinality();
  }

  function scheduleFinality() {
    if (!started || timers.finality !== null || state.pendingSignatures.size === 0 || !visibility.isVisible()) return;
    timers.finality = clock.setTimeout(() => {
      timers.finality = null;
      void checkFinality();
    }, FINALITY_POLL_MS);
  }

  async function checkFinality() {
    if (!started || !visibility.isVisible() || state.pendingSignatures.size === 0) return;
    const gen = generation;
    const batch = [...state.pendingSignatures].slice(0, MAX_STATUS_BATCH);
    let statuses: Awaited<ReturnType<MarketChain['getSignatureStatuses']>>;
    try {
      count('statusReads');
      statuses = await chain.getSignatureStatuses(batch);
    } catch {
      if (gen === generation) scheduleFinality();
      return;
    }
    if (gen !== generation) return;
    const pending = new Set(state.pendingSignatures);
    let lost: string | null = null;
    for (const [i, signature] of batch.entries()) {
      const status = statuses[i] ?? null;
      if (status !== null && status.err !== null) {
        lost = `transaction ${signature} reported an error after it was confirmed`;
      } else if (status?.confirmationStatus === 'finalized') {
        pending.delete(signature);
        statusMisses.delete(signature);
      } else if (status === null) {
        const misses = (statusMisses.get(signature) ?? 0) + 1;
        statusMisses.set(signature, misses);
        if (misses >= FINALITY_MAX_MISSES) lost = `confirmed transaction ${signature} is no longer known to the RPC provider`;
      } else {
        statusMisses.delete(signature);
      }
    }
    set({ pendingSignatures: pending });
    if (lost !== null) return reload(lost);
    scheduleFinality();
  }

  function resetHistory() {
    venue.reset?.();
    tradeIds.clear();
    slotOrders.clear();
    statusMisses.clear();
    ownTransactions.clear();
    ownNoted.clear();
    clearTimer('finality');
    newestSignature = oldestSignature = null;
    providerHistoryEnded = capped = false;
    set({ trades: [], historyLoaded: false, complete: false, historyStartsAfter: null, canLoadOlder: false, historyNote: null, pendingSignatures: NO_SIGNATURES });
  }

  async function loadHistory(gen: number) {
    await readPool();
    const page = await signaturesPage({});
    const ordered = orderSignatures(page);
    const trades = await tradesOf(ordered);
    if (gen !== generation) return;
    venue.observeListing?.(page);
    recordOrders(ordered);
    newestSignature = page[0]?.signature ?? null;
    oldestSignature = page.at(-1)?.signature ?? null;
    providerHistoryEnded = page.length < pageSize;
    set({ historyLoaded: true });
    mergeTrades(trades);
    trackFinality(page);
    succeeded();
  }

  async function reload(reason: string) {
    if (!started) return;
    if (clock.now() - lastReloadAt < RESYNC_MIN_INTERVAL_MS) {
      set({ error: `Market data inconsistency: ${reason}` });
      if (timers.reload === null) {
        timers.reload = clock.setTimeout(() => {
          timers.reload = null;
          void reload(reason);
        }, Math.max(0, lastReloadAt + RESYNC_MIN_INTERVAL_MS - clock.now()));
      }
      return;
    }
    clearTimer('reload');
    lastReloadAt = clock.now();
    count('reloads');
    const gen = generation;
    resetHistory();
    try {
      await loadHistory(gen);
    } catch (error) {
      if (gen === generation) fail(error);
    }
  }

  function syncNewer(): Promise<void> {
    if (!started || !state.historyLoaded) return Promise.resolve();
    if (syncing !== null) {
      syncAgain = true;
      return syncing;
    }
    const gen = generation;
    syncing = (async () => {
      do {
        syncAgain = false;
        count('syncRuns');
        await runSync(gen);
      } while (syncAgain && gen === generation && started);
    })()
      .catch((error: unknown) => {
        if (gen !== generation) return;
        fail(error);
        if (error instanceof MarketDataError && error.kind === 'incomplete') scheduleLagRetry(true);
      })
      .finally(() => {
        syncing = null;
      });
    return syncing;
  }

  async function runSync(gen: number) {
    const collected: MarketSignature[] = [];
    let before: Signature | undefined;
    for (let pages = 1; ; pages++) {
      const page = await signaturesPage({ ...(newestSignature ? { until: newestSignature } : {}), ...(before ? { before } : {}) });
      if (gen !== generation) return;
      collected.push(...page);
      if (page.length < pageSize) break;
      if (pages >= MAX_SYNC_PAGES) return reload(`more than ${MAX_SYNC_PAGES * pageSize} new transactions arrived at once`);
      before = page.at(-1)!.signature;
    }
    if (collected.length > 0) {
      const ordered = orderSignatures(collected, orderMap('max'));
      const trades = await tradesOf(ordered);
      if (gen !== generation) return;
      venue.observeListing?.(collected);
      recordOrders(ordered);
      newestSignature = collected[0]!.signature;
      mergeTrades(trades);
      trackFinality(collected);
    }
    succeeded();
    scheduleLagRetry();
  }

  function scheduleLagRetry(force = false) {
    const pool = state.pool;
    const newest = state.trades.at(-1);
    const behind =
      force || (pool !== null && pool.source !== 'trade' && (newest === undefined ? state.complete && venue.emptyHistoryBehind(pool) : pool.slot > newest.slot && pool.sqrtPrice !== newest.sqrtPriceAfter));
    if (!behind) {
      syncRetries = 0;
      return;
    }
    if (syncRetries >= SYNC_RETRIES || timers.retry !== null) return;
    syncRetries++;
    timers.retry = clock.setTimeout(() => {
      timers.retry = null;
      void syncNewer();
    }, SYNC_RETRY_MS);
  }

  async function catchUp() {
    const gen = generation;
    try {
      await readPool();
      if (gen === generation) succeeded();
    } catch (error) {
      if (gen === generation) fail(error);
    }
    await syncNewer();
  }

  async function noteOwn(signature: Signature, finalized: boolean) {
    if (!started || !state.historyLoaded || typeof signature !== 'string' || ownNoted.has(signature)) return;
    if (state.trades.some((t) => t.signature === signature)) return;
    ownNoted.add(signature);
    if (ownNoted.size > 50) ownNoted.delete(ownNoted.values().next().value as Signature);
    const gen = generation;
    for (let attempt = 1; attempt <= OWN_TX_ATTEMPTS; attempt++) {
      let tx: ChainTransaction | null;
      try {
        count('transactionsFetched');
        tx = finalized && attempt === 1 ? ((await chain.getTransaction(signature, { finalized: true })) ?? (await chain.getTransaction(signature))) : await chain.getTransaction(signature);
      } catch {
        return;
      }
      if (gen !== generation || !started) return;
      if (state.trades.some((t) => t.signature === signature)) return;
      if (tx !== null) {
        if (tx.signature !== signature) return;
        let found: MarketTrade[];
        try {
          const known = slotOrders.get(tx.slot);
          found = venue.extract(tx, known ? known.max + 1 : OWN_TX_ORDER_AFTER_KNOWN);
        } catch {
          return;
        }
        if (found.length === 0) return;
        const merged = [...state.trades, ...found].sort(compareTrades);
        if (venue.continuityBreaks(merged) > venue.continuityBreaks(state.trades)) {
          void syncNewer();
          return;
        }
        mergeTrades(found);
        ownTransactions.set(signature, tx);
        if (ownTransactions.size > 20) ownTransactions.delete(ownTransactions.keys().next().value as Signature);
        if (!finalized) {
          set({ pendingSignatures: new Set([...state.pendingSignatures, signature]) });
          scheduleFinality();
        }
        succeeded();
        return;
      }
      if (attempt < OWN_TX_ATTEMPTS) {
        await new Promise<void>((resolve) => clock.setTimeout(resolve, OWN_TX_RETRY_MS));
        if (gen !== generation || !started) return;
      }
    }
  }

  function connect() {
    clearTimer('reconnect');
    if (!started || liveEnded || connection !== null || streamToken !== null || !visibility.isVisible() || options.stream === null) return;
    const token = {};
    streamToken = token;
    const gen = generation;
    if (state.mode !== 'polling') set({ mode: 'connecting' });
    count('streamConnections');
    const current = () => streamToken === token && gen === generation;
    const opened = options.stream.watchAccount(venue.pool, {
      onReady: () => {
        if (!current()) return;
        streamFailures = 0;
        set({ mode: 'live' });
        succeeded();
        schedulePeriodic();
        void catchUp();
      },
      onAccount: (update) => {
        if (!current()) return;
        count('streamNotifications');
        if (!venue.ready()) return void syncNewer();
        try {
          const changed = applyAccount(update.account, update.slot, 'stream');
          succeeded();
          if (changed) void syncNewer();
        } catch (error) {
          fail(error);
        }
      },
      onClosed: (reason) => {
        if (!current()) return;
        streamToken = null;
        connection = null;
        streamFailures++;
        void reason;
        if (streamFailures >= STREAM_FAILURES_BEFORE_POLLING) {
          set({ mode: 'polling' });
          if (timers.periodic === null) schedulePeriodic();
          timers.reconnect = clock.setTimeout(connect, RECONNECT_MAX_MS);
        } else {
          set({ mode: 'connecting' });
          timers.reconnect = clock.setTimeout(connect, Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** (streamFailures - 1)));
        }
      },
    });
    if (streamToken === token) connection = opened;
    else opened.close();
  }

  function disconnect() {
    streamToken = null;
    const c = connection;
    connection = null;
    c?.close();
  }

  function schedulePeriodic() {
    clearTimer('periodic');
    if (!started || liveEnded || !visibility.isVisible()) return;
    const ms = state.mode === 'live' ? STREAM_SAFETY_SYNC_MS : FALLBACK_POLL_MS;
    timers.periodic = clock.setTimeout(async () => {
      timers.periodic = null;
      if (!started || !visibility.isVisible()) return;
      count('periodicRuns');
      await catchUp();
      schedulePeriodic();
    }, ms);
  }

  function goLive() {
    if (!started) return;
    if (liveEnded) return set({ mode: 'idle' });
    if (!visibility.isVisible()) return set({ mode: 'paused' });
    if (options.stream === null) {
      set({ mode: 'polling' });
      schedulePeriodic();
    } else connect();
  }

  function onVisibility() {
    if (!started) return;
    if (visibility.isVisible()) {
      if (!state.historyLoaded) return void initialLoad();
      if (liveEnded) return void (set({ mode: 'idle' }), scheduleFinality());
      streamFailures = 0;
      goLive();
      scheduleFinality();
      void catchUp();
    } else {
      disconnect();
      clearAllTimers();
      set({ mode: 'paused' });
    }
  }

  function initialLoad() {
    clearTimer('initial');
    const gen = generation;
    set({ mode: 'loading' });
    loadHistory(gen).then(
      () => {
        if (gen === generation) goLive();
      },
      (error: unknown) => {
        if (gen !== generation) return;
        fail(error);
        set({ mode: visibility.isVisible() ? 'loading' : 'paused' });
        if (visibility.isVisible()) timers.initial = clock.setTimeout(initialLoad, FALLBACK_POLL_MS);
      },
    );
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start() {
      if (started) return;
      started = true;
      generation++;
      unsubscribeVisibility = visibility.subscribe(onVisibility);
      initialLoad();
    },
    stop() {
      if (!started) return;
      started = false;
      generation++;
      disconnect();
      clearAllTimers();
      unsubscribeVisibility?.();
      unsubscribeVisibility = null;
      set({ mode: 'stopped' });
    },
    async loadOlder() {
      if (!started || !state.canLoadOlder || state.loadingOlder || oldestSignature === null) return;
      const gen = generation;
      set({ loadingOlder: true });
      try {
        for (let i = 0; i < OLDER_PAGES_PER_REQUEST && state.canLoadOlder && oldestSignature !== null; i++) {
          const page = await signaturesPage({ before: oldestSignature });
          const ordered = orderSignatures(page, new Map(), orderMap('min'));
          const trades = await tradesOf(ordered);
          if (gen !== generation) return;
          venue.observeListing?.(page);
          recordOrders(ordered);
          oldestSignature = page.at(-1)?.signature ?? oldestSignature;
          providerHistoryEnded = page.length < pageSize;
          mergeTrades(trades);
          trackFinality(page);
          succeeded();
        }
      } catch (error) {
        if (gen === generation) fail(error);
      } finally {
        if (gen === generation) set({ loadingOlder: false });
      }
    },
    refresh: () => (started && state.historyLoaded ? catchUp() : Promise.resolve()),
    noteOwnTransaction: (signature, opts) => noteOwn(signature, opts?.finalized === true).catch(() => undefined),
    endLive() {
      if (liveEnded) return;
      liveEnded = true;
      disconnect();
      clearTimer('periodic');
      clearTimer('reconnect');
      clearTimer('retry');
      if (started && state.historyLoaded) set({ mode: 'idle' });
    },
  };
}
