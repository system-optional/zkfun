import { isAddress, type Address, type Instruction, type Signature } from '@solana/kit';

import type { ChainInstruction, ChainTransaction } from '../chain/launch-rpc';
import { splitWalletAssertions } from '../chain/wallet-returned';
import { COMPUTE_BUDGET_PROGRAM, MEMO_PROGRAM, SYSTEM_PROGRAM } from '../launch/constants';
import { decodeSystemTransfer, memoInstruction, systemTransferInstruction } from '../launch/instructions';
import { tierById, type BoostConfig, type BoostTier, type PricedBoostTier } from './config';

export const BOOST_MEMO_PREFIX = 'zkfun-boost:v1:';
const NONCE = /^[0-9a-f]{16}$/;

export type BoostMemo = Readonly<{ mint: Address; tierId: string; nonce: string }>;

export function boostMemoText(memo: BoostMemo): string {
  if (!isAddress(memo.mint) || !/^[a-z0-9-]{1,16}$/.test(memo.tierId) || !NONCE.test(memo.nonce)) throw new Error('invalid boost memo fields');
  return `${BOOST_MEMO_PREFIX}${memo.mint}:${memo.tierId}:${memo.nonce}`;
}

export function parseBoostMemo(data: Uint8Array): BoostMemo | null {
  if (data.length > 160) return null;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return null;
  }
  if (!text.startsWith(BOOST_MEMO_PREFIX)) return null;
  const parts = text.slice(BOOST_MEMO_PREFIX.length).split(':');
  if (parts.length !== 3) return null;
  const [mint, tierId, nonce] = parts as [string, string, string];
  if (!isAddress(mint) || !/^[a-z0-9-]{1,16}$/.test(tierId) || !NONCE.test(nonce)) return null;
  return { mint: mint as Address, tierId, nonce };
}

export function newBoostNonce(random: (bytes: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  return [...random(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function boostPaymentInstructions(payer: Address, recipient: Address, tier: PricedBoostTier, memo: BoostMemo): Instruction[] {
  return [systemTransferInstruction(payer, recipient, tier.lamports), memoInstruction(boostMemoText(memo))];
}

export type BoostPayment = Readonly<{
  signature: Signature;
  slot: bigint;
  payer: Address;
  mint: Address;
  tier: BoostTier;
  nonce: string;
  start: number;
  end: number;
}>;

export type BoostPaymentCheck = Readonly<{ ok: true; payment: BoostPayment }> | Readonly<{ ok: false; reason: BoostRejection }>;
export type BoostRejection =
  | 'not-finalized-success'
  | 'no-block-time'
  | 'unexpected-instruction'
  | 'no-transfer-to-recipient'
  | 'several-transfers'
  | 'transfer-not-from-payer'
  | 'no-boost-memo'
  | 'several-memos'
  | 'unknown-tier'
  | 'wrong-amount';

const isTransferTo = (ix: ChainInstruction, recipient: Address) => ix.programAddress === SYSTEM_PROGRAM && ix.accounts.length === 2 && ix.accounts[1] === recipient && decodeSystemTransfer(ix.data) !== null;

export function verifyBoostPayment(tx: ChainTransaction, config: BoostConfig): BoostPaymentCheck {
  const recipient = config.recipient;
  if (recipient === null) return { ok: false, reason: 'no-transfer-to-recipient' };
  if (tx.err !== null) return { ok: false, reason: 'not-finalized-success' };
  const transfers: ChainInstruction[] = [];
  const memos: ChainInstruction[] = [];
  const split = splitWalletAssertions(tx.instructions);
  if (!split.ok) return { ok: false, reason: 'unexpected-instruction' };
  for (const ix of split.own) {
    if (ix.programAddress === COMPUTE_BUDGET_PROGRAM && ix.accounts.length === 0) continue;
    if (ix.programAddress === SYSTEM_PROGRAM) transfers.push(ix);
    else if (ix.programAddress === MEMO_PROGRAM) memos.push(ix);
    else return { ok: false, reason: 'unexpected-instruction' };
  }
  if (transfers.length === 0 || !transfers.some((ix) => isTransferTo(ix, recipient))) return { ok: false, reason: 'no-transfer-to-recipient' };
  if (transfers.length !== 1) return { ok: false, reason: 'several-transfers' };
  const transfer = transfers[0]!;
  if (transfer.accounts[0] !== tx.feePayer || !tx.signers.includes(tx.feePayer)) return { ok: false, reason: 'transfer-not-from-payer' };
  if (memos.length === 0) return { ok: false, reason: 'no-boost-memo' };
  if (memos.length !== 1) return { ok: false, reason: 'several-memos' };
  const memo = parseBoostMemo(memos[0]!.data);
  if (memo === null) return { ok: false, reason: 'no-boost-memo' };
  const tier = tierById(config, memo.tierId);
  if (tier === null || tier.lamports === null) return { ok: false, reason: 'unknown-tier' };
  if (decodeSystemTransfer(transfer.data) !== tier.lamports) return { ok: false, reason: 'wrong-amount' };
  if (tx.blockTime === null || tx.blockTime <= 0n) return { ok: false, reason: 'no-block-time' };
  const start = Number(tx.blockTime);
  return { ok: true, payment: { signature: tx.signature, slot: tx.slot, payer: tx.feePayer, mint: memo.mint, tier, nonce: memo.nonce, start, end: start + tier.durationSeconds } };
}

export type ActiveBoost = Readonly<{
  mint: Address;
  since: number;
  until: number;
  signatures: readonly Signature[];
  payers: number;
}>;

export type BoostContribution = Readonly<{ payment: BoostPayment; from: number; to: number }>;

const chainOrder = (a: BoostPayment, b: BoostPayment) => (a.slot === b.slot ? (a.signature < b.signature ? -1 : a.signature > b.signature ? 1 : 0) : a.slot < b.slot ? -1 : 1);

export function boostWindows(
  payments: readonly BoostPayment[],
  isVerified: (mint: Address) => boolean,
  activationBufferSeconds: number,
): Map<Address, { since: number; until: number; contributions: BoostContribution[] }[]> {
  const out = new Map<Address, { since: number; until: number; contributions: BoostContribution[] }[]>();
  const seenSignature = new Set<string>();
  const seenNonce = new Set<string>();
  for (const p of [...payments].sort(chainOrder)) {
    if (!isVerified(p.mint)) continue;
    if (seenSignature.has(p.signature)) continue;
    seenSignature.add(p.signature);
    const nonceKey = JSON.stringify([p.mint, p.payer, p.nonce]);
    if (seenNonce.has(nonceKey)) continue;
    seenNonce.add(nonceKey);
    const windows = out.get(p.mint) ?? [];
    out.set(p.mint, windows);
    const current = windows.at(-1);
    const visible = p.start + activationBufferSeconds;
    if (current !== undefined && p.start < current.until) {
      const from = Math.max(current.until, visible);
      const to = from + p.tier.durationSeconds;
      current.until = to;
      current.contributions.push({ payment: p, from, to });
    } else {
      const to = visible + p.tier.durationSeconds;
      windows.push({ since: visible, until: to, contributions: [{ payment: p, from: visible, to }] });
    }
  }
  return out;
}

export type EndCheck = Readonly<{ readAt: number; holdSeconds: number }>;

const awaitingEndRead = (until: number, now: number, check: EndCheck | undefined) => check !== undefined && until > check.readAt && now < until + check.holdSeconds;

export function activeBoosts(
  payments: readonly BoostPayment[],
  isVerified: (mint: Address) => boolean,
  now: number,
  activationBufferSeconds: number,
  endCheck?: EndCheck,
): ActiveBoost[] {
  const out: ActiveBoost[] = [];
  for (const [mint, windows] of boostWindows(payments, isVerified, activationBufferSeconds)) {
    const live = windows.find((w) => w.since <= now && (now < w.until || awaitingEndRead(w.until, now, endCheck)));
    if (!live) continue;
    out.push({
      mint,
      since: live.since,
      until: live.until,
      signatures: live.contributions.map((c) => c.payment.signature),
      payers: new Set(live.contributions.map((c) => c.payment.payer)).size,
    });
  }
  return out.sort((a, b) => a.since - b.since || (a.mint < b.mint ? -1 : 1));
}

export function pendingBoost(payments: readonly BoostPayment[], mint: Address, now: number, activationBufferSeconds: number): Readonly<{ since: number; until: number }> | null {
  const w = boostWindows(payments, (m) => m === mint, activationBufferSeconds).get(mint)?.find((x) => now < x.since);
  return w ? { since: w.since, until: w.until } : null;
}

export function boostEndTimes(payments: readonly BoostPayment[], activationBufferSeconds: number): number[] {
  return [...boostWindows(payments, () => true, activationBufferSeconds).values()].flatMap((ws) => ws.map((w) => w.until)).sort((a, b) => a - b);
}
