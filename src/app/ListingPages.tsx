import type { Address } from '@solana/kit';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

import { WRAPPED_ZEC_DECIMALS } from '../chain/constants';
import { discoverCreatorInfoChain } from '../creator-info/chain';
import { creatorInfoAnchorFromRecord } from '../creator-info/revision';
import { mapWithConcurrency } from '../discovery/arweave-index';
import type { HoldingsResult } from '../discovery/holdings';
import { localLaunchMints, onLocalLaunch } from '../discovery/local-launches';
import { createIncrementalDiscovery, type IncrementalDiscovery } from '../discovery/incremental-discovery';
import { createOfficialLaunchLister, mintsWithApprovedConfigPools, readDbcMarkets, type DbcMarket, type LaunchListingResult, type ListingProgress, type OfficialLaunchLister, type OfficialLaunchListing } from '../discovery/official-launches';
import { readWalletFeeRights, type WalletFeeRight, type WalletFeeRights } from '../graduation/positions';
import { BASE_TOKEN_DECIMALS } from '../launch/constants';
import { displayText } from '../launch/metadata';
import { formatZecAtoms } from '../policy/selector';
import { formatTokenAmount } from '../trade/amount';
import { resolveTradeGate, type DbcTradingState, type OfficialTradeGate, type TradeGate } from '../trade/gate';
import type { WalletController } from '../wallet/wallet';
import { planClaimAll, type ClaimItem } from './claim-all';
import { EarningsTab } from './EarningsTab';
import { BoostLaunchLink } from './BoostPanel';
import { cachedGateResolver, feeRightCandidates, holdingCandidates, knownZkfunMints, loadTransferredOut, operatorAddresses, type TransferredOut } from './positions-data';
import { createDiscoveryChain, createRoutedListReadChain, createGraduationEnvironment, createRoutedHoldingsReader, createTradeEnvironment, type AppEnvironment } from './environment';
import { LIST_REFRESH_MS, useAutoRefresh } from './refresh';
import { replaceRouteQuery, routeQuery, tokenHref } from './route';
import { useSessionRpc } from './SessionRpc';
import { useDiscoveryServices, type DiscoveryServices } from './services';
import { compactNumber, toTerminalRow } from './terminal-model';
import { AddressText, Badge, NumText, CopyButton, FreshnessBar, ProgressBar, TokenCa, TokenLink, VerifiedTokenImage, formatAge, formatBps, useAsync } from './ui';
import type { UserRpc } from '../chain/rpc-routing';
import { routingKey } from '../chain/rpc-routing';
import { formatDisplayValue, useDisplayCurrency, type DisplayCurrency } from './zec-usd';
import { requestWalletChooser } from './wallet-chooser-open';

export function tradingLabel(state: DbcTradingState): string {
  return state === 'active' ? 'Bonding curve active' : state === 'curve-complete' ? 'Graduating — moving to the main pool' : 'Graduated to Meteora’s standard pool';
}

const tradingShort = (state: DbcTradingState) => (state === 'active' ? 'Bonding' : state === 'curve-complete' ? 'Migrating' : 'Graduated');

function useConnectedAddress(wallet: WalletController): Address | null {
  const state = useSyncExternalStore(wallet.subscribe, wallet.getState);
  return state.status === 'connected' ? (state.connected?.accounts[0]?.address ?? null) : null;
}

const listers = new Map<string, Readonly<{ lister: OfficialLaunchLister; route: string; scope: string; stop: () => void }>>();
const discoveries = new Map<string, Readonly<{ discovery: IncrementalDiscovery; route: string; scope: string }>>();

const tabVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';

function stoppable<T extends object>(target: T, stopped: () => boolean): T {
  return new Proxy(target, {
    get(t, p, r) {
      const v = Reflect.get(t, p, r) as unknown;
      if (typeof v !== 'function') return v;
      return (...args: unknown[]) => {
        if (stopped()) throw new Error('this list was replaced after the RPC choice changed');
        return (v as (...a: unknown[]) => unknown).apply(t, args);
      };
    },
  });
}

function sharedLister(environment: AppEnvironment, userRpc: UserRpc | undefined, creator: Address | undefined): OfficialLaunchLister {
  const scope = `${environment.label}|${environment.policy?.sha256 ?? ''}`;
  const route = routingKey(userRpc);
  const key = `${scope}|${route}|${creator ?? '*'}`;
  for (const [k, entry] of listers) {
    if (entry.scope === scope && entry.route !== route) {
      entry.stop();
      listers.delete(k);
    }
  }
  for (const [k, entry] of discoveries) if (entry.scope === scope && entry.route !== route) discoveries.delete(k);
  let entry = listers.get(key);
  if (!entry) {
    let stopped = false;
    const trade = createTradeEnvironment(environment, userRpc);
    const listRead = stoppable(createRoutedListReadChain(environment, userRpc), () => stopped);
    const env = { ...trade, readChain: stoppable(trade.readChain, () => stopped), chain: stoppable(trade.chain, () => stopped) };
    const programAccounts = stoppable(createDiscoveryChain(environment, userRpc), () => stopped);
    const dkey = `${scope}|${route}`;
    let shared = discoveries.get(dkey);
    if (!shared && environment.policy !== null) {
      shared = { route, scope, discovery: createIncrementalDiscovery({ programAccounts, history: env.chain, readChain: listRead, feeAccount: environment.policy.launchFeeRecipientTokenAccount }) };
      discoveries.set(dkey, shared);
    }
    const lister = createOfficialLaunchLister(
      env,
      { programAccounts, listReadChain: listRead, localLaunches: localLaunchMints, ...(shared ? { incremental: shared.discovery } : {}) },
      { creator, progressive: true, backgroundAllowed: tabVisible },
    );
    entry = { lister, route, scope, stop: () => ((stopped = true), lister.dispose()) };
    listers.set(key, entry);
  }
  return entry.lister;
}

export function useOfficialListings(environment: AppEnvironment, creator: Address | undefined, enabled = true) {
  const { user: userRpc } = useSessionRpc();
  const services = useDiscoveryServices(environment);
  const lister = useMemo(() => (environment.policy === null ? null : sharedLister(environment, userRpc, creator)), [environment, userRpc, creator]);
  const [progress, setProgress] = useState<ListingProgress | null>(null);
  const key = !enabled || lister === null ? null : `${environment.label}:${environment.policy!.sha256}:${routingKey(userRpc)}:${creator ?? 'all'}`;
  const refreshed = useAutoRefresh<LaunchListingResult>(key, () => lister!.refresh(setProgress), LIST_REFRESH_MS);
  const { refresh } = refreshed;
  useEffect(() => (key === null ? undefined : onLocalLaunch(refresh)), [key, refresh]);
  const [live, setLive] = useState<LaunchListingResult | null>(null);
  useEffect(() => {
    setLive(null);
    if (key === null || lister === null) return;
    setLive(lister.snapshot());
    return lister.subscribe(setLive);
  }, [key, lister]);
  const value = live ?? refreshed.value;
  const state = useMemo(() => ({ ...refreshed, value }), [refreshed, value]);
  return { state, listings: value?.listings ?? progress?.listings ?? [], progress, services, lister: key === null ? null : lister };
}

const zecNumber = (atoms: bigint) => Number(formatZecAtoms(atoms));

function shortZec(atoms: bigint): string {
  const n = zecNumber(atoms);
  return n >= 100 ? n.toFixed(0) : n >= 1 ? Number(n.toFixed(2)).toString() : compactNumber(n);
}

export function TokenCard({
  listing,
  services,
  children,
  unit = 'zec',
  usdPerZec = null,
}: {
  listing: OfficialLaunchListing;
  services: DiscoveryServices;
  children?: ReactNode;
  unit?: 'zec' | 'usd';
  usdPerZec?: number | null;
}) {
  const r = listing.gate.record.record;
  const m = listing.market;
  const row = toTerminalRow(listing);
  const value = (zec: number | null) => formatDisplayValue(zec, unit, usdPerZec, compactNumber);
  const graduated = m?.trading === 'migrated';
  return (
    <article className={children ? 'zk-token-card zk-token-card-has-extra' : 'zk-token-card'} data-testid="launch-card" data-mint={listing.mint} data-state={m?.trading ?? 'reading'}>
      <div className="zk-token-card-body">
      <VerifiedTokenImage fetchData={services.fetchData} image={{ id: r.metadata.imageId, sha256: r.metadata.imageSha256, mime: r.metadata.imageType }} alt={`${displayText(r.metadata.name)} token image`} symbol={displayText(r.metadata.symbol)} size={52} />
      <h3>
        <TokenLink mint={listing.mint}>{displayText(r.metadata.name)}</TokenLink>
        <span className="zk-symbol">{displayText(r.metadata.symbol)}</span>
      </h3>
      {m ? (
        <div className="zk-card-line">
          <span className="zk-card-price" data-testid="launch-card-price" title={`${m.zecPerToken} wrapped ZEC per token`}>
            <NumText text={value(row.priceZec)} />
          </span>
        </div>
      ) : (
        <p className="zk-small zk-muted" style={{ margin: 0 }}>
          {listing.marketError ? 'Market state unavailable' : 'Reading market…'}
        </p>
      )}
      {m && (
        <dl className="zk-card-stats">
          <div>
            <dt>FDV</dt>
            <dd data-testid="launch-card-fdv"><NumText text={value(row.fdvZec)} /></dd>
          </div>
          <div>
            <dt title="Bonding-curve volume since launch">Volume</dt>
            <dd><NumText text={value(zecNumber(m.approxLifetimeVolumeAtoms))} /></dd>
          </div>
          <div>
            <dt>Age</dt>
            <dd>{formatAge(m.contextBlockTime - BigInt(listing.gate.creation.blockTime))}</dd>
          </div>
        </dl>
      )}
      {m && (
        <div className="zk-card-progress" data-state={m.trading}>
          {graduated ? (
            <span data-testid="launch-card-state">Graduated · liquidity locked</span>
          ) : (
            <>
              <span
                className="zk-card-progress-text"
                data-testid="launch-card-state"
                title="Bonding progress: wrapped ZEC in the curve's reserve out of the graduation threshold. Re-read from finalized Solana state with the list, every 20 seconds while this tab is visible; token pages update live."
              >
                {m.trading === 'curve-complete' ? (
                  <b>Curve complete · migrating</b>
                ) : (
                  <>
                    <b>{formatBps(m.progressBps)}</b>
                    <span>
                      {shortZec(m.quoteReserveAtoms)} / {formatZecAtoms(m.thresholdAtoms)} ZEC
                    </span>
                  </>
                )}
              </span>
              <ProgressBar bps={m.progressBps} label={`${displayText(r.metadata.symbol)} bonding progress`} />
            </>
          )}
        </div>
      )}
      <div className="zk-card-meta">
        <TokenCa mint={listing.mint} testId="launch-card-ca" />
        <span title={`Creator wallet ${listing.gate.creator}`}>
          by <b>{`${listing.gate.creator.slice(0, 4)}…${listing.gate.creator.slice(-4)}`}</b>
        </span>
      </div>
      </div>
      {children && <div className="zk-token-card-extra">{children}</div>}
    </article>
  );
}

type PositionRow = Readonly<{ mint: Address; amount: bigint; frozen: boolean; gate: TradeGate | null; error: string | null; market: DbcMarket | null }>;
type PositionsData = Readonly<{ holdings: HoldingsResult; rows: readonly PositionRow[] }>;

const positionGates = new WeakMap<AppEnvironment, Map<Address, OfficialTradeGate>>();

async function loadPositions(environment: AppEnvironment, owner: Address, knownMints: readonly Address[]): Promise<PositionsData> {
  const holdings = await createRoutedHoldingsReader(environment).getHoldings(owner, () => holdingCandidates(environment, knownMints));
  if (environment.policy === null) return { holdings, rows: [] };
  const env = createTradeEnvironment(environment);
  let cache = positionGates.get(environment);
  if (!cache) {
    cache = new Map();
    positionGates.set(environment, cache);
  }
  const known = cache;
  const withPools = await mintsWithApprovedConfigPools(env.readChain, environment.policy.registry, holdings.holdings.map((h) => h.mint));
  const zkHoldings = holdings.holdings.filter((h) => withPools.has(h.mint));
  const rows = await mapWithConcurrency(zkHoldings, 3, async (h): Promise<PositionRow> => {
    try {
      const gate = known.get(h.mint) ?? (await resolveTradeGate(env, h.mint));
      if (gate.status === 'official') known.set(h.mint, gate);
      return { mint: h.mint, amount: h.amount, frozen: h.frozen, gate, error: null, market: null };
    } catch (error) {
      return { mint: h.mint, amount: h.amount, frozen: h.frozen, gate: null, error: error instanceof Error ? error.message : String(error), market: null };
    }
  });
  const officialGates = rows.flatMap((r) => (r.gate?.status === 'official' ? [r.gate] : []));
  const markets = officialGates.length > 0 ? await readDbcMarkets(env.readChain, officialGates).catch(() => null) : null;
  return {
    holdings,
    rows: rows.map((r) => {
      const m = r.gate?.status === 'official' ? markets?.get(r.mint) : undefined;
      return { ...r, market: m === undefined || m instanceof Error ? null : m };
    }),
  };
}

export type PositionsTab = 'holdings' | 'launches' | 'earnings';
const POSITION_TABS: readonly (readonly [PositionsTab, string])[] = [
  ['holdings', 'Positions'],
  ['launches', 'Launches'],
  ['earnings', 'Earnings'],
];

function readPositionsTab(fallback: PositionsTab): PositionsTab {
  const t = routeQuery(location.hash).get('tab');
  return t === 'holdings' || t === 'launches' || t === 'earnings' ? t : fallback;
}

function DisconnectedNotice({ testId }: { testId: string }) {
  return (
    <div className="zk-empty" data-testid={testId}>
      <h2 style={{ marginBottom: 6 }}>Connect a wallet</h2>
      <p className="zk-muted" style={{ margin: '0 auto', maxWidth: '52ch' }}>
        Positions, launches and claimable fees are read from Solana for the connected wallet, in this browser. No account is created and nothing is stored.
      </p>
      <p style={{ margin: '14px 0 0' }}>
        <button type="button" className="zk-btn-primary" data-testid={`${testId}-connect`} onClick={requestWalletChooser}>
          Connect wallet
        </button>
      </p>
    </div>
  );
}

const zec = (atoms: bigint) => `${formatTokenAmount(atoms, WRAPPED_ZEC_DECIMALS)} ZEC`;

export const shortPositionId = (position: string): string => (position.length > 10 ? `${position.slice(0, 4)}…${position.slice(-4)}` : position);

export function feeRightClaimItems(rights: readonly WalletFeeRight[], section: 'creator' | 'operator', symbolOf: (g: OfficialTradeGate) => string): readonly ClaimItem[] {
  const seen = new Set<string>();
  const rows = rights
    .filter((r) => (section === 'operator' ? r.role === 'zkfun' : r.role !== 'zkfun'))
    .filter((r) => !seen.has(r.position) && !!seen.add(r.position));
  const byMint = new Map<string, string[]>();
  for (const r of rows) byMint.set(r.gate.baseMint, [...(byMint.get(r.gate.baseMint) ?? []), r.position]);
  const numberOf = (r: WalletFeeRight): number => [...(byMint.get(r.gate.baseMint) ?? [])].sort().indexOf(r.position) + 1;
  return rows
    .map((r) => ({
      key: `damm:${r.position}`,
      gate: r.gate,
      target: { kind: 'damm-position' as const, position: r.position, nftAccount: r.nftAccount },
      label: `${symbolOf(r.gate)} · ${section === 'operator' ? 'zkfun 20% fee position' : r.role === 'creator' ? 'your launch’s fee right (post-graduation)' : 'fee right transferred to you (post-graduation)'}${(byMint.get(r.gate.baseMint) ?? []).length > 1 ? ` · Position ${numberOf(r)}` : ''}`,
      accruedZecAtoms: r.pendingZecAtoms,
      section,
      facts: { pool: r.dammPool, position: r.position, nftAccount: r.nftAccount, claimedToDateZecAtoms: r.claimedZecAtoms, ...(section === 'creator' ? { transferredIn: r.role === 'holder' } : {}) },
    }));
}

export function PositionsPage({ environment, wallet, initialTab = 'holdings' }: { environment: AppEnvironment; wallet: WalletController; initialTab?: PositionsTab }) {
  const owner = useConnectedAddress(wallet);
  const services = useDiscoveryServices(environment);
  const [tab, setTabState] = useState<PositionsTab>(() => readPositionsTab(initialTab));
  const setTab = (t: PositionsTab) => {
    setTabState(t);
    const q = new URLSearchParams();
    if (t !== 'holdings') q.set('tab', t);
    replaceRouteQuery(q);
  };
  const route = routingKey(environment.userRpc);
  const created = useOfficialListings(environment, owner ?? undefined, owner !== null);
  const createdByOwner = created.listings.filter((l) => l.gate.poolCreator === owner);
  const createdMints = createdByOwner.map((l) => l.mint).join(',');
  const positions = useAutoRefresh<PositionsData>(owner === null ? null : `${environment.label}:${owner}:${route}`, () => loadPositions(environment, owner!, createdMints ? (createdMints.split(',') as Address[]) : []), 30_000);
  const gateCache = useRef(new Map<Address, OfficialTradeGate>());
  const graduated = useAutoRefresh<WalletFeeRights>(
    owner === null || environment.policy === null ? null : `${environment.label}:${owner}:damm:${route}`,
    () => {
      const env = createGraduationEnvironment(environment);
      const resolve = cachedGateResolver(gateCache.current);
      return readWalletFeeRights(env, owner!, resolve, { candidates: async () => feeRightCandidates(env, await knownZkfunMints(environment, createdMints ? (createdMints.split(',') as Address[]) : []), resolve) });
    },
    30_000,
  );
  const operators = useAsync(owner === null || environment.policy === null ? null : `${environment.label}:${route}:operators`, () => operatorAddresses(createGraduationEnvironment(environment), environment));
  const isOperator = owner !== null && (operators.value?.has(owner) ?? false);
  const everyLaunch = useOfficialListings(environment, undefined, isOperator);
  const heldPositions = (graduated.value?.rights ?? []).map((r) => r.position).sort().join(',');
  const graduatedCreated = createdByOwner.filter((l) => l.gate.trading === 'migrated' || l.market?.trading === 'migrated');
  const transferredOut = useAutoRefresh<readonly TransferredOut[]>(
    owner === null || graduated.value === null || graduatedCreated.length === 0 ? null : `${environment.label}:${owner}:out:${route}:${graduatedCreated.map((l) => l.mint).join(',')}:${heldPositions}`,
    () => loadTransferredOut(createGraduationEnvironment(environment), owner!, graduatedCreated, new Set(heldPositions.split(',') as Address[])),
    120_000,
  );
  const bondingFees = useAutoRefresh<ReadonlyMap<Address, DbcMarket | Error>>(
    owner === null || created.state.value === null ? null : `${environment.label}:${owner}:bonding:${route}:${createdMints}`,
    () => readDbcMarkets(createTradeEnvironment(environment).readChain, createdByOwner.map((l) => l.gate)),
    30_000,
  );
  const allMints = everyLaunch.listings.map((l) => l.mint).join(',');
  const partnerFees = useAutoRefresh<ReadonlyMap<Address, DbcMarket | Error>>(
    !isOperator || everyLaunch.state.value === null ? null : `${environment.label}:${owner}:partner:${route}:${allMints}`,
    () => readDbcMarkets(createTradeEnvironment(environment).readChain, everyLaunch.listings.map((l) => l.gate)),
    30_000,
  );
  const refreshEarnings = useCallback(() => {
    graduated.refresh();
    created.state.refresh();
    bondingFees.refresh();
    if (isOperator) {
      everyLaunch.state.refresh();
      partnerFees.refresh();
    }
  }, [graduated, created.state, everyLaunch.state, bondingFees, partnerFees, isOperator]);
  const listingBusy = (r: LaunchListingResult | null) => r === null || r.pending.some((p) => p.reason === 'checking' || p.reason === 'not-checked') || (r.coverage.unresolved ?? 0) > 0;
  const unsettledNote = (r: LaunchListingResult | null, fees: ReadonlyMap<Address, DbcMarket | Error> | null) => {
    const notes: string[] = [];
    const unsettled = r?.pending.filter((p) => p.reason !== 'checking' && p.reason !== 'not-checked').length ?? 0;
    if ((r?.coverage.unresolved ?? 0) > 0) notes.push(`${r!.coverage.unresolved} launch-fee transaction(s) are still being checked for new launches, so the list of your launches may be incomplete for a moment.`);
    if (unsettled > 0) notes.push(`${unsettled} launch pool(s) could not be verified right now, so their bonding-curve fees are not included.`);
    if (r?.coverage.state === 'unavailable') notes.push('The full launch list could not be read from this RPC, so bonding-curve fees of launches it does not list are not included.');
    const unreadable = [...(fees?.values() ?? [])].filter((m) => m instanceof Error).length;
    if (unreadable > 0) notes.push(`${unreadable} launch fee amount(s) could not be read right now and are not included; try again shortly.`);
    return notes;
  };
  const creatorLoading = (graduated.value === null && graduated.error === null) || listingBusy(created.state.value) || (createdByOwner.length > 0 && bondingFees.value === null && bondingFees.error === null);
  const operatorLoading = (graduated.value === null && graduated.error === null) || (isOperator && (listingBusy(everyLaunch.state.value) || (everyLaunch.listings.length > 0 && partnerFees.value === null && partnerFees.error === null)));
  const creatorNotes = [...unsettledNote(created.state.value, bondingFees.value), ...(bondingFees.error ? [`Bonding-curve fees could not be read: ${bondingFees.error}`] : [])];
  const operatorNotes = isOperator ? [...unsettledNote(everyLaunch.state.value, partnerFees.value), ...(partnerFees.error ? [`Bonding-curve fees could not be read: ${partnerFees.error}`] : [])] : [];
  const symbolOf = (g: OfficialTradeGate) => displayText(g.record.record.metadata.symbol);
  const creatorItems = useMemo<readonly ClaimItem[]>(
    () => [
      ...createdByOwner.flatMap((l) => {
        const m = bondingFees.value?.get(l.mint);
        return m === undefined || m instanceof Error
          ? []
          : [{ key: `dbc:${l.mint}`, gate: l.gate, target: { kind: 'dbc-creator' as const }, label: `${symbolOf(l.gate)} · bonding-curve creator fees (0.30%)`, accruedZecAtoms: m.creatorUnclaimedQuoteFeeAtoms, section: 'creator' as const, facts: { pool: l.gate.pool } }];
      }),
      ...feeRightClaimItems(graduated.value?.rights ?? [], 'creator', symbolOf),
    ],
    [graduated.value, createdByOwner, bondingFees.value],
  );
  const operatorItems = useMemo<readonly ClaimItem[]>(
    () =>
      !isOperator
        ? []
        : [
            ...feeRightClaimItems(graduated.value?.rights ?? [], 'operator', symbolOf),
            ...everyLaunch.listings.flatMap((l) => {
              const m = partnerFees.value?.get(l.mint);
              return m === undefined || m instanceof Error || (m.partnerUnclaimedQuoteFeeAtoms ?? 0n) === 0n
                ? []
                : [{ key: `partner:${l.mint}`, gate: l.gate, target: { kind: 'dbc-partner' as const }, label: `${symbolOf(l.gate)} · zkfun bonding-curve share (0.70%)`, accruedZecAtoms: m.partnerUnclaimedQuoteFeeAtoms!, section: 'operator' as const, facts: { pool: l.gate.pool } }];
            }),
          ],
    [graduated.value, everyLaunch.listings, partnerFees.value, isOperator],
  );
  const status = owner === null ? 'disconnected' : positions.value ? 'done' : positions.error ? 'error' : 'loading';
  const currency = useDisplayCurrency(environment);
  return (
    <div data-testid="positions" data-state={status} data-tab={tab}>
      {owner !== null && currency.reader}
      <div className="zk-page-head">
        <div>
          <h1>Positions</h1>
          <p className="zk-muted">The connected wallet's zkfun tokens, launches and fee rights, read from Solana.</p>
        </div>
        {owner !== null && <FreshnessBar testId="positions-fresh" updatedAt={positions.updatedAt} loading={positions.loading} error={positions.error} onRefresh={positions.refresh} />}
      </div>
      {owner === null ? (
        <DisconnectedNotice testId="positions-disconnected" />
      ) : (
        <>
          <p className="zk-small zk-muted">
            Wallet <OwnerAddress value={owner} />
          </p>
          {environment.policy === null && (
            <p className="zk-alert" data-testid="listing-unavailable">
              zkfun's launch policy is not published on {environment.label} yet, so no token here can be verified as a zkfun launch.
            </p>
          )}
          <div className="zk-tabs" role="tablist" aria-label="Positions sections" data-testid="positions-sections">
            {POSITION_TABS.map(([id, label]) => (
              <button key={id} role="tab" aria-selected={tab === id} data-testid={`positions-tab-${id}`} onClick={() => setTab(id)}>
                {label}
                {id === 'holdings' && positions.value && <span className="zk-tab-count">{positions.value.rows.length}</span>}
                {id === 'launches' && created.state.value && <span className="zk-tab-count">{createdByOwner.length}</span>}
                {id === 'earnings' && !((creatorLoading) && planClaimAll(creatorItems).count === 0) && <span className="zk-tab-count">{planClaimAll(creatorItems).count + planClaimAll(operatorItems).count}</span>}
              </button>
            ))}
          </div>
          {tab === 'holdings' && <HoldingsTab positions={positions} services={services} currency={currency} />}
          {tab === 'launches' && <LaunchesTab environment={environment} owner={owner} created={created} listings={createdByOwner} services={services} transferredOut={transferredOut.value} currency={currency} />}
          {tab === 'earnings' && (
            <EarningsTab
              environment={environment}
              wallet={wallet}
              owner={owner}
              rights={graduated}
              creatorLoading={creatorLoading}
              operatorLoading={operatorLoading}
              creatorNotes={creatorNotes}
              operatorNotes={operatorNotes}
              creatorItems={creatorItems}
              operatorItems={operatorItems}
              isOperator={isOperator}
              transferredOut={transferredOut.value}
              onClaimed={refreshEarnings}
              usdRate={currency.rate}
              fetchData={services.fetchData}
            />
          )}
        </>
      )}
    </div>
  );
}

export type PositionSortKey = 'token' | 'balance' | 'price' | 'value' | 'bonding';
type PositionSortable = Readonly<{ name: string; balance: number; price: number | null; value: number | null; bonding: number | null }>;

export function positionSortValue(r: PositionSortable, key: PositionSortKey): number | string | null {
  return key === 'token' ? r.name.toLocaleLowerCase() : key === 'balance' ? r.balance : key === 'price' ? r.price : key === 'value' ? r.value : r.bonding;
}

export function sortPositions<T extends PositionSortable>(rows: readonly T[], key: PositionSortKey | null, dir: 'asc' | 'desc'): readonly T[] {
  if (key === null) return rows;
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = positionSortValue(a, key);
    const y = positionSortValue(b, key);
    if (x === null || y === null) return x === null && y === null ? 0 : x === null ? 1 : -1;
    return (typeof x === 'string' ? x.localeCompare(y as string) : x - (y as number)) * sign;
  });
}

const POSITION_COLUMNS: readonly (readonly [PositionSortKey, string, boolean])[] = [
  ['token', 'Token', false],
  ['balance', 'Balance', true],
  ['price', 'Price', true],
  ['value', 'Value ≈', true],
  ['bonding', 'Bonding', true],
];

export const POSITIONS_PAGE = 50;

function HoldingsTab({ positions, services, currency }: { positions: ReturnType<typeof useAutoRefresh<PositionsData>>; services: DiscoveryServices; currency: DisplayCurrency }) {
  const shownValue = (zec: number | null) => formatDisplayValue(zec, currency.unit, currency.rate, compactNumber);
  const [sort, setSort] = useState<Readonly<{ key: PositionSortKey | null; dir: 'asc' | 'desc' }>>({ key: null, dir: 'desc' });
  const [shown, setShown] = useState(POSITIONS_PAGE);
  const onSort = (key: PositionSortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'token' ? 'asc' : 'desc' }));
  const rows = sortPositions(
    (positions.value?.rows ?? []).map((row) => {
      const meta = row.gate?.status === 'official' ? row.gate.record.record.metadata : null;
      const price = row.market ? Number(row.market.zecPerToken) : null;
      const balance = Number(row.amount) / 10 ** BASE_TOKEN_DECIMALS;
      return {
        row,
        name: meta ? displayText(meta.name) : row.mint,
        balance,
        price,
        value: price === null ? null : balance * price,
        bonding: row.market === null ? null : row.market.trading === 'active' ? Number(row.market.progressBps) : 10_000,
      };
    }),
    sort.key,
    sort.dir,
  );
  return (
    <section className="zk-positions-section" aria-label="zkfun tokens held" data-testid="positions-holdings">
      {!positions.value && positions.error && (
        <p role="alert" className="zk-alert zk-alert-bad">
          Positions could not be read: {positions.error} <button onClick={positions.refresh}>Try again</button>
        </p>
      )}
      {!positions.value && !positions.error && <p className="zk-empty">Looking up your tokens and verifying them…</p>}
      {currency.unit === 'usd' && currency.rate === null && positions.value && positions.value.rows.length > 0 && (
        <p className="zk-list-note" data-testid="positions-usd-unavailable">
          USD unavailable: {currency.note || 'reading the reference…'}
        </p>
      )}
      {positions.value && positions.value.rows.length === 0 && (
        <p className="zk-empty" data-testid="positions-empty">
          This wallet holds no zkfun tokens.
        </p>
      )}
      {positions.value && positions.value.rows.length > 0 && (
        <div className="zk-table-wrap">
          <table className="zk-market-table zk-positions-table" data-testid="positions-table">
            <thead>
              <tr>
                {POSITION_COLUMNS.map(([key, label, numeric]) => (
                  <th
                    key={key}
                    scope="col"
                    className={numeric ? 'zk-n zk-th-sort' : 'zk-th-sort'}
                    aria-sort={sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  >
                    <button onClick={() => onSort(key)} data-testid={`positions-th-${key}`} title={`Sort by ${label.replace(' ≈', '').toLowerCase()}`}>
                      {label}
                      <span aria-hidden="true">{sort.key === key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}</span>
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, shown).map(({ row }) => {
                const official = row.gate?.status === 'official' ? row.gate : null;
                const meta = official?.record.record.metadata;
                const price = row.market ? Number(row.market.zecPerToken) : null;
                const value = price === null ? null : (Number(row.amount) / 10 ** BASE_TOKEN_DECIMALS) * price;
                return (
                  <tr key={row.mint} data-testid="position-row" data-mint={row.mint} data-status={row.gate?.status ?? 'error'}>
                    <td>
                      <div className="zk-cell-token">
                        {official && meta && <VerifiedTokenImage fetchData={services.fetchData} image={{ id: meta.imageId, sha256: meta.imageSha256, mime: meta.imageType }} alt="" symbol={displayText(meta.symbol)} size={32} />}
                        <span>
                          <TokenLink mint={row.mint}>{meta ? displayText(meta.name) : <AddressText value={row.mint} />}</TokenLink> {meta && <span className="zk-symbol">{displayText(meta.symbol)}</span>}{' '}
                          {!official &&
                            (row.gate?.status === 'non-official' || row.gate?.status === 'no-pool' ? <Badge kind="non-official">NOT A zkfun LAUNCH</Badge> : <Badge kind="unverified">UNVERIFIED</Badge>)}
                        </span>
                      </div>
                    </td>
                    <td className="zk-n" data-label="Balance" data-testid="position-balance" title={`${row.amount.toString()} raw`}>
                      {compactNumber(Number(row.amount) / 10 ** BASE_TOKEN_DECIMALS)}
                      {row.frozen && <span className="zk-small zk-muted"> (frozen account)</span>}
                    </td>
                    <td className="zk-n" data-label="Price" title={price === null ? undefined : `${row.market!.zecPerToken} wrapped ZEC per token`}>{price === null ? '—' : <NumText text={shownValue(price)} />}</td>
                    <td className="zk-n" data-label="Value ≈">{value === null ? '—' : <NumText text={shownValue(value)} />}</td>
                    <td className="zk-n" data-label="Bonding">
                      {row.market === null ? '—' : row.market.trading === 'active' ? formatBps(row.market.progressBps) : tradingShort(row.market.trading)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > shown && (
        <button className="zk-btn-sm" data-testid="positions-more" style={{ marginTop: 8 }} onClick={() => setShown((n) => n + POSITIONS_PAGE)}>
          Show {Math.min(POSITIONS_PAGE, rows.length - shown)} more of {rows.length - shown}
        </button>
      )}
      {positions.value && (
        <p className="zk-list-note" data-testid="positions-other" data-other-count={positions.value.holdings.holdings.length - positions.value.rows.length} data-method={positions.value.holdings.method ?? ''} data-coverage={positions.value.holdings.coverage ?? ''}>
          Only verified zkfun tokens are listed; other tokens in this wallet are not shown. Value ≈ balance × current curve price, before fees and price impact.
          {positions.value.holdings.truncated && ' The RPC returned more token accounts than this page could read; the list may be incomplete.'}
          {positions.value.holdings.coverage === 'known-accounts' && ' This RPC does not list wallet token accounts, so only your standard accounts of zkfun tokens known to this browser were checked; a token held in another account may be missing.'}
        </p>
      )}
    </section>
  );
}

function OwnerAddress({ value }: { value: string }) {
  return (
    <span className="zk-copy zk-owner-addr">
      <AddressText value={value} full testId="positions-owner" />
      <code className="zk-owner-short" title={value}>{`${value.slice(0, 4)}…${value.slice(-4)}`}</code>
      <CopyButton value={value} testId="positions-owner-copy" />
    </span>
  );
}

function CreatorInfoStatus({ listing, services, extra }: { listing: OfficialLaunchListing; services: DiscoveryServices; extra?: ReactNode }) {
  const chain = useAsync(listing.gate.recordSha256, async () => discoverCreatorInfoChain(services, await creatorInfoAnchorFromRecord(listing.gate.record)));
  const text =
    chain.status === 'loading'
      ? 'Checking links…'
      : chain.status === 'error'
        ? 'Links could not be checked'
        : chain.value!.status === 'linear'
          ? `${chain.value!.history.length} link ${chain.value!.history.length === 1 ? 'update' : 'updates'}`
          : chain.value!.status === 'none'
            ? 'No links'
            : `Links: ${chain.value!.status}`;
  return (
    <div className="zk-launch-foot" data-testid="launches-creator-info" data-status={chain.value?.status ?? chain.status}>
      <span className="zk-small zk-muted zk-launch-foot-status">{text}</span>
      <span className="zk-launch-foot-actions">
        <a href={`${tokenHref(listing.mint)}?section=creator`} data-testid="launches-update-links">
          Update links
        </a>
        {extra}
      </span>
    </div>
  );
}

function LaunchesTab({
  environment,
  owner,
  created,
  listings,
  services,
  transferredOut,
  currency,
}: {
  environment: AppEnvironment;
  owner: Address;
  created: ReturnType<typeof useOfficialListings>;
  listings: readonly OfficialLaunchListing[];
  services: DiscoveryServices;
  transferredOut: readonly TransferredOut[] | null;
  currency: DisplayCurrency;
}) {
  const { state } = created;
  return (
    <section className="zk-positions-section" aria-label="Launches created by this wallet" data-testid="launches" data-state={state.value ? 'done' : state.error ? 'error' : 'loading'}>
      {!state.value && state.error && (
        <p role="alert" className="zk-alert zk-alert-bad" data-testid="listing-error">
          Launches could not be listed: {state.error} <button onClick={state.refresh}>Try again</button>
        </p>
      )}
      {listings.length > 0 && (
        <div className="zk-table-wrap">
          <table className="zk-market-table zk-launches-table" data-testid="launches-list" data-count={listings.length} data-owner={owner}>
            <thead>
              <tr>
                <th scope="col">Token</th>
                <th scope="col" className="zk-n">Price</th>
                <th scope="col" className="zk-n">FDV</th>
                <th scope="col" className="zk-n">Volume</th>
                <th scope="col" className="zk-n">Age</th>
                <th scope="col" className="zk-n">Bonding</th>
              </tr>
            </thead>
            {listings.map((l) => {
              const r = l.gate.record.record;
              const m = l.market;
              const trow = toTerminalRow(l);
              const value = (zec: number | null) => formatDisplayValue(zec, currency.unit, currency.rate, compactNumber);
              return (
                <tbody key={l.mint} className="zk-launch-group">
                  <tr data-testid="launch-card" data-mint={l.mint} data-state={m?.trading ?? 'reading'}>
                    <td>
                      <div className="zk-cell-token">
                        <VerifiedTokenImage fetchData={services.fetchData} image={{ id: r.metadata.imageId, sha256: r.metadata.imageSha256, mime: r.metadata.imageType }} alt="" symbol={displayText(r.metadata.symbol)} size={32} />
                        <span>
                          <TokenLink mint={l.mint}>{displayText(r.metadata.name)}</TokenLink> <span className="zk-symbol">{displayText(r.metadata.symbol)}</span>
                          <br />
                          <TokenCa mint={l.mint} testId="launch-card-ca" />
                        </span>
                      </div>
                    </td>
                    <td className="zk-n" data-label="Price" data-testid="launch-card-price" title={m ? `${m.zecPerToken} wrapped ZEC per token` : undefined}>
                      {m ? <NumText text={value(trow.priceZec)} /> : '—'}
                    </td>
                    <td className="zk-n" data-label="FDV" data-testid="launch-card-fdv">{m ? <NumText text={value(trow.fdvZec)} /> : '—'}</td>
                    <td className="zk-n" data-label="Volume" title="Bonding-curve volume since launch">{m ? <NumText text={value(zecNumber(m.approxLifetimeVolumeAtoms))} /> : '—'}</td>
                    <td className="zk-n" data-label="Age">{m ? formatAge(m.contextBlockTime - BigInt(l.gate.creation.blockTime)) : '—'}</td>
                    <td className="zk-n" data-label="Bonding" data-testid="launch-card-state">
                      {m === null ? (l.marketError ? 'Unavailable' : 'Reading…') : m.trading === 'active' ? formatBps(m.progressBps) : tradingShort(m.trading)}
                    </td>
                  </tr>
                  <tr className="zk-launch-extra">
                    <td colSpan={6}>
                      <CreatorInfoStatus listing={l} services={services} extra={<BoostLaunchLink environment={environment} mint={l.mint} />} />
                      {transferredOut?.some((t) => t.listing.mint === l.mint) && (
                        <p className="zk-small zk-muted" data-testid="launches-fee-right-transferred" style={{ margin: '4px 0 0' }}>
                          Creator fee right transferred: now held by {(() => {
                            const holder = transferredOut.find((t) => t.listing.mint === l.mint)!.holder;
                            return holder ? `${holder.slice(0, 4)}…${holder.slice(-4)}` : 'another account';
                          })()}
                        </p>
                      )}
                    </td>
                  </tr>
                </tbody>
              );
            })}
          </table>
        </div>
      )}
      {state.value && listings.length === 0 && (
        <p className="zk-empty" data-testid="launches-empty">
          No zkfun launches were found for this wallet. <a href="#/launch">Launch a token</a>
        </p>
      )}
      {!state.value && !state.error && <p className="zk-empty">Finding launches by this wallet…</p>}
      {state.value?.truncated && (
        <p className="zk-list-note" data-testid="launches-partial" data-coverage={state.value.coverage.state}>
          {state.value.coverage.state === 'unavailable'
            ? 'The full list of launches could not be read from Solana right now (the RPC provider must be able to list all zkfun pools), so this list may be incomplete. Any launch still opens by its mint address.'
            : `Still checking ${state.value.coverage.pending} of this wallet's ${state.value.coverage.candidates} pools found on Solana; the full list is still loading.`}
        </p>
      )}
    </section>
  );
}
