import type { Address, Signature } from '@solana/kit';

import { DBC_POOL_AUTHORITY, WRAPPED_ZEC_MINT } from '../chain/constants';
import { deriveOfficialDammV2PoolAddress, validateOfficialDammV2Pool } from '../chain/official';
import type { AccountSnapshot } from '../chain/types';
import { DAMM_TRADING_FEE_NUMERATOR } from '../graduation/constants';
import { isChainReadGraduationStatus, type GraduationStatus } from '../graduation/verify';
import { dammV2ActivationType, decodeDammV2PoolAccounting, deriveDammV2TokenVaults, type DammV2PoolAccounting } from '../meteora';
import { isVerifiedOfficialGate, type OfficialTradeGate } from '../trade/gate';

export type VerifiedDammMarket = Readonly<{
  baseMint: Address;
  dbcPool: Address;
  pool: Address;
  tokenAVault: Address;
  tokenBVault: Address;
  migratedLockedLiquidity: bigint;
  migratedLiquidity: bigint;
  feeRightPositions: Readonly<{ creator: Address; zkfun: Address }>;
  migration: Readonly<{ signature: Signature; slot: bigint; blockTime: bigint | null; initialSqrtPrice: bigint | null }>;
  curveCompletedAt: bigint | null;
  activationType: number;
  verifiedAtSlot: bigint;
}>;

export type DammMarketResolution =
  | Readonly<{ status: 'verified'; market: VerifiedDammMarket }>
  | Readonly<{ status: 'not-graduated'; phase: 'bonding' | 'migration-pending' }>
  | Readonly<{ status: 'verifying' | 'unavailable' | 'invalid'; detail: string }>;

const verifiedMarkets = new WeakSet<object>();

export function isVerifiedDammMarket(market: unknown): market is VerifiedDammMarket {
  return typeof market === 'object' && market !== null && verifiedMarkets.has(market);
}

export async function resolveDammMarket(gate: OfficialTradeGate, status: GraduationStatus | null): Promise<DammMarketResolution> {
  if (!isVerifiedOfficialGate(gate)) return { status: 'invalid', detail: 'The launch has not passed official verification in this session.' };
  if (status === null) return { status: 'verifying', detail: 'Graduation state not read yet.' };
  if (!isChainReadGraduationStatus(status)) return { status: 'invalid', detail: 'The graduation status was not read from chain in this session.' };
  if (status.phase === 'unavailable') return { status: 'unavailable', detail: status.detail };
  if (status.dbc.dbcPool !== gate.pool || status.dbc.dbcConfig !== gate.config) return { status: 'invalid', detail: 'The graduation status belongs to a different launch.' };
  if (status.phase === 'bonding' || status.phase === 'migration-pending') return { status: 'not-graduated', phase: status.phase };
  const e = status.evidence;
  if (e.status === 'unavailable') return { status: 'unavailable', detail: `Graduation evidence cannot be read right now (${e.unavailable.join(', ')}).` };
  if (e.status === 'invalid') return { status: 'invalid', detail: `Graduation evidence failed: ${e.failures.join(', ')}.` };
  const derived = await deriveOfficialDammV2PoolAddress(gate.baseMint, WRAPPED_ZEC_MINT);
  if (status.dammPool !== derived || e.dammPool !== derived) return { status: 'invalid', detail: 'The graduated pool is not the official derived DAMM v2 pool for this mint.' };
  if (e.pool === null || e.migration === null || e.positions === null) return { status: 'unavailable', detail: 'Graduation evidence is incomplete.' };
  const market: VerifiedDammMarket = Object.freeze({
    baseMint: gate.baseMint,
    dbcPool: gate.pool,
    pool: derived,
    ...deriveDammV2TokenVaults(derived, gate.baseMint, WRAPPED_ZEC_MINT),
    migratedLockedLiquidity: e.lockedLiquidity,
    migratedLiquidity: e.migratedLiquidity,
    feeRightPositions: Object.freeze({ creator: e.positions.creator.position, zkfun: e.positions.zkfun.position }),
    migration: Object.freeze({ signature: e.migration.signature, slot: e.migration.slot, blockTime: e.migration.blockTime, initialSqrtPrice: e.migration.initialSqrtPrice }),
    curveCompletedAt: status.dbc.finishCurveTimestamp,
    activationType: e.pool.activationType,
    verifiedAtSlot: e.contextSlot,
  });
  verifiedMarkets.add(market);
  return { status: 'verified', market };
}

export type DammPoolCheck =
  | Readonly<{ ok: true; accounting: DammV2PoolAccounting; data: Uint8Array; currentPoint: bigint }>
  | Readonly<{ ok: false; tradable: boolean; failures: readonly string[] }>;

export async function checkDammPoolState(snapshot: AccountSnapshot, market: VerifiedDammMarket): Promise<DammPoolCheck> {
  if (!isVerifiedDammMarket(market)) return { ok: false, tradable: false, failures: ['market-not-verified'] };
  if (snapshot.address !== market.pool) return { ok: false, tradable: false, failures: ['wrong-pool'] };
  const official = await validateOfficialDammV2Pool(snapshot, { expectedBaseMint: market.baseMint });
  if (!official.official) return { ok: false, tradable: false, failures: official.failures };
  const failures: string[] = [];
  const p = official.pool;
  if (p.baseFee.cliffFeeNumerator !== DAMM_TRADING_FEE_NUMERATOR) failures.push('fee-not-0.50%');
  if (p.tokenAVault !== market.tokenAVault || p.tokenBVault !== market.tokenBVault) failures.push('vaults-not-derived');
  const data = snapshot.account!.data;
  const accounting = decodeDammV2PoolAccounting(data);
  if (accounting.creator !== DBC_POOL_AUTHORITY) failures.push('pool-creator-not-dbc-authority');
  if (accounting.permanentLockLiquidity < market.migratedLockedLiquidity) failures.push('permanent-lock-below-migration');
  if (dammV2ActivationType(data) !== market.activationType) failures.push('activation-type-changed');
  if (failures.length > 0) return { ok: false, tradable: false, failures };
  const currentPoint = market.activationType === 1 ? snapshot.contextBlockTime : snapshot.contextSlot;
  if (accounting.poolStatus !== 0) return { ok: false, tradable: false, failures: ['pool-disabled'] };
  if (currentPoint < accounting.activationPoint) return { ok: false, tradable: false, failures: ['pool-not-activated'] };
  return { ok: true, accounting, data, currentPoint };
}
