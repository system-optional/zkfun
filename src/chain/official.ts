import { getAddressEncoder, getProgramDerivedAddress, type Address } from '@solana/kit';

import {
  decodeDammV2Config,
  decodeDammV2Pool,
  decodeDbcPoolConfig,
  decodeDbcVirtualPool,
  expectedZkfunDbcEconomics,
  flattenDbcEconomics,
  type DammV2BaseFeeState,
  type DammV2ConfigState,
  type DammV2DynamicFeeState,
  type DammV2PoolState,
  type DbcPoolConfigState,
  type DbcVirtualPoolState,
} from '../meteora';
import { findApprovedConfigByAddress, type ApprovedConfigRegistry } from '../policy/selector';
import { DAMM_V2_CUSTOMIZABLE_CONFIG, DAMM_V2_PROGRAM, DBC_POOL_AUTHORITY, WRAPPED_ZEC_MINT } from './constants';
import { isTokenAccountForMint, readDbcPoolSnapshots } from './reads';
import { getAccount, type ReadOnlyChain } from './rpc';
import type { AccountSnapshot } from './types';

type Official<T> =
  | Readonly<{ official: true; address: Address } & T>
  | Readonly<{ official: false; address: Address; failures: readonly string[] }>;

const reject = (address: Address, failures: readonly string[]) => ({ official: false, address, failures }) as const;

export type OfficialDbcOptions = Readonly<{
  registry: ApprovedConfigRegistry;
  selectedThresholdAtoms: bigint;
}>;

export type OfficialDbcConfigResult = Official<{ thresholdAtoms: bigint; config: DbcPoolConfigState }>;

export function validateOfficialDbcConfig(snapshot: AccountSnapshot, options: OfficialDbcOptions): OfficialDbcConfigResult {
  const decoded = decodeDbcPoolConfig(snapshot);
  if (!decoded.ok) return reject(snapshot.address, [`config-${decoded.failure}`]);
  const config = decoded.state;
  const failures: string[] = [];

  const approved = findApprovedConfigByAddress(options.registry, snapshot.address);
  if (approved === null) failures.push('config-not-approved');
  if (config.quoteMint !== WRAPPED_ZEC_MINT) failures.push('wrong-quote-mint');
  if (approved === null) return reject(snapshot.address, failures);

  if (approved.thresholdAtoms !== options.selectedThresholdAtoms) failures.push('config-not-selected');
  if (config.migrationQuoteThreshold !== approved.thresholdAtoms) failures.push('threshold-mismatch');
  const expected = flattenDbcEconomics(expectedZkfunDbcEconomics(approved.thresholdAtoms));
  const actual = flattenDbcEconomics(config);
  for (const [field, value] of Object.entries(expected)) {
    if (field !== 'migrationQuoteThreshold' && actual[field] !== value) failures.push(`economic-mismatch:${field}`);
  }

  if (failures.length > 0) return reject(snapshot.address, failures);
  return { official: true, address: snapshot.address, thresholdAtoms: approved.thresholdAtoms, config };
}

export type OfficialDbcPoolResult = Official<{
  thresholdAtoms: bigint;
  pool: DbcVirtualPoolState;
  config: DbcPoolConfigState;
}>;

export function validateOfficialDbcPool(
  poolSnapshot: AccountSnapshot,
  configSnapshot: AccountSnapshot,
  quoteVaultSnapshot: AccountSnapshot,
  options: OfficialDbcOptions,
): OfficialDbcPoolResult {
  const address = poolSnapshot.address;
  const pool = decodeDbcVirtualPool(poolSnapshot);
  if (!pool.ok) return reject(address, [`pool-${pool.failure}`]);
  const failures: string[] = [];
  if (pool.state.config !== configSnapshot.address) failures.push('config-mismatch');
  const config = validateOfficialDbcConfig(configSnapshot, options);
  if (!config.official) failures.push(...config.failures);
  if (quoteVaultSnapshot.address !== pool.state.quoteVault || !isTokenAccountForMint(quoteVaultSnapshot, WRAPPED_ZEC_MINT)) {
    failures.push('quote-vault-mismatch');
  }
  if (failures.length > 0 || !config.official) return reject(address, failures);
  return { official: true, address, thresholdAtoms: config.thresholdAtoms, pool: pool.state, config: config.config };
}

export const OFFICIAL_DAMM_V2_POOL_TERMS = Object.freeze({
  poolType: 1,
  collectFeeMode: 1,
  baseFee: {
    cliffFeeNumerator: 5_000_000n,
    baseFeeMode: 0,
    numberOfPeriod: 0,
    periodFrequency: 0n,
    reductionFactor: 0n,
    paddingZero: true,
  },
  protocolFeePercent: 20,
  referralFeePercent: 20,
  compoundingFeeBps: 0,
});

export async function deriveOfficialDammV2PoolAddress(tokenAMint: Address, tokenBMint: Address = WRAPPED_ZEC_MINT): Promise<Address> {
  const encoder = getAddressEncoder();
  const a = encoder.encode(tokenAMint);
  const b = encoder.encode(tokenBMint);
  const [first, second] = compareBytes(a, b) > 0 ? [a, b] : [b, a];
  const [pda] = await getProgramDerivedAddress({
    programAddress: DAMM_V2_PROGRAM,
    seeds: ['pool', encoder.encode(DAMM_V2_CUSTOMIZABLE_CONFIG), first, second],
  });
  return pda;
}

export type OfficialDammV2ConfigResult = Official<{ config: DammV2ConfigState }>;

export function validateOfficialDammV2Config(snapshot: AccountSnapshot): OfficialDammV2ConfigResult {
  if (snapshot.address !== DAMM_V2_CUSTOMIZABLE_CONFIG) return reject(snapshot.address, ['wrong-config-address']);
  const decoded = decodeDammV2Config(snapshot);
  if (!decoded.ok) return reject(snapshot.address, [`config-${decoded.failure}`]);
  const c = decoded.state;
  const failures = [
    ...mismatches({
      configType: [c.configType, 1],
      poolCreatorAuthority: [c.poolCreatorAuthority, DBC_POOL_AUTHORITY],
      vaultConfigKey: [c.vaultConfigKey, '11111111111111111111111111111111'],
      protocolFeePercent: [c.protocolFeePercent, 0],
      referralFeePercent: [c.referralFeePercent, 0],
      compoundingFeeBps: [c.compoundingFeeBps, 0],
      collectFeeMode: [c.collectFeeMode, 0],
      activationType: [c.activationType, 0],
      sqrtMinPrice: [c.sqrtMinPrice, 0n],
      sqrtMaxPrice: [c.sqrtMaxPrice, 0n],
      ...baseFeeExpectations(c.baseFee, { cliffFeeNumerator: 0n, baseFeeMode: 0, numberOfPeriod: 0, periodFrequency: 0n, reductionFactor: 0n, paddingZero: true }),
      ...dynamicFeeOff(c.dynamicFee),
    }),
  ].map((field) => `config-mismatch:${field}`);
  if (failures.length > 0) return reject(snapshot.address, failures);
  return { official: true, address: snapshot.address, config: c };
}

export type OfficialDammV2PoolResult = Official<{ pool: DammV2PoolState }>;

export async function validateOfficialDammV2Pool(
  snapshot: AccountSnapshot,
  options: Readonly<{ expectedBaseMint?: Address }> = {},
): Promise<OfficialDammV2PoolResult> {
  const decoded = decodeDammV2Pool(snapshot);
  if (!decoded.ok) return reject(snapshot.address, [`pool-${decoded.failure}`]);
  const pool = decoded.state;
  const t = OFFICIAL_DAMM_V2_POOL_TERMS;
  const failures: string[] = [];
  if (pool.tokenBMint !== WRAPPED_ZEC_MINT) failures.push('wrong-quote-mint');
  if (options.expectedBaseMint !== undefined && pool.tokenAMint !== options.expectedBaseMint) failures.push('wrong-base-mint');
  failures.push(
    ...mismatches({
      poolType: [pool.poolType, t.poolType],
      collectFeeMode: [pool.collectFeeMode, t.collectFeeMode],
      protocolFeePercent: [pool.protocolFeePercent, t.protocolFeePercent],
      referralFeePercent: [pool.referralFeePercent, t.referralFeePercent],
      compoundingFeeBps: [pool.compoundingFeeBps, t.compoundingFeeBps],
      ...baseFeeExpectations(pool.baseFee, t.baseFee),
      ...dynamicFeeOff(pool.dynamicFee),
    }).map((field) => `term-mismatch:${field}`),
  );
  if (snapshot.address !== (await deriveOfficialDammV2PoolAddress(pool.tokenAMint, pool.tokenBMint))) {
    failures.push('not-customizable-config-pool');
  }
  if (failures.length > 0) return reject(snapshot.address, failures);
  return { official: true, address: snapshot.address, pool };
}

export async function readOfficialDbcConfig(chain: ReadOnlyChain, configAddress: Address, options: OfficialDbcOptions) {
  return validateOfficialDbcConfig(await getAccount(chain, configAddress), options);
}

export async function readOfficialDbcPool(
  chain: ReadOnlyChain,
  poolAddress: Address,
  options: OfficialDbcOptions,
): Promise<OfficialDbcPoolResult> {
  const snapshots = await readDbcPoolSnapshots(chain, poolAddress);
  if (!snapshots.ok) return reject(poolAddress, [snapshots.failure]);
  return validateOfficialDbcPool(snapshots.pool, snapshots.config, snapshots.quoteVault, options);
}

export async function readOfficialDammV2Config(chain: ReadOnlyChain): Promise<OfficialDammV2ConfigResult> {
  return validateOfficialDammV2Config(await getAccount(chain, DAMM_V2_CUSTOMIZABLE_CONFIG));
}

export async function readOfficialDammV2Pool(
  chain: ReadOnlyChain,
  poolAddress: Address,
  options: Readonly<{ expectedBaseMint?: Address }> = {},
): Promise<OfficialDammV2PoolResult> {
  return validateOfficialDammV2Pool(await getAccount(chain, poolAddress), options);
}

type Pair = readonly [actual: unknown, expected: unknown];

function mismatches(pairs: Record<string, Pair>): string[] {
  return Object.entries(pairs)
    .filter(([, [actual, expected]]) => actual !== expected)
    .map(([field]) => field);
}

function baseFeeExpectations(
  actual: DammV2BaseFeeState,
  expected: Omit<DammV2BaseFeeState, 'rawHex'>,
): Record<string, Pair> {
  return {
    'baseFee.cliffFeeNumerator': [actual.cliffFeeNumerator, expected.cliffFeeNumerator],
    'baseFee.baseFeeMode': [actual.baseFeeMode, expected.baseFeeMode],
    'baseFee.numberOfPeriod': [actual.numberOfPeriod, expected.numberOfPeriod],
    'baseFee.periodFrequency': [actual.periodFrequency, expected.periodFrequency],
    'baseFee.reductionFactor': [actual.reductionFactor, expected.reductionFactor],
    'baseFee.paddingZero': [actual.paddingZero, expected.paddingZero],
  };
}

function dynamicFeeOff(d: DammV2DynamicFeeState): Record<string, Pair> {
  return Object.fromEntries(
    Object.entries(d).map(([field, value]) => [`dynamicFee.${field}`, [value, typeof value === 'bigint' ? 0n : 0] as const]),
  );
}

function compareBytes(a: ArrayLike<number>, b: ArrayLike<number>): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i]! !== b[i]!) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}
