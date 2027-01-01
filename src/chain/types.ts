import type { Address } from '@solana/kit';

export type RawAccount = Readonly<{
  owner: Address;
  lamports: bigint;
  executable: boolean;
  data: Uint8Array;
}>;

export type AccountSnapshot = Readonly<{
  address: Address;
  contextSlot: bigint;
  contextBlockTime: bigint;
  account: RawAccount | null;
}>;
