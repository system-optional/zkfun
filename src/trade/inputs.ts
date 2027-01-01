import { HIGH_SLIPPAGE_BPS, MAX_SLIPPAGE_BPS, MIN_SLIPPAGE_BPS } from './constants';

export type ParsedSlippage = Readonly<{ ok: true; bps: number; high: boolean }> | Readonly<{ ok: false; error: string }>;

const PERCENT_PATTERN = /^(\d{1,2})(?:\.(\d{1,2}))?$/;

export function parseSlippagePercent(input: string): ParsedSlippage {
  const text = input.trim();
  if (text === '') return { ok: false, error: 'Enter a slippage percentage.' };
  const match = PERCENT_PATTERN.exec(text);
  if (!match) return { ok: false, error: 'Use digits and at most two decimal places, for example 12.5.' };
  const bps = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  if (bps < MIN_SLIPPAGE_BPS) return { ok: false, error: `Slippage must be at least ${MIN_SLIPPAGE_BPS / 100}%.` };
  if (bps > MAX_SLIPPAGE_BPS) return { ok: false, error: `Slippage must be at most ${MAX_SLIPPAGE_BPS / 100}%.` };
  return { ok: true, bps, high: bps > HIGH_SLIPPAGE_BPS };
}

export function formatSlippagePercent(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const fraction = Math.abs(bps % 100);
  return fraction === 0 ? `${whole}%` : `${whole}.${fraction.toString().padStart(2, '0').replace(/0$/, '')}%`;
}

export function percentOfBalance(balanceAtoms: bigint, percent: number): bigint {
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) throw new RangeError('percent must be a whole number 1-100');
  if (balanceAtoms <= 0n) return 0n;
  return percent === 100 ? balanceAtoms : (balanceAtoms * BigInt(percent)) / 100n;
}

export const BUY_PRESETS_ZEC: readonly Readonly<{ label: string; atoms: bigint }>[] = Object.freeze([
  { label: '0.1', atoms: 10_000_000n },
  { label: '0.5', atoms: 50_000_000n },
  { label: '1', atoms: 100_000_000n },
  { label: '5', atoms: 500_000_000n },
]);

export const SELL_PERCENTS: readonly number[] = Object.freeze([25, 50, 75]);

export function impactBpsFromSqrt(current: bigint, next: bigint): bigint {
  if (current <= 0n) return 0n;
  const before = current * current;
  const after = next * next;
  return ((after - before) * 10_000n) / before;
}

export function impactTone(bps: bigint): 'normal' | 'warn' | 'severe' {
  const abs = bps < 0n ? -bps : bps;
  return abs >= 2_500n ? 'severe' : abs >= 500n ? 'warn' : 'normal';
}
