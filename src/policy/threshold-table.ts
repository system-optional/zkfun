import { APPROVED_THRESHOLDS_ATOMS, HARD_FALLBACK_THRESHOLD_ATOMS, ZEC_ATOMS_PER_ZEC, formatZecAtoms, type Rational } from './selector';

export type ThresholdRow = Readonly<{
  thresholdAtoms: bigint;
  from: Rational | null;
  below: Rational | null;
  isFallback: boolean;
}>;

const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));
const reduce = (num: bigint, den: bigint): Rational => {
  const g = gcd(num, den);
  return { num: num / g, den: den / g };
};

function boundary(a: bigint, b: bigint): Rational {
  return reduce(40_000n * ZEC_ATOMS_PER_ZEC, a + b);
}

export function thresholdPolicyRows(): readonly ThresholdRow[] {
  const q = APPROVED_THRESHOLDS_ATOMS;
  return q.map((thresholdAtoms, i) => ({
    thresholdAtoms,
    from: i === 0 ? null : boundary(q[i - 1]!, thresholdAtoms),
    below: i === q.length - 1 ? null : boundary(thresholdAtoms, q[i + 1]!),
    isFallback: thresholdAtoms === HARD_FALLBACK_THRESHOLD_ATOMS,
  }));
}

export function formatRational(r: Rational): string {
  return r.den === 1n ? r.num.toString() : `${r.num}/${r.den}`;
}

export function approximateUsd(r: Rational): string {
  const cents = (r.num * 100n + r.den / 2n) / r.den;
  return `$${(cents / 100n).toLocaleString('en-US')}.${(cents % 100n).toString().padStart(2, '0')}`;
}

export function formatThresholdInterval(row: ThresholdRow): string {
  if (row.from === null) return `P < ${formatRational(row.below!)}`;
  if (row.below === null) return `P >= ${formatRational(row.from)}`;
  return `${formatRational(row.from)} <= P < ${formatRational(row.below)}`;
}

export function thresholdZec(row: ThresholdRow): string {
  return formatZecAtoms(row.thresholdAtoms);
}
