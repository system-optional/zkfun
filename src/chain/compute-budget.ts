import type { Address, Instruction } from '@solana/kit';

import { COMPUTE_BUDGET_PROGRAM } from '../launch/constants';
import { computeUnitLimitInstruction, decodeComputeBudget } from '../launch/instructions';

export const COMPUTE_UNIT_PRICE_MICRO_LAMPORTS = 50_000n;

export const DBC_TRADE_COMPUTE_UNITS = 200_000;
export const DAMM_TRADE_COMPUTE_UNITS = 200_000;
export const CLAIM_BASE_COMPUTE_UNITS = 50_000;
export const CLAIM_PER_CLAIM_COMPUTE_UNITS = 200_000;
export const MAX_COMPUTE_UNITS = 1_400_000;
export const STORAGE_TOPUP_COMPUTE_UNITS = 20_000;

export function claimComputeUnits(claims: number): number {
  return Math.min(MAX_COMPUTE_UNITS, CLAIM_BASE_COMPUTE_UNITS + CLAIM_PER_CLAIM_COMPUTE_UNITS * Math.max(1, claims));
}

export function computeUnitPriceInstruction(microLamports: bigint): Instruction {
  const data = new Uint8Array(9);
  data[0] = 3;
  new DataView(data.buffer).setBigUint64(1, microLamports, true);
  return { programAddress: COMPUTE_BUDGET_PROGRAM, accounts: [], data };
}

export const WALLET_BUDGET_INSTRUCTIONS = 2;

export function walletComputeBudget(units: number): Instruction[] {
  return [computeUnitLimitInstruction(units), computeUnitPriceInstruction(COMPUTE_UNIT_PRICE_MICRO_LAMPORTS)];
}

export function priorityFeeLamports(units: number): bigint {
  return (BigInt(units) * COMPUTE_UNIT_PRICE_MICRO_LAMPORTS + 999_999n) / 1_000_000n;
}

export function splitWalletComputeBudget<T extends Readonly<{ program: Address | undefined; accounts: readonly (Address | undefined)[]; data: ArrayLike<number> }>>(
  instructions: readonly T[],
  units: number,
): Readonly<{ rest: readonly T[]; failures: readonly string[] }> {
  const [limit, price] = instructions;
  const failures: string[] = [];
  const budgetOf = (ix: T | undefined) => (ix?.program === COMPUTE_BUDGET_PROGRAM && ix.accounts.length === 0 ? decodeComputeBudget(Uint8Array.from(ix.data)) : null);
  const l = budgetOf(limit);
  const p = budgetOf(price);
  const limitOk = l?.kind === 'unit-limit' && l.units === units;
  const priceOk = p?.kind === 'unit-price' && p.microLamports === COMPUTE_UNIT_PRICE_MICRO_LAMPORTS;
  if (!limitOk) failures.push('compute-unit-limit');
  if (!priceOk) failures.push('compute-unit-price');
  const rest = limit?.program === COMPUTE_BUDGET_PROGRAM && price?.program === COMPUTE_BUDGET_PROGRAM ? instructions.slice(2) : instructions;
  if (rest.some((ix) => ix.program === COMPUTE_BUDGET_PROGRAM)) failures.push('extra-compute-budget-instruction');
  return { rest, failures };
}
