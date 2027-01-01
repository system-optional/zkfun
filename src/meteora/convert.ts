import { address, type Address } from '@solana/kit';
import { PublicKey } from '@solana/web3.js';

export function toPublicKey(value: Address): PublicKey {
  return new PublicKey(value);
}

export function toAddress(value: PublicKey): Address {
  return address(value.toBase58());
}
