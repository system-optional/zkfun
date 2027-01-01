import type { Address, Signature } from '@solana/kit';
import { useEffect, useMemo, useRef, useState } from 'react';

import { boostAvailable } from '../boost/config';
import { scanBoostPayments, verifyBoostHints, type BoostScan } from '../boost/discovery';
import { activeBoosts, boostEndTimes, type ActiveBoost, type BoostPayment, type EndCheck } from '../boost/payment';
import { createLaunchChain } from '../chain/launch-rpc';
import { routesFor, routingKey, type UserRpc } from '../chain/rpc-routing';
import type { OfficialLaunchListing } from '../discovery/official-launches';
import { displayText } from '../launch/metadata';
import { formatZecAtoms } from '../policy/selector';
import { createBoostHintStore } from './boost-hints';
import { endpointsFor, type AppEnvironment } from './environment';
import { documentVisibility, useAutoRefresh, useNowSeconds } from './refresh';
import { useSessionRpc } from './SessionRpc';
import type { DiscoveryServices } from './services';
import { compactNumber, toTerminalRow } from './terminal-model';
import { NumText, ProgressBar, TokenLink, VerifiedTokenImage, formatBps } from './ui';
import { formatDisplayValue, type UsdRate } from './zec-usd';

type DisplayUnit = 'zec' | 'usd';

export const BOOST_REFRESH_MS = 60_000;
export const HOME_BOOSTED_COUNT = 3;
export const HOME_ROTATION_SECONDS = 20;
export const TERMINAL_ROTATION_SECONDS = 20;
export const BOOST_END_FOLLOW_UPS_S = [15, 30] as const;
const BOOST_END_READ_DELAY_MS = 250;

export function boostRereads(ends: readonly number[], readAt: number, now: number, more: boolean): 'now' | number[] {
  const delay = BOOST_END_READ_DELAY_MS / 1000;
  if (more || ends.some((t) => t > readAt && t <= now)) return 'now';
  const at: number[] = [];
  const next = ends.find((t) => t > now);
  if (next !== undefined) at.push(next + delay);
  const followUp = ends
    .flatMap((t) => (t <= now ? BOOST_END_FOLLOW_UPS_S.map((o) => t + o) : []))
    .filter((f) => readAt < f && now < f + 5)
    .sort((a, b) => a - b)[0];
  if (followUp !== undefined) at.push(followUp + delay);
  return at;
}

export function rememberBoostEnds(seen: readonly number[], fresh: readonly number[], now: number): number[] {
  const keepAfter = now - BOOST_END_FOLLOW_UPS_S[BOOST_END_FOLLOW_UPS_S.length - 1]! - 5;
  return [...new Set([...seen, ...fresh])].filter((t) => t > keepAfter).sort((a, b) => a - b);
}
export const BOOST_END_HOLD_SECONDS = 5;

const hintStore = createBoostHintStore();

const boostChains = new Map<string, ReturnType<typeof createLaunchChain>>();

export function boostChain(app: AppEnvironment, user: UserRpc | undefined = app.userRpc) {
  const relays = app.endpoints.filter((e) => e.kind === 'relay').map((e) => e.url).join(',');
  const prefix = `${app.label}|${app.boost?.recipient ?? ''}|${routingKey(user)}|`;
  const key = `${prefix}${relays}`;
  let chain = boostChains.get(key);
  if (chain === undefined) {
    for (const k of [...boostChains.keys()]) if (k.startsWith(prefix)) boostChains.delete(k);
    boostChains.set(key, (chain = createLaunchChain({ endpoints: endpointsFor(app, 'reads', user), routes: routesFor(app.endpoints, user) })));
  }
  return chain;
}

const BOOST_POLL_SHARE_MS = 5_000;
const sharedScans = new WeakMap<object, { at: number; run: Promise<BoostScan> }>();
function pollBoostScan(chain: ReturnType<typeof createLaunchChain>, config: NonNullable<AppEnvironment['boost']>): Promise<BoostScan> {
  const last = sharedScans.get(chain);
  if (last !== undefined && performance.now() - last.at < BOOST_POLL_SHARE_MS) return last.run;
  const run = scanBoostPayments(chain, config, Math.floor(Date.now() / 1000));
  sharedScans.set(chain, { at: performance.now(), run });
  return run;
}

export type BoostFeed = Readonly<{
  available: boolean;
  payments: readonly BoostPayment[];
  state: 'off' | 'loading' | 'hints' | 'scanned' | 'error';
  complete: boolean;
  readAt: number | null;
  error: string | null;
  refresh: () => void;
}>;

export function useBoostFeed(app: AppEnvironment): BoostFeed {
  const config = app.boost;
  const available = boostAvailable(config);
  const { user } = useSessionRpc();
  const chain = useMemo(() => (available ? boostChain(app, user) : null), [app, user, available]);
  const [hinted, setHinted] = useState<readonly BoostPayment[] | null>(null);
  const scan = useAutoRefresh<BoostScan>(
    available && chain ? `boosts:${app.label}:${config!.recipient}:${routingKey(user)}` : null,
    () => pollBoostScan(chain!, config!),
    BOOST_REFRESH_MS,
  );
  useEffect(() => {
    if (!available || !chain || config!.recipient === null) return;
    let active = true;
    const hints = hintStore.read(app.label, config!.recipient);
    void verifyBoostHints(chain, config!, hints).then(
      (payments) => active && setHinted(payments),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [app.label, available, chain, config]);
  useEffect(() => {
    if (scan.value && config?.recipient) hintStore.write(app.label, config.recipient, scan.value.payments.map((p) => p.signature as Signature));
  }, [scan.value, app.label, config]);
  const refreshScan = scan.refresh;
  const scannedPayments = scan.value?.payments;
  const readAt = scan.value?.readAt;
  const more = scan.value?.more === true;
  const seenEnds = useRef<readonly number[]>([]);
  useEffect(() => {
    if (!available || !scannedPayments || !config || readAt === undefined) return;
    const recheck = () => {
      if (documentVisibility.isVisible()) refreshScan();
    };
    const now = Date.now() / 1000;
    const ends = rememberBoostEnds(seenEnds.current, boostEndTimes(scannedPayments, config.activationBufferSeconds), now);
    seenEnds.current = ends;
    const plan = boostRereads(ends, readAt, now, more);
    if (plan === 'now') {
      recheck();
      return;
    }
    const timers = plan.map((at) => setTimeout(recheck, Math.max(0, (at - now) * 1000)));
    return () => timers.forEach(clearTimeout);
  }, [available, scannedPayments, readAt, more, config, refreshScan]);
  if (!available) return { available: false, payments: [], state: 'off', complete: true, readAt: null, error: null, refresh: () => undefined };
  if (scan.value) return { available, payments: scan.value.payments, state: 'scanned', complete: scan.value.complete, readAt: scan.value.readAt, error: scan.error, refresh: scan.refresh };
  if (scan.error) return { available, payments: hinted ?? [], state: 'error', complete: false, readAt: null, error: scan.error, refresh: scan.refresh };
  return { available, payments: hinted ?? [], state: hinted ? 'hints' : 'loading', complete: false, readAt: null, error: null, refresh: scan.refresh };
}

export function feedEndCheck(feed: Pick<BoostFeed, 'readAt'>): EndCheck | undefined {
  return feed.readAt === null ? undefined : { readAt: feed.readAt, holdSeconds: BOOST_END_HOLD_SECONDS };
}

export type ListedBoost = ActiveBoost & Readonly<{ listing: OfficialLaunchListing }>;

export function useActiveBoosts(app: AppEnvironment, feed: BoostFeed, listings: readonly OfficialLaunchListing[]): readonly ListedBoost[] {
  const now = useNowSeconds();
  const byMint = useMemo(() => new Map(listings.map((l) => [l.mint as Address, l])), [listings]);
  const buffer = app.boost?.activationBufferSeconds ?? 0;
  const readAt = feed.readAt;
  return useMemo(
    () => activeBoosts(feed.payments, (m) => byMint.has(m), now, buffer, feedEndCheck({ readAt })).map((b) => ({ ...b, listing: byMint.get(b.mint)! })),
    [feed.payments, byMint, now, buffer, readAt],
  );
}

export function homeBoostSelection<T>(boosts: readonly T[], now: number, count: number = HOME_BOOSTED_COUNT, periodSeconds: number = HOME_ROTATION_SECONDS, offset = 0): T[] {
  if (boosts.length <= count) return [...boosts];
  const n = boosts.length;
  const start = ((((Math.floor(now / periodSeconds) + offset) * count) % n) + n) % n;
  return Array.from({ length: count }, (_, i) => boosts[(start + i) % boosts.length]!);
}

function shortZec(atoms: bigint): string {
  const n = Number(formatZecAtoms(atoms));
  return n >= 100 ? n.toFixed(0) : n >= 1 ? Number(n.toFixed(2)).toString() : compactNumber(n);
}

const timeText = (unix: number) => new Date(unix * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function remainingText(until: number, now: number): string {
  const s = Math.max(0, until - now);
  if (s < 60) return `${s} s left`;
  const m = Math.floor(s / 60);
  if (m < 10) return `${m} min ${s % 60} s left`;
  if (m < 60) return `${m} min left`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ${m % 60} min left` : `${Math.floor(h / 24)} days left`;
}

export function BoostCard({ boost, services, now, unit, usdPerZec, imageSize = 56 }: { boost: ListedBoost; services: DiscoveryServices; now: number; unit: DisplayUnit; usdPerZec: UsdRate; imageSize?: number }) {
  const listing = boost.listing;
  const r = listing.gate.record.record;
  const m = listing.market;
  const row = toTerminalRow(listing);
  const value = (zec: number | null) => formatDisplayValue(zec, unit, usdPerZec, compactNumber);
  const name = displayText(r.metadata.name);
  const symbol = displayText(r.metadata.symbol);
  return (
    <article className="zk-boost-card" data-testid="boosted-card" data-mint={boost.mint} data-until={boost.until} data-payers={boost.payers}>
      <div className="zk-boost-card-top">
        <span className="zk-boosted-tag" aria-label="Boosted: paid placement">
          Boosted
        </span>
        <span className="zk-boost-card-left" data-testid="boosted-card-remaining" title={`Boosted until ${timeText(boost.until)}`}>
          {remainingText(boost.until, now)}
        </span>
      </div>
      <div className="zk-boost-card-id">
        <VerifiedTokenImage fetchData={services.fetchData} image={{ id: r.metadata.imageId, sha256: r.metadata.imageSha256, mime: r.metadata.imageType }} alt={`${name} token image`} symbol={displayText(r.metadata.symbol)} size={imageSize} />
        <div className="zk-boost-card-text">
          <TokenLink mint={boost.mint}>{name}</TokenLink>
          <span className="zk-symbol">{symbol}</span>
        </div>
      </div>
      {m ? (
        <>
          <dl className="zk-boost-card-stats">
            <div>
              <dt>Price</dt>
              <dd data-testid="boosted-card-price" title={`${m.zecPerToken} wrapped ZEC per token`}>
                <NumText text={value(row.priceZec)} />
              </dd>
            </div>
            <div>
              <dt>FDV</dt>
              <dd data-testid="boosted-card-fdv">
                <NumText text={value(row.fdvZec)} />
              </dd>
            </div>
          </dl>
          <div className="zk-boost-card-state" data-testid="boosted-card-meta" data-state={m.trading}>
            {m.trading === 'migrated' ? (
              <span>Graduated · liquidity locked</span>
            ) : m.trading === 'curve-complete' ? (
              <span>Bonding complete · migrating</span>
            ) : (
              <>
                <span>
                  Bonding <b>{formatBps(m.progressBps)}</b> · {shortZec(m.quoteReserveAtoms)} / {formatZecAtoms(m.thresholdAtoms)} ZEC
                </span>
                <ProgressBar bps={m.progressBps} label={`${symbol} bonding progress`} />
              </>
            )}
          </div>
        </>
      ) : (
        <p className="zk-small zk-muted" data-testid="boosted-card-meta" style={{ margin: 0 }}>
          {listing.marketError ? 'Market state unavailable' : 'Reading market…'}
        </p>
      )}
    </article>
  );
}

function useFittingColumns(el: HTMLElement | null, minCardPx: number, gapPx: number): number {
  const [columns, setColumns] = useState(1);
  useEffect(() => {
    if (!el) return;
    const measure = () => setColumns(Math.max(1, Math.floor((el.clientWidth + gapPx) / (minCardPx + gapPx))));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el, minCardPx, gapPx]);
  return columns;
}

const TERMINAL_CARD_MIN_PX = 290;
const TERMINAL_CARD_GAP_PX = 14;

export function BoostedStrip({
  environment,
  feed,
  listings,
  services,
  surface,
  unit = 'zec',
  usdPerZec = null,
}: {
  environment: AppEnvironment;
  feed: BoostFeed;
  listings: readonly OfficialLaunchListing[];
  services: DiscoveryServices;
  surface: 'terminal' | 'home';
  unit?: DisplayUnit;
  usdPerZec?: UsdRate;
}) {
  const boosts = useActiveBoosts(environment, feed, listings);
  const now = useNowSeconds();
  const [rowEl, setRowEl] = useState<HTMLDivElement | null>(null);
  const columns = useFittingColumns(rowEl, TERMINAL_CARD_MIN_PX, TERMINAL_CARD_GAP_PX);
  const [offset, setOffset] = useState(0);
  if (!feed.available) return null;
  const incomplete = feed.state === 'scanned' && !feed.complete;
  const incompleteNote = incomplete ? (
    <p className="zk-small zk-muted" data-testid={`${surface}-boosted-incomplete`}>
      Boost payment history is still being read: more boosts may appear and some end times may be later than shown.
    </p>
  ) : null;
  if (boosts.length === 0) {
    return surface === 'terminal' && feed.state === 'error' ? (
      <p className="zk-small zk-muted" data-testid={`${surface}-boosted-unavailable`}>
        Boosted placements could not be checked right now. Organic results below are not affected.
      </p>
    ) : surface === 'terminal' ? (
      incompleteNote
    ) : null;
  }
  const card = (b: ListedBoost) => <BoostCard key={b.mint} boost={b} services={services} now={now} unit={unit} usdPerZec={usdPerZec} imageSize={surface === 'terminal' ? 64 : 56} />;
  if (surface === 'home') {
    const shown = homeBoostSelection(boosts, now);
    return (
      <section className="zk-boosted zk-boosted-home" aria-labelledby="home-boosted-heading" data-testid="home-boosted" data-count={shown.length} data-total={boosts.length} data-active={boosts.map((b) => `${b.mint}:${b.until}`).join(' ')}>
        <div className="zk-section-head">
          <h2 id="home-boosted-heading" className="zk-boosted-heading">
            Boosted <span className="zk-boosted-sub">Paid placement</span>
          </h2>
          <a href="#/terminal" data-testid="home-boosted-all">
            {boosts.length > shown.length ? `All ${boosts.length} boosted on the Terminal →` : 'Terminal →'}
          </a>
        </div>
        <p className="zk-small zk-muted zk-boosted-note">
          Paid by any wallet for this spot; separate from the organic list below and from every ranking.{' '}
          {boosts.length > shown.length ? `Showing ${shown.length} of ${boosts.length}, changing every ${HOME_ROTATION_SECONDS} seconds. ` : ''}
          <a href="#/docs/boosting">How boosting works</a>
        </p>
        {incompleteNote}
        <div className="zk-boosted-row zk-boosted-row-home" data-testid="home-boosted-list">
          {shown.map(card)}
        </div>
      </section>
    );
  }
  const fit = Math.min(columns, boosts.length);
  const rotating = boosts.length > fit;
  const shown = homeBoostSelection(boosts, now, fit, TERMINAL_ROTATION_SECONDS, offset);
  return (
    <section className="zk-boosted zk-boosted-terminal" aria-label="Boosted tokens (paid placement)" data-testid="terminal-boosted" data-count={boosts.length} data-shown={shown.length} data-active={boosts.map((b) => `${b.mint}:${b.until}`).join(' ')}>
      <div className="zk-boosted-label">
        <span className="zk-boosted-tag zk-boosted-tag-lg">Boosted</span>
        <span>Paid placement · does not affect organic rankings · {boosts.length} active</span>
        {rotating && <span data-testid="terminal-boosted-rotation">· showing {shown.length}, changing every {TERMINAL_ROTATION_SECONDS} s</span>}
        <a href="#/docs/boosting">How boosting works</a>
        {rotating && (
          <span className="zk-boosted-steps">
            <button type="button" className="zk-btn-sm" aria-label="Previous boosted tokens" data-testid="terminal-boosted-prev" onClick={() => setOffset((o) => o - 1)}>
              ‹
            </button>
            <button type="button" className="zk-btn-sm" aria-label="Next boosted tokens" data-testid="terminal-boosted-next" onClick={() => setOffset((o) => o + 1)}>
              ›
            </button>
          </span>
        )}
      </div>
      {incompleteNote}
      <div ref={setRowEl} className="zk-boosted-grid" style={{ gridTemplateColumns: `repeat(${fit}, minmax(0, 1fr))` }} data-testid="terminal-boosted-list">
        {shown.map(card)}
      </div>
    </section>
  );
}
