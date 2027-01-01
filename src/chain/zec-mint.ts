import type { Address } from '@solana/kit';

import { readAddress, readU32, readU64, readU8 } from './bytes';
import { SPL_TOKEN_PROGRAM, WRAPPED_ZEC_DECIMALS, WRAPPED_ZEC_MINT } from './constants';
import type { AccountSnapshot } from './types';

export const SPL_MINT_LENGTH = 82;

export type SplMint = Readonly<{
  mintAuthority: Address | null;
  supply: bigint;
  decimals: number;
  isInitialized: boolean;
  freezeAuthority: Address | null;
}>;

export type ZecMintFailure =
  | 'wrong-address'
  | 'account-missing'
  | 'wrong-owner'
  | 'malformed'
  | 'not-initialized'
  | 'wrong-decimals'
  | 'freeze-authority-present';

export type ZecMintRisk = 'active-mint-authority';

export type ZecMintVerification =
  | Readonly<{
      ok: true;
      mint: Address;
      contextSlot: bigint;
      decimals: number;
      supply: bigint;
      mintAuthority: Address | null;
      risks: readonly ZecMintRisk[];
    }>
  | Readonly<{ ok: false; mint: Address; contextSlot: bigint; failures: readonly ZecMintFailure[] }>;

export function decodeSplMint(data: Uint8Array): SplMint {
  if (data.length !== SPL_MINT_LENGTH) throw new Error(`mint length ${data.length} != ${SPL_MINT_LENGTH}`);
  const initialized = readU8(data, 45);
  if (initialized > 1) throw new Error(`invalid is_initialized byte ${initialized}`);
  return {
    mintAuthority: readCOptionAddress(data, 0),
    supply: readU64(data, 36),
    decimals: readU8(data, 44),
    isInitialized: initialized === 1,
    freezeAuthority: readCOptionAddress(data, 46),
  };
}

export function verifyWrappedZecMint(snapshot: AccountSnapshot): ZecMintVerification {
  const base = { mint: snapshot.address, contextSlot: snapshot.contextSlot };
  const failures: ZecMintFailure[] = [];
  if (snapshot.address !== WRAPPED_ZEC_MINT) failures.push('wrong-address');
  const account = snapshot.account;
  if (account === null) return { ...base, ok: false, failures: [...failures, 'account-missing'] };
  if (account.owner !== SPL_TOKEN_PROGRAM) failures.push('wrong-owner');

  let mint: SplMint;
  try {
    mint = decodeSplMint(account.data);
  } catch {
    return { ...base, ok: false, failures: [...failures, 'malformed'] };
  }
  if (!mint.isInitialized) failures.push('not-initialized');
  if (mint.decimals !== WRAPPED_ZEC_DECIMALS) failures.push('wrong-decimals');
  if (mint.freezeAuthority !== null) failures.push('freeze-authority-present');
  if (failures.length > 0) return { ...base, ok: false, failures };

  return {
    ...base,
    ok: true,
    decimals: mint.decimals,
    supply: mint.supply,
    mintAuthority: mint.mintAuthority,
    risks: mint.mintAuthority !== null ? ['active-mint-authority'] : [],
  };
}

function readCOptionAddress(data: Uint8Array, offset: number): Address | null {
  const tag = readU32(data, offset);
  if (tag === 0) return null;
  if (tag === 1) return readAddress(data, offset + 4);
  throw new Error(`invalid COption tag ${tag} at offset ${offset}`);
}
