import { BN } from '@coral-xyz/anchor';
import { DynamicBondingCurveIdl, PoolService, SwapMode } from '@meteora-ag/dynamic-bonding-curve-sdk';
import { AccountRole, type Address, type Instruction } from '@solana/kit';
import { Connection, PublicKey, type TransactionInstruction } from '@solana/web3.js';
import { Buffer } from 'buffer';

import { bytesEqual } from '../chain/bytes';
import { DBC_PROGRAM } from '../chain/constants';
import { ACCOUNT_LAYOUTS } from './accounts';
import { toAddress, toPublicKey } from './convert';

const OFFLINE_CONNECTION = new Connection('http://offline.invalid');
const U64_MAX = 2n ** 64n - 1n;

export type DbcTradeDirection = 'buy' | 'sell';
export type DbcSwapMode = 0 | 1;
export const DBC_SWAP_MODE_EXACT_IN: DbcSwapMode = SwapMode.ExactIn as DbcSwapMode;
export const DBC_SWAP_MODE_PARTIAL_FILL: DbcSwapMode = SwapMode.PartialFill as DbcSwapMode;

type SdkVirtualPool = Parameters<PoolService['swapQuote2']>[0]['virtualPool'];
type SdkPoolConfig = Parameters<PoolService['swapQuote2']>[0]['config'];
type SdkSnapshot = { virtualPool: SdkVirtualPool; poolConfigState: SdkPoolConfig };
type TokenAccounts = Readonly<{ inputMint: Address; outputMint: Address; inputTokenAccount: Address; outputTokenAccount: Address }>;

class SnapshotPoolService extends PoolService {
  constructor(
    private readonly snapshot: SdkSnapshot | null = null,
    private readonly tokenAccounts: TokenAccounts | null = null,
  ) {
    super(OFFLINE_CONNECTION, 'finalized');
  }

  protected override async getPoolWithConfig(): Promise<SdkSnapshot> {
    if (this.snapshot === null) throw new Error('no pool snapshot');
    return this.snapshot;
  }

  protected override async prepareTokenAccounts(_owner: PublicKey, _payer: PublicKey, tokenAMint: PublicKey, tokenBMint: PublicKey) {
    const t = this.tokenAccounts;
    if (t === null || toAddress(tokenAMint) !== t.inputMint || toAddress(tokenBMint) !== t.outputMint) {
      throw new Error('SDK requested token accounts for unexpected mints');
    }
    return { ataTokenA: toPublicKey(t.inputTokenAccount), ataTokenB: toPublicKey(t.outputTokenAccount), instructions: [] };
  }
}

const decoderService = new SnapshotPoolService();

function decodeSnapshot(poolData: Uint8Array, configData: Uint8Array): SdkSnapshot {
  const pool = ACCOUNT_LAYOUTS.dbcVirtualPool;
  const config = ACCOUNT_LAYOUTS.dbcPoolConfig;
  if (poolData.length !== pool.size || !bytesEqual(poolData.subarray(0, 8), Uint8Array.from(pool.discriminator))) throw new Error('not a DBC VirtualPool');
  if (configData.length !== config.size || !bytesEqual(configData.subarray(0, 8), Uint8Array.from(config.discriminator))) throw new Error('not a DBC PoolConfig');
  const coder = decoderService.program.coder.accounts;
  return {
    virtualPool: coder.decode('virtualPool', Buffer.from(poolData)) as SdkVirtualPool,
    poolConfigState: coder.decode('poolConfig', Buffer.from(configData)) as SdkPoolConfig,
  };
}

const bn = (value: bigint) => new BN(value.toString());
const big = (value: { toString(): string }) => BigInt(value.toString());

export type DbcSwapQuote = Readonly<{
  direction: DbcTradeDirection;
  swapMode: DbcSwapMode;
  amountIn: bigint;
  includedFeeInputAmount: bigint;
  excludedFeeInputAmount: bigint;
  amountLeft: bigint;
  outputAmount: bigint;
  minimumAmountOut: bigint;
  currentSqrtPrice: bigint;
  nextSqrtPrice: bigint;
  tradingFee: bigint;
  protocolFee: bigint;
  referralFee: bigint;
}>;

export function quoteDbcSwap(
  params: Readonly<{ poolData: Uint8Array; configData: Uint8Array; direction: DbcTradeDirection; amountIn: bigint; slippageBps: number; currentPoint: bigint }>,
): DbcSwapQuote {
  if (params.amountIn <= 0n || params.amountIn > U64_MAX) throw new RangeError('amountIn must be between 1 and u64::MAX');
  if (!Number.isInteger(params.slippageBps) || params.slippageBps < 1 || params.slippageBps >= 10_000) throw new RangeError('slippageBps must be 1-9999');
  const { virtualPool, poolConfigState } = decodeSnapshot(params.poolData, params.configData);
  const swapMode = params.direction === 'buy' ? DBC_SWAP_MODE_PARTIAL_FILL : DBC_SWAP_MODE_EXACT_IN;
  const common = {
    virtualPool,
    config: poolConfigState,
    swapBaseForQuote: params.direction === 'sell',
    hasReferral: false,
    eligibleForFirstSwapWithMinFee: false,
    currentPoint: bn(params.currentPoint),
    slippageBps: params.slippageBps,
  };
  const r =
    swapMode === DBC_SWAP_MODE_PARTIAL_FILL
      ? decoderService.swapQuote2({ ...common, swapMode: SwapMode.PartialFill, amountIn: bn(params.amountIn) })
      : decoderService.swapQuote2({ ...common, swapMode: SwapMode.ExactIn, amountIn: bn(params.amountIn) });
  if (r.minimumAmountOut === undefined) throw new Error('SDK quote has no minimum output');
  return {
    direction: params.direction,
    swapMode,
    amountIn: params.amountIn,
    includedFeeInputAmount: big(r.includedFeeInputAmount),
    excludedFeeInputAmount: big(r.excludedFeeInputAmount),
    amountLeft: big(r.amountLeft),
    outputAmount: big(r.outputAmount),
    minimumAmountOut: big(r.minimumAmountOut),
    currentSqrtPrice: big(virtualPool.poolState.sqrtPrice),
    nextSqrtPrice: big(r.nextSqrtPrice),
    tradingFee: big(r.tradingFee),
    protocolFee: big(r.protocolFee),
    referralFee: big(r.referralFee),
  };
}

export async function buildDbcSwapInstruction(
  params: Readonly<{
    pool: Address;
    poolData: Uint8Array;
    configData: Uint8Array;
    owner: Address;
    direction: DbcTradeDirection;
    swapMode: DbcSwapMode;
    amountIn: bigint;
    minimumAmountOut: bigint;
    inputTokenAccount: Address;
    outputTokenAccount: Address;
  }>,
): Promise<Instruction> {
  if (params.amountIn <= 0n || params.amountIn > U64_MAX || params.minimumAmountOut <= 0n || params.minimumAmountOut > U64_MAX) {
    throw new RangeError('swap amounts must be between 1 and u64::MAX');
  }
  const snapshot = decodeSnapshot(params.poolData, params.configData);
  const baseMint = toAddress(snapshot.virtualPool.poolState.baseMint);
  const quoteMint = toAddress(snapshot.poolConfigState.quoteMint);
  const sell = params.direction === 'sell';
  const service = new SnapshotPoolService(snapshot, {
    inputMint: sell ? baseMint : quoteMint,
    outputMint: sell ? quoteMint : baseMint,
    inputTokenAccount: params.inputTokenAccount,
    outputTokenAccount: params.outputTokenAccount,
  });
  const common = { owner: toPublicKey(params.owner), pool: toPublicKey(params.pool), swapBaseForQuote: sell, referralTokenAccount: null };
  const tx =
    params.swapMode === DBC_SWAP_MODE_PARTIAL_FILL
      ? await service.swap2({ ...common, swapMode: SwapMode.PartialFill, amountIn: bn(params.amountIn), minimumAmountOut: bn(params.minimumAmountOut) })
      : await service.swap2({ ...common, swapMode: SwapMode.ExactIn, amountIn: bn(params.amountIn), minimumAmountOut: bn(params.minimumAmountOut) });
  if (tx.instructions.length !== 1) throw new Error(`expected one DBC swap instruction, got ${tx.instructions.length}`);
  return toKitInstruction(tx.instructions[0]!);
}

function toKitInstruction(ix: TransactionInstruction): Instruction {
  return {
    programAddress: toAddress(ix.programId),
    accounts: ix.keys.map((key) => ({
      address: toAddress(key.pubkey),
      role: key.isSigner
        ? key.isWritable
          ? AccountRole.WRITABLE_SIGNER
          : AccountRole.READONLY_SIGNER
        : key.isWritable
          ? AccountRole.WRITABLE
          : AccountRole.READONLY,
    })),
    data: Uint8Array.from(ix.data),
  };
}

type IdlInstruction = { name: string; discriminator: number[]; accounts: { name: string }[] };
const SWAP2 = (DynamicBondingCurveIdl as unknown as { instructions: IdlInstruction[] }).instructions.find((ix) => ix.name === 'swap2');
if (!SWAP2) throw new Error('DBC IDL has no swap2');
const SWAP2_DISCRIMINATOR = Uint8Array.from(SWAP2.discriminator);
const SWAP2_ACCOUNTS = SWAP2.accounts.map((a) => a.name);

export type DecodedDbcSwap2 = Readonly<{
  amount0: bigint;
  amount1: bigint;
  swapMode: number;
  accounts: Readonly<Record<string, Address>>;
  remainingAccounts: readonly Address[];
}>;

export function decodeDbcSwap2Instruction(programAddress: Address, accounts: readonly Address[], data: Uint8Array): DecodedDbcSwap2 | null {
  if (programAddress !== DBC_PROGRAM || data.length !== 25 || !bytesEqual(data.subarray(0, 8), SWAP2_DISCRIMINATOR)) return null;
  if (accounts.length < SWAP2_ACCOUNTS.length) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const named: Record<string, Address> = {};
  SWAP2_ACCOUNTS.forEach((name, i) => (named[name] = accounts[i]!));
  return {
    amount0: view.getBigUint64(8, true),
    amount1: view.getBigUint64(16, true),
    swapMode: data[24]!,
    accounts: named,
    remainingAccounts: accounts.slice(SWAP2_ACCOUNTS.length),
  };
}

const IDL_ERRORS = (DynamicBondingCurveIdl as unknown as { errors?: { code: number; name: string }[] }).errors ?? [];

export function dbcProgramErrorName(code: number): string | null {
  return IDL_ERRORS.find((e) => e.code === code)?.name ?? null;
}

export type DbcPoolAccounting = Readonly<{
  baseReserve: bigint;
  quoteReserve: bigint;
  sqrtPrice: bigint;
  protocolBaseFee: bigint;
  protocolQuoteFee: bigint;
  partnerBaseFee: bigint;
  partnerQuoteFee: bigint;
  creatorBaseFee: bigint;
  creatorQuoteFee: bigint;
}>;

export function decodeDbcPoolAccounting(poolData: Uint8Array, configData: Uint8Array): DbcPoolAccounting {
  const s = decodeSnapshot(poolData, configData).virtualPool.poolState as unknown as Record<string, { toString(): string }>;
  const field = (name: string) => {
    const value = s[name];
    if (value === undefined) throw new Error(`VirtualPool has no ${name}`);
    return big(value);
  };
  return {
    baseReserve: field('baseReserve'),
    quoteReserve: field('quoteReserve'),
    sqrtPrice: field('sqrtPrice'),
    protocolBaseFee: field('protocolBaseFee'),
    protocolQuoteFee: field('protocolQuoteFee'),
    partnerBaseFee: field('partnerBaseFee'),
    partnerQuoteFee: field('partnerQuoteFee'),
    creatorBaseFee: field('creatorBaseFee'),
    creatorQuoteFee: field('creatorQuoteFee'),
  };
}

export type DbcPoolMetrics = Readonly<{
  totalProtocolBaseFee: bigint;
  totalProtocolQuoteFee: bigint;
  totalTradingBaseFee: bigint;
  totalTradingQuoteFee: bigint;
}>;

export function decodeDbcPoolMetrics(poolData: Uint8Array, configData: Uint8Array): DbcPoolMetrics {
  const s = decodeSnapshot(poolData, configData).virtualPool.poolState as unknown as { metrics?: Record<string, { toString(): string } | undefined> };
  const metrics = s.metrics;
  if (metrics === undefined) throw new Error('VirtualPool has no metrics');
  const field = (name: string) => {
    const value = metrics[name];
    if (value === undefined) throw new Error(`PoolMetrics has no ${name}`);
    return big(value);
  };
  return {
    totalProtocolBaseFee: field('totalProtocolBaseFee'),
    totalProtocolQuoteFee: field('totalProtocolQuoteFee'),
    totalTradingBaseFee: field('totalTradingBaseFee'),
    totalTradingQuoteFee: field('totalTradingQuoteFee'),
  };
}
