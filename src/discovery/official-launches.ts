import type { Address } from '@solana/kit';

import { WRAPPED_ZEC_MINT } from '../chain/constants';
import { decodeTokenMetadata, deriveTokenMetadataAddress } from '../chain/metaplex';
import { ProgramAccountsUnsupported, type ProgramAccountsChain } from '../chain/program-accounts';
import { MAX_ACCOUNTS_PER_READ, type ReadOnlyChain } from '../chain/rpc';
import type { AccountSnapshot } from '../chain/types';
import { decodeDbcPoolAccounting, decodeDbcPoolMetrics, decodeDbcVirtualPool, deriveDbcLaunchAddresses, type DbcVirtualPoolState } from '../meteora';
import type { ApprovedConfigRegistry } from '../policy/selector';
import { DBC_TRADING_FEE_BPS } from '../trade/constants';
import { PRICE_DECIMALS, zecPerTokenFromSqrt } from '../market/candles';
import { formatTokenAmount } from '../trade/amount';
import { dbcTradingState, resolveTradeGate, type DbcTradingState, type OfficialTradeGate, type TradeEnvironment, type TradeGate } from '../trade/gate';
import { createIncrementalDiscovery, type IncrementalDiscovery } from './incremental-discovery';
import { discoverZkfunPools, poolAddressMatches, yieldToEventLoop, type ChainDiscovery, type DiscoveryOptions, type PoolCandidate } from './chain-discovery';
import { DEFAULT_VERIFY_CONCURRENCY, FOREGROUND_BELOW, VERIFY_PRIORITY, createVerifyQueue, type VerifyQueueStats } from './verify-queue';

export const NON_OFFICIAL_RECHECK_MS = 5 * 60_000;

export const UNAVAILABLE_RETRY_PAUSES_MS: readonly number[] = [20_000, 60_000, 120_000, 300_000, 900_000, 1_800_000];
export const MAX_UNAVAILABLE_RECHECKS_PER_REFRESH = 20;

export type DbcMarket = Readonly<{
  contextSlot: bigint;
  contextBlockTime: bigint;
  trading: DbcTradingState;
  quoteReserveAtoms: bigint;
  thresholdAtoms: bigint;
  progressBps: bigint;
  zecPerToken: string;
  lifetimeQuoteFeeAtoms: bigint;
  approxLifetimeVolumeAtoms: bigint;
  creatorUnclaimedQuoteFeeAtoms: bigint;
  partnerUnclaimedQuoteFeeAtoms?: bigint;
}>;

type MarketBinding = Readonly<{ baseMint: Address; config: Address; thresholdAtoms: bigint }>;

function decodeMarket(gate: MarketBinding, pool: AccountSnapshot, config: AccountSnapshot, poolState?: DbcVirtualPoolState): DbcMarket {
  const decoded = poolState ? ({ ok: true, state: poolState } as const) : decodeDbcVirtualPool(pool);
  if (!decoded.ok) throw new Error(`pool state unreadable: ${decoded.failure}`);
  if (decoded.state.baseMint !== gate.baseMint || decoded.state.config !== gate.config) throw new Error('pool state does not match the verified launch');
  if (config.account === null || pool.account === null) throw new Error('pool or config account missing');
  const accounting = decodeDbcPoolAccounting(pool.account.data, config.account.data);
  const metrics = decodeDbcPoolMetrics(pool.account.data, config.account.data);
  const progress = gate.thresholdAtoms === 0n ? 0n : (accounting.quoteReserve * 10_000n) / gate.thresholdAtoms;
  const lifetime = metrics.totalProtocolQuoteFee + metrics.totalTradingQuoteFee;
  return {
    contextSlot: pool.contextSlot,
    contextBlockTime: pool.contextBlockTime,
    trading: dbcTradingState(decoded.state, gate.thresholdAtoms),
    quoteReserveAtoms: accounting.quoteReserve,
    thresholdAtoms: gate.thresholdAtoms,
    progressBps: progress > 10_000n ? 10_000n : progress,
    zecPerToken: formatTokenAmount(zecPerTokenFromSqrt(accounting.sqrtPrice), PRICE_DECIMALS),
    lifetimeQuoteFeeAtoms: lifetime,
    approxLifetimeVolumeAtoms: (lifetime * 10_000n) / DBC_TRADING_FEE_BPS,
    creatorUnclaimedQuoteFeeAtoms: accounting.creatorQuoteFee,
    partnerUnclaimedQuoteFeeAtoms: accounting.partnerQuoteFee,
  };
}

export async function readDbcMarkets(readChain: ReadOnlyChain, gates: readonly OfficialTradeGate[]): Promise<ReadonlyMap<Address, DbcMarket | Error>> {
  const out = new Map<Address, DbcMarket | Error>();
  let i = 0;
  while (i < gates.length) {
    const chunk: OfficialTradeGate[] = [];
    const accounts: Address[] = [];
    while (i < gates.length) {
      const g = gates[i]!;
      const needed = [g.pool, g.config].filter((a) => !accounts.includes(a));
      if (accounts.length + needed.length > MAX_ACCOUNTS_PER_READ) break;
      accounts.push(...needed);
      chunk.push(g);
      i++;
    }
    const snapshots = await readChain.getAccounts(accounts);
    const byAddress = new Map(snapshots.map((s) => [s.address, s]));
    for (const g of chunk) {
      try {
        out.set(g.baseMint, decodeMarket(g, byAddress.get(g.pool)!, byAddress.get(g.config)!));
      } catch (error) {
        out.set(g.baseMint, error instanceof Error ? error : new Error(String(error)));
      }
    }
  }
  return out;
}

export async function readDbcMarket(readChain: ReadOnlyChain, gate: OfficialTradeGate): Promise<DbcMarket> {
  const market = (await readDbcMarkets(readChain, [gate])).get(gate.baseMint)!;
  if (market instanceof Error) throw market;
  return market;
}

export type OfficialLaunchListing = Readonly<{
  mint: Address;
  gate: OfficialTradeGate;
  market: DbcMarket | null;
  marketError: string | null;
}>;

export type PendingLaunch = Readonly<{
  mint: Address;
  pool: Address | null;
  creator: Address | null;
  activationPoint: bigint | null;
  reason: 'not-checked' | 'checking' | 'record-not-indexed-yet' | 'evidence-unavailable' | 'rpc-unavailable' | 'error';
  detail: string;
  name: string | null;
  symbol: string | null;
  market: DbcMarket | null;
  priority: number | null;
}>;

export type DiscoveryCoverage = Readonly<{
  state: 'complete' | 'verifying' | 'unavailable';
  candidates: number;
  listed: number;
  notOfficial: number;
  pending: number;
  unavailable: Readonly<{ kind: 'unsupported' | 'unavailable'; detail: string }> | null;
  unresolved?: number;
  endpoint: string | null;
  asOfSlot: bigint | null;
  asOfBlockTime: bigint | null;
}>;

export type ListingStats = Readonly<{
  candidateMints: number;
  verificationsRun: number;
  configsQueried: number;
  queue?: VerifyQueueStats;
  addressMismatches?: number;
}>;

export type LaunchListingResult = Readonly<{
  listings: readonly OfficialLaunchListing[];
  notOfficial: readonly Readonly<{ mint: Address; status: TradeGate['status'] | 'error'; detail: string }>[];
  pending: readonly PendingLaunch[];
  coverage: DiscoveryCoverage;
  truncated: boolean;
  stats: ListingStats;
}>;

export type ListingProgress = Readonly<{ listings: readonly OfficialLaunchListing[]; checked: number; total: number }>;

export type OfficialLaunchListerDeps = Readonly<{
  programAccounts: ProgramAccountsChain;
  resolveGate?: (env: TradeEnvironment, mint: Address) => Promise<TradeGate>;
  discover?: (chain: ProgramAccountsChain, registry: ApprovedConfigRegistry, options?: DiscoveryOptions) => Promise<ChainDiscovery>;
  incremental?: IncrementalDiscovery;
  listReadChain?: ReadOnlyChain;
  localLaunches?: () => readonly Address[];
  now?: () => number;
}>;

export type OfficialLaunchLister = Readonly<{
  refresh(onProgress?: (progress: ListingProgress) => void): Promise<LaunchListingResult>;
  snapshot(): LaunchListingResult | null;
  subscribe(listener: (result: LaunchListingResult) => void): () => void;
  prioritize(source: 'visible' | 'next' | 'search', mints: readonly Address[]): void;
  ensureNameHints(): Promise<void>;
  recheck(mint: Address): void;
  dispose(): void;
}>;

export type OfficialLaunchListerOptions = Readonly<{
  creator?: Address;
  progressive?: boolean;
  concurrency?: number;
  backgroundAllowed?: () => boolean;
  incrementalDiscovery?: boolean;
  emitIntervalMs?: number;
}>;

const byLaunchSlotDesc = (a: OfficialLaunchListing, b: OfficialLaunchListing) => {
  const sa = BigInt(a.gate.creation.slot);
  const sb = BigInt(b.gate.creation.slot);
  return sa === sb ? (a.mint < b.mint ? -1 : 1) : sa > sb ? -1 : 1;
};

async function readAccounts(readChain: ReadOnlyChain, addresses: readonly Address[]): Promise<AccountSnapshot[]> {
  const out: AccountSnapshot[] = [];
  for (let i = 0; i < addresses.length; i += MAX_ACCOUNTS_PER_READ) out.push(...(await readChain.getAccounts(addresses.slice(i, i + MAX_ACCOUNTS_PER_READ))));
  return out;
}

async function pendingNames(readChain: ReadOnlyChain, mints: readonly Address[]): Promise<Map<Address, { name: string; symbol: string }>> {
  const out = new Map<Address, { name: string; symbol: string }>();
  if (mints.length === 0) return out;
  const pdas = await Promise.all(mints.map((m) => deriveTokenMetadataAddress(m)));
  const snapshots = await readAccounts(readChain, pdas).catch(() => []);
  snapshots.forEach((s, i) => {
    const meta = decodeTokenMetadata(s);
    if (meta !== null && meta.mint === mints[i]) out.set(mints[i]!, { name: meta.name.slice(0, 64), symbol: meta.symbol.slice(0, 32) });
  });
  return out;
}

export function basePriority(market: DbcMarket | null, activationPoint: bigint | null, nowSeconds: bigint): number {
  if (market === null) return VERIFY_PRIORITY.active;
  const age = activationPoint === null ? null : nowSeconds - activationPoint;
  if (market.trading === 'migrated') return age !== null && age < 30n * 86_400n ? VERIFY_PRIORITY.active : VERIFY_PRIORITY.history;
  if (market.trading === 'curve-complete' || market.progressBps >= 7_500n) return VERIFY_PRIORITY.graduating;
  if (age !== null && age < 86_400n) return VERIFY_PRIORITY.newTab;
  if (market.approxLifetimeVolumeAtoms > 0n) return age !== null && age < 7n * 86_400n ? VERIFY_PRIORITY.trending : VERIFY_PRIORITY.active;
  return VERIFY_PRIORITY.history;
}

const DEMAND_PRIORITY = { visible: VERIFY_PRIORITY.visible, next: VERIFY_PRIORITY.next, search: VERIFY_PRIORITY.search } as const;

export function createOfficialLaunchLister(env: TradeEnvironment, deps: OfficialLaunchListerDeps, options: OfficialLaunchListerOptions = {}): OfficialLaunchLister {
  const resolveGate = deps.resolveGate ?? resolveTradeGate;
  const listRead = deps.listReadChain ?? env.readChain;
  const incremental = deps.incremental ?? (options.incrementalDiscovery === true && env.policy !== null ? createIncrementalDiscovery({ programAccounts: deps.programAccounts, history: env.chain, readChain: listRead, feeAccount: env.policy.launchFeeRecipientTokenAccount, now: deps.now }) : null);
  const discover = deps.discover ?? incremental?.discover ?? discoverZkfunPools;
  const now = deps.now ?? Date.now;
  const progressive = options.progressive === true;
  const emitIntervalMs = options.emitIntervalMs ?? 400;
  const official = new Map<Address, OfficialTradeGate>();
  const settled = new Map<Address, { status: TradeGate['status']; detail: string; at: number }>();
  const unsettled = new Map<Address, { reason: PendingLaunch['reason']; detail: string }>();
  const pauses = new Map<Address, { misses: number; due: number }>();
  const pause = (mint: Address, short: boolean) => {
    const misses = (pauses.get(mint)?.misses ?? 0) + 1;
    pauses.set(mint, { misses, due: now() + UNAVAILABLE_RETRY_PAUSES_MS[short ? 0 : Math.min(misses - 1, UNAVAILABLE_RETRY_PAUSES_MS.length - 1)]! });
  };
  let byMint = new Map<Address, PoolCandidate>();
  let candidateMarkets = new Map<Address, DbcMarket | Error>();
  let gateMarkets = new Map<Address, DbcMarket | Error>();
  let configSnapshots = new Map<Address, AccountSnapshot>();
  const directMarkets = new Map<Address, DbcMarket | Error>();
  const names = new Map<Address, { name: string; symbol: string }>();
  const hinted = new Set<Address>();
  let hinting: Promise<void> | null = null;
  let mints: Address[] = [];
  let feePending = new Set<Address>();
  let discovery: ChainDiscovery | null = null;
  let unavailable: DiscoveryCoverage['unavailable'] = null;
  let verificationsRun = 0;
  let addressMismatches = 0;
  let checked = 0;
  let progressCallback: ((progress: ListingProgress) => void) | undefined;
  let latest: LaunchListingResult | null = null;
  let inFlight: Promise<LaunchListingResult> | null = null;
  let emitTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const listeners = new Set<(result: LaunchListingResult) => void>();
  const inScope = (c: PoolCandidate | undefined) => options.creator === undefined || c === undefined || c.creator === options.creator;

  const queue = createVerifyQueue<Address>({
    concurrency: options.concurrency ?? DEFAULT_VERIFY_CONCURRENCY,
    backgroundAllowed: options.backgroundAllowed,
    run: async (mint, priority) => {
      const foreground = priority < FOREGROUND_BELOW;
      try {
        const c = byMint.get(mint);
        if (c !== undefined && !c.addressChecked && !poolAddressMatches(c.config, c.baseMint, c.pool)) {
          byMint.delete(mint);
          candidateMarkets.delete(mint);
          addressMismatches++;
        }
        const gate = await resolveGate(env, mint);
        if (gate.status === 'official') {
          official.set(mint, gate);
          settled.delete(mint);
          unsettled.delete(mint);
          pauses.delete(mint);
          if (progressive && byMint.get(mint)?.pool !== gate.pool) void readDirectMarkets([gate]).then(() => scheduleEmit(true));
        } else if (gate.status === 'unavailable') {
          pause(mint, gate.reason === 'record-not-indexed-yet');
          if (gate.treatAsNotOfficial === true) {
            settled.set(mint, { status: 'unavailable', detail: gate.detail, at: now() });
            unsettled.delete(mint);
          } else {
            const reason = gate.reason === 'record-not-indexed-yet' ? 'record-not-indexed-yet' : gate.reason === 'rpc-unavailable' ? 'rpc-unavailable' : 'evidence-unavailable';
            unsettled.set(mint, { reason, detail: gate.detail });
          }
        } else if (gate.status === 'no-pool' && ((deps.localLaunches?.() ?? []).includes(mint) || feePending.has(mint))) {
          pauses.delete(mint);
          unsettled.set(mint, { reason: 'rpc-unavailable', detail: 'This launch just finalized and the RPC provider does not show its pool yet.' });
        } else {
          pauses.delete(mint);
          settled.set(mint, { status: gate.status, detail: gate.status === 'non-official' ? gate.failures.join(', ') : 'no pool under an approved config', at: now() });
          unsettled.delete(mint);
        }
      } catch (error) {
        pause(mint, false);
        unsettled.set(mint, { reason: 'error', detail: error instanceof Error ? error.message : String(error) });
      }
      checked++;
      progressCallback?.(progress());
      scheduleEmit(foreground);
    },
  });

  const progress = (): ListingProgress => ({ listings: mints.filter((m) => official.has(m)).map((m) => ({ mint: m, gate: official.get(m)!, market: null, marketError: null })), checked, total: mints.length });

  async function readDirectMarkets(gates: readonly OfficialTradeGate[]): Promise<void> {
    if (gates.length === 0) return;
    try {
      for (const [mint, m] of await readDbcMarkets(listRead, gates)) directMarkets.set(mint, m);
    } catch (error) {
      for (const g of gates) directMarkets.set(g.baseMint, error instanceof Error ? error : new Error(String(error)));
    }
  }

  function build(): LaunchListingResult {
    const marketOf = (g: OfficialTradeGate): DbcMarket | Error | undefined => {
      const c = byMint.get(g.baseMint);
      if (c?.pool !== g.pool) return directMarkets.get(g.baseMint);
      let m = gateMarkets.get(g.baseMint);
      if (m === undefined) {
        const config = configSnapshots.get(g.config);
        if (config === undefined) return candidateMarkets.get(g.baseMint);
        try {
          m = decodeMarket(g, c.snapshot, config, c.state);
        } catch (error) {
          m = error instanceof Error ? error : new Error(String(error));
        }
        gateMarkets.set(g.baseMint, m);
      }
      return m;
    };
    const listings = mints
      .filter((m) => official.has(m))
      .map((m) => official.get(m)!)
      .filter((g) => options.creator === undefined || g.poolCreator === options.creator)
      .map((gate) => {
        const m = marketOf(gate);
        return { mint: gate.baseMint, gate, market: m === undefined || m instanceof Error ? null : m, marketError: m instanceof Error ? m.message : m === undefined ? 'market state not read' : null };
      })
      .sort(byLaunchSlotDesc);
    const notOfficial = mints.filter((m) => settled.has(m) && !official.has(m)).map((m) => ({ mint: m, status: settled.get(m)!.status, detail: settled.get(m)!.detail }));
    const pendingList: PendingLaunch[] = mints
      .filter((m) => !official.has(m) && !settled.has(m))
      .map((mint) => {
        const c = byMint.get(mint);
        const u = unsettled.get(mint);
        const running = queue.isRunning(mint);
        const market = candidateMarkets.get(mint);
        return {
          mint,
          pool: c?.pool ?? null,
          creator: c?.creator ?? null,
          activationPoint: c?.activationPoint ?? null,
          reason: running ? 'checking' : (u?.reason ?? 'not-checked'),
          detail: running ? 'checking now' : (u?.detail ?? 'not checked yet'),
          name: names.get(mint)?.name ?? null,
          symbol: names.get(mint)?.symbol ?? null,
          market: market === undefined || market instanceof Error ? null : market,
          priority: queue.priorityOf(mint),
        };
      });
    const state: DiscoveryCoverage['state'] = discovery === null ? 'unavailable' : pendingList.length > 0 || (discovery.unresolved ?? 0) > 0 ? 'verifying' : 'complete';
    return {
      listings,
      notOfficial,
      pending: pendingList,
      coverage: {
        state,
        candidates: discovery === null ? 0 : [...byMint.values()].filter((c) => inScope(c)).length,
        listed: listings.length,
        notOfficial: notOfficial.length,
        pending: pendingList.length,
        unavailable,
        unresolved: discovery?.unresolved ?? 0,
        endpoint: discovery?.endpoint ?? null,
        asOfSlot: discovery?.contextSlot ?? null,
        asOfBlockTime: discovery?.contextBlockTime ?? null,
      },
      truncated: state !== 'complete',
      stats: { candidateMints: mints.length, verificationsRun, configsQueried: discovery?.configsQueried ?? 0, queue: queue.stats(), addressMismatches },
    };
  }

  function emit() {
    emitTimer = null;
    if (disposed || latest === null) return;
    latest = build();
    for (const l of listeners) l(latest);
  }
  function scheduleEmit(soon: boolean) {
    if (!progressive || latest === null) return;
    if (emitTimer !== null) {
      if (!soon) return;
      clearTimeout(emitTimer);
    }
    emitTimer = setTimeout(emit, soon ? 30 : emitIntervalMs);
  }

  async function run(onProgress?: (progress: ListingProgress) => void): Promise<LaunchListingResult> {
    if (env.policy === null) throw new Error('No zkfun policy manifest is published for this network, so no official launch can be listed.');
    const registry = env.policy.registry;
    let found: ChainDiscovery | null = null;
    unavailable = null;
    try {
      found = await discover(deps.programAccounts, registry, { checkAddresses: !progressive });
    } catch (error) {
      unavailable = { kind: error instanceof ProgramAccountsUnsupported ? 'unsupported' : 'unavailable', detail: error instanceof Error ? error.message : String(error) };
    }
    discovery = found;
    const nextByMint = new Map<Address, PoolCandidate>();
    for (const c of found?.candidates ?? []) if (!nextByMint.has(c.baseMint)) nextByMint.set(c.baseMint, c);
    if (found !== null) byMint = nextByMint;
    const order = new Set<Address>();
    for (const m of deps.localLaunches?.() ?? []) order.add(m);
    feePending = new Set(found?.pendingMints ?? []);
    for (const m of feePending) order.add(m);
    for (const [m, c] of nextByMint) if (inScope(c)) order.add(m);
    if (found === null) for (const m of official.keys()) order.add(m);
    for (const m of mints) if (!order.has(m)) queue.remove(m);
    mints = [...order];

    const nextMarkets = new Map<Address, DbcMarket | Error>();
    const fromDiscovery = mints.map((m) => nextByMint.get(m)).filter((c): c is PoolCandidate => c !== undefined);
    if (fromDiscovery.length > 0) {
      const configs = [...new Set(fromDiscovery.map((c) => c.config))];
      try {
        const given = found?.configSnapshots;
        const snapshots = given !== undefined && configs.every((c) => given.some((s) => s.address === c)) ? [...given] : await readAccounts(listRead, configs);
        const byConfig = new Map(snapshots.map((x) => [x.address, x]));
        configSnapshots = byConfig;
        gateMarkets = new Map();
        for (let ci = 0; ci < fromDiscovery.length; ci++) {
          const c = fromDiscovery[ci]!;
          if (ci > 0 && ci % 2_000 === 0) await yieldToEventLoop();
          try {
            nextMarkets.set(c.baseMint, decodeMarket(c, c.snapshot, byConfig.get(c.config)!, c.state));
          } catch (error) {
            nextMarkets.set(c.baseMint, error instanceof Error ? error : new Error(String(error)));
          }
        }
      } catch (error) {
        configSnapshots = new Map();
        gateMarkets = new Map();
        for (const c of fromDiscovery) nextMarkets.set(c.baseMint, error instanceof Error ? error : new Error(String(error)));
      }
    }
    if (found !== null || nextMarkets.size > 0) candidateMarkets = nextMarkets;

    const nowSeconds = found?.contextBlockTime ?? BigInt(Math.floor(now() / 1000));
    const local = new Set([...(deps.localLaunches?.() ?? []), ...feePending]);
    const candidatesToCheck = mints.filter((m) => !official.has(m) && !(settled.has(m) && now() - settled.get(m)!.at < NON_OFFICIAL_RECHECK_MS) && !queue.isQueued(m) && !queue.isRunning(m));
    const paused = (m: Address) => pauses.has(m) && !local.has(m);
    const dueAgain = candidatesToCheck.filter((m) => paused(m) && pauses.get(m)!.due <= now()).sort((a, b) => pauses.get(a)!.due - pauses.get(b)!.due).slice(0, MAX_UNAVAILABLE_RECHECKS_PER_REFRESH);
    const dueSet = new Set(dueAgain);
    const toVerify = candidatesToCheck.filter((m) => !paused(m) || dueSet.has(m));
    for (const m of toVerify) if (settled.has(m)) settled.delete(m);
    verificationsRun = toVerify.length;
    checked = mints.length - toVerify.length - mints.filter((m) => queue.isQueued(m) || queue.isRunning(m)).length;
    progressCallback = onProgress;
    onProgress?.(progress());
    const toVerifySet = new Set(toVerify);
    queue.add(
      mints
        .filter((m) => toVerifySet.has(m) || queue.isQueued(m))
        .map((m) => {
          const market = candidateMarkets.get(m);
          return [m, basePriority(market === undefined || market instanceof Error ? null : market, nextByMint.get(m)?.activationPoint ?? null, nowSeconds)] as const;
        }),
      true,
    );

    const directGates = mints.filter((m) => official.has(m) && nextByMint.get(m)?.pool !== official.get(m)!.pool).map((m) => official.get(m)!);
    const justLaunched = [...unsettled].filter(([m, u]) => u.reason === 'record-not-indexed-yet' && order.has(m)).map(([m]) => m);
    if (!progressive) {
      await queue.idle();
      const verifiedDirect = mints.filter((m) => official.has(m) && nextByMint.get(m)?.pool !== official.get(m)!.pool).map((m) => official.get(m)!);
      await readDirectMarkets(verifiedDirect);
      const fresh = [...unsettled].filter(([m, u]) => u.reason === 'record-not-indexed-yet' && order.has(m)).map(([m]) => m);
      for (const [m, n] of await pendingNames(listRead, fresh)) names.set(m, n);
      progressCallback = undefined;
      latest = build();
      return latest;
    }
    await readDirectMarkets(directGates);
    for (const [m, n] of await pendingNames(listRead, justLaunched)) names.set(m, n);
    latest = build();
    scheduleEmit(false);
    return latest;
  }

  return {
    refresh(onProgress) {
      if (inFlight === null) inFlight = run(onProgress).finally(() => (inFlight = null));
      return inFlight;
    },
    snapshot: () => latest,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    prioritize(source, list) {
      queue.demand(source, list.filter((m) => !official.has(m) && !settled.has(m)), DEMAND_PRIORITY[source]);
      scheduleEmit(true);
    },
    ensureNameHints() {
      return (hinting ??= (async () => {
        const missing = mints.filter((m) => !official.has(m) && !settled.has(m) && !names.has(m) && !hinted.has(m));
        for (let i = 0; i < missing.length; i += MAX_ACCOUNTS_PER_READ) {
          const chunk = missing.slice(i, i + MAX_ACCOUNTS_PER_READ);
          for (const m of chunk) hinted.add(m);
          for (const [m, n] of await pendingNames(listRead, chunk)) names.set(m, n);
        }
        scheduleEmit(true);
      })().finally(() => (hinting = null)));
    },
    recheck(mint) {
      pauses.delete(mint);
      settled.delete(mint);
    },
    dispose() {
      disposed = true;
      queue.close();
      if (emitTimer !== null) clearTimeout(emitTimer);
      listeners.clear();
    },
  };
}

export async function listOfficialLaunches(
  env: TradeEnvironment,
  deps: OfficialLaunchListerDeps,
  options: Readonly<{ creator?: Address; onProgress?: (progress: ListingProgress) => void }> = {},
): Promise<LaunchListingResult> {
  return createOfficialLaunchLister(env, deps, { creator: options.creator }).refresh(options.onProgress);
}

export const TRENDING_MIN_AGE_SECONDS = 3_600n;

export function trendingVolumePerHourAtoms(listing: OfficialLaunchListing): bigint | null {
  if (listing.market === null) return null;
  const launched = BigInt(listing.gate.creation.blockTime);
  const age = listing.market.contextBlockTime - launched;
  const effective = age > TRENDING_MIN_AGE_SECONDS ? age : TRENDING_MIN_AGE_SECONDS;
  return (listing.market.approxLifetimeVolumeAtoms * 3_600n) / effective;
}

export function rankTrending(listings: readonly OfficialLaunchListing[]): OfficialLaunchListing[] {
  const cmp = (a: bigint, b: bigint) => (a === b ? 0 : a > b ? -1 : 1);
  return listings
    .filter((l) => l.market !== null && l.market.trading === 'active')
    .sort(
      (a, b) =>
        cmp(trendingVolumePerHourAtoms(a)!, trendingVolumePerHourAtoms(b)!) ||
        cmp(a.market!.progressBps, b.market!.progressBps) ||
        cmp(BigInt(a.gate.creation.slot), BigInt(b.gate.creation.slot)) ||
        (a.mint < b.mint ? -1 : 1),
    );
}

export async function mintsWithApprovedConfigPools(readChain: ReadOnlyChain, registry: ApprovedConfigRegistry, mints: readonly Address[]): Promise<Set<Address>> {
  const configs = registry.filter((e) => e.configAddress !== null).map((e) => e.configAddress!);
  const pairs = mints.flatMap((mint) => configs.map((config) => ({ mint, pool: deriveDbcLaunchAddresses(config, mint, WRAPPED_ZEC_MINT).pool })));
  const found = new Set<Address>();
  for (let i = 0; i < pairs.length; i += MAX_ACCOUNTS_PER_READ) {
    const chunk = pairs.slice(i, i + MAX_ACCOUNTS_PER_READ);
    const snapshots = await readChain.getAccounts(chunk.map((p) => p.pool));
    snapshots.forEach((s, j) => {
      if (s.account !== null) found.add(chunk[j]!.mint);
    });
  }
  return found;
}
