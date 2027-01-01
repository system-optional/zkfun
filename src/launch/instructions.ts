import {
  AccountRole,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from '@solana/kit';

import { SPL_TOKEN_PROGRAM } from '../chain/constants';
import { ASSOCIATED_TOKEN_PROGRAM, COMPUTE_BUDGET_PROGRAM, LAUNCH_MEMO_PREFIX, MEMO_PROGRAM, SYSTEM_PROGRAM } from './constants';

const TRANSFER_CHECKED = 12;
const SET_COMPUTE_UNIT_LIMIT = 2;
const SET_COMPUTE_UNIT_PRICE = 3;
const SYSTEM_TRANSFER = 2;

export async function associatedTokenAddress(owner: Address, mint: Address, tokenProgram: Address = SPL_TOKEN_PROGRAM): Promise<Address> {
  const encoder = getAddressEncoder();
  const [ata] = await getProgramDerivedAddress({
    programAddress: ASSOCIATED_TOKEN_PROGRAM,
    seeds: [encoder.encode(owner), encoder.encode(tokenProgram), encoder.encode(mint)],
  });
  return ata;
}

export function transferCheckedInstruction(
  params: Readonly<{ source: Address; mint: Address; destination: Address; authority: Address; amount: bigint; decimals: number }>,
): Instruction {
  const data = new Uint8Array(10);
  data[0] = TRANSFER_CHECKED;
  new DataView(data.buffer).setBigUint64(1, params.amount, true);
  data[9] = params.decimals;
  return {
    programAddress: SPL_TOKEN_PROGRAM,
    accounts: [
      { address: params.source, role: AccountRole.WRITABLE },
      { address: params.mint, role: AccountRole.READONLY },
      { address: params.destination, role: AccountRole.WRITABLE },
      { address: params.authority, role: AccountRole.READONLY_SIGNER },
    ],
    data,
  };
}

export function decodeTransferChecked(data: Uint8Array): Readonly<{ amount: bigint; decimals: number }> | null {
  if (data.length !== 10 || data[0] !== TRANSFER_CHECKED) return null;
  return { amount: new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(1, true), decimals: data[9]! };
}

export function launchMemoText(recordSha256: string): string {
  if (!/^[0-9a-f]{64}$/.test(recordSha256)) throw new Error('launch record hash must be 64 lowercase hex characters');
  const bytes = Uint8Array.from(recordSha256.match(/../g)!, (h) => parseInt(h, 16));
  return `${LAUNCH_MEMO_PREFIX}${btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

export function memoInstruction(text: string): Instruction {
  return { programAddress: MEMO_PROGRAM, accounts: [], data: new TextEncoder().encode(text) };
}

export function computeUnitLimitInstruction(units: number): Instruction {
  const data = new Uint8Array(5);
  data[0] = SET_COMPUTE_UNIT_LIMIT;
  new DataView(data.buffer).setUint32(1, units, true);
  return { programAddress: COMPUTE_BUDGET_PROGRAM, accounts: [], data };
}

export function decodeComputeBudget(
  data: Uint8Array,
): Readonly<{ kind: 'unit-limit'; units: number } | { kind: 'unit-price'; microLamports: bigint }> | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length === 5 && data[0] === SET_COMPUTE_UNIT_LIMIT) return { kind: 'unit-limit', units: view.getUint32(1, true) };
  if (data.length === 9 && data[0] === SET_COMPUTE_UNIT_PRICE) return { kind: 'unit-price', microLamports: view.getBigUint64(1, true) };
  return null;
}

export function systemTransferInstruction(from: Address, to: Address, lamports: bigint): Instruction {
  const data = new Uint8Array(12);
  const view = new DataView(data.buffer);
  view.setUint32(0, SYSTEM_TRANSFER, true);
  view.setBigUint64(4, lamports, true);
  return {
    programAddress: SYSTEM_PROGRAM,
    accounts: [
      { address: from, role: AccountRole.WRITABLE_SIGNER },
      { address: to, role: AccountRole.WRITABLE },
    ],
    data,
  };
}

export function decodeSystemTransfer(data: Uint8Array): bigint | null {
  if (data.length !== 12) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return view.getUint32(0, true) === SYSTEM_TRANSFER ? view.getBigUint64(4, true) : null;
}
