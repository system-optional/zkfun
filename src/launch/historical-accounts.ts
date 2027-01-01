import type { Address } from '@solana/kit';

import { digest } from '../arweave/ans104';
import { bytesEqual, toHex } from '../chain/bytes';
import type { RawAccount } from '../chain/types';

export type AccountStateEvidence =
  | Readonly<{ exists: false }>
  | Readonly<{ exists: true; owner: Address; executable: boolean; dataLength: number; dataSha256: string }>;

export type HistoricalAccountResult =
  | Readonly<{ available: true; account: RawAccount | null }>
  | Readonly<{ available: false; reason: string }>;

export interface HistoricalAccountSource {
  readonly label: string;
  getAccountAtSlot(address: Address, slot: bigint): Promise<HistoricalAccountResult>;
}

export async function accountStateEvidence(account: RawAccount | null): Promise<AccountStateEvidence> {
  if (account === null) return { exists: false };
  return {
    exists: true,
    owner: account.owner,
    executable: account.executable,
    dataLength: account.data.length,
    dataSha256: toHex(await digest('SHA-256', account.data)),
  };
}

export async function matchesAccountState(evidence: AccountStateEvidence, account: RawAccount | null): Promise<boolean> {
  const actual = await accountStateEvidence(account);
  if (!evidence.exists || !actual.exists) return evidence.exists === actual.exists;
  return (
    evidence.owner === actual.owner &&
    evidence.executable === actual.executable &&
    evidence.dataLength === actual.dataLength &&
    bytesEqual(new TextEncoder().encode(evidence.dataSha256), new TextEncoder().encode(actual.dataSha256))
  );
}
