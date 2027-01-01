import type { Address } from '@solana/kit';

import {
  decodeDammV2Pool,
  decodeDbcPoolConfig,
  decodeDbcVirtualPool,
  type DammV2PoolState,
  type DbcPoolConfigState,
  type DbcVirtualPoolState,
  type MeteoraAccountFailure,
} from '../meteora';
import { OracleReadError, oracleReaderFor, type OracleReader } from '../launch/orca-updates';
import type { OracleSelection } from '../oracle/orca';
import { readAddress } from './bytes';
import type { LaunchChain } from './launch-rpc';
import { SPL_TOKEN_PROGRAM, WRAPPED_ZEC_MINT } from './constants';
import { AllRpcProvidersFailed, getAccount, type ReadOnlyChain } from './rpc';
import type { AccountSnapshot } from './types';
import { verifyWrappedZecMint, type ZecMintVerification } from './zec-mint';

export async function readWrappedZecMint(chain: ReadOnlyChain): Promise<ZecMintVerification> {
  return verifyWrappedZecMint(await getAccount(chain, WRAPPED_ZEC_MINT));
}

export async function readOracleSelection(
  chain: LaunchChain,
  reader: OracleReader = oracleReaderFor(chain),
): Promise<OracleSelection | Readonly<{ status: 'unavailable'; detail: string }>> {
  try {
    return (await reader.read()).selection;
  } catch (error) {
    if (error instanceof AllRpcProvidersFailed || error instanceof OracleReadError) return { status: 'unavailable', detail: error.message };
    throw error;
  }
}

export type InspectionFailure =
  | `pool-${MeteoraAccountFailure}`
  | `config-${MeteoraAccountFailure}`
  | 'wrong-quote-mint'
  | 'config-mismatch'
  | 'quote-vault-mismatch'
  | 'wrong-config-address';

type Inspection<T> =
  | Readonly<{ ok: true; recognition: 'non-official'; address: Address } & T>
  | Readonly<{ ok: false; recognition: 'non-official'; address: Address; failures: readonly InspectionFailure[] }>;

export type DbcConfigInspection = Inspection<{ config: DbcPoolConfigState }>;
export type DbcPoolInspection = Inspection<{ pool: DbcVirtualPoolState; config: DbcPoolConfigState }>;
export type DammV2PoolInspection = Inspection<{ pool: DammV2PoolState }>;

const fail = (address: Address, failures: InspectionFailure[]) =>
  ({ ok: false, recognition: 'non-official', address, failures }) as const;

export function inspectDbcConfig(snapshot: AccountSnapshot): DbcConfigInspection {
  const decoded = decodeDbcPoolConfig(snapshot);
  if (!decoded.ok) return fail(snapshot.address, [`config-${decoded.failure}`]);
  if (decoded.state.quoteMint !== WRAPPED_ZEC_MINT) return fail(snapshot.address, ['wrong-quote-mint']);
  return { ok: true, recognition: 'non-official', address: snapshot.address, config: decoded.state };
}

export function inspectDbcPool(
  poolSnapshot: AccountSnapshot,
  configSnapshot: AccountSnapshot,
  quoteVaultSnapshot: AccountSnapshot,
  options: Readonly<{ expectedConfig?: Address }> = {},
): DbcPoolInspection {
  const address = poolSnapshot.address;
  const pool = decodeDbcVirtualPool(poolSnapshot);
  if (!pool.ok) return fail(address, [`pool-${pool.failure}`]);
  const failures: InspectionFailure[] = [];
  if (pool.state.config !== configSnapshot.address) failures.push('config-mismatch');
  if (options.expectedConfig !== undefined && pool.state.config !== options.expectedConfig) {
    failures.push('wrong-config-address');
  }
  const config = inspectDbcConfig(configSnapshot);
  if (!config.ok) failures.push(...config.failures);
  if (quoteVaultSnapshot.address !== pool.state.quoteVault || !isTokenAccountForMint(quoteVaultSnapshot, WRAPPED_ZEC_MINT)) {
    failures.push('quote-vault-mismatch');
  }
  if (failures.length > 0 || !config.ok) return fail(address, failures);
  return { ok: true, recognition: 'non-official', address, pool: pool.state, config: config.config };
}

export function inspectDammV2Pool(snapshot: AccountSnapshot): DammV2PoolInspection {
  const decoded = decodeDammV2Pool(snapshot);
  if (!decoded.ok) return fail(snapshot.address, [`pool-${decoded.failure}`]);
  if (decoded.state.tokenBMint !== WRAPPED_ZEC_MINT) return fail(snapshot.address, ['wrong-quote-mint']);
  return { ok: true, recognition: 'non-official', address: snapshot.address, pool: decoded.state };
}

export async function readDbcConfigInspection(chain: ReadOnlyChain, configAddress: Address): Promise<DbcConfigInspection> {
  return inspectDbcConfig(await getAccount(chain, configAddress));
}

export async function readDbcPoolSnapshots(
  chain: ReadOnlyChain,
  poolAddress: Address,
): Promise<
  | Readonly<{ ok: false; pool: AccountSnapshot; failure: InspectionFailure }>
  | Readonly<{ ok: true; pool: AccountSnapshot; config: AccountSnapshot; quoteVault: AccountSnapshot }>
> {
  const first = await getAccount(chain, poolAddress);
  const pool = decodeDbcVirtualPool(first);
  if (!pool.ok) return { ok: false, pool: first, failure: `pool-${pool.failure}` };
  const [poolSnapshot, configSnapshot, vaultSnapshot] = await chain.getAccounts([
    poolAddress,
    pool.state.config,
    pool.state.quoteVault,
  ]);
  return { ok: true, pool: poolSnapshot!, config: configSnapshot!, quoteVault: vaultSnapshot! };
}

export async function readDbcPoolInspection(
  chain: ReadOnlyChain,
  poolAddress: Address,
  options: Readonly<{ expectedConfig?: Address }> = {},
): Promise<DbcPoolInspection> {
  const snapshots = await readDbcPoolSnapshots(chain, poolAddress);
  if (!snapshots.ok) return fail(poolAddress, [snapshots.failure]);
  return inspectDbcPool(snapshots.pool, snapshots.config, snapshots.quoteVault, options);
}

export async function readDammV2PoolInspection(chain: ReadOnlyChain, poolAddress: Address): Promise<DammV2PoolInspection> {
  return inspectDammV2Pool(await getAccount(chain, poolAddress));
}

export function isTokenAccountForMint(snapshot: AccountSnapshot, mint: Address): boolean {
  const account = snapshot.account;
  return (
    account !== null &&
    account.owner === SPL_TOKEN_PROGRAM &&
    account.data.length === 165 &&
    readAddress(account.data, 0) === mint
  );
}
