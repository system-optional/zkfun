import { getAddressEncoder, getProgramDerivedAddress, type Address } from '@solana/kit';

import { METAPLEX_TOKEN_METADATA_PROGRAM, SYSTEM_PROGRAM } from '../launch/constants';
import { readAddress } from './bytes';
import type { AccountSnapshot } from './types';

export type TokenMetadataState = Readonly<{
  updateAuthority: Address;
  mint: Address;
  name: string;
  symbol: string;
  uri: string;
  sellerFeeBasisPoints: number;
  hasCreators: boolean;
  isMutable: boolean;
  immutable: boolean;
}>;

export async function deriveTokenMetadataAddress(mint: Address): Promise<Address> {
  const encoder = getAddressEncoder();
  const [pda] = await getProgramDerivedAddress({
    programAddress: METAPLEX_TOKEN_METADATA_PROGRAM,
    seeds: ['metadata', encoder.encode(METAPLEX_TOKEN_METADATA_PROGRAM), encoder.encode(mint)],
  });
  return pda;
}

export function decodeTokenMetadata(snapshot: AccountSnapshot): TokenMetadataState | null {
  const account = snapshot.account;
  if (account === null || account.owner !== METAPLEX_TOKEN_METADATA_PROGRAM) return null;
  const data = account.data;
  if (data.length < 1 + 32 + 32 + 12 || data[0] !== 4) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let offset = 65;
  try {
    const str = () => {
      const n = view.getUint32(offset, true);
      offset += 4;
      if (offset + n > data.length) throw new Error('truncated');
      const value = decoder.decode(data.subarray(offset, offset + n)).replace(/\0+$/, '');
      offset += n;
      return value;
    };
    const name = str();
    const symbol = str();
    const uri = str();
    const sellerFeeBasisPoints = view.getUint16(offset, true);
    offset += 2;
    const hasCreators = data[offset++] === 1;
    if (hasCreators) offset += 4 + view.getUint32(offset, true) * 34;
    offset += 1;
    const mutableByte = data[offset];
    if (mutableByte !== 0 && mutableByte !== 1) return null;
    const updateAuthority = readAddress(data, 1);
    return {
      updateAuthority,
      mint: readAddress(data, 33),
      name,
      symbol,
      uri,
      sellerFeeBasisPoints,
      hasCreators,
      isMutable: mutableByte === 1,
      immutable: mutableByte === 0 || updateAuthority === SYSTEM_PROGRAM,
    };
  } catch {
    return null;
  }
}
