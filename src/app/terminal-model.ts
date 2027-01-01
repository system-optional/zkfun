import type { DbcMarket, OfficialLaunchListing, PendingLaunch } from '../discovery/official-launches';
import { trendingVolumePerHourAtoms } from '../discovery/official-launches';
import { SUBSCRIPT_FROM_ZEROS } from '../market/candles';
import { displayText } from '../launch/metadata';
import type { TerminalSort, TerminalTab } from './prefs';

export const NEW_WINDOW_SECONDS = 86_400n;
export const GRADUATING_FROM_BPS = 7_500n;
const SUPPLY = 1_000_000_000;

export type TerminalRow = Readonly<{
  listing: OfficialLaunchListing | null;
  pending: PendingLaunch | null;
  mint: string;
  name: string;
  symbol: string;
  creator: string;
  launchedAt: bigint;
  ageSeconds: bigint | null;
  market: DbcMarket | null;
  priceZec: number | null;
  fdvZec: number | null;
  volumeAtoms: bigint | null;
  progressBps: bigint | null;
  trendingAtomsPerHour: bigint | null;
}>;

const rowCache = new WeakMap<object, TerminalRow>();

export function toTerminalRow(listing: OfficialLaunchListing): TerminalRow {
  const cached = rowCache.get(listing);
  if (cached) return cached;
  const r = listing.gate.record.record;
  const m = listing.market;
  const launchedAt = BigInt(listing.gate.creation.blockTime);
  const price = m ? Number(m.zecPerToken) : null;
  const row: TerminalRow = {
    listing,
    pending: null,
    mint: listing.mint,
    name: displayText(r.metadata.name),
    symbol: displayText(r.metadata.symbol),
    creator: listing.gate.creator,
    launchedAt,
    ageSeconds: m ? m.contextBlockTime - launchedAt : null,
    market: m,
    priceZec: price !== null && Number.isFinite(price) ? price : null,
    fdvZec: price !== null && Number.isFinite(price) ? price * SUPPLY : null,
    volumeAtoms: m?.approxLifetimeVolumeAtoms ?? null,
    progressBps: m?.progressBps ?? null,
    trendingAtomsPerHour: trendingVolumePerHourAtoms(listing),
  };
  rowCache.set(listing, row);
  return row;
}

export function toPendingRow(p: PendingLaunch): TerminalRow {
  const cached = rowCache.get(p);
  if (cached) return cached;
  const m = p.market;
  const launchedAt = p.activationPoint ?? 0n;
  const price = m ? Number(m.zecPerToken) : null;
  const age = m && p.activationPoint !== null ? m.contextBlockTime - p.activationPoint : null;
  const effective = age === null ? null : age > 3_600n ? age : 3_600n;
  const row: TerminalRow = {
    listing: null,
    pending: p,
    mint: p.mint,
    name: '',
    symbol: '',
    creator: p.creator ?? '',
    launchedAt,
    ageSeconds: age,
    market: m,
    priceZec: price !== null && Number.isFinite(price) ? price : null,
    fdvZec: price !== null && Number.isFinite(price) ? price * SUPPLY : null,
    volumeAtoms: m?.approxLifetimeVolumeAtoms ?? null,
    progressBps: m?.progressBps ?? null,
    trendingAtomsPerHour: m && effective !== null ? (m.approxLifetimeVolumeAtoms * 3_600n) / effective : null,
  };
  rowCache.set(p, row);
  return row;
}

export function inTab(row: TerminalRow, tab: TerminalTab, nowSeconds: bigint): boolean {
  if (tab === 'all') return true;
  const m = row.market;
  if (m === null) return false;
  if (tab === 'graduated') return m.trading === 'migrated';
  if (tab === 'graduating') return m.trading === 'curve-complete' || (m.trading === 'active' && m.progressBps >= GRADUATING_FROM_BPS);
  const bonding = m.trading === 'active' && m.progressBps < GRADUATING_FROM_BPS;
  if (tab === 'new') return bonding && nowSeconds - row.launchedAt < NEW_WINDOW_SECONDS;
  return bonding && m.approxLifetimeVolumeAtoms > 0n;
}

export function defaultSort(tab: TerminalTab): Exclude<TerminalSort, 'auto'> {
  return tab === 'trending' ? 'trending' : tab === 'graduating' ? 'progress' : tab === 'graduated' ? 'volume' : 'newest';
}

export type SortKey = Exclude<TerminalSort, 'auto'> | 'creator';

const cmpBig = (a: bigint | null, b: bigint | null) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a > b ? -1 : 1);
const cmpNum = (a: number | null, b: number | null) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a > b ? -1 : 1);

export function compareRows(key: SortKey): (a: TerminalRow, b: TerminalRow) => number {
  const primary = (a: TerminalRow, b: TerminalRow): number => {
    switch (key) {
      case 'newest':
        return cmpBig(a.launchedAt, b.launchedAt);
      case 'fdv':
        return cmpNum(a.fdvZec, b.fdvZec);
      case 'price':
        return cmpNum(a.priceZec, b.priceZec);
      case 'creator':
        return a.creator === b.creator ? 0 : a.creator === '' ? 1 : b.creator === '' ? -1 : a.creator.localeCompare(b.creator, 'en', { sensitivity: 'base' });
      case 'volume':
        return cmpBig(a.volumeAtoms, b.volumeAtoms);
      case 'progress':
        return cmpBig(a.progressBps, b.progressBps);
      case 'trending':
        return cmpBig(a.trendingAtomsPerHour, b.trendingAtomsPerHour) || cmpBig(a.progressBps, b.progressBps);
      case 'name':
        return a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.symbol.localeCompare(b.symbol, 'en', { sensitivity: 'base' });
    }
  };
  return (a, b) => primary(a, b) || cmpBig(a.launchedAt, b.launchedAt) || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0);
}

export function matchesSearch(row: TerminalRow, query: string): boolean {
  const q = query.trim();
  if (q === '') return true;
  const lower = q.toLowerCase();
  if (row.name.toLowerCase().includes(lower) || row.symbol.toLowerCase().includes(lower.replace(/^\$/, ''))) return true;
  if (row.pending && ((row.pending.name ?? '').toLowerCase().includes(lower) || (row.pending.symbol ?? '').toLowerCase().includes(lower.replace(/^\$/, '')))) return true;
  return q.length >= 4 && (row.mint.startsWith(q) || row.creator.startsWith(q));
}

export type TerminalQuery = Readonly<{ tab: TerminalTab; search: string; sort: TerminalSort | 'creator'; dir: 'desc' | 'asc'; page: number; pageSize: number; nowSeconds: bigint }>;

export type TerminalView = Readonly<{
  rows: readonly TerminalRow[];
  total: number;
  pendingTotal: number;
  nextPending: readonly string[];
  searchPending: readonly string[];
  page: number;
  pages: number;
  sort: SortKey;
  counts: Readonly<Record<TerminalTab, number>>;
}>;

export function buildTerminalView(listings: readonly OfficialLaunchListing[], q: TerminalQuery, pending: readonly PendingLaunch[] = []): TerminalView {
  const verified = listings.map(toTerminalRow);
  const seen = new Set(verified.map((r) => r.mint));
  const all = pending.length === 0 ? verified : verified.concat(pending.filter((p) => !seen.has(p.mint)).map(toPendingRow));
  const searched = all.filter((r) => matchesSearch(r, q.search));
  const counts = {
    new: searched.filter((r) => inTab(r, 'new', q.nowSeconds)).length,
    trending: searched.filter((r) => inTab(r, 'trending', q.nowSeconds)).length,
    graduating: searched.filter((r) => inTab(r, 'graduating', q.nowSeconds)).length,
    graduated: searched.filter((r) => inTab(r, 'graduated', q.nowSeconds)).length,
    all: searched.length,
  };
  const sort = q.sort === 'auto' ? defaultSort(q.tab) : q.sort;
  const cmp = compareRows(sort);
  const sorted = searched.filter((r) => inTab(r, q.tab, q.nowSeconds)).sort(q.dir === 'asc' ? (a, b) => cmp(b, a) : cmp);
  const size = Math.max(1, Math.floor(q.pageSize));
  const pages = Math.max(1, Math.ceil(sorted.length / size));
  const page = Math.min(Math.max(1, Math.floor(q.page) || 1), pages);
  const pendingOf = (rows: readonly TerminalRow[]) => rows.filter((r) => r.pending !== null).map((r) => r.mint);
  return {
    rows: sorted.slice((page - 1) * size, page * size),
    total: sorted.length,
    pendingTotal: pending.length === 0 ? 0 : sorted.reduce((n, r) => n + (r.pending ? 1 : 0), 0),
    nextPending: pending.length === 0 ? [] : pendingOf(sorted.slice(page * size, (page + 2) * size)),
    searchPending: pending.length === 0 || q.search.trim() === '' ? [] : pendingOf(searched),
    page,
    pages,
    sort,
    counts,
  };
}

export function pageWindow(page: number, pages: number): readonly (number | null)[] {
  const keep = new Set([1, pages, page - 1, page, page + 1].filter((p) => p >= 1 && p <= pages));
  const sorted = [...keep].sort((a, b) => a - b);
  const out: (number | null)[] = [];
  sorted.forEach((p, i) => {
    if (i > 0 && p - sorted[i - 1]! > 1) out.push(null);
    out.push(p);
  });
  return out;
}

export { SUBSCRIPT_FROM_ZEROS };
const SUBSCRIPT_DIGITS = '₀₁₂₃₄₅₆₇₈₉';

export function compactFraction(abs: number, significant = 4): string {
  const exp = Math.floor(Math.log10(abs));
  const text = abs.toFixed(Math.min(100, Math.max(0, 14 - exp)));
  const fraction = text.slice(text.indexOf('.') + 1);
  const zeros = fraction.search(/[1-9]/);
  if (zeros < 0) return '0';
  const digits = fraction.slice(zeros, zeros + significant).replace(/0+$/, '');
  if (zeros < SUBSCRIPT_FROM_ZEROS) return `0.${'0'.repeat(zeros)}${digits}`;
  return `0.0${String(zeros).split('').map((d) => SUBSCRIPT_DIGITS[Number(d)]).join('')}${digits}`;
}

export function compactNumber(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${(value / 1e9).toPrecision(3).replace(/\.?0+$/, '')}B`;
  if (abs >= 1e6) return `${(value / 1e6).toPrecision(3).replace(/\.?0+$/, '')}M`;
  if (abs >= 1e3) return `${(value / 1e3).toPrecision(3).replace(/\.?0+$/, '')}K`;
  if (abs >= 1) return value.toPrecision(3).replace(/\.0+$|(\.\d*?)0+$/, '$1');
  if (abs === 0) return '0';
  return `${value < 0 ? '-' : ''}${compactFraction(abs)}`;
}
