import { BorshAccountsCoder, type Idl } from '@coral-xyz/anchor';
import { CpAmmIdl } from '@meteora-ag/cp-amm-sdk';
import { DynamicBondingCurveIdl } from '@meteora-ag/dynamic-bonding-curve-sdk';
import { address, type Address } from '@solana/kit';
import { Buffer } from 'buffer';

import { bytesEqual, readAddress, toHex } from '../chain/bytes';
import { DAMM_V2_PROGRAM, DBC_PROGRAM } from '../chain/constants';
import type { AccountSnapshot } from '../chain/types';

export const ACCOUNT_LAYOUTS = {
  dbcPoolConfig: { name: 'PoolConfig', size: 1048, discriminator: [26, 108, 14, 123, 116, 230, 129, 43] },
  dbcVirtualPool: { name: 'VirtualPool', size: 424, discriminator: [213, 224, 5, 209, 98, 69, 119, 92] },
  dammV2Config: { name: 'Config', size: 328, discriminator: [155, 12, 170, 224, 30, 250, 204, 130] },
  dammV2Pool: { name: 'Pool', size: 1112, discriminator: [241, 154, 109, 4, 17, 177, 109, 188] },
} as const;

export type MeteoraAccountFailure = 'account-missing' | 'wrong-owner' | 'wrong-size' | 'wrong-discriminator' | 'malformed';

export type Decoded<T> =
  | Readonly<{ ok: true; address: Address; contextSlot: bigint; state: T }>
  | Readonly<{ ok: false; address: Address; contextSlot: bigint; failure: MeteoraAccountFailure }>;

export type LiquidityVestingInfoState = Readonly<{
  isInitialized: number;
  vestingPercentage: number;
  bpsPerPeriod: number;
  numberOfPeriods: number;
  frequency: number;
  cliffDurationFromMigrationTime: number;
}>;

export type DbcDynamicFeeConfigState = Readonly<{
  initialized: number;
  maxVolatilityAccumulator: number;
  variableFeeControl: number;
  binStep: number;
  filterPeriod: number;
  decayPeriod: number;
  reductionFactor: number;
  binStepU128: bigint;
}>;

export type DbcConfigEconomics = Readonly<{
  baseFee: Readonly<{
    cliffFeeNumerator: bigint;
    firstFactor: number;
    secondFactor: bigint;
    thirdFactor: bigint;
    baseFeeMode: number;
  }>;
  dynamicFee: DbcDynamicFeeConfigState;
  partnerLiquidityVestingInfo: LiquidityVestingInfoState;
  creatorLiquidityVestingInfo: LiquidityVestingInfoState;
  collectFeeMode: number;
  migrationOption: number;
  tokenDecimal: number;
  tokenType: number;
  quoteTokenFlag: number;
  partnerPermanentLockedLiquidityPercentage: number;
  partnerLiquidityPercentage: number;
  creatorPermanentLockedLiquidityPercentage: number;
  creatorLiquidityPercentage: number;
  migrationFeeOption: number;
  fixedTokenSupplyFlag: number;
  creatorTradingFeePercentage: number;
  tokenUpdateAuthority: number;
  migrationFeePercentage: number;
  creatorMigrationFeePercentage: number;
  swapBaseAmount: bigint;
  migrationQuoteThreshold: bigint;
  migrationBaseThreshold: bigint;
  migrationSqrtPrice: bigint;
  lockedVesting: Readonly<{
    amountPerPeriod: bigint;
    cliffDurationFromMigrationTime: bigint;
    frequency: bigint;
    numberOfPeriod: bigint;
    cliffUnlockAmount: bigint;
  }>;
  preMigrationTokenSupply: bigint;
  postMigrationTokenSupply: bigint;
  migratedCollectFeeMode: number;
  migratedDynamicFee: number;
  migratedPoolFeeBps: number;
  migratedPoolBaseFeeMode: number;
  enableFirstSwapWithMinFee: number;
  migratedCompoundingFeeBps: number;
  poolCreationFee: bigint;
  migratedPoolBaseFeeBytes: string;
  sqrtStartPrice: bigint;
  curve: readonly Readonly<{ sqrtPrice: bigint; liquidity: bigint }>[];
}>;

export type DbcPoolConfigState = DbcConfigEconomics &
  Readonly<{
    quoteMint: Address;
    feeClaimer: Address;
    leftoverReceiver: Address;
    activationType: number;
    version: number;
  }>;

export type DbcMigrationProgress = 'pre-bonding-curve' | 'post-bonding-curve' | 'locked-vesting' | 'created-pool';

export type DbcVirtualPoolState = Readonly<{
  config: Address;
  creator: Address;
  baseMint: Address;
  baseVault: Address;
  quoteVault: Address;
  baseReserve: bigint;
  quoteReserve: bigint;
  sqrtPrice: bigint;
  activationPoint: bigint;
  isMigrated: boolean;
  migrationProgress: DbcMigrationProgress;
  finishCurveTimestamp: bigint;
}>;

export type DammV2DynamicFeeState = Readonly<{
  initialized: number;
  maxVolatilityAccumulator: number;
  variableFeeControl: number;
  binStep: number;
  filterPeriod: number;
  decayPeriod: number;
  reductionFactor: number;
  binStepU128: bigint;
  lastUpdateTimestamp: bigint;
  sqrtPriceReference: bigint;
  volatilityAccumulator: bigint;
  volatilityReference: bigint;
}>;

export type DammV2BaseFeeState = Readonly<{
  cliffFeeNumerator: bigint;
  baseFeeMode: number;
  numberOfPeriod: number;
  periodFrequency: bigint;
  reductionFactor: bigint;
  paddingZero: boolean;
  rawHex: string;
}>;

export type DammV2ConfigState = Readonly<{
  vaultConfigKey: Address;
  poolCreatorAuthority: Address;
  baseFee: DammV2BaseFeeState;
  protocolFeePercent: number;
  referralFeePercent: number;
  compoundingFeeBps: number;
  dynamicFee: DammV2DynamicFeeState;
  activationType: number;
  collectFeeMode: number;
  configType: number;
  sqrtMinPrice: bigint;
  sqrtMaxPrice: bigint;
}>;

export type DammV2PoolState = Readonly<{
  tokenAMint: Address;
  tokenBMint: Address;
  tokenAVault: Address;
  tokenBVault: Address;
  liquidity: bigint;
  permanentLockLiquidity: bigint;
  sqrtPrice: bigint;
  poolStatus: number;
  collectFeeMode: number;
  poolType: number;
  activationPoint: bigint;
  baseFee: DammV2BaseFeeState;
  protocolFeePercent: number;
  referralFeePercent: number;
  compoundingFeeBps: number;
  dynamicFee: DammV2DynamicFeeState;
}>;

const dbcCoder = new BorshAccountsCoder(DynamicBondingCurveIdl as unknown as Idl);
const dammCoder = new BorshAccountsCoder(CpAmmIdl as unknown as Idl);

const MIGRATION_PROGRESS: readonly DbcMigrationProgress[] = [
  'pre-bonding-curve',
  'post-bonding-curve',
  'locked-vesting',
  'created-pool',
];

export function decodeDbcPoolConfig(snapshot: AccountSnapshot): Decoded<DbcPoolConfigState> {
  return decodeAccount(snapshot, DBC_PROGRAM, ACCOUNT_LAYOUTS.dbcPoolConfig, dbcCoder, (d, data) => {
    const fees = rec(d.pool_fees);
    const baseFee = rec(fees.base_fee);
    const dyn = rec(fees.dynamic_fee);
    const locked = rec(d.locked_vesting_config);
    const curve = arr(d.curve, 20).map((p) => ({ sqrtPrice: int(rec(p).sqrt_price), liquidity: int(rec(p).liquidity) }));
    const state: DbcPoolConfigState = {
      quoteMint: key(d.quote_mint),
      feeClaimer: key(d.fee_claimer),
      leftoverReceiver: key(d.leftover_receiver),
      activationType: small(d.activation_type),
      version: small(d.version),
      baseFee: {
        cliffFeeNumerator: int(baseFee.cliff_fee_numerator),
        firstFactor: small(baseFee.first_factor),
        secondFactor: int(baseFee.second_factor),
        thirdFactor: int(baseFee.third_factor),
        baseFeeMode: small(baseFee.base_fee_mode),
      },
      dynamicFee: {
        initialized: small(dyn.initialized),
        maxVolatilityAccumulator: small(dyn.max_volatility_accumulator),
        variableFeeControl: small(dyn.variable_fee_control),
        binStep: small(dyn.bin_step),
        filterPeriod: small(dyn.filter_period),
        decayPeriod: small(dyn.decay_period),
        reductionFactor: small(dyn.reduction_factor),
        binStepU128: int(dyn.bin_step_u128),
      },
      partnerLiquidityVestingInfo: vestingInfo(d.partner_liquidity_vesting_info),
      creatorLiquidityVestingInfo: vestingInfo(d.creator_liquidity_vesting_info),
      collectFeeMode: small(d.collect_fee_mode),
      migrationOption: small(d.migration_option),
      tokenDecimal: small(d.token_decimal),
      tokenType: small(d.token_type),
      quoteTokenFlag: small(d.quote_token_flag),
      partnerPermanentLockedLiquidityPercentage: small(d.partner_permanent_locked_liquidity_percentage),
      partnerLiquidityPercentage: small(d.partner_liquidity_percentage),
      creatorPermanentLockedLiquidityPercentage: small(d.creator_permanent_locked_liquidity_percentage),
      creatorLiquidityPercentage: small(d.creator_liquidity_percentage),
      migrationFeeOption: small(d.migration_fee_option),
      fixedTokenSupplyFlag: small(d.fixed_token_supply_flag),
      creatorTradingFeePercentage: small(d.creator_trading_fee_percentage),
      tokenUpdateAuthority: small(d.token_update_authority),
      migrationFeePercentage: small(d.migration_fee_percentage),
      creatorMigrationFeePercentage: small(d.creator_migration_fee_percentage),
      swapBaseAmount: int(d.swap_base_amount),
      migrationQuoteThreshold: int(d.migration_quote_threshold),
      migrationBaseThreshold: int(d.migration_base_threshold),
      migrationSqrtPrice: int(d.migration_sqrt_price),
      lockedVesting: {
        amountPerPeriod: int(locked.amount_per_period),
        cliffDurationFromMigrationTime: int(locked.cliff_duration_from_migration_time),
        frequency: int(locked.frequency),
        numberOfPeriod: int(locked.number_of_period),
        cliffUnlockAmount: int(locked.cliff_unlock_amount),
      },
      preMigrationTokenSupply: int(d.pre_migration_token_supply),
      postMigrationTokenSupply: int(d.post_migration_token_supply),
      migratedCollectFeeMode: small(d.migrated_collect_fee_mode),
      migratedDynamicFee: small(d.migrated_dynamic_fee),
      migratedPoolFeeBps: small(d.migrated_pool_fee_bps),
      migratedPoolBaseFeeMode: small(d.migrated_pool_base_fee_mode),
      enableFirstSwapWithMinFee: small(d.enable_first_swap_with_min_fee),
      migratedCompoundingFeeBps: small(d.migrated_compounding_fee_bps),
      poolCreationFee: int(d.pool_creation_fee),
      migratedPoolBaseFeeBytes: toHex(Uint8Array.from(arr(d.migrated_pool_base_fee_bytes, 16).map(small))),
      sqrtStartPrice: int(d.sqrt_start_price),
      curve,
    };
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (
      readAddress(data, 8) !== state.quoteMint ||
      view.getBigUint64(264, true) !== state.migrationQuoteThreshold ||
      u128(view, 392) !== state.sqrtStartPrice
    ) {
      throw new Error('pool config offset mismatch');
    }
    return state;
  });
}

export function decodeDbcVirtualPool(snapshot: AccountSnapshot): Decoded<DbcVirtualPoolState> {
  return decodeAccount(snapshot, DBC_PROGRAM, ACCOUNT_LAYOUTS.dbcVirtualPool, dbcCoder, (decoded, data) => {
    const d = rec(decoded.pool_state);
    const progress = MIGRATION_PROGRESS[small(d.migration_progress)];
    if (progress === undefined) throw new Error('unknown migration_progress');
    const isMigrated = small(d.is_migrated);
    if (isMigrated > 1) throw new Error('invalid is_migrated');
    const state: DbcVirtualPoolState = {
      config: key(d.config),
      creator: key(d.creator),
      baseMint: key(d.base_mint),
      baseVault: key(d.base_vault),
      quoteVault: key(d.quote_vault),
      baseReserve: int(d.base_reserve),
      quoteReserve: int(d.quote_reserve),
      sqrtPrice: int(d.sqrt_price),
      activationPoint: int(d.activation_point),
      isMigrated: isMigrated === 1,
      migrationProgress: progress,
      finishCurveTimestamp: int(d.finish_curve_timestamp),
    };
    if (readAddress(data, 72) !== state.config || readAddress(data, 200) !== state.quoteVault) {
      throw new Error('virtual pool offset mismatch');
    }
    return state;
  });
}

export function decodeDammV2Config(snapshot: AccountSnapshot): Decoded<DammV2ConfigState> {
  return decodeAccount(snapshot, DAMM_V2_PROGRAM, ACCOUNT_LAYOUTS.dammV2Config, dammCoder, (d, data) => {
    const fees = rec(d.pool_fees);
    const state: DammV2ConfigState = {
      vaultConfigKey: key(d.vault_config_key),
      poolCreatorAuthority: key(d.pool_creator_authority),
      baseFee: baseFeeInfo(rec(fees.base_fee).data, true),
      protocolFeePercent: small(fees.protocol_fee_percent),
      referralFeePercent: small(fees.referral_fee_percent),
      compoundingFeeBps: small(fees.compounding_fee_bps),
      dynamicFee: dammDynamicFee(rec(fees.dynamic_fee)),
      activationType: small(d.activation_type),
      collectFeeMode: small(d.collect_fee_mode),
      configType: small(d.config_type),
      sqrtMinPrice: int(d.sqrt_min_price),
      sqrtMaxPrice: int(d.sqrt_max_price),
    };
    if (readAddress(data, 40) !== state.poolCreatorAuthority) throw new Error('config offset mismatch');
    return state;
  });
}

export function decodeDammV2Pool(snapshot: AccountSnapshot): Decoded<DammV2PoolState> {
  return decodeAccount(snapshot, DAMM_V2_PROGRAM, ACCOUNT_LAYOUTS.dammV2Pool, dammCoder, (d, data) => {
    const fees = rec(d.pool_fees);
    const baseFeeStruct = rec(fees.base_fee);
    const structPaddingZero = int(baseFeeStruct.padding_1) === 0n;
    const baseFee = baseFeeInfo(rec(baseFeeStruct.base_fee_info).data, structPaddingZero);
    const state: DammV2PoolState = {
      tokenAMint: key(d.token_a_mint),
      tokenBMint: key(d.token_b_mint),
      tokenAVault: key(d.token_a_vault),
      tokenBVault: key(d.token_b_vault),
      liquidity: int(d.liquidity),
      permanentLockLiquidity: int(d.permanent_lock_liquidity),
      sqrtPrice: int(d.sqrt_price),
      poolStatus: small(d.pool_status),
      collectFeeMode: small(d.collect_fee_mode),
      poolType: small(d.pool_type),
      activationPoint: int(d.activation_point),
      baseFee,
      protocolFeePercent: small(fees.protocol_fee_percent),
      referralFeePercent: small(fees.referral_fee_percent),
      compoundingFeeBps: small(fees.compounding_fee_bps),
      dynamicFee: dammDynamicFee(rec(fees.dynamic_fee)),
    };
    if (
      readAddress(data, 168) !== state.tokenAMint ||
      readAddress(data, 200) !== state.tokenBMint ||
      toHex(data.subarray(8, 40)) !== baseFee.rawHex
    ) {
      throw new Error('pool offset mismatch');
    }
    return state;
  });
}

export function anchorAccountSizes(): Record<keyof typeof ACCOUNT_LAYOUTS, number> {
  return {
    dbcPoolConfig: dbcCoder.size('PoolConfig'),
    dbcVirtualPool: dbcCoder.size('VirtualPool'),
    dammV2Config: dammCoder.size('Config'),
    dammV2Pool: dammCoder.size('Pool'),
  };
}

type Layout = Readonly<{ name: string; size: number; discriminator: readonly number[] }>;

function decodeAccount<T>(
  snapshot: AccountSnapshot,
  owner: Address,
  layout: Layout,
  coder: BorshAccountsCoder,
  map: (decoded: Record<string, unknown>, data: Uint8Array) => T,
): Decoded<T> {
  const base = { address: snapshot.address, contextSlot: snapshot.contextSlot };
  const account = snapshot.account;
  if (account === null) return { ...base, ok: false, failure: 'account-missing' };
  if (account.owner !== owner) return { ...base, ok: false, failure: 'wrong-owner' };
  if (account.data.length !== layout.size) return { ...base, ok: false, failure: 'wrong-size' };
  if (!bytesEqual(account.data.subarray(0, 8), Uint8Array.from(layout.discriminator))) {
    return { ...base, ok: false, failure: 'wrong-discriminator' };
  }
  try {
    const decoded = rec(coder.decode(layout.name, Buffer.from(account.data)));
    return { ...base, ok: true, state: map(decoded, account.data) };
  } catch {
    return { ...base, ok: false, failure: 'malformed' };
  }
}

function vestingInfo(value: unknown): LiquidityVestingInfoState {
  const v = rec(value);
  return {
    isInitialized: small(v.is_initialized),
    vestingPercentage: small(v.vesting_percentage),
    bpsPerPeriod: small(v.bps_per_period),
    numberOfPeriods: small(v.number_of_periods),
    frequency: small(v.frequency),
    cliffDurationFromMigrationTime: small(v.cliff_duration_from_migration_time),
  };
}

function dammDynamicFee(d: Record<string, unknown>): DammV2DynamicFeeState {
  const optional = (v: unknown) => (v === undefined ? 0n : int(v));
  return {
    initialized: small(d.initialized),
    maxVolatilityAccumulator: small(d.max_volatility_accumulator),
    variableFeeControl: small(d.variable_fee_control),
    binStep: small(d.bin_step),
    filterPeriod: small(d.filter_period),
    decayPeriod: small(d.decay_period),
    reductionFactor: small(d.reduction_factor),
    binStepU128: int(d.bin_step_u128),
    lastUpdateTimestamp: optional(d.last_update_timestamp),
    sqrtPriceReference: optional(d.sqrt_price_reference),
    volatilityAccumulator: optional(d.volatility_accumulator),
    volatilityReference: optional(d.volatility_reference),
  };
}

function baseFeeInfo(value: unknown, structPaddingZero: boolean): DammV2BaseFeeState {
  const bytes = Uint8Array.from(arr(value, 32).map(small));
  const view = new DataView(bytes.buffer);
  return {
    cliffFeeNumerator: view.getBigUint64(0, true),
    baseFeeMode: view.getUint8(8),
    numberOfPeriod: view.getUint16(14, true),
    periodFrequency: view.getBigUint64(16, true),
    reductionFactor: view.getBigUint64(24, true),
    paddingZero: structPaddingZero && bytes.subarray(9, 14).every((b) => b === 0),
    rawHex: toHex(bytes),
  };
}

function u128(view: DataView, offset: number): bigint {
  return view.getBigUint64(offset, true) | (view.getBigUint64(offset + 8, true) << 64n);
}

function rec(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) throw new Error('expected a decoded struct');
  return value as Record<string, unknown>;
}

function arr(value: unknown, length: number): unknown[] {
  if (!Array.isArray(value) || value.length !== length) throw new Error(`expected an array of ${length}`);
  return value;
}

function key(value: unknown): Address {
  const toBase58 = (value as { toBase58?: unknown } | null)?.toBase58;
  if (typeof toBase58 !== 'function') throw new Error('expected a public key');
  return address(toBase58.call(value) as string);
}

function int(value: unknown): bigint {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'object' && value !== null && 'toArrayLike' in value) return BigInt(String(value));
  throw new Error('expected an integer');
}

function small(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new Error('expected a small integer');
  return value;
}
