import { createElement, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { readOracleSelection } from '../chain/reads';
import { createOracleReader, type OracleReader } from '../launch/orca-updates';
import type { LaunchChain } from '../chain/launch-rpc';
import { routingKey } from '../chain/rpc-routing';
import { PRICE_DECIMALS } from '../market/candles';
import type { Rational } from '../policy/selector';
import type { AppEnvironment } from './environment';
import type { UserRpc } from '../chain/rpc-routing';
import { createRoutedLaunchChain, usdTestNote } from './environment';
import { usePref, type DisplayUnit } from './prefs';

export const ZEC_USD_REFRESH_MS = 300_000;
export const ZEC_USD_FETCH_AHEAD = 2;

export type ZecUsdReference =
  | Readonly<{ ok: true; status: 'healthy' | 'stale-grace'; usdPerZec: Rational; ageSeconds: bigint; contextSlot: bigint }>
  | Readonly<{ ok: false; reason: 'fallback' | 'unavailable' | 'loading'; detail: string; fallbackReason?: string }>;

export function usdUnavailableText(reference: ZecUsdReference, testFallbackNote: string | null = null): string {
  if (reference.ok) return '';
  const why =
    reference.reason === 'loading'
      ? 'Reading the ZEC price from the Orca ZEC/USDC pool…'
      : reference.reason === 'unavailable'
        ? 'The ZEC/USD reference could not be read right now.'
        : reference.fallbackReason === 'too-old'
          ? 'The latest trade in the Orca ZEC/USDC pool is more than 24 hours old, so it is not used as a price.'
          : `The ZEC price from the Orca ZEC/USDC pool failed a validity check (${reference.fallbackReason ?? 'fallback'}), so it is not used as a price.`;
  const test = testFallbackNote && reference.reason === 'fallback' ? ` ${testFallbackNote}` : '';
  return `${why}${test} Prices are shown in wrapped ZEC.`;
}

export function usdFromZec(scaledZec: bigint, usdPerZec: Rational): bigint {
  return (scaledZec * usdPerZec.num) / usdPerZec.den;
}

export function usdRational(mantissa: bigint, exponent: number): Rational {
  return exponent >= 0 ? { num: mantissa * 10n ** BigInt(exponent), den: 1n } : { num: mantissa, den: 10n ** BigInt(-exponent) };
}

export function formatUsdAmount(scaled: bigint): string {
  const cents = scaled / 10n ** BigInt(PRICE_DECIMALS - 2);
  const whole = cents / 100n;
  return `${whole.toLocaleString('en-US')}.${(cents % 100n).toString().padStart(2, '0')}`;
}

type Selection = Awaited<ReturnType<typeof readOracleSelection>>;

function referenceOf(selection: Selection): ZecUsdReference {
  if (selection.status === 'unavailable') return { ok: false, reason: 'unavailable', detail: selection.detail };
  if (selection.status === 'fallback') return { ok: false, reason: 'fallback', detail: `The ZEC price from the Orca ZEC/USDC pool is unusable (${selection.reason}).`, fallbackReason: selection.reason };
  return { ok: true, status: selection.status, usdPerZec: selection.usdPerZec, ageSeconds: selection.ageSeconds, contextSlot: selection.contextSlot };
}

type SharedZec = { chain: LaunchChain | null; reader: OracleReader | null; at: number; value: ZecUsdReference | null; inflight: Promise<ZecUsdReference> | null };
const sharedZec = new Map<string, SharedZec>();

export function resetSharedZecUsd(): void {
  sharedZec.clear();
}

export function readSharedZecUsd(key: string, chain: LaunchChain, now: () => number = Date.now): Promise<ZecUsdReference> {
  let entry = sharedZec.get(key);
  if (entry === undefined) sharedZec.set(key, (entry = { chain: null, reader: null, at: 0, value: null, inflight: null }));
  const e = entry;
  if (e.inflight !== null) return e.inflight;
  if (e.value !== null && now() - e.at < ZEC_USD_REFRESH_MS) return Promise.resolve(e.value);
  e.reader ??= createOracleReader(chain, { batch: ZEC_USD_FETCH_AHEAD });
  e.chain ??= chain;
  e.inflight = readOracleSelection(e.chain, e.reader)
    .then(referenceOf, (error: unknown): ZecUsdReference => ({ ok: false, reason: 'unavailable', detail: error instanceof Error ? error.message : String(error) }))
    .then((value) => {
      if (value.ok || value.reason === 'fallback') {
        e.value = value;
        e.at = now();
      }
      return value;
    })
    .finally(() => {
      e.inflight = null;
    });
  return e.inflight;
}

export function zecUsdKey(environment: AppEnvironment, userRpc: UserRpc | undefined): string {
  return `${environment.label}|${environment.policy?.sha256 ?? ''}|${routingKey(userRpc)}|${environment.endpoints.filter((e) => e.kind === 'relay').map((e) => e.url).join(',')}`;
}

export function useZecUsdReference(environment: AppEnvironment, userRpc: UserRpc | undefined, activitySlot: bigint | null = null): ZecUsdReference {
  const user = userRpc ?? environment.userRpc;
  const chain = useMemo(() => createRoutedLaunchChain(environment, user), [environment, user]);
  const [reference, setReference] = useState<ZecUsdReference>({ ok: false, reason: 'loading', detail: 'Reading the ZEC price from the Orca ZEC/USDC pool…' });
  const lastReadAt = useRef(0);
  const cancelled = useRef(false);

  const read = useCallback(async () => {
    lastReadAt.current = Date.now();
    const value = await readSharedZecUsd(zecUsdKey(environment, user), chain);
    if (!cancelled.current) setReference(value);
  }, [chain, environment, user]);

  useEffect(() => {
    cancelled.current = false;
    void read();
    const onVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'hidden' && Date.now() - lastReadAt.current >= ZEC_USD_REFRESH_MS) void read();
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled.current = true;
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    };
  }, [read]);

  useEffect(() => {
    if (activitySlot === null) return;
    if (Date.now() - lastReadAt.current < ZEC_USD_REFRESH_MS) return;
    void read();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activitySlot]);

  return reference;
}

export type UsdRate = number | null;

function UsdRateReader({ environment, onRate, onNote }: { environment: AppEnvironment; onRate: (rate: UsdRate) => void; onNote: (note: string) => void }) {
  const usd = useZecUsdReference(environment, undefined, null);
  const rate = usd.ok ? Number(usd.usdPerZec.num) / Number(usd.usdPerZec.den) : null;
  const note = usdUnavailableText(usd, usdTestNote(environment));
  useEffect(() => onRate(rate), [rate, onRate]);
  useEffect(() => onNote(note), [note, onNote]);
  return null;
}

export type DisplayCurrency = Readonly<{
  unit: DisplayUnit;
  setUnit: (unit: DisplayUnit) => void;
  rate: UsdRate;
  note: string;
  reader: ReactNode;
}>;

export function useDisplayCurrency(environment: AppEnvironment): DisplayCurrency {
  const [unit, setUnit] = usePref('displayUnit');
  const [rate, setRate] = useState<UsdRate>(null);
  const [note, setNote] = useState('');
  useEffect(() => {
    if (unit !== 'usd') {
      setRate(null);
      setNote('');
    }
  }, [unit]);
  const reader = unit === 'usd' && environment.policy !== null ? createElement(UsdRateReader, { environment, onRate: setRate, onNote: setNote }) : null;
  return { unit, setUnit, rate: unit === 'usd' ? rate : null, note: unit === 'usd' ? note : '', reader };
}

export function formatDisplayValue(zec: number | null, unit: DisplayUnit, rate: UsdRate, compact: (n: number) => string): string {
  if (zec === null) return '—';
  if (unit === 'usd' && rate !== null) return `$${compact(zec * rate)}`;
  return `${compact(zec)} ZEC`;
}
