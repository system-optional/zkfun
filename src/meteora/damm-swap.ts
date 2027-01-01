import { BN } from '@coral-xyz/anchor';
import { CpAmm, CpAmmIdl, SwapMode } from '@meteora-ag/cp-amm-sdk';
import { deriveDammV2EventAuthority, deriveDammV2TokenVaultAddress } from '@meteora-ag/dynamic-bonding-curve-sdk';
import { AccountRole, getAddressDecoder, type Address, type Instruction } from '@solana/kit';
import { Connection, PublicKey, type TransactionInstruction } from '@solana/web3.js';
import { Buffer } from 'buffer';

import { bytesEqual } from '../chain/bytes';
import { DAMM_V2_PROGRAM, SPL_TOKEN_PROGRAM } from '../chain/constants';
import { ACCOUNT_LAYOUTS } from './accounts';
import { toAddress, toPublicKey } from './convert';

const OFFLINE_CONNECTION = new Connection('http://offline.invalid');
const U64_MAX = 2n ** 64n - 1n;

export type DammTradeDirection = 'buy' | 'sell';
export const DAMM_SWAP_MODE_EXACT_IN = SwapMode.ExactIn as number;
const RATE_LIMITER_BASE_FEE_MODE = 2;

type IdlItem = { name: string; discriminator: number[]; accounts?: { name: string }[] };
const IDL = CpAmmIdl as unknown as { instructions: IdlItem[]; events?: IdlItem[] };
const idlItem = (list: readonly IdlItem[] | undefined, name: string) => {
  const item = list?.find((x) => x.name === name);
  if (!item || item.discriminator.length !== 8) throw new Error(`DAMM v2 IDL has no ${name}`);
  return item;
};
const SWAP2 = idlItem(IDL.instructions, 'swap2');
const SWAP2_DISCRIMINATOR = Uint8Array.from(SWAP2.discriminator);
export const DAMM_SWAP2_ACCOUNTS: readonly string[] = (SWAP2.accounts ?? []).map((a) => a.name);
const SWAP_INSTRUCTIONS = (['swap', 'swap2'] as const).map((name) => {
  const item = idlItem(IDL.instructions, name);
  const accounts = (item.accounts ?? []).map((a) => a.name);
  const pool = accounts.indexOf('pool');
  const payer = accounts.indexOf('payer');
  if (pool < 0 || payer < 0) throw new Error(`DAMM v2 IDL ${name} has no pool/payer account`);
  return { discriminator: Uint8Array.from(item.discriminator), pool, payer };
});

const EVENT_CPI_TAG = Uint8Array.from([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);
const EVT_SWAP2 = Uint8Array.from(idlItem(IDL.events, 'EvtSwap2').discriminator);
export const DAMM_SWAP2_EVENT_LENGTH = 196;

export const DAMM_V2_EVENT_AUTHORITY: Address = toAddress(deriveDammV2EventAuthority());

export function deriveDammV2TokenVaults(pool: Address, tokenAMint: Address, tokenBMint: Address): Readonly<{ tokenAVault: Address; tokenBVault: Address }> {
  const p = toPublicKey(pool);
  return { tokenAVault: toAddress(deriveDammV2TokenVaultAddress(p, toPublicKey(tokenAMint))), tokenBVault: toAddress(deriveDammV2TokenVaultAddress(p, toPublicKey(tokenBMint))) };
}

const bn = (value: bigint) => new BN(value.toString());
const big = (value: { toString(): string }) => BigInt(value.toString());

type SdkPoolState = Parameters<CpAmm['getQuote2']>[0]['poolState'];
type SdkProgram = { coder: { accounts: { decode(name: string, data: Buffer): unknown } } };
const sdk = new CpAmm(OFFLINE_CONNECTION);
const program = () => (sdk as unknown as { _program: SdkProgram })._program;

function decodePoolState(poolData: Uint8Array): SdkPoolState {
  const layout = ACCOUNT_LAYOUTS.dammV2Pool;
  if (poolData.length !== layout.size || !bytesEqual(poolData.subarray(0, 8), Uint8Array.from(layout.discriminator))) throw new Error('not a DAMM v2 Pool');
  return program().coder.accounts.decode('pool', Buffer.from(poolData)) as SdkPoolState;
}

function baseFeeMode(state: SdkPoolState): number {
  const data = (state as unknown as { poolFees: { baseFee: { baseFeeInfo: { data: number[] | Uint8Array } } } }).poolFees.baseFee.baseFeeInfo.data;
  return Buffer.from(data).readUInt8(8);
}

export type DammSwapQuote = Readonly<{
  direction: DammTradeDirection;
  amountIn: bigint;
  includedFeeInputAmount: bigint;
  excludedFeeInputAmount: bigint;
  amountLeft: bigint;
  outputAmount: bigint;
  minimumAmountOut: bigint;
  currentSqrtPrice: bigint;
  nextSqrtPrice: bigint;
  claimingFee: bigint;
  protocolFee: bigint;
  compoundingFee: bigint;
  referralFee: bigint;
  currentPoint: bigint;
}>;

export function dammV2ActivationType(poolData: Uint8Array): number {
  return Number((decodePoolState(poolData) as unknown as { activationType: number }).activationType);
}

export function quoteDammV2Swap(
  params: Readonly<{ poolData: Uint8Array; direction: DammTradeDirection; amountIn: bigint; slippageBps: number; currentPoint: bigint; tokenADecimals: number; tokenBDecimals: number }>,
): DammSwapQuote {
  if (params.amountIn <= 0n || params.amountIn > U64_MAX) throw new RangeError('amountIn must be between 1 and u64::MAX');
  if (!Number.isInteger(params.slippageBps) || params.slippageBps < 1 || params.slippageBps >= 10_000) throw new RangeError('slippageBps must be 1-9999');
  const poolState = decodePoolState(params.poolData);
  if (baseFeeMode(poolState) === RATE_LIMITER_BASE_FEE_MODE) throw new Error('rate-limiter base fee pools are not supported');
  const sell = params.direction === 'sell';
  const r = sdk.getQuote2({
    inputTokenMint: sell ? poolState.tokenAMint : poolState.tokenBMint,
    slippage: params.slippageBps,
    currentPoint: bn(params.currentPoint),
    poolState,
    tokenADecimal: params.tokenADecimals,
    tokenBDecimal: params.tokenBDecimals,
    hasReferral: false,
    swapMode: SwapMode.ExactIn,
    amountIn: bn(params.amountIn),
  });
  if (r.minimumAmountOut === undefined) throw new Error('SDK quote has no minimum output');
  return {
    direction: params.direction,
    amountIn: params.amountIn,
    includedFeeInputAmount: big(r.includedFeeInputAmount),
    excludedFeeInputAmount: big(r.excludedFeeInputAmount),
    amountLeft: big(r.amountLeft),
    outputAmount: big(r.outputAmount),
    minimumAmountOut: big(r.minimumAmountOut),
    currentSqrtPrice: big(poolState.sqrtPrice),
    nextSqrtPrice: big(r.nextSqrtPrice),
    claimingFee: big(r.claimingFee),
    protocolFee: big(r.protocolFee),
    compoundingFee: big(r.compoundingFee),
    referralFee: big(r.referralFee),
    currentPoint: params.currentPoint,
  };
}

export async function buildDammV2SwapInstruction(
  params: Readonly<{
    pool: Address;
    poolData: Uint8Array;
    owner: Address;
    direction: DammTradeDirection;
    amountIn: bigint;
    minimumAmountOut: bigint;
    inputTokenAccount: Address;
    outputTokenAccount: Address;
  }>,
): Promise<Instruction> {
  if (params.amountIn <= 0n || params.amountIn > U64_MAX || params.minimumAmountOut <= 0n || params.minimumAmountOut > U64_MAX) {
    throw new RangeError('swap amounts must be between 1 and u64::MAX');
  }
  const poolState = decodePoolState(params.poolData);
  if (baseFeeMode(poolState) === RATE_LIMITER_BASE_FEE_MODE) throw new Error('rate-limiter base fee pools are not supported');
  const sell = params.direction === 'sell';
  const inputMint = sell ? poolState.tokenAMint : poolState.tokenBMint;
  const outputMint = sell ? poolState.tokenBMint : poolState.tokenAMint;
  const service = new CpAmm(OFFLINE_CONNECTION);
  (service as unknown as { prepareTokenAccounts: (p: { tokenAMint: PublicKey; tokenBMint: PublicKey }) => Promise<unknown> }).prepareTokenAccounts = async (p) => {
    if (!p.tokenAMint.equals(inputMint) || !p.tokenBMint.equals(outputMint)) throw new Error('SDK requested token accounts for unexpected mints');
    return { tokenAAta: toPublicKey(params.inputTokenAccount), tokenBAta: toPublicKey(params.outputTokenAccount), instructions: [] };
  };
  const tx = await service.swap2({
    payer: toPublicKey(params.owner),
    pool: toPublicKey(params.pool),
    inputTokenMint: inputMint,
    outputTokenMint: outputMint,
    tokenAMint: poolState.tokenAMint,
    tokenBMint: poolState.tokenBMint,
    tokenAVault: poolState.tokenAVault,
    tokenBVault: poolState.tokenBVault,
    tokenAProgram: toPublicKey(SPL_TOKEN_PROGRAM),
    tokenBProgram: toPublicKey(SPL_TOKEN_PROGRAM),
    referralTokenAccount: null,
    poolState,
    swapMode: SwapMode.ExactIn,
    amountIn: bn(params.amountIn),
    minimumAmountOut: bn(params.minimumAmountOut),
  });
  if (tx.instructions.length !== 1) throw new Error(`expected one DAMM v2 swap instruction, got ${tx.instructions.length}`);
  return toKitInstruction(tx.instructions[0]!);
}

function toKitInstruction(ix: TransactionInstruction): Instruction {
  return {
    programAddress: toAddress(ix.programId),
    accounts: ix.keys.map((key) => ({
      address: toAddress(key.pubkey),
      role: key.isSigner ? (key.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : key.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
    })),
    data: Uint8Array.from(ix.data),
  };
}

export type DecodedDammSwap2 = Readonly<{
  amount0: bigint;
  amount1: bigint;
  swapMode: number;
  accounts: Readonly<Record<string, Address>>;
  remainingAccounts: readonly Address[];
}>;

export function decodeDammV2Swap2Instruction(programAddress: Address, accounts: readonly Address[], data: Uint8Array): DecodedDammSwap2 | null {
  if (programAddress !== DAMM_V2_PROGRAM || data.length !== 25 || !bytesEqual(data.subarray(0, 8), SWAP2_DISCRIMINATOR)) return null;
  if (accounts.length < DAMM_SWAP2_ACCOUNTS.length) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const named: Record<string, Address> = {};
  DAMM_SWAP2_ACCOUNTS.forEach((name, i) => (named[name] = accounts[i]!));
  return { amount0: view.getBigUint64(8, true), amount1: view.getBigUint64(16, true), swapMode: data[24]!, accounts: named, remainingAccounts: accounts.slice(DAMM_SWAP2_ACCOUNTS.length) };
}

export type DammSwap2Event = Readonly<{
  pool: Address;
  direction: 'buy' | 'sell';
  collectFeeMode: number;
  hasReferral: boolean;
  amount0: bigint;
  amount1: bigint;
  swapMode: number;
  includedFeeInputAmount: bigint;
  excludedFeeInputAmount: bigint;
  amountLeft: bigint;
  outputAmount: bigint;
  nextSqrtPrice: bigint;
  claimingFee: bigint;
  protocolFee: bigint;
  compoundingFee: bigint;
  referralFee: bigint;
  includedTransferFeeAmountIn: bigint;
  includedTransferFeeAmountOut: bigint;
  excludedTransferFeeAmountOut: bigint;
  currentTimestamp: bigint;
  reserveAAmount: bigint;
  reserveBAmount: bigint;
}>;

export function decodeDammV2SwapEvent(programAddress: Address, accounts: readonly Address[], data: Uint8Array): DammSwap2Event | null {
  if (programAddress !== DAMM_V2_PROGRAM || accounts.length !== 1 || accounts[0] !== DAMM_V2_EVENT_AUTHORITY) return null;
  if (data.length !== DAMM_SWAP2_EVENT_LENGTH || !bytesEqual(data.subarray(0, 8), EVENT_CPI_TAG) || !bytesEqual(data.subarray(8, 16), EVT_SWAP2)) return null;
  const direction = data[48]!;
  const collectFeeMode = data[49]!;
  const referral = data[50]!;
  const swapMode = data[67]!;
  if ((direction !== 0 && direction !== 1) || collectFeeMode > 2 || (referral !== 0 && referral !== 1) || swapMode > 2) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u64 = (offset: number) => view.getBigUint64(offset, true);
  return {
    pool: getAddressDecoder().decode(data.subarray(16, 48)),
    direction: direction === 1 ? 'buy' : 'sell',
    collectFeeMode,
    hasReferral: referral === 1,
    amount0: u64(51),
    amount1: u64(59),
    swapMode,
    includedFeeInputAmount: u64(68),
    excludedFeeInputAmount: u64(76),
    amountLeft: u64(84),
    outputAmount: u64(92),
    nextSqrtPrice: u64(100) + (u64(108) << 64n),
    claimingFee: u64(116),
    protocolFee: u64(124),
    compoundingFee: u64(132),
    referralFee: u64(140),
    includedTransferFeeAmountIn: u64(148),
    includedTransferFeeAmountOut: u64(156),
    excludedTransferFeeAmountOut: u64(164),
    currentTimestamp: u64(172),
    reserveAAmount: u64(180),
    reserveBAmount: u64(188),
  };
}

export function decodeDammV2SwapTrader(programAddress: Address, accounts: readonly Address[], data: Uint8Array): Readonly<{ pool: Address; payer: Address }> | null {
  if (programAddress !== DAMM_V2_PROGRAM || data.length < 8) return null;
  for (const ix of SWAP_INSTRUCTIONS) {
    if (!bytesEqual(data.subarray(0, 8), ix.discriminator)) continue;
    const pool = accounts[ix.pool];
    const payer = accounts[ix.payer];
    return pool !== undefined && payer !== undefined ? { pool, payer } : null;
  }
  return null;
}

