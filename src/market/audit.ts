import type { Address } from '@solana/kit';

import type { ReadOnlyChain } from '../chain/rpc';
import { SPL_TOKEN_PROGRAM } from '../chain/constants';
import { decodeTokenAccount } from '../chain/token-account';
import { decodeSplMint } from '../chain/zec-mint';
import { BASE_TOKEN_SUPPLY_ATOMS } from '../launch/constants';
import { associatedTokenAddress } from '../launch/instructions';
import { decodeDbcPoolMetrics } from '../meteora';
import type { OfficialTradeGate } from '../trade/gate';
import { MarketDataError } from './trades';
import type { MarketChain } from './rpc';

export type TokenAccountHolding = Readonly<{ tokenAccount: Address; owner: Address | null; amountAtoms: bigint; bps: bigint }>;

export type HolderConcentration =
  | Readonly<{ status: 'ok'; top: readonly TokenAccountHolding[]; topAtoms: bigint; topBps: bigint; curveVaultAtoms: bigint; curveVaultBps: bigint }>
  | Readonly<{ status: 'unavailable'; reason: string }>;

export type AuditFacts = Readonly<{
  contextSlot: bigint;
  supplyAtoms: bigint;
  mintAuthorityRevoked: boolean;
  freezeAuthorityRevoked: boolean;
  creator: Address;
  creatorTokenAccount: Address;
  creatorHoldingAtoms: bigint;
  creatorHoldingBps: bigint;
  lifetimeFeeAtoms: bigint;
  lifetimeMeteoraFeeAtoms: bigint;
  lifetimePartnerCreatorFeeAtoms: bigint;
  concentration: HolderConcentration;
}>;

const bpsOf = (atoms: bigint, supply: bigint) => (supply === 0n ? 0n : (atoms * 10_000n) / supply);

export async function readAuditFacts(deps: Readonly<{ readChain: ReadOnlyChain; marketChain: MarketChain }>, gate: OfficialTradeGate): Promise<AuditFacts> {
  const creatorTokenAccount = await associatedTokenAddress(gate.creator, gate.baseMint);
  const [mint, creatorAccount, pool, config] = await deps.readChain.getAccounts([gate.baseMint, creatorTokenAccount, gate.pool, gate.config]);
  if (mint!.account === null || mint!.account.owner !== SPL_TOKEN_PROGRAM) throw new MarketDataError('malformed', 'token mint account missing or not a classic SPL mint');
  if (pool!.account === null || config!.account === null) throw new MarketDataError('malformed', 'pool or config account missing');
  const decodedMint = decodeSplMint(mint!.account.data);
  const holding = creatorAccount!.account === null ? null : decodeTokenAccount(creatorAccount!);
  if (holding !== null && (holding.mint !== gate.baseMint || holding.owner !== gate.creator)) throw new MarketDataError('malformed', 'creator token account does not match the creator and mint');
  const supply = decodedMint.supply;
  const creatorHoldingAtoms = holding?.amount ?? 0n;
  const metrics = decodeDbcPoolMetrics(pool!.account.data, config!.account.data);
  return {
    contextSlot: mint!.contextSlot,
    supplyAtoms: supply,
    mintAuthorityRevoked: decodedMint.mintAuthority === null,
    freezeAuthorityRevoked: decodedMint.freezeAuthority === null,
    creator: gate.creator,
    creatorTokenAccount,
    creatorHoldingAtoms,
    creatorHoldingBps: bpsOf(creatorHoldingAtoms, supply),
    lifetimeFeeAtoms: metrics.totalProtocolQuoteFee + metrics.totalTradingQuoteFee,
    lifetimeMeteoraFeeAtoms: metrics.totalProtocolQuoteFee,
    lifetimePartnerCreatorFeeAtoms: metrics.totalTradingQuoteFee,
    concentration: await readConcentration(deps, gate, supply === 0n ? BASE_TOKEN_SUPPLY_ATOMS : supply),
  };
}

async function readConcentration(deps: Readonly<{ readChain: ReadOnlyChain; marketChain: MarketChain }>, gate: OfficialTradeGate, supply: bigint): Promise<HolderConcentration> {
  let largest: readonly Readonly<{ address: Address; amount: bigint }>[];
  try {
    largest = await deps.marketChain.getTokenLargestAccounts(gate.baseMint);
  } catch {
    return { status: 'unavailable', reason: 'The current RPC provider does not serve token holder lists (getTokenLargestAccounts). Use an RPC that supports it to see concentration.' };
  }
  const vault = largest.find((a) => a.address === gate.baseVault);
  const top = largest.filter((a) => a.address !== gate.baseVault && a.amount > 0n).sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0)).slice(0, 10);
  const owners = top.length === 0 ? [] : await deps.readChain.getAccounts(top.map((a) => a.address));
  const holdings = top.map((a, i) => {
    const decoded = decodeTokenAccount(owners[i]!);
    const valid = decoded !== null && decoded.mint === gate.baseMint;
    return { tokenAccount: a.address, owner: valid ? decoded.owner : null, amountAtoms: valid ? decoded.amount : a.amount, bps: bpsOf(valid ? decoded.amount : a.amount, supply) };
  });
  const topAtoms = holdings.reduce((sum, h) => sum + h.amountAtoms, 0n);
  const curveVaultAtoms = vault?.amount ?? 0n;
  return { status: 'ok', top: holdings, topAtoms, topBps: bpsOf(topAtoms, supply), curveVaultAtoms, curveVaultBps: bpsOf(curveVaultAtoms, supply) };
}
