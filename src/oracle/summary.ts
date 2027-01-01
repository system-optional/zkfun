import { APPROVED_THRESHOLDS_ATOMS, type Rational } from '../policy/selector';
import { HEALTHY_MAX_AGE_SECONDS, STALE_GRACE_MAX_AGE_SECONDS, type OracleSelection } from './orca';

export function thresholdBoundaries(selectedAtoms: bigint): Readonly<{
  atOrAbove: Readonly<{ price: Rational; thresholdAtoms: bigint }> | null;
  below: Readonly<{ price: Rational; thresholdAtoms: bigint }> | null;
}> {
  const i = APPROVED_THRESHOLDS_ATOMS.indexOf(selectedAtoms);
  if (i < 0) throw new RangeError('not an approved threshold');
  const larger = i > 0 ? APPROVED_THRESHOLDS_ATOMS[i - 1]! : null;
  const smaller = i < APPROVED_THRESHOLDS_ATOMS.length - 1 ? APPROVED_THRESHOLDS_ATOMS[i + 1]! : null;
  const boundary = (a: bigint, b: bigint): Rational => ({ num: 40_000n * 100_000_000n, den: a + b });
  return {
    atOrAbove: smaller === null ? null : { price: boundary(selectedAtoms, smaller), thresholdAtoms: smaller },
    below: larger === null ? null : { price: boundary(larger, selectedAtoms), thresholdAtoms: larger },
  };
}

export function formatRationalUsd(price: Rational, decimals = 2): string {
  const scale = 10n ** BigInt(decimals);
  const scaled = (price.num * scale) / price.den;
  const exact = (price.num * scale) % price.den === 0n;
  const whole = (scaled / scale).toLocaleString('en-US');
  return `$${whole}.${(scaled % scale).toString().padStart(decimals, '0')}${exact ? '' : '…'}`;
}

export type OracleStatusLabel = 'HEALTHY' | 'STALE-GRACE' | 'FALLBACK';

export function oracleStatusLabel(selection: OracleSelection): OracleStatusLabel {
  return selection.status === 'healthy' ? 'HEALTHY' : selection.status === 'stale-grace' ? 'STALE-GRACE' : 'FALLBACK';
}

export function oracleStatusExplanation(selection: OracleSelection): string {
  if (selection.status === 'fallback') return selection.reason === 'too-old' ? 'The last ZEC/USDC trade on Orca is more than 24 hours old, so the fixed 20 ZEC fallback threshold applies.' : `The ZEC price cannot be used right now (${selection.reason}), so the fixed 20 ZEC fallback threshold applies.`;
  if (selection.status === 'healthy') return `The last ZEC/USDC trade on Orca is at most ${HEALTHY_MAX_AGE_SECONDS.toString()} seconds old.`;
  return `The last ZEC/USDC trade on Orca is older than ${HEALTHY_MAX_AGE_SECONDS.toString()} seconds but less than ${(STALE_GRACE_MAX_AGE_SECONDS / 3600n).toString()} hours old, so its price is still used.`;
}

export function formatAgeSeconds(seconds: bigint | number): string {
  const s = Number(seconds < 0 ? 0 : seconds);
  if (s < 60) return `${s} second${s === 1 ? '' : 's'} ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min ago`;
  return `${Math.floor(s / 86_400)} d ${Math.floor((s % 86_400) / 3600)} h ago`;
}
