import { DynamicBondingCurveIdl, deriveDbcEventAuthority } from '@meteora-ag/dynamic-bonding-curve-sdk';
import { getAddressDecoder, type Address } from '@solana/kit';

import { bytesEqual } from '../chain/bytes';
import { DBC_PROGRAM } from '../chain/constants';
import { toAddress } from './convert';

type IdlItem = { name: string; discriminator: number[]; accounts?: { name: string }[] };
const IDL = DynamicBondingCurveIdl as unknown as { events?: IdlItem[]; instructions: IdlItem[] };

function idlItem(list: readonly IdlItem[] | undefined, name: string): IdlItem {
  const item = list?.find((x) => x.name === name);
  if (!item || item.discriminator.length !== 8) throw new Error(`DBC IDL has no ${name}`);
  return item;
}

const EVENT_CPI_TAG = Uint8Array.from([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);
const EVT_SWAP2 = Uint8Array.from(idlItem(IDL.events, 'EvtSwap2').discriminator);
export const DBC_SWAP2_EVENT_LENGTH = 195;

export const DBC_EVENT_AUTHORITY: Address = toAddress(deriveDbcEventAuthority());

const SWAP_INSTRUCTIONS = (['swap', 'swap2'] as const).map((name) => {
  const item = idlItem(IDL.instructions, name);
  const accounts = (item.accounts ?? []).map((a) => a.name);
  const pool = accounts.indexOf('pool');
  const payer = accounts.indexOf('payer');
  if (pool < 0 || payer < 0) throw new Error(`DBC IDL ${name} has no pool/payer account`);
  return { discriminator: Uint8Array.from(item.discriminator), pool, payer };
});

export type DbcSwap2Event = Readonly<{
  pool: Address;
  config: Address;
  direction: 'buy' | 'sell';
  hasReferral: boolean;
  amount0: bigint;
  amount1: bigint;
  swapMode: number;
  includedFeeInputAmount: bigint;
  excludedFeeInputAmount: bigint;
  amountLeft: bigint;
  outputAmount: bigint;
  nextSqrtPrice: bigint;
  tradingFee: bigint;
  protocolFee: bigint;
  referralFee: bigint;
  quoteReserveAmount: bigint;
  migrationThreshold: bigint;
  currentTimestamp: bigint;
}>;

export function decodeDbcSwap2Event(programAddress: Address, accounts: readonly Address[], data: Uint8Array): DbcSwap2Event | null {
  if (programAddress !== DBC_PROGRAM || accounts.length !== 1 || accounts[0] !== DBC_EVENT_AUTHORITY) return null;
  if (data.length !== DBC_SWAP2_EVENT_LENGTH || !bytesEqual(data.subarray(0, 8), EVENT_CPI_TAG) || !bytesEqual(data.subarray(8, 16), EVT_SWAP2)) return null;
  const direction = data[80]!;
  const referral = data[81]!;
  const swapMode = data[98]!;
  if ((direction !== 0 && direction !== 1) || (referral !== 0 && referral !== 1) || swapMode > 2) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u64 = (offset: number) => view.getBigUint64(offset, true);
  const addresses = getAddressDecoder();
  return {
    pool: addresses.decode(data.subarray(16, 48)),
    config: addresses.decode(data.subarray(48, 80)),
    direction: direction === 1 ? 'buy' : 'sell',
    hasReferral: referral === 1,
    amount0: u64(82),
    amount1: u64(90),
    swapMode,
    includedFeeInputAmount: u64(99),
    excludedFeeInputAmount: u64(107),
    amountLeft: u64(115),
    outputAmount: u64(123),
    nextSqrtPrice: u64(131) + (u64(139) << 64n),
    tradingFee: u64(147),
    protocolFee: u64(155),
    referralFee: u64(163),
    quoteReserveAmount: u64(171),
    migrationThreshold: u64(179),
    currentTimestamp: u64(187),
  };
}

export function decodeDbcSwapTrader(programAddress: Address, accounts: readonly Address[], data: Uint8Array): Readonly<{ pool: Address; payer: Address }> | null {
  if (programAddress !== DBC_PROGRAM || data.length < 8) return null;
  for (const ix of SWAP_INSTRUCTIONS) {
    if (!bytesEqual(data.subarray(0, 8), ix.discriminator)) continue;
    const pool = accounts[ix.pool];
    const payer = accounts[ix.payer];
    return pool !== undefined && payer !== undefined ? { pool, payer } : null;
  }
  return null;
}
