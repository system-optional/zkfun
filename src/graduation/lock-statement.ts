import { MAX_ROUNDING_UNLOCKED_LIQUIDITY } from './constants';

export type LockStatement = Readonly<{
  exact: boolean;
  headline: string;
  qualifier: string;
  technical: string;
  residueLiquidity: bigint;
  aboveBound: boolean;
}>;

export function lockStatement(migratedLiquidity: bigint, lockedLiquidity: bigint): LockStatement {
  const residueLiquidity = migratedLiquidity > lockedLiquidity ? migratedLiquidity - lockedLiquidity : 0n;
  const aboveBound = residueLiquidity > MAX_ROUNDING_UNLOCKED_LIQUIDITY;
  if (aboveBound) {
    return {
      exact: false,
      residueLiquidity,
      aboveBound,
      headline: 'Lock not verified',
      qualifier: `${residueLiquidity.toString()} raw liquidity units of migrated principal are not permanently locked, which is more than Meteora's rounding can explain.`,
      technical: `Unlocked migrated liquidity ${residueLiquidity.toString()} raw units exceeds the upstream rounding bound of ${MAX_ROUNDING_UNLOCKED_LIQUIDITY.toString()}.`,
    };
  }
  if (residueLiquidity === 0n) {
    return {
      exact: true,
      residueLiquidity,
      aboveBound,
      headline: 'Permanently locked',
      qualifier: 'Migrated liquidity is permanently locked. Nobody can withdraw the migrated principal: not the creator, not zkfun, not the migration caller.',
      technical: 'Exact raw-unit lock: YES — permanently locked liquidity equals migrated liquidity, raw unit for raw unit.',
    };
  }
  return {
    exact: false,
    residueLiquidity,
    aboveBound,
    headline: 'Permanently locked',
    qualifier:
      'Migrated principal is permanently locked: not the creator, not zkfun, not the migration caller can withdraw it. Meteora’s integer rounding left a one-unit remainder that is worth less than one token atom and cannot unlock the migrated principal.',
    technical: `Meteora rounding residue: ${residueLiquidity.toString()} raw liquidity unit on the creator fee-right position — origin: Meteora floors the 80% and 20% permanent locks separately. Standalone withdrawal: 0 base atoms and 0 wrapped ZEC atoms at any price. No access to the locked principal. Security classification: bounded rounding residue.`,
  };
}
