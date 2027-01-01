import type { Address, Signature } from '@solana/kit';

import { DBC_PROGRAM } from '../chain/constants';
import type { ChainTransaction, LaunchChain, SignatureInfo } from '../chain/launch-rpc';
import { ProgramAccountsUnavailable, type ProgramAccountsChain } from '../chain/program-accounts';
import { MAX_ACCOUNTS_PER_READ, type ReadOnlyChain } from '../chain/rpc';
import { LAUNCH_FEE_ATOMS } from '../launch/constants';
import type { AccountSnapshot } from '../chain/types';
import { decodeDbcInitializePoolInstruction, decodeDbcVirtualPool } from '../meteora';
import type { ApprovedConfigRegistry } from '../policy/selector';
import { candidateFromSnapshot, discoverZkfunPools, poolAddressMatches, type ChainDiscovery, type DiscoveryOptions, type PoolCandidate } from './chain-discovery';

export const SWEEP_INTERVAL_MS = 60 * 60_000;
export const MIN_SWEEP_INTERVAL_MS = 10 * 60_000;
export const MAX_SWEEP_AGE_MS = 140 * 60_000;
export const SWEEP_OVERLAP_SLOTS = 1_200n;
export const FEE_PAGE_LIMIT = 50;
export const FEE_BIG_PAGE_LIMIT = 1_000;
export const MAX_LIST_PAGES = 3;
export const MAX_TX_PER_REFRESH = 20;
export const MAX_BALANCE_PROBES = 15;
const TX_CONCURRENCY = 4;
export const LATE_INDEX_MARGIN_SLOTS = 600n;
export const FRESH_SWEEP_BUCKET_SLOTS = 3_000n;
export const FRESH_SWEEP_LAG_SLOTS = 500n;
export const MAX_READ_CALLS_PER_REFRESH = 12;
export const POOL_SLICE = Object.freeze({ offset: 0, length: 424 });
export const BACKLOG_SWEEP_THRESHOLD = 100;
export const MIGRATED_REREAD_MS = 5 * 60_000;
export const IDLE_REREAD_BASE_MS = 20_000;
export const IDLE_REREAD_MAX_MS = 60_000;
export const LIST_READ_CHUNK = 10;
export const CONFIG_REREAD_MS = 10 * 60_000;
const MAX_VERDICTS = 50_000;
const MAX_BALANCE_POINTS = 5_000;
const SHARE_WINDOW_MS = 3_000;

export type IncrementalDiscoveryDeps = Readonly<{
  programAccounts: ProgramAccountsChain;
  history: Pick<LaunchChain, 'getSignaturesForAddress' | 'getTransaction'>;
  readChain: ReadOnlyChain;
  feeAccount: Address;
  now?: () => number;
  random?: () => number;
}>;

export type IncrementalDiscovery = Readonly<{
  discover(chain: ProgramAccountsChain, registry: ApprovedConfigRegistry, options?: DiscoveryOptions): Promise<ChainDiscovery>;
  stats(): Readonly<{ sweeps: number; queued: number; verdicts: number; launchesFromFees: number; balanceProbes: number }>;
}>;

type Pending = { signature: Signature; slot: bigint; launchShaped: boolean; attempts: number; rank: number };
type BalancePoint = Readonly<{ slot: bigint; rank: number; pre: bigint; post: bigint }>;
const executionOrder = (a: Pick<Pending, 'slot' | 'rank'>, b: Pick<Pending, 'slot' | 'rank'>): number => (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : b.rank - a.rank);
type FeePool = Readonly<{ pool: Address; baseMint: Address; config: Address }>;

export const LAUNCH_MEMO_FORM = /zkfun:[A-Za-z0-9_-]{43}/;
export const memoKind = (info: Pick<SignatureInfo, 'memo'>): 'unknown' | 'launch' | 'other' =>
  info.memo === undefined || info.memo === null || (typeof info.memo === 'string' && info.memo.trim() === '')
    ? 'unknown'
    : typeof info.memo === 'string' && LAUNCH_MEMO_FORM.test(info.memo)
      ? 'launch'
      : 'other';

export function createIncrementalDiscovery(deps: IncrementalDiscoveryDeps): IncrementalDiscovery {
  const now = deps.now ?? Date.now;
  const random = deps.random ?? Math.random;
  let newestSlot = 0n;
  let sliceOffUntil = 0;
  let topSlot = 0n;
  let sweep: Readonly<{ at: number; slot: bigint; found: ChainDiscovery }> | null = null;
  let lastSweepTry = Number.NEGATIVE_INFINITY;
  let sweeps = 0;
  const viaFee = new Map<Address, FeePool>();
  const verdicts = new Map<string, 'launch' | 'not-launch'>();
  const queue = new Map<string, Pending>();
  let top: Signature | null = null;
  let resume: Readonly<{ before: Signature; newTop: Signature; slot: bigint }> | null = null;
  let floorSlot = 0n;
  const poolReads = new Map<Address, { snapshot: AccountSnapshot; at: number; due: number; idle: number }>();
  const configReads = new Map<Address, { snapshot: AccountSnapshot; at: number }>();
  const points: BalancePoint[] = [];
  let balanceProbes = 0;
  let running: Promise<ChainDiscovery> | null = null;
  let shared: Readonly<{ at: number; checkAddresses: boolean; result: ChainDiscovery }> | null = null;

  const remember = (signature: string, verdict: 'launch' | 'not-launch') => {
    verdicts.delete(signature);
    verdicts.set(signature, verdict);
    while (verdicts.size > MAX_VERDICTS) verdicts.delete(verdicts.keys().next().value as string);
  };

  async function runSweep(chain: ProgramAccountsChain, registry: ApprovedConfigRegistry, fresh = false): Promise<boolean> {
    lastSweepTry = now();
    const minContextSlot = fresh && newestSlot > FRESH_SWEEP_LAG_SLOTS ? ((newestSlot - FRESH_SWEEP_LAG_SLOTS) / FRESH_SWEEP_BUCKET_SLOTS) * FRESH_SWEEP_BUCKET_SLOTS : undefined;
    const found = await discoverZkfunPools(chain, registry, { checkAddresses: false, maxSweepAgeSeconds: MAX_SWEEP_AGE_MS / 1000, ...(minContextSlot !== undefined ? { minContextSlot } : {}) });
    sweeps++;
    sweep = { at: now(), slot: found.contextSlot, found };
    if (found.contextSlot > newestSlot) newestSlot = found.contextSlot;
    floorSlot = found.contextSlot > SWEEP_OVERLAP_SLOTS ? found.contextSlot - SWEEP_OVERLAP_SLOTS : 0n;
    for (const [signature, p] of queue) if (p.slot < floorSlot) queue.delete(signature);
    const swept = new Set(found.candidates.map((c) => c.pool));
    for (const pool of viaFee.keys()) if (swept.has(pool)) viaFee.delete(pool);
    while (points.length > 0 && points[0]!.slot < floorSlot) points.shift();
    return true;
  }

  async function listFeeSignatures(): Promise<'ok' | 'gap'> {
    let before: Signature | undefined = resume?.before;
    let newTop: Signature | null = resume?.newTop ?? null;
    let newTopSlot = resume?.slot ?? 0n;
    let lastSlot: bigint | null = null;
    const pageLimit = top === null || resume !== null ? FEE_BIG_PAGE_LIMIT : FEE_PAGE_LIMIT;
    const stopBelow = top === null ? floorSlot : topSlot > LATE_INDEX_MARGIN_SLOTS + floorSlot ? topSlot - LATE_INDEX_MARGIN_SLOTS : floorSlot;
    let rank = 0;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const batch: readonly SignatureInfo[] = await deps.history.getSignaturesForAddress(deps.feeAccount, { limit: pageLimit, ...(before ? { before } : {}) });
      for (const entry of batch) {
        if (lastSlot !== null && entry.slot > lastSlot) return 'gap';
        lastSlot = entry.slot;
      }
      if (batch.length === 0) {
        return floorSlot === 0n ? 'ok' : 'gap';
      }
      if (newTop === null) {
        newTop = batch[0]!.signature;
        newTopSlot = batch[0]!.slot;
        if (newTopSlot > newestSlot) newestSlot = newTopSlot;
      }
      for (const entry of batch) {
        rank++;
        if (entry.slot < stopBelow) {
          top = newTop;
          if (newTopSlot > 0n) topSlot = newTopSlot;
          resume = null;
          return 'ok';
        }
        if (entry.err !== null || verdicts.has(entry.signature) || queue.has(entry.signature)) continue;
        const kind = memoKind(entry);
        if (kind === 'other') remember(entry.signature, 'not-launch');
        else queue.set(entry.signature, { signature: entry.signature, slot: entry.slot, launchShaped: kind === 'launch', attempts: 0, rank });
      }
      if (batch.length < pageLimit) {
        if (floorSlot === 0n && top === null) {
          top = newTop;
          if (newTopSlot > 0n) topSlot = newTopSlot;
          resume = null;
          return 'ok';
        }
        return 'gap';
      }
      before = batch[batch.length - 1]!.signature;
    }
    resume = { before: before!, newTop: newTop!, slot: newTopSlot };
    return 'ok';
  }

  function launchOf(tx: ChainTransaction, configs: ReadonlyMap<Address, unknown>): FeePool | null {
    if (tx.err !== null) return null;
    for (const ix of tx.instructions) {
      if (ix.programAddress !== DBC_PROGRAM) continue;
      const init = decodeDbcInitializePoolInstruction(ix.programAddress, ix.accounts, ix.data);
      if (init === null) continue;
      const { config, base_mint: baseMint, pool } = init.accounts;
      if (config === undefined || baseMint === undefined || pool === undefined) continue;
      if (!configs.has(config) || !poolAddressMatches(config, baseMint, pool)) continue;
      return { pool, baseMint, config };
    }
    return null;
  }

  async function readOne(item: Pending, configs: ReadonlyMap<Address, unknown>): Promise<ChainTransaction | null> {
    let tx: ChainTransaction | null = null;
    try {
      tx = await deps.history.getTransaction(item.signature);
    } catch {
      tx = null;
    }
    if (tx === null || tx.signature !== item.signature) {
      item.attempts++;
      return null;
    }
    const launch = launchOf(tx, configs);
    queue.delete(item.signature);
    remember(item.signature, launch === null ? 'not-launch' : 'launch');
    if (launch !== null) viaFee.set(launch.pool, launch);
    const b = feeBalances(tx);
    if (b !== null && item.slot >= floorSlot) {
      const point: BalancePoint = { slot: item.slot, rank: item.rank, pre: b.pre, post: b.post };
      let i = points.length;
      while (i > 0 && executionOrder(points[i - 1]!, point) > 0) i--;
      points.splice(i, 0, point);
      if (points.length > MAX_BALANCE_POINTS) points.shift();
    }
    return tx;
  }

  function feeBalances(tx: ChainTransaction | null): Readonly<{ pre: bigint; post: bigint }> | null {
    if (tx === null) return null;
    const pre = tx.preTokenBalances.find((b) => b.account === deps.feeAccount);
    const post = tx.postTokenBalances.find((b) => b.account === deps.feeAccount);
    return pre === undefined || post === undefined ? null : { pre: pre.amount, post: post.amount };
  }

  async function findByBalance(configs: ReadonlyMap<Address, unknown>, budget: number): Promise<number> {
    let used = 0;
    const probe = async (p: Pending): Promise<boolean> => {
      used++;
      balanceProbes++;
      return feeBalances(await readOne(p, configs)) !== null;
    };
    while (used < budget) {
      const entries = [...queue.values()].sort(executionOrder);
      if (entries.length === 0) break;
      const newest = entries[entries.length - 1]!;
      if (points.length === 0 || executionOrder(points[points.length - 1]!, newest) < 0) {
        if (!(await probe(newest))) break;
        continue;
      }
      if (executionOrder(points[0]!, entries[0]!) > 0) {
        if (!(await probe(entries[0]!))) break;
        continue;
      }
      const between = new Map<number, Pending[]>();
      let g = 0;
      for (const e of entries) {
        while (g < points.length && executionOrder(points[g]!, e) < 0) g++;
        if (g === 0 || g === points.length) continue;
        let list = between.get(g);
        if (list === undefined) between.set(g, (list = []));
        list.push(e);
      }
      let target: Pending | null = null;
      for (let k = points.length - 1; k >= 1 && target === null; k--) {
        const list = between.get(k);
        if (list !== undefined && points[k]!.pre - points[k - 1]!.post >= LAUNCH_FEE_ATOMS) target = list[list.length >> 1]!;
      }
      if (target === null) break;
      if (!(await probe(target))) break;
    }
    return used;
  }

  async function readQueued(configs: ReadonlyMap<Address, unknown>): Promise<void> {
    let budget = MAX_TX_PER_REFRESH;
    if (queue.size > MAX_TX_PER_REFRESH) budget -= await findByBalance(configs, MAX_BALANCE_PROBES);
    const order = [...queue.values()].sort((a, b) => Number(b.launchShaped) - Number(a.launchShaped) || a.attempts - b.attempts || (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0)).slice(0, Math.max(0, budget));
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(TX_CONCURRENCY, order.length) }, async () => {
        while (next < order.length) await readOne(order[next++]!, configs);
      }),
    );
  }

  function sweepAgeMs(): number {
    if (sweep === null) return Number.POSITIVE_INFINITY;
    const atFetch = Math.max(0, sweep.at / 1000 - Number(sweep.found.contextBlockTime)) * 1000;
    return atFetch + (now() - sweep.at);
  }

  const sameBytes = (x: AccountSnapshot, y: AccountSnapshot): boolean => {
    const a = x.account?.data;
    const b = y.account?.data;
    if (a === undefined || b === undefined || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };

  async function readPools(pools: readonly Address[], configAddresses: readonly Address[]): Promise<AccountSnapshot[]> {
    const t = now();
    const missingConfigs = configAddresses.filter((c) => {
      const last = configReads.get(c);
      return last === undefined || t - last.at >= CONFIG_REREAD_MS;
    });
    const out: AccountSnapshot[] = [];
    for (let i = 0; i < missingConfigs.length; i += LIST_READ_CHUNK) out.push(...(await deps.readChain.getAccounts(missingConfigs.slice(i, i + LIST_READ_CHUNK))));
    const sorted = [...pools].sort();
    const FIRST = Number.MIN_SAFE_INTEGER;
    const due: { chunk: Address[]; at: number }[] = [];
    for (let i = 0; i < sorted.length; i += LIST_READ_CHUNK) {
      const chunk = sorted.slice(i, i + LIST_READ_CHUNK);
      const at = Math.min(...chunk.map((p) => (viaFee.has(p) && !poolReads.has(p) ? FIRST - 1 : (poolReads.get(p)?.due ?? FIRST))));
      if (at <= t) due.push({ chunk, at });
    }
    due.sort((x, y) => x.at - y.at);
    for (const { chunk } of due.slice(0, MAX_READ_CALLS_PER_REFRESH)) {
      if (t >= sliceOffUntil) {
        try {
          out.push(...(await deps.readChain.getAccounts(chunk, { dataSlice: POOL_SLICE })));
          continue;
        } catch {
          sliceOffUntil = t + 10 * 60_000;
        }
      }
      out.push(...(await deps.readChain.getAccounts(chunk)));
    }
    const configSet = new Set(configAddresses);
    for (const s of out) {
      if (s.contextSlot > newestSlot) newestSlot = s.contextSlot;
      if (configSet.has(s.address)) {
        configReads.set(s.address, { snapshot: s, at: t });
        continue;
      }
      const prev = poolReads.get(s.address);
      if (s.account === null && prev !== undefined && prev.snapshot.account !== null) {
        poolReads.set(s.address, { ...prev, due: t });
        continue;
      }
      const decoded = decodeDbcVirtualPool(s);
      const migrated = decoded.ok && decoded.state.isMigrated;
      const idle = prev !== undefined && s.account !== null && sameBytes(prev.snapshot, s);
      const idleReads = idle ? prev!.idle + 1 : 0;
      const wait = migrated ? MIGRATED_REREAD_MS : idle ? Math.min(IDLE_REREAD_MAX_MS, IDLE_REREAD_BASE_MS * 2 ** idleReads) : 0;
      const jittered = wait * (0.85 + 0.3 * random());
      poolReads.set(s.address, { snapshot: s, at: t, due: wait === 0 || s.account === null ? t : t + jittered - 2_000, idle: idleReads });
    }
    return out;
  }

  async function run(chain: ProgramAccountsChain, registry: ApprovedConfigRegistry, options: DiscoveryOptions): Promise<ChainDiscovery> {
    const checkAddresses = options.checkAddresses ?? true;
    const entries = registry.filter((e) => e.configAddress !== null);
    const byConfig = new Map(entries.map((e) => [e.configAddress!, e] as const));
    const t = now();

    const dueSweep = sweep === null || t - sweep.at >= SWEEP_INTERVAL_MS;
    if (sweep === null || (dueSweep && t - lastSweepTry >= MIN_SWEEP_INTERVAL_MS)) {
      try {
        await runSweep(chain, registry);
        top = null;
        resume = null;
      } catch (error) {
        lastSweepTry = now();
        if (sweep === null || sweepAgeMs() > MAX_SWEEP_AGE_MS) throw error;
      }
    }
    if (sweepAgeMs() > MAX_SWEEP_AGE_MS) {
      if (now() - lastSweepTry >= MIN_SWEEP_INTERVAL_MS) {
        await runSweep(chain, registry, true);
        top = null;
        resume = null;
      }
      if (sweepAgeMs() > MAX_SWEEP_AGE_MS) throw new ProgramAccountsUnavailable(['the sweep in use is older than 140 minutes and a new one is not due yet']);
    }

    let listed = await listFeeSignatures();
    if (listed === 'gap' || queue.size > BACKLOG_SWEEP_THRESHOLD) {
      if (now() - lastSweepTry >= MIN_SWEEP_INTERVAL_MS) {
        await runSweep(chain, registry, true);
        top = null;
        resume = null;
        listed = await listFeeSignatures();
      }
      if (listed === 'gap') throw new ProgramAccountsUnavailable(['the fee-account listing did not reach the last sweep, and a new sweep is not due yet']);
    }
    await readQueued(byConfig);

    const known = new Map<Address, FeePool>();
    const sweepSnapshots = new Map(sweep!.found.candidates.map((c) => [c.pool, c.snapshot] as const));
    for (const c of sweep!.found.candidates) known.set(c.pool, { pool: c.pool, baseMint: c.baseMint, config: c.config });
    for (const f of viaFee.values()) if (!known.has(f.pool)) known.set(f.pool, f);
    const configsInUse = [...new Set([...known.values()].map((f) => f.config))];
    const reads = await readPools([...known.keys()], configsInUse);
    const byAddress = new Map(reads.map((s) => [s.address, s] as const));
    const configSnapshots = configsInUse.map((c) => configReads.get(c)?.snapshot).filter((x): x is AccountSnapshot => x !== undefined);

    const candidates: PoolCandidate[] = [];
    const rejected = [...sweep!.found.rejected];
    const seenMints = new Map<Address, number>();
    const pendingMints: Address[] = [];
    for (const [pool, info] of known) {
      const kept = poolReads.get(pool)?.snapshot;
      const fresh = byAddress.get(pool);
      const snapshot = fresh?.account != null ? fresh : kept?.account != null ? kept : (sweepSnapshots.get(pool) ?? fresh ?? kept);
      const entry = byConfig.get(info.config);
      if (snapshot === undefined || snapshot.account === null || entry === undefined) {
        pendingMints.push(info.baseMint);
        continue;
      }
      const built = candidateFromSnapshot(snapshot, entry, checkAddresses);
      if (!built.ok) {
        rejected.push({ address: pool, reason: built.reason });
        continue;
      }
      seenMints.set(built.candidate.baseMint, (seenMints.get(built.candidate.baseMint) ?? 0) + 1);
      candidates.push(built.candidate);
    }
    candidates.sort((a, b) => (a.activationPoint === b.activationPoint ? (a.baseMint < b.baseMint ? -1 : 1) : a.activationPoint > b.activationPoint ? -1 : 1));
    const oldest = candidates.length > 0 ? candidates.reduce((m, c) => (c.snapshot.contextSlot < m.contextSlot ? c.snapshot : m), candidates[0]!.snapshot) : null;
    return {
      candidates,
      rejected,
      duplicateMints: [...seenMints].filter(([, n]) => n > 1).map(([m]) => m),
      configsQueried: entries.length,
      endpoint: sweep!.found.endpoint,
      contextSlot: oldest?.contextSlot ?? sweep!.found.contextSlot,
      contextBlockTime: oldest?.contextBlockTime ?? sweep!.found.contextBlockTime,
      configSnapshots,
      pendingMints,
      unresolved: queue.size + (resume === null ? 0 : 1),
    };
  }

  return {
    discover(chain, registry, options = {}) {
      const checkAddresses = options.checkAddresses ?? true;
      if (running !== null) return running;
      if (shared !== null && shared.checkAddresses === checkAddresses && now() - shared.at < SHARE_WINDOW_MS) return Promise.resolve(shared.result);
      running = run(chain, registry, options)
        .then((result) => {
          shared = { at: now(), checkAddresses, result };
          return result;
        })
        .finally(() => {
          running = null;
        });
      return running;
    },
    stats: () => ({ sweeps, queued: queue.size, verdicts: verdicts.size, launchesFromFees: viaFee.size, balanceProbes }),
  };
}
