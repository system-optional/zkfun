import { WRAPPED_ZEC_DECIMALS } from '../chain/constants';
import { BASE_TOKEN_DECIMALS, BASE_TOKEN_SUPPLY_ATOMS } from '../launch/constants';
import { compareTrades, type MarketTrade } from './trades';

export type CandleIntervalId = '30s' | '1m' | '5m' | '15m' | '1h' | '4h' | '1D';

export const CANDLE_INTERVALS: readonly Readonly<{ id: CandleIntervalId; seconds: number }>[] = [
  { id: '30s', seconds: 30 },
  { id: '1m', seconds: 60 },
  { id: '5m', seconds: 300 },
  { id: '15m', seconds: 900 },
  { id: '1h', seconds: 3_600 },
  { id: '4h', seconds: 14_400 },
  { id: '1D', seconds: 86_400 },
];
export const DEFAULT_CANDLE_INTERVAL: CandleIntervalId = '1m';

export function intervalSeconds(id: CandleIntervalId): number {
  return CANDLE_INTERVALS.find((i) => i.id === id)!.seconds;
}

export type Candle = Readonly<{
  start: bigint;
  openSqrtPrice: bigint;
  highSqrtPrice: bigint;
  lowSqrtPrice: bigint;
  closeSqrtPrice: bigint;
  volumeZecAtoms: bigint;
  buyVolumeZecAtoms: bigint;
  sellVolumeZecAtoms: bigint;
  trades: number;
  buys: number;
  sells: number;
}>;

type MutableCandle = { -readonly [K in keyof Candle]: Candle[K] };

export function aggregateCandles(
  trades: readonly MarketTrade[],
  seconds: number,
  historyStartsAfter: bigint | null = null,
  openingSqrtPrice: bigint | null = null,
  venueOpenings: Readonly<{ damm: bigint | null }> = { damm: null },
): Candle[] {
  if (!Number.isInteger(seconds) || seconds < 30) throw new RangeError('candle interval must be a whole number of seconds >= 30');
  const interval = BigInt(seconds);
  const seen = new Set<string>();
  const byStart = new Map<bigint, MutableCandle>();
  let previous = openingSqrtPrice;
  let previousVenue: MarketTrade['venue'] | null = null;
  for (const t of [...trades].sort(compareTrades)) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    const start = t.timestamp - (t.timestamp % interval);
    const switched = previousVenue !== null && t.venue !== previousVenue;
    const before = switched ? (t.venue === 'damm' ? venueOpenings.damm : null) ?? t.sqrtPriceAfter : previous;
    previousVenue = t.venue;
    previous = t.sqrtPriceAfter;
    if (historyStartsAfter !== null && start <= historyStartsAfter) continue;
    const buy = t.side === 'buy';
    const c = byStart.get(start);
    if (!c) {
      const open = before ?? t.sqrtPriceAfter;
      byStart.set(start, {
        start,
        openSqrtPrice: open,
        highSqrtPrice: open > t.sqrtPriceAfter ? open : t.sqrtPriceAfter,
        lowSqrtPrice: open < t.sqrtPriceAfter ? open : t.sqrtPriceAfter,
        closeSqrtPrice: t.sqrtPriceAfter,
        volumeZecAtoms: t.volumeZecAtoms,
        buyVolumeZecAtoms: buy ? t.volumeZecAtoms : 0n,
        sellVolumeZecAtoms: buy ? 0n : t.volumeZecAtoms,
        trades: 1,
        buys: buy ? 1 : 0,
        sells: buy ? 0 : 1,
      });
      continue;
    }
    if (switched && before !== null) {
      if (before > c.highSqrtPrice) c.highSqrtPrice = before;
      if (before < c.lowSqrtPrice) c.lowSqrtPrice = before;
    }
    if (t.sqrtPriceAfter > c.highSqrtPrice) c.highSqrtPrice = t.sqrtPriceAfter;
    if (t.sqrtPriceAfter < c.lowSqrtPrice) c.lowSqrtPrice = t.sqrtPriceAfter;
    c.closeSqrtPrice = t.sqrtPriceAfter;
    c.volumeZecAtoms += t.volumeZecAtoms;
    if (buy) c.buyVolumeZecAtoms += t.volumeZecAtoms;
    else c.sellVolumeZecAtoms += t.volumeZecAtoms;
    c.trades++;
    if (buy) c.buys++;
    else c.sells++;
  }
  return [...byStart.values()].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
}

export type CurrentCandleSummary = Readonly<{
  start: bigint;
  trades: number;
  buys: number;
  sells: number;
  volumeZecAtoms: bigint;
  partial: boolean;
}>;

export function currentCandleSummary(trades: readonly MarketTrade[], seconds: number, nowSeconds: bigint, historyStartsAfter: bigint | null = null): CurrentCandleSummary {
  if (!Number.isInteger(seconds) || seconds < 30) throw new RangeError('candle interval must be a whole number of seconds >= 30');
  const interval = BigInt(seconds);
  let reference = nowSeconds;
  for (const t of trades) if (t.timestamp > reference) reference = t.timestamp;
  const start = reference - (reference % interval);
  const seen = new Set<string>();
  let count = 0;
  let buys = 0;
  let volume = 0n;
  for (const t of trades) {
    if (t.timestamp < start || t.timestamp >= start + interval || seen.has(t.id)) continue;
    seen.add(t.id);
    count++;
    if (t.side === 'buy') buys++;
    volume += t.volumeZecAtoms;
  }
  return { start, trades: count, buys, sells: count - buys, volumeZecAtoms: volume, partial: historyStartsAfter !== null && start <= historyStartsAfter };
}

export type CandleSlot = Candle | Readonly<{ start: bigint; empty: true }>;

export function withEmptySlots(candles: readonly Candle[], seconds: number, maxSlots = 10_000): CandleSlot[] {
  if (candles.length === 0) return [];
  const interval = BigInt(seconds);
  const span = (candles.at(-1)!.start - candles[0]!.start) / interval + 1n;
  if (span > BigInt(maxSlots)) return [...candles];
  const out: CandleSlot[] = [];
  let next = candles[0]!.start;
  for (const c of candles) {
    for (; next < c.start; next += interval) out.push({ start: next, empty: true });
    out.push(c);
    next = c.start + interval;
  }
  return out;
}

export const PRICE_DECIMALS = 24;
const Q128 = 1n << 128n;
const PRICE_SCALE = 10n ** BigInt(PRICE_DECIMALS);
const DECIMAL_SHIFT = 10n ** BigInt(BASE_TOKEN_DECIMALS);
const ZEC_SHIFT = 10n ** BigInt(WRAPPED_ZEC_DECIMALS);

export function zecPerTokenFromSqrt(sqrtPrice: bigint): bigint {
  return (sqrtPrice * sqrtPrice * PRICE_SCALE * DECIMAL_SHIFT) / (Q128 * ZEC_SHIFT);
}

export function fdvZecFromSqrt(sqrtPrice: bigint): bigint {
  return (sqrtPrice * sqrtPrice * PRICE_SCALE * BASE_TOKEN_SUPPLY_ATOMS) / (Q128 * ZEC_SHIFT);
}

const SUBSCRIPT_DIGITS = '₀₁₂₃₄₅₆₇₈₉';

export const SUBSCRIPT_FROM_ZEROS = 9;
const SUBSCRIPT_RUN_RE = new RegExp(`^0\\.(0{${SUBSCRIPT_FROM_ZEROS},})(\\d+)$`);

export function formatCompactPrice(scaled: bigint, significant = 4): string {
  const text = formatPrice(scaled, significant);
  const m = SUBSCRIPT_RUN_RE.exec(text);
  return m ? `0.0${[...String(m[1]!.length)].map((d) => SUBSCRIPT_DIGITS[Number(d)]).join('')}${m[2]}` : text;
}

export function executionZecPerToken(zecAtoms: bigint, tokenAtoms: bigint): bigint {
  return tokenAtoms === 0n ? 0n : (zecAtoms * PRICE_SCALE * DECIMAL_SHIFT) / (tokenAtoms * ZEC_SHIFT);
}

export function priceToNumber(scaled: bigint): number {
  return Number(scaled) / 10 ** PRICE_DECIMALS;
}

export function formatPrice(scaled: bigint, significant = 4): string {
  if (scaled <= 0n) return '0';
  const digits = scaled.toString().padStart(PRICE_DECIMALS + 1, '0');
  const whole = digits.slice(0, -PRICE_DECIMALS).replace(/^0+(?=\d)/, '');
  const fraction = digits.slice(-PRICE_DECIMALS);
  if (whole !== '0') {
    const keep = Math.max(0, significant - whole.length);
    const f = fraction.slice(0, keep).replace(/0+$/, '');
    return f ? `${whole}.${f}` : whole;
  }
  const first = fraction.search(/[1-9]/);
  return `0.${fraction.slice(0, first + significant).replace(/0+$/, '')}`;
}
