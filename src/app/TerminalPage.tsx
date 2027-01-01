import { isAddress, type Address } from '@solana/kit';
import { useEffect, useMemo, useState } from 'react';

import type { LaunchListingResult, ListingProgress, OfficialLaunchLister, OfficialLaunchListing, PendingLaunch } from '../discovery/official-launches';
import { formatZecAtoms } from '../policy/selector';
import { BoostedStrip, useBoostFeed } from './boosts';
import type { AppEnvironment } from './environment';
import { TokenCard, useOfficialListings } from './ListingPages';
import { TERMINAL_PAGE_SIZES, TERMINAL_TABS, usePref, type DisplayUnit, type TerminalSort, type TerminalTab } from './prefs';
import { useNowSeconds, type AutoRefreshState } from './refresh';
import { replaceRouteQuery, routeQuery, tokenHref } from './route';
import type { DiscoveryServices } from './services';
import { buildTerminalView, compactNumber, defaultSort, pageWindow, type SortKey, type TerminalRow } from './terminal-model';
import { AddressText, FreshnessBar, NumText, ProgressBar, TokenCa, TokenLink, VerifiedTokenImage, formatAge, formatBps } from './ui';
import { displayText } from '../launch/metadata';
import { formatDisplayValue, useDisplayCurrency, type UsdRate } from './zec-usd';

export const TAB_LABELS: Readonly<Record<TerminalTab, string>> = { new: 'New', trending: 'Trending', graduating: 'Graduating', graduated: 'Graduated', all: 'All' };
export const TAB_HINTS: Readonly<Record<TerminalTab, string>> = {
  new: 'Launched in the last 24 hours, still on the bonding curve.',
  trending: 'Bonding-curve tokens with real trading, ranked by average volume per hour since launch.',
  graduating: 'At least 75% of the way to graduation, or full and moving to the main pool.',
  graduated: 'Moved to Meteora’s standard pool (DAMM v2) with permanently locked liquidity.',
  all: 'Every verified zkfun token found on Solana.',
};
export const SORT_LABELS: Readonly<Record<SortKey, string>> = {
  newest: 'Newest',
  price: 'Price',
  fdv: 'FDV',
  volume: 'Lifetime volume (curve)',
  trending: 'Volume / hour (since launch)',
  progress: 'Bonding progress',
  name: 'Name',
  creator: 'Creator',
};
export const ORDER_LABELS: Readonly<Record<SortKey, readonly [string, string]>> = {
  newest: ['Newest first', 'Oldest first'],
  price: ['High → low', 'Low → high'],
  fdv: ['High → low', 'Low → high'],
  volume: ['High → low', 'Low → high'],
  trending: ['High → low', 'Low → high'],
  progress: ['High → low', 'Low → high'],
  name: ['A → Z', 'Z → A'],
  creator: ['A → Z', 'Z → A'],
};
const MENU_SORTS = Object.keys(SORT_LABELS) as SortKey[];

function readQuery(legacyTab: TerminalTab | null) {
  const q = routeQuery(location.hash);
  const tab = q.get('tab');
  return {
    tab: (TERMINAL_TABS as readonly string[]).includes(tab ?? '') ? (tab as TerminalTab) : legacyTab,
    search: (q.get('q') ?? '').slice(0, 64),
    page: Math.max(1, Number.parseInt(q.get('page') ?? '1', 10) || 1),
  };
}

export type { UsdRate } from './zec-usd';

export function formatValue(zec: number | null, unit: DisplayUnit, usdPerZec: UsdRate): string {
  return formatDisplayValue(zec, unit, usdPerZec, compactNumber);
}

export function TerminalPage({ environment, legacyTab = null }: { environment: AppEnvironment; legacyTab?: TerminalTab | null }) {
  const { state, listings, progress, services, lister } = useOfficialListings(environment, undefined);
  return <TerminalView environment={environment} state={state} listings={listings} progress={progress} services={services} legacyTab={legacyTab} lister={lister} />;
}

const PENDING_TEXT: Readonly<Record<PendingLaunch['reason'], string>> = {
  'not-checked': 'Waiting to be checked',
  checking: 'Checking launch record…',
  'record-not-indexed-yet': 'Just launched: waiting for its launch record to be listed',
  'evidence-unavailable': 'Launch evidence could not be read right now; will retry',
  'rpc-unavailable': 'RPC unavailable; will retry',
  error: 'Check failed; will retry',
};

function PendingCard({ row }: { row: TerminalRow }) {
  const p = row.pending!;
  return (
    <article className="zk-token-card zk-token-card-pending" data-testid="launch-card-pending" data-mint={row.mint} data-reason={p.reason} data-priority={p.priority ?? ''} aria-busy={p.reason === 'checking'}>
      <div className="zk-pending-mark" aria-hidden="true" />
      <h3>
        <a href={tokenHref(row.mint as Address)} title={row.mint}>{`${row.mint.slice(0, 4)}…${row.mint.slice(-4)}`}</a>
      </h3>
      <p className="zk-small zk-muted" style={{ margin: 0 }}>
        {PENDING_TEXT[p.reason]}
      </p>
      {p.name && (
        <p className="zk-small zk-dim" style={{ margin: 0 }}>
          On-chain name “{p.name}”, not verified
        </p>
      )}
    </article>
  );
}

function CoverageNote({ result }: { result: LaunchListingResult | null }) {
  if (result === null) return null;
  const c = result.coverage;
  if (c.state === 'unavailable') {
    return (
      <p role="alert" className="zk-alert" data-testid="terminal-discovery-unavailable" data-kind={c.unavailable?.kind ?? ''}>
        {c.unavailable?.kind === 'unsupported'
          ? 'The full token list needs an RPC provider that can list all zkfun pools, and the current one cannot. '
          : 'The full token list could not be read from Solana right now; retrying automatically. '}
        {c.listed > 0 ? 'Tokens already verified in this session are still shown; the full list is still loading. ' : 'The full list is still loading. '}
        Any token still opens by its address: paste the mint in the search box.
      </p>
    );
  }
  if (c.state === 'verifying') {
    return (
      <span data-testid="terminal-coverage-text">
        Checking {c.pending} of {c.candidates} {c.candidates === 1 ? 'token' : 'tokens'} found on Solana; the full list is still loading.
      </span>
    );
  }
  return (
    <span data-testid="terminal-coverage-text">
      {c.notOfficial > 0
        ? `All ${c.candidates} ${c.candidates === 1 ? 'pool' : 'pools'} on zkfun's settings checked: ${c.listed} verified and listed, ${c.notOfficial} rejected (did not follow zkfun's rules, not listed).`
        : `All ${c.candidates} ${c.candidates === 1 ? 'pool' : 'pools'} on zkfun's settings checked: ${c.listed} verified and listed.`}
    </span>
  );
}

function JustLaunched({ pending }: { pending: readonly PendingLaunch[] }) {
  const fresh = pending.filter((p) => p.reason === 'record-not-indexed-yet');
  if (fresh.length === 0) return null;
  return (
    <p className="zk-small zk-muted" data-testid="terminal-just-launched" data-count={fresh.length}>
      Just launched, checking launch record:{' '}
      {fresh.map((p, i) => (
        <span key={p.mint}>
          {i > 0 && ', '}
          <a href={tokenHref(p.mint)} data-testid="terminal-just-launched-token" data-mint={p.mint}>
            {p.name ? `${p.name}${p.symbol ? ` (${p.symbol})` : ''}` : `${p.mint.slice(0, 4)}…${p.mint.slice(-4)}`}
          </a>
        </span>
      ))}
    </p>
  );
}

export function TerminalView({
  environment,
  state,
  listings,
  progress = null,
  services,
  legacyTab = null,
  lister = null,
}: {
  environment: AppEnvironment;
  state: AutoRefreshState<LaunchListingResult>;
  listings: readonly OfficialLaunchListing[];
  progress?: ListingProgress | null;
  services: DiscoveryServices;
  legacyTab?: TerminalTab | null;
  lister?: OfficialLaunchLister | null;
}) {
  const unavailable = environment.policy === null;
  const [savedTab, setSavedTab] = usePref('terminalTab');
  const [view, setView] = usePref('terminalView');
  const [sort, setSort] = usePref('terminalSort');
  const [dir, setDir] = usePref('terminalSortDir');
  const [creatorSort, setCreatorSort] = useState(false);
  const [pageSize, setPageSize] = usePref('terminalPageSize');
  const currency = useDisplayCurrency(environment);
  const { unit, setUnit } = currency;
  const usdPerZec = currency.rate;
  const usdNote = currency.note;
  const initial = useMemo(() => readQuery(legacyTab), [legacyTab]);
  const [tab, setTabState] = useState<TerminalTab>(initial.tab ?? savedTab);
  const [search, setSearch] = useState(initial.search);
  const [page, setPage] = useState(initial.page);
  const now = useNowSeconds();
  const boostFeed = useBoostFeed(environment);
  const addressQuery = isAddress(search.trim()) ? (search.trim() as Address) : null;

  const setTab = (next: TerminalTab) => {
    setTabState(next);
    setSavedTab(next);
    setSort('auto');
    setCreatorSort(false);
    setDir('desc');
    setPage(1);
  };
  useEffect(() => {
    const q = new URLSearchParams();
    if (tab !== 'new') q.set('tab', tab);
    if (search.trim() !== '') q.set('q', search.trim());
    if (page > 1) q.set('page', String(page));
    replaceRouteQuery(q);
  }, [tab, search, page]);

  const minute = Math.floor(now / 60) * 60;
  const pending = state.value?.pending;
  const terminal = useMemo(() => buildTerminalView(listings, { tab, search, sort: creatorSort ? 'creator' : sort, dir, page, pageSize, nowSeconds: BigInt(minute) }, pending ?? []), [listings, pending, tab, search, sort, creatorSort, dir, page, pageSize, minute]);
  const visiblePending = terminal.rows.filter((r) => r.pending !== null).map((r) => r.mint);
  const visibleKey = visiblePending.join(',');
  const nextKey = terminal.nextPending.join(',');
  const searchKey = terminal.searchPending.join(',');
  useEffect(() => {
    lister?.prioritize('visible', visibleKey ? (visibleKey.split(',') as Address[]) : []);
  }, [lister, visibleKey]);
  useEffect(() => {
    lister?.prioritize('next', nextKey ? (nextKey.split(',') as Address[]) : []);
  }, [lister, nextKey]);
  useEffect(() => {
    lister?.prioritize('search', searchKey ? (searchKey.split(',') as Address[]) : []);
  }, [lister, searchKey]);
  const searching = search.trim().length >= 2 && addressQuery === null;
  useEffect(() => {
    if (searching) void lister?.ensureNameHints();
  }, [lister, searching]);
  const orderLabels = ORDER_LABELS[terminal.sort];
  const pickSort = (key: SortKey) => {
    setCreatorSort(key === 'creator');
    if (key !== 'creator') setSort(key === defaultSort(tab) ? 'auto' : key);
  };
  const sortBy = (key: SortKey) => {
    if (terminal.sort === key) setDir(dir === 'desc' ? 'asc' : 'desc');
    else {
      pickSort(key);
      setDir('desc');
    }
    setPage(1);
  };
  const tabDefault = defaultSort(tab);
  const first = (terminal.page - 1) * pageSize + 1;
  const last = first + terminal.rows.length - 1;
  const status = unavailable ? 'unavailable' : state.value ? 'done' : state.error ? 'error' : 'loading';

  return (
    <div
      data-testid="terminal"
      data-state={status}
      data-tab={tab}
      data-view={view}
      data-verifications={state.value?.stats.verificationsRun ?? ''}
      data-coverage={state.value?.coverage.state ?? ''}
      data-candidates={state.value?.coverage.candidates ?? ''}
      data-listed={state.value?.coverage.listed ?? ''}
      data-pending={state.value?.coverage.pending ?? ''}
    >
      <div className="zk-page-head">
        <div>
          <h1>Terminal</h1>
          <p className="zk-muted">zkfun tokens on Solana, each verified in your browser before it is listed.</p>
        </div>
        {!unavailable && <FreshnessBar testId="terminal-fresh" updatedAt={state.updatedAt} loading={state.loading} error={state.error} onRefresh={state.refresh} />}
      </div>
      {currency.reader}
      {unavailable ? (
        <p className="zk-alert" data-testid="listing-unavailable">
          No tokens can be listed on {environment.label} yet: zkfun's launch policy is not published on this network, so nothing can be verified as a zkfun launch.
        </p>
      ) : (
        <>
          <div className="zk-tabs" role="tablist" aria-label="Token lists">
            {TERMINAL_TABS.map((id) => (
              <button key={id} role="tab" aria-selected={tab === id} title={TAB_HINTS[id]} data-testid={`terminal-tab-${id}`} onClick={() => setTab(id)}>
                {TAB_LABELS[id]}
                {state.value && <span className="zk-tab-count">{terminal.counts[id]}</span>}
              </button>
            ))}
          </div>
          <div className="zk-toolbar" data-testid="terminal-toolbar">
            <div className="zk-search">
              <input
                type="search"
                aria-label="Search tokens by name, symbol, mint or creator"
                placeholder="Search name, symbol, mint or creator"
                data-testid="terminal-search"
                value={search}
                maxLength={64}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
              />
            </div>
            <label>
              Sort
              <select
                data-testid="terminal-sort"
                value={terminal.sort}
                onChange={(e) => {
                  pickSort(e.target.value as SortKey);
                  setDir('desc');
                  setPage(1);
                }}
              >
                {MENU_SORTS.map((k) => (
                  <option key={k} value={k}>
                    {SORT_LABELS[k]}
                    {k === tabDefault ? ' · default' : ''}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="zk-btn-sm zk-order-btn"
              data-testid="terminal-sort-dir"
              title="Reverse the order"
              aria-label={`Order: ${orderLabels[dir === 'desc' ? 0 : 1]}. Activate to show ${orderLabels[dir === 'desc' ? 1 : 0]}.`}
              aria-pressed={dir === 'asc'}
              onClick={() => {
                setDir(dir === 'desc' ? 'asc' : 'desc');
                setPage(1);
              }}
            >
              <span aria-hidden="true">⇅</span> {orderLabels[dir === 'desc' ? 0 : 1]}
            </button>
            <div className="zk-seg" role="group" aria-label="Units">
              <button aria-pressed={unit === 'zec'} data-testid="terminal-unit-zec" onClick={() => setUnit('zec')}>
                ZEC
              </button>
              <button aria-pressed={unit === 'usd'} data-testid="terminal-unit-usd" onClick={() => setUnit('usd')}>
                USD
              </button>
            </div>
            <div className="zk-seg" role="group" aria-label="Layout">
              <button aria-pressed={view === 'cards'} data-testid="terminal-view-cards" onClick={() => setView('cards')}>
                Cards
              </button>
              <button aria-pressed={view === 'table'} data-testid="terminal-view-table" onClick={() => setView('table')}>
                Table
              </button>
            </div>
          </div>
          <div className="zk-terminal-status" data-testid="terminal-summary">
            <span>
              {state.value
                ? terminal.total === 0
                  ? `0 tokens in ${TAB_LABELS[tab]}`
                  : `${first}–${last} of ${terminal.total} ${terminal.total === 1 ? 'token' : 'tokens'} in ${TAB_LABELS[tab]}${search.trim() ? ` matching “${search.trim()}”` : ''}${terminal.pendingTotal > 0 ? ` · ${terminal.pendingTotal} still being checked` : ''}`
                : progress && progress.total > 0
                  ? `Checking ${progress.checked} of ${progress.total} tokens found on Solana · ${listings.length} verified so far…`
                  : `${listings.length} verified so far…`}
            </span>
            <span className="zk-terminal-hint-slot">
              {unit === 'usd' && usdPerZec === null && <span data-testid="terminal-hint">USD unavailable: {usdNote || 'reading the reference…'}</span>}
            </span>
          </div>
          {state.value?.coverage.state === 'unavailable' && <CoverageNote result={state.value} />}
          {state.value && <JustLaunched pending={state.value.pending} />}
          {addressQuery !== null && (
            <p className="zk-small" data-testid="terminal-open-address">
              <a href={tokenHref(addressQuery)}>Open this address as a token page →</a>{' '}
              <span className="zk-muted">(it is checked on Solana there, even if this list cannot show it)</span>
            </p>
          )}
          <BoostedStrip environment={environment} feed={boostFeed} listings={listings} services={services} surface="terminal" unit={unit} usdPerZec={usdPerZec} />
          {!state.value && state.error && (
            <p role="alert" className="zk-alert zk-alert-bad" data-testid="listing-error">
              The token list could not be completed: {state.error} <button onClick={state.refresh}>Try again</button>
            </p>
          )}
          {view === 'cards' ? (
            <div className="zk-token-grid" data-testid="terminal-list" data-count={terminal.rows.length} data-total={terminal.total} data-pending={terminal.pendingTotal}>
              {terminal.rows.map((r) => (r.listing ? <TokenCard key={r.mint} listing={r.listing} services={services} unit={unit} usdPerZec={usdPerZec} /> : <PendingCard key={r.mint} row={r} />))}
            </div>
          ) : (
            <TerminalTable rows={terminal.rows} services={services} unit={unit} usdPerZec={usdPerZec} sort={terminal.sort} dir={dir} onSort={sortBy} total={terminal.total} />
          )}
          {state.value && terminal.total === 0 && (search.trim() !== '' || state.value.coverage.state !== 'unavailable') && (
            <p className="zk-empty" data-testid="terminal-empty">
              {search.trim() ? `No verified token matches “${search.trim()}” in ${TAB_LABELS[tab]}.` : `Nothing in ${TAB_LABELS[tab]} right now.`}
            </p>
          )}
          {!state.value && !state.error && <p className="zk-empty">Finding and verifying tokens…</p>}
          <Pager page={terminal.page} pages={terminal.pages} onPage={setPage} />
          <div className="zk-row zk-between zk-list-note">
            <span data-testid="terminal-coverage" data-state={state.value?.coverage.state ?? ''}>
              {state.value && state.value.coverage.state !== 'unavailable' && <CoverageNote result={state.value} />}
            </span>
            <label className="zk-small zk-muted">
              Per page{' '}
              <select data-testid="terminal-page-size" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value) as (typeof TERMINAL_PAGE_SIZES)[number]); setPage(1); }}>
                {TERMINAL_PAGE_SIZES.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </>
      )}
    </div>
  );
}

function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (page: number) => void }) {
  if (pages <= 1) return null;
  return (
    <nav className="zk-pager" aria-label="Pages" data-testid="terminal-pager" data-page={page} data-pages={pages}>
      <button disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">
        ‹
      </button>
      {pageWindow(page, pages).map((p, i) =>
        p === null ? (
          <span key={`gap-${i}`} className="zk-dim">
            …
          </span>
        ) : (
          <button key={p} aria-current={p === page ? 'page' : undefined} onClick={() => onPage(p)} data-testid={`terminal-page-${p}`}>
            {p}
          </button>
        ),
      )}
      <button disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">
        ›
      </button>
    </nav>
  );
}

const lifecycle = (r: TerminalRow) => (r.market === null ? 'reading' : r.market.trading === 'migrated' ? 'graduated' : r.market.trading);
const LIFECYCLE_LABEL: Readonly<Record<string, string>> = { active: 'Bonding', 'curve-complete': 'Migrating', graduated: 'Graduated', reading: '…' };

function TerminalTable({
  rows,
  services,
  unit,
  usdPerZec,
  sort,
  dir,
  onSort,
  total,
}: {
  rows: readonly TerminalRow[];
  services: DiscoveryServices;
  unit: DisplayUnit;
  usdPerZec: UsdRate;
  sort: SortKey;
  dir: 'desc' | 'asc';
  onSort: (key: SortKey) => void;
  total: number;
}) {
  const head = (key: SortKey | null, label: string, numeric = true, title?: string) => {
    const natural = key === 'name' || key === 'newest' || key === 'creator' ? 'ascending' : 'descending';
    const flipped = natural === 'ascending' ? 'descending' : 'ascending';
    return (
      <th scope="col" className={numeric ? 'zk-n' : undefined} title={title} aria-sort={key !== null && sort === key ? (dir === 'desc' ? natural : flipped) : undefined}>
        {key === null ? label : <button onClick={() => onSort(key)} data-testid={`terminal-th-${key}`}>{label}</button>}
      </th>
    );
  };
  if (rows.length === 0 && total === 0) return null;
  return (
    <>
    <p className="zk-small zk-muted zk-table-swipe">Swipe the table sideways to see FDV, volume and bonding.</p>
    <div className="zk-table-wrap" data-testid="terminal-table-wrap">
      <table className="zk-market-table" data-testid="terminal-table" data-count={rows.length} data-total={total}>
        <thead>
          <tr>
            {head('name', 'Token', false)}
            {head('price', 'Price')}
            {head('fdv', 'FDV', true, 'Price × 1,000,000,000 fixed supply')}
            {head('volume', 'Volume', true, 'Bonding-curve volume since launch')}
            {head('progress', 'Bonding')}
            {head('newest', 'Age')}
            {head('creator', 'Creator', false, 'Creator wallet address, A to Z')}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            if (r.listing === null) {
              const p = r.pending!;
              return (
                <tr key={r.mint} data-testid="terminal-row-pending" data-mint={r.mint} data-reason={p.reason} className="zk-row-pending">
                  <td>
                    <a href={tokenHref(r.mint as Address)} title={r.mint}>{`${r.mint.slice(0, 4)}…${r.mint.slice(-4)}`}</a>
                  </td>
                  <td colSpan={5} className="zk-small zk-muted">
                    {PENDING_TEXT[p.reason]}
                  </td>
                  <td>{p.creator ? <AddressText value={p.creator} /> : '—'}</td>
                </tr>
              );
            }
            const r0 = r.listing.gate.record.record.metadata;
            const state = lifecycle(r);
            return (
              <tr key={r.mint} data-testid="terminal-row" data-mint={r.mint} data-state={state}>
                <td>
                  <div className="zk-cell-token">
                    <VerifiedTokenImage fetchData={services.fetchData} image={{ id: r0.imageId, sha256: r0.imageSha256, mime: r0.imageType }} alt="" symbol={displayText(r0.symbol)} size={32} />
                    <span>
                      <TokenLink mint={r.mint}>{r.name}</TokenLink> <span className="zk-symbol">{r.symbol}</span>
                      <br />
                      <TokenCa mint={r.mint} testId="terminal-row-ca" />
                    </span>
                  </div>
                </td>
                <td className="zk-n"><NumText text={formatValue(r.priceZec, unit, usdPerZec)} /></td>
                <td className="zk-n"><NumText text={formatValue(r.fdvZec, unit, usdPerZec)} /></td>
                <td className="zk-n" title="Lifetime volume implied by the fixed 1.25% fee">
                  {r.volumeAtoms === null ? '—' : <NumText text={formatValue(Number(formatZecAtoms(r.volumeAtoms)), unit, usdPerZec)} />}
                </td>
                <td className="zk-n">
                  {state === 'graduated' ? (
                    <span className="zk-state" data-state="graduated">
                      Graduated
                    </span>
                  ) : r.progressBps === null ? (
                    '—'
                  ) : (
                    <span className="zk-cell-progress">
                      <ProgressBar bps={r.progressBps} label={`${r.symbol} bonding progress`} />
                      <span>{state === 'curve-complete' ? LIFECYCLE_LABEL[state] : formatBps(r.progressBps)}</span>
                    </span>
                  )}
                </td>
                <td className="zk-n">{r.ageSeconds === null ? '—' : formatAge(r.ageSeconds)}</td>
                <td>
                  <AddressText value={r.creator} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    </>
  );
}
