import type { Address } from '@solana/kit';

import type { ChainTransaction } from '../chain/launch-rpc';
import { decodeDammV2SwapEvent, decodeDammV2SwapTrader } from '../meteora';
import type { MarketTrade } from './trades';

const DAMM_EVENT_INDEX_BASE = 1_000_000;

export function extractDammPoolTrades(tx: ChainTransaction, pool: Address, txOrder: number): MarketTrade[] {
  if (tx.err !== null) return [];
  const trades: MarketTrade[] = [];
  const groups = [...tx.innerInstructions].sort((a, b) => a.index - b.index);
  for (const group of groups) {
    const outer = tx.instructions[group.index];
    let swap = outer ? decodeDammV2SwapTrader(outer.programAddress, outer.accounts, outer.data) : null;
    for (const ix of group.instructions) {
      const inner = decodeDammV2SwapTrader(ix.programAddress, ix.accounts, ix.data);
      if (inner) {
        swap = inner;
        continue;
      }
      const event = decodeDammV2SwapEvent(ix.programAddress, ix.accounts, ix.data);
      if (event === null || event.pool !== pool) continue;
      const fee = event.claimingFee + event.protocolFee + event.compoundingFee + event.referralFee;
      const buy = event.direction === 'buy';
      const zecAtoms = buy ? event.includedFeeInputAmount : event.outputAmount;
      const n = trades.length;
      trades.push({
        id: `${tx.signature}:damm:${n}`,
        signature: tx.signature,
        slot: tx.slot,
        txOrder,
        eventIndex: DAMM_EVENT_INDEX_BASE + n,
        timestamp: event.currentTimestamp,
        side: event.direction,
        trader: swap !== null && swap.pool === pool && tx.signers.includes(swap.payer) ? swap.payer : tx.feePayer,
        tokenAtoms: buy ? event.outputAmount : event.includedFeeInputAmount,
        zecAtoms,
        feeAtoms: fee,
        volumeZecAtoms: buy ? zecAtoms : zecAtoms + fee,
        sqrtPriceAfter: event.nextSqrtPrice,
        quoteReserveAfter: event.reserveBAmount,
        venue: 'damm',
      });
    }
  }
  return trades;
}

export function provesCompleteDammHistory(input: Readonly<{ reachedMigration: boolean; capped: boolean }>): boolean {
  return !input.capped && input.reachedMigration;
}
