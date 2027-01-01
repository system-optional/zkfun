import type { Address, Base64EncodedWireTransaction } from '@solana/kit';
import { priorityFeeLamports } from '../chain/compute-budget';
import { LAUNCH_COMPUTE_UNIT_LIMIT } from './constants';

import type { StorageQuote, TurboClient } from '../arweave/turbo';
import type { ReadOnlyChain } from '../chain/rpc';
import type { GraduationChain } from '../graduation/rpc';

export const LAMPORTS_PER_SIGNATURE = 5_000n;
export const LAUNCH_SIGNATURES = 2n;
export const LAUNCH_NETWORK_FEE_ESTIMATE_LAMPORTS = LAMPORTS_PER_SIGNATURE * LAUNCH_SIGNATURES + priorityFeeLamports(LAUNCH_COMPUTE_UNIT_LIMIT);

export type LaunchSolCost = Readonly<{
  totalLamports: bigint | null;
  networkFeeLamports: bigint;
  networkFeeFromRpc: boolean;
  rentLamports: bigint | null;
}>;

export async function estimateLaunchSolCost(
  deps: Readonly<{ readChain: Pick<ReadOnlyChain, 'getAccounts'>; graduation: Pick<GraduationChain, 'simulateWithAccounts' | 'getFeeForMessage'> }>,
  plan: Readonly<{ creator: Address; unsignedWireBase64: Base64EncodedWireTransaction; transaction: Readonly<{ messageBytes: ArrayLike<number> }> }>,
): Promise<LaunchSolCost> {
  const [[before], simulation, fee] = await Promise.all([
    deps.readChain.getAccounts([plan.creator]),
    deps.graduation.simulateWithAccounts(plan.unsignedWireBase64, [plan.creator]),
    (async () => {
      let binary = '';
      for (let i = 0; i < plan.transaction.messageBytes.length; i++) binary += String.fromCharCode(plan.transaction.messageBytes[i]!);
      return deps.graduation.getFeeForMessage(btoa(binary)).catch(() => null);
    })(),
  ]);
  const networkFeeLamports = fee ?? LAUNCH_NETWORK_FEE_ESTIMATE_LAMPORTS;
  const pre = before?.account?.lamports ?? null;
  const post = simulation.err === null ? (simulation.lamports[0] ?? null) : null;
  const total = pre !== null && post !== null && pre >= post ? pre - post : null;
  return {
    totalLamports: total,
    networkFeeLamports,
    networkFeeFromRpc: fee !== null,
    rentLamports: total !== null && total >= networkFeeLamports ? total - networkFeeLamports : null,
  };
}

const SOL_SAMPLE = 1_000_000_000n;

export async function storageCostLamports(turbo: Pick<TurboClient, 'wincForLamports'>, quote: StorageQuote): Promise<bigint> {
  if (quote.totalWinc === 0n) return 0n;
  const wincPerSol = await turbo.wincForLamports(SOL_SAMPLE);
  if (wincPerSol <= 0n) throw new Error('Turbo returned no storage rate');
  return (quote.totalWinc * SOL_SAMPLE + wincPerSol - 1n) / wincPerSol;
}

export const LAUNCH_ACCOUNTS: readonly (readonly [string, number])[] = [
  ['Token mint', 82],
  ['Bonding-curve pool', 424],
  ['Token vault', 165],
  ['Wrapped-ZEC vault', 165],
  ['Token metadata', 607],
];
export const RENT_LAMPORTS_PER_BYTE = 2_575n;
const ACCOUNT_STORAGE_OVERHEAD = 128n;
export const rentExemptLamports = (size: number): bigint => (BigInt(size) + ACCOUNT_STORAGE_OVERHEAD) * RENT_LAMPORTS_PER_BYTE;
export const ESTIMATED_LAUNCH_RENT_LAMPORTS: bigint = LAUNCH_ACCOUNTS.reduce((sum, [, size]) => sum + rentExemptLamports(size), 0n);
export const METAPLEX_METADATA_FEE_LAMPORTS = 10_000_000n;

export function splitSimulatedRent(rentAndFeesLamports: bigint): Readonly<{ rentLamports: bigint; metaplexFeeLamports: bigint }> {
  return rentAndFeesLamports >= METAPLEX_METADATA_FEE_LAMPORTS
    ? { rentLamports: rentAndFeesLamports - METAPLEX_METADATA_FEE_LAMPORTS, metaplexFeeLamports: METAPLEX_METADATA_FEE_LAMPORTS }
    : { rentLamports: rentAndFeesLamports, metaplexFeeLamports: 0n };
}

export const DATA_ITEM_OVERHEAD_BYTES = 2_048;
