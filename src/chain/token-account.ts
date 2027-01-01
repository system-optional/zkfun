import type { Address } from '@solana/kit';

import { readAddress, readU64 } from './bytes';
import { SPL_TOKEN_PROGRAM } from './constants';
import type { AccountSnapshot } from './types';

export type TokenAccountState = Readonly<{ mint: Address; owner: Address; amount: bigint; frozen: boolean }>;

export function decodeTokenAccount(snapshot: AccountSnapshot): TokenAccountState | null {
  const account = snapshot.account;
  if (account === null || account.owner !== SPL_TOKEN_PROGRAM || account.data.length !== 165) return null;
  const state = account.data[108];
  if (state !== 1 && state !== 2) return null;
  return { mint: readAddress(account.data, 0), owner: readAddress(account.data, 32), amount: readU64(account.data, 64), frozen: state === 2 };
}
