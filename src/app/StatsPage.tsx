import { useMemo } from 'react';

import type { LaunchListingResult, OfficialLaunchListing } from '../discovery/official-launches';
import { WRAPPED_ZEC_DECIMALS } from '../chain/constants';
import { formatTokenAmount } from '../trade/amount';
import type { AppEnvironment } from './environment';
import { useOfficialListings } from './ListingPages';
import { useNowSeconds, type AutoRefreshState } from './refresh';
import { GRADUATING_FROM_BPS, NEW_WINDOW_SECONDS, compactNumber } from './terminal-model';
import { FreshnessBar } from './ui';
import { formatDisplayValue, useDisplayCurrency } from './zec-usd';

const CREATOR_SHARE = 30n;
const FEE_POINTS = 125n;

const zecNumber = (atoms: bigint) => Number(formatTokenAmount(atoms, WRAPPED_ZEC_DECIMALS));

export function StatsPage({ environment }: { environment: AppEnvironment }) {
  const { state, listings } = useOfficialListings(environment, undefined);
  return <StatsView environment={environment} state={state} listings={listings} />;
}

export function StatsView({ environment, state, listings }: { environment: AppEnvironment; state: AutoRefreshState<LaunchListingResult>; listings: readonly OfficialLaunchListing[] }) {
  const now = BigInt(useNowSeconds());
  const currency = useDisplayCurrency(environment);
  const zecText = (atoms: bigint) => formatDisplayValue(zecNumber(atoms), currency.unit, currency.rate, compactNumber);
  const s = useMemo(() => {
    const withMarket = listings.filter((l) => l.market !== null);
    const active = withMarket.filter((l) => l.market!.trading === 'active');
    const migrating = withMarket.filter((l) => l.market!.trading === 'curve-complete');
    const graduated = withMarket.filter((l) => l.market!.trading === 'migrated');
    const recent = listings.filter((l) => now - BigInt(l.gate.creation.blockTime) < NEW_WINDOW_SECONDS);
    const sum = (f: (m: NonNullable<(typeof withMarket)[number]['market']>) => bigint) => withMarket.reduce((acc, l) => acc + f(l.market!), 0n);
    const fees = sum((m) => m.lifetimeQuoteFeeAtoms);
    const buckets: readonly (readonly [string, number])[] = [
      ['0–25%', active.filter((l) => l.market!.progressBps < 2_500n).length],
      ['25–50%', active.filter((l) => l.market!.progressBps >= 2_500n && l.market!.progressBps < 5_000n).length],
      ['50–75%', active.filter((l) => l.market!.progressBps >= 5_000n && l.market!.progressBps < GRADUATING_FROM_BPS).length],
      ['75–100%', active.filter((l) => l.market!.progressBps >= GRADUATING_FROM_BPS).length + migrating.length],
      ['Graduated', graduated.length],
    ];
    return {
      total: listings.length,
      active: active.length,
      migrating: migrating.length,
      graduated: graduated.length,
      recent: recent.length,
      volume: sum((m) => m.approxLifetimeVolumeAtoms),
      fees,
      creatorFees: (sum((m) => m.lifetimeQuoteFeeAtoms) * CREATOR_SHARE) / FEE_POINTS,
      creatorUnclaimed: sum((m) => m.creatorUnclaimedQuoteFeeAtoms),
      buckets,
    };
  }, [listings, now]);
  const unavailable = environment.policy === null;
  const max = Math.max(1, ...s.buckets.map(([, n]) => n));
  const rate = s.total === 0 ? '—' : `${((s.graduated / s.total) * 100).toFixed(1)}%`;
  return (
    <div data-testid="stats" data-state={unavailable ? 'unavailable' : state.value ? 'done' : 'loading'}>
      <div className="zk-page-head">
        <div>
          <h1>Stats</h1>
          <p className="zk-muted">Computed in your browser from verified zkfun tokens and their pool data on Solana.</p>
        </div>
        {!unavailable && <FreshnessBar testId="stats-fresh" updatedAt={state.updatedAt} loading={state.loading} error={state.error} onRefresh={state.refresh} />}
      </div>
      {unavailable ? (
        <p className="zk-alert" data-testid="listing-unavailable">
          No stats on {environment.label} yet: zkfun's launch policy is not published on this network, so there are no verified zkfun tokens to count.
        </p>
      ) : (
        <>
          {currency.reader}
          <div className="zk-stat-grid" data-testid="stats-grid" data-unit={currency.rate !== null ? 'usd' : 'zec'}>
            <div className="zk-stat">
              <b data-testid="stats-total">{s.total}</b>
              <span>Verified launches</span>
            </div>
            <div className="zk-stat">
              <b>{s.recent}</b>
              <span>Launched in the last 24 h</span>
            </div>
            <div className="zk-stat">
              <b>{s.active}</b>
              <span>On the bonding curve</span>
            </div>
            <div className="zk-stat">
              <b>{s.graduated}</b>
              <span>Graduated{s.migrating > 0 ? ` · ${s.migrating} migrating` : ''}</span>
            </div>
            <div className="zk-stat">
              <b>{rate}</b>
              <span>Graduation rate</span>
            </div>
            <div className="zk-stat">
              <b>≈ {zecText(s.volume)}</b>
              <span>Bonding-curve volume, lifetime</span>
            </div>
            <div className="zk-stat">
              <b>{zecText(s.fees)}</b>
              <span>Bonding-curve trading fees paid</span>
            </div>
            <div className="zk-stat">
              <b>≈ {zecText(s.creatorFees)}</b>
              <span>Of which earned by creators (0.30%)</span>
            </div>
            <div className="zk-stat">
              <b>{zecText(s.creatorUnclaimed)}</b>
              <span>Creator fees not yet claimed</span>
            </div>
          </div>

          <section className="zk-section" aria-labelledby="stats-progress-heading">
            <h2 id="stats-progress-heading">Where tokens are</h2>
            <div data-testid="stats-progress" role="list">
              {s.buckets.map(([label, n]) => (
                <div key={label} className="zk-bar-row" role="listitem" title={`${label}: ${n} ${n === 1 ? 'token' : 'tokens'}`}>
                  <span className="zk-muted">{label}</span>
                  <span className="zk-bar" aria-hidden="true">
                    <span style={{ width: `${(n / max) * 100}%`, borderRadius: n > 0 ? '0 4px 4px 0' : undefined }} />
                  </span>
                  <b>{n}</b>
                </div>
              ))}
            </div>
          </section>

          <p className="zk-list-note" data-testid="stats-scope" data-coverage={state.value?.coverage.state ?? ''}>
            {state.value === null
              ? `Counting the ${s.total} tokens verified so far…`
              : state.value.coverage.state === 'complete'
                ? `Covers all ${s.total} verified zkfun tokens: every pool on zkfun's configs was found and checked on Solana.`
                : state.value.coverage.state === 'verifying'
                  ? `Covers the ${s.total} tokens verified so far; ${state.value.coverage.pending} of the ${state.value.coverage.candidates} found on Solana are still being checked, so totals are lower bounds.`
                  : `Covers only the ${s.total} tokens verified earlier in this session: the full token list could not be read from Solana right now, so totals are lower bounds.`}{' '}
            {currency.rate !== null
              ? 'USD amounts are a reference at today’s ZEC price (Orca ZEC/USDC pool); every fee and trade was paid in wrapped ZEC. '
              : currency.unit === 'usd'
                ? `USD unavailable: ${currency.note || 'reading the reference…'} `
                : ''}
            Volume is implied by the fixed 1.25% fee on bonding-curve trades; there is no rolling 24 h volume (it would need every pool's full trade history). Locked
            liquidity totals and post-graduation volume are not included.
          </p>
        </>
      )}
    </div>
  );
}
