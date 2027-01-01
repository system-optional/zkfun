import type { Signature } from '@solana/kit';

import type { FeedStats, MarketFeed, MarketFeedState } from './feed';
import { compareTrades } from './trades';

export type GraduationMark = Readonly<{
  atSeconds: bigint;
  migrationSignature: Signature;
  dammInitialSqrtPrice: bigint | null;
}>;

export type VenueSummary = Readonly<{ trades: number; complete: boolean; historyLoaded: boolean }>;

export type LifecycleMarketState = MarketFeedState &
  Readonly<{
    graduation: GraduationMark | null;
    venues: Readonly<{ dbc: VenueSummary; damm: VenueSummary | null }>;
    lastDbcSqrtPrice: bigint | null;
  }>;

const sumStats = (a: FeedStats, b: FeedStats): FeedStats => Object.fromEntries(Object.keys(a).map((k) => [k, a[k as keyof FeedStats] + b[k as keyof FeedStats]])) as FeedStats;
const summary = (s: MarketFeedState): VenueSummary => ({ trades: s.trades.length, complete: s.complete, historyLoaded: s.historyLoaded });

export function combineMarketStates(dbc: MarketFeedState, damm: MarketFeedState | null, graduation: GraduationMark | null): LifecycleMarketState {
  const lastDbcSqrtPrice = dbc.trades.at(-1)?.sqrtPriceAfter ?? null;
  if (damm === null) return { ...dbc, graduation, venues: { dbc: summary(dbc), damm: null }, lastDbcSqrtPrice };
  const dammIncomplete = !damm.complete;
  const trades = dammIncomplete ? damm.trades : [...dbc.trades, ...damm.trades].sort(compareTrades);
  const pending = new Set([...dbc.pendingSignatures, ...damm.pendingSignatures]);
  const historyNote = dammIncomplete
    ? (damm.historyNote ?? (damm.historyLoaded ? 'Older post-graduation trades are not loaded yet; the chart starts after the oldest loaded DAMM v2 trade.' : null))
    : dbc.historyNote;
  return {
    mode: damm.mode === 'stopped' ? dbc.mode : damm.mode,
    pool: damm.pool ?? dbc.pool,
    trades,
    historyLoaded: dbc.historyLoaded && damm.historyLoaded,
    complete: dbc.complete && damm.complete,
    historyStartsAfter: dammIncomplete ? damm.historyStartsAfter : dbc.historyStartsAfter,
    canLoadOlder: dammIncomplete ? damm.canLoadOlder : dbc.canLoadOlder,
    loadingOlder: dbc.loadingOlder || damm.loadingOlder,
    historyNote,
    error: damm.error ?? dbc.error,
    lastSuccessAt: damm.lastSuccessAt ?? dbc.lastSuccessAt,
    openingSqrtPrice: dbc.openingSqrtPrice,
    pendingSignatures: pending,
    stats: sumStats(dbc.stats, damm.stats),
    graduation,
    venues: { dbc: summary(dbc), damm: summary(damm) },
    lastDbcSqrtPrice,
  };
}

export function lifecycleFeed(dbc: MarketFeed, damm: MarketFeed | null): Pick<MarketFeed, 'loadOlder' | 'refresh'> {
  return {
    loadOlder: () => (damm !== null && !damm.getState().complete ? damm.loadOlder() : dbc.loadOlder()),
    refresh: async () => {
      await Promise.all([damm?.refresh(), damm === null ? dbc.refresh() : undefined]);
    },
  };
}
