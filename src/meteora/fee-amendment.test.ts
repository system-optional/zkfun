import { buildCurve } from '@meteora-ag/dynamic-bonding-curve-sdk';
import { describe, expect, it } from 'vitest';

import { APPROVED_THRESHOLDS_ATOMS } from '../policy/selector';
import { zkfunBuildCurveParams } from './curve-params';

function flatten(value: unknown, path = '', out: Record<string, string> = {}): Record<string, string> {
  if (value !== null && typeof value === 'object' && value.constructor?.name !== 'BN') {
    for (const [k, v] of Object.entries(value)) flatten(v, path ? `${path}.${k}` : k, out);
  } else {
    out[path] = String(value);
  }
  return out;
}

describe('post-graduation fee is 0.50%', () => {
  it('the curve inputs use 50 bps after graduation and keep 125 bps / creator 30% / 80-20 locks before and at graduation', () => {
    const p = zkfunBuildCurveParams(APPROVED_THRESHOLDS_ATOMS[0]!);
    expect(p.migration.migratedPoolFee?.poolFeeBps).toBe(50);
    expect((p.fee.baseFeeParams as { feeSchedulerParam: unknown }).feeSchedulerParam).toMatchObject({ startingFeeBps: 125, endingFeeBps: 125 });
    expect(p.fee.creatorTradingFeePercentage).toBe(30);
    expect(p.liquidityDistribution).toMatchObject({ creatorPermanentLockedLiquidityPercentage: 80, partnerPermanentLockedLiquidityPercentage: 20 });
    expect(p.percentageSupplyOnMigration).toBe(20);
  });

  it.each(APPROVED_THRESHOLDS_ATOMS.map((t) => [t.toString(), t] as const))('threshold %s atoms: only migratedPoolFee.poolFeeBps differs from a 30 bps config', (_, threshold) => {
    const amended = flatten(buildCurve(zkfunBuildCurveParams(threshold)));
    const original = zkfunBuildCurveParams(threshold);
    original.migration.migratedPoolFee!.poolFeeBps = 30;
    const accepted = flatten(buildCurve(original));
    const differing = [...new Set([...Object.keys(amended), ...Object.keys(accepted)])].filter((k) => amended[k] !== accepted[k]);
    expect(differing).toEqual(['migratedPoolFee.poolFeeBps']);
    expect([accepted['migratedPoolFee.poolFeeBps'], amended['migratedPoolFee.poolFeeBps']]).toEqual(['30', '50']);
  });
});
