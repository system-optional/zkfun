import {
  buildCurve,
  getBaseTokenForSwap,
  getMigrationBaseToken,
  getMigrationThresholdPrice,
} from '@meteora-ag/dynamic-bonding-curve-sdk';

import { toHex } from '../chain/bytes';
import { APPROVED_THRESHOLDS_ATOMS } from '../policy/selector';
import type { DbcConfigEconomics, LiquidityVestingInfoState } from './accounts';
import { zkfunBuildCurveParams } from './curve-params';

const cache = new Map<bigint, DbcConfigEconomics>();

export function expectedZkfunDbcEconomics(thresholdAtoms: bigint): DbcConfigEconomics {
  if (!APPROVED_THRESHOLDS_ATOMS.includes(thresholdAtoms)) throw new Error(`threshold ${thresholdAtoms} is not approved`);
  const cached = cache.get(thresholdAtoms);
  if (cached) return cached;

  const p = buildCurve(zkfunBuildCurveParams(thresholdAtoms));

  const big = (v: { toString(): string }) => BigInt(v.toString());
  if (big(p.migrationQuoteThreshold) !== thresholdAtoms) throw new Error('buildCurve threshold is not exact');
  if (p.tokenSupply === null) throw new Error('buildCurve returned no fixed token supply');
  if (p.curve.length > 20) throw new Error('curve has more than 20 points');

  const migrationSqrtPrice = getMigrationThresholdPrice(p.migrationQuoteThreshold, p.sqrtStartPrice, p.curve);
  const swapBaseAmount = getBaseTokenForSwap(p.sqrtStartPrice, migrationSqrtPrice, p.curve);
  const migrationBaseThreshold = getMigrationBaseToken(
    p.migrationQuoteThreshold.muln(100 - p.migrationFee.feePercentage).divn(100),
    migrationSqrtPrice,
    p.migrationOption,
  );

  const vesting = (v: typeof p.partnerLiquidityVestingInfo): LiquidityVestingInfoState => {
    const values = [v.vestingPercentage, v.bpsPerPeriod, v.numberOfPeriods, v.frequency, v.cliffDurationFromMigrationTime];
    return {
      isInitialized: values.some((x) => x !== 0) ? 1 : 0,
      vestingPercentage: v.vestingPercentage,
      bpsPerPeriod: v.bpsPerPeriod,
      numberOfPeriods: v.numberOfPeriods,
      frequency: v.frequency,
      cliffDurationFromMigrationTime: v.cliffDurationFromMigrationTime,
    };
  };

  const mc = p.migratedPoolMarketCapFeeSchedulerParams;
  const mcBytes = new Uint8Array(16);
  const mcView = new DataView(mcBytes.buffer);
  mcView.setUint16(0, mc.numberOfPeriod, true);
  mcView.setUint16(2, mc.sqrtPriceStepBps, true);
  mcView.setUint32(4, mc.schedulerExpirationDuration, true);
  mcView.setBigUint64(8, big(mc.reductionFactor), true);

  const curve = Array.from({ length: 20 }, (_, i) => {
    const point = p.curve[i];
    return point ? { sqrtPrice: big(point.sqrtPrice), liquidity: big(point.liquidity) } : { sqrtPrice: 0n, liquidity: 0n };
  });

  const expected: DbcConfigEconomics = {
    baseFee: {
      cliffFeeNumerator: big(p.poolFees.baseFee.cliffFeeNumerator),
      firstFactor: p.poolFees.baseFee.firstFactor,
      secondFactor: big(p.poolFees.baseFee.secondFactor),
      thirdFactor: big(p.poolFees.baseFee.thirdFactor),
      baseFeeMode: p.poolFees.baseFee.baseFeeMode,
    },
    dynamicFee: {
      initialized: 0,
      maxVolatilityAccumulator: 0,
      variableFeeControl: 0,
      binStep: 0,
      filterPeriod: 0,
      decayPeriod: 0,
      reductionFactor: 0,
      binStepU128: 0n,
    },
    partnerLiquidityVestingInfo: vesting(p.partnerLiquidityVestingInfo),
    creatorLiquidityVestingInfo: vesting(p.creatorLiquidityVestingInfo),
    collectFeeMode: p.collectFeeMode,
    migrationOption: p.migrationOption,
    tokenDecimal: p.tokenDecimal,
    tokenType: p.tokenType,
    quoteTokenFlag: 0,
    partnerPermanentLockedLiquidityPercentage: p.partnerPermanentLockedLiquidityPercentage,
    partnerLiquidityPercentage: p.partnerLiquidityPercentage,
    creatorPermanentLockedLiquidityPercentage: p.creatorPermanentLockedLiquidityPercentage,
    creatorLiquidityPercentage: p.creatorLiquidityPercentage,
    migrationFeeOption: p.migrationFeeOption,
    fixedTokenSupplyFlag: 1,
    creatorTradingFeePercentage: p.creatorTradingFeePercentage,
    tokenUpdateAuthority: p.tokenUpdateAuthority,
    migrationFeePercentage: p.migrationFee.feePercentage,
    creatorMigrationFeePercentage: p.migrationFee.creatorFeePercentage,
    swapBaseAmount: big(swapBaseAmount),
    migrationQuoteThreshold: thresholdAtoms,
    migrationBaseThreshold: big(migrationBaseThreshold),
    migrationSqrtPrice: big(migrationSqrtPrice),
    lockedVesting: {
      amountPerPeriod: big(p.lockedVesting.amountPerPeriod),
      cliffDurationFromMigrationTime: big(p.lockedVesting.cliffDurationFromMigrationTime),
      frequency: big(p.lockedVesting.frequency),
      numberOfPeriod: big(p.lockedVesting.numberOfPeriod),
      cliffUnlockAmount: big(p.lockedVesting.cliffUnlockAmount),
    },
    preMigrationTokenSupply: big(p.tokenSupply.preMigrationTokenSupply),
    postMigrationTokenSupply: big(p.tokenSupply.postMigrationTokenSupply),
    migratedCollectFeeMode: p.migratedPoolFee.collectFeeMode,
    migratedDynamicFee: p.migratedPoolFee.dynamicFee,
    migratedPoolFeeBps: p.migratedPoolFee.poolFeeBps,
    migratedPoolBaseFeeMode: p.migratedPoolBaseFeeMode,
    enableFirstSwapWithMinFee: p.enableFirstSwapWithMinFee ? 1 : 0,
    migratedCompoundingFeeBps: p.compoundingFeeBps,
    poolCreationFee: big(p.poolCreationFee),
    migratedPoolBaseFeeBytes: toHex(mcBytes),
    sqrtStartPrice: big(p.sqrtStartPrice),
    curve,
  };
  cache.set(thresholdAtoms, expected);
  return expected;
}

export function flattenDbcEconomics(economics: DbcConfigEconomics): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (path: string, value: unknown): void => {
    if (Array.isArray(value)) value.forEach((v, i) => walk(`${path}[${i}]`, v));
    else if (typeof value === 'object' && value !== null) {
      for (const [k, v] of Object.entries(value)) walk(path ? `${path}.${k}` : k, v);
    } else out[path] = String(value);
  };
  walk('', economics);
  return out;
}
