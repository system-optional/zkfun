import type { Address, Signature } from '@solana/kit';

import type { ChainTransaction } from '../chain/launch-rpc';
import { decodeDbcSwap2Event, decodeDbcSwapTrader } from '../meteora';

export type TradeSide = 'buy' | 'sell';

export type MarketTrade = Readonly<{
  id: string;
  signature: Signature;
  slot: bigint;
  txOrder: number;
  eventIndex: number;
  timestamp: bigint;
  side: TradeSide;
  trader: Address;
  tokenAtoms: bigint;
  zecAtoms: bigint;
  feeAtoms: bigint;
  volumeZecAtoms: bigint;
  sqrtPriceAfter: bigint;
  quoteReserveAfter: bigint;
  venue?: 'damm';
}>;

export class MarketDataError extends Error {
  constructor(
    readonly kind: 'malformed' | 'unavailable' | 'incomplete',
    message: string,
  ) {
    super(message);
    this.name = 'MarketDataError';
  }
}

export type PoolTarget = Readonly<{ pool: Address; config: Address }>;

export function extractPoolTrades(tx: ChainTransaction, target: PoolTarget, txOrder: number): MarketTrade[] {
  if (tx.err !== null) return [];
  const trades: MarketTrade[] = [];
  const groups = [...tx.innerInstructions].sort((a, b) => a.index - b.index);
  for (const group of groups) {
    const outer = tx.instructions[group.index];
    let swap = outer ? decodeDbcSwapTrader(outer.programAddress, outer.accounts, outer.data) : null;
    for (const ix of group.instructions) {
      const inner = decodeDbcSwapTrader(ix.programAddress, ix.accounts, ix.data);
      if (inner) {
        swap = inner;
        continue;
      }
      const event = decodeDbcSwap2Event(ix.programAddress, ix.accounts, ix.data);
      if (event === null || event.pool !== target.pool) continue;
      if (event.config !== target.config) throw new MarketDataError('malformed', `swap event in ${tx.signature} names config ${event.config}, not the verified ${target.config}`);
      const fee = event.tradingFee + event.protocolFee + event.referralFee;
      const buy = event.direction === 'buy';
      const zecAtoms = buy ? event.includedFeeInputAmount : event.outputAmount;
      trades.push({
        id: `${tx.signature}:${trades.length}`,
        signature: tx.signature,
        slot: tx.slot,
        txOrder,
        eventIndex: trades.length,
        timestamp: event.currentTimestamp,
        side: event.direction,
        trader: swap !== null && swap.pool === target.pool && tx.signers.includes(swap.payer) ? swap.payer : tx.feePayer,
        tokenAtoms: buy ? event.outputAmount : event.includedFeeInputAmount,
        zecAtoms,
        feeAtoms: fee,
        volumeZecAtoms: buy ? zecAtoms : zecAtoms + fee,
        sqrtPriceAfter: event.nextSqrtPrice,
        quoteReserveAfter: event.quoteReserveAmount,
      });
    }
  }
  return trades;
}

export type MarketSignature = Readonly<{
  signature: Signature;
  slot: bigint;
  err: unknown;
  blockTime: bigint | null;
  transactionIndex: number | null;
  confirmationStatus: ConfirmationLevel | null;
}>;

export type ConfirmationLevel = 'processed' | 'confirmed' | 'finalized';

export function orderSignatures<T extends MarketSignature>(
  newestFirst: readonly T[],
  newerThan: ReadonlyMap<bigint, number> = new Map(),
  olderThan: ReadonlyMap<bigint, number> = new Map(),
): (T & { txOrder: number })[] {
  const indexed = newestFirst.length > 0 && newestFirst.every((s) => s.transactionIndex !== null);
  const perSlot = new Map<bigint, number>();
  for (const s of newestFirst) perSlot.set(s.slot, (perSlot.get(s.slot) ?? 0) + 1);
  const rank = new Map<bigint, number>();
  return [...newestFirst].reverse().map((s) => {
    if (indexed) return { ...s, txOrder: s.transactionIndex! };
    const r = rank.get(s.slot) ?? 0;
    rank.set(s.slot, r + 1);
    const order = olderThan.has(s.slot) ? olderThan.get(s.slot)! - perSlot.get(s.slot)! + r : newerThan.has(s.slot) ? newerThan.get(s.slot)! + 1 + r : r;
    return { ...s, txOrder: order };
  });
}

export function compareTrades(a: MarketTrade, b: MarketTrade): number {
  if (a.slot !== b.slot) return a.slot < b.slot ? -1 : 1;
  if (a.txOrder !== b.txOrder) return a.txOrder - b.txOrder;
  return a.eventIndex - b.eventIndex;
}

export function reserveBefore(trade: MarketTrade): bigint {
  return trade.side === 'buy' ? trade.quoteReserveAfter - (trade.zecAtoms - trade.feeAtoms) : trade.quoteReserveAfter + trade.volumeZecAtoms;
}

export function provesCompleteHistory(sorted: readonly MarketTrade[]): boolean {
  return sorted.length > 0 && reserveBefore(sorted[0]!) === 0n && reserveContinuityBreaks(sorted).length === 0;
}

export function reserveContinuityBreaks(sorted: readonly MarketTrade[]): number[] {
  const breaks: number[] = [];
  for (let i = 1; i < sorted.length; i++) if (reserveBefore(sorted[i]!) !== sorted[i - 1]!.quoteReserveAfter) breaks.push(i);
  return breaks;
}
