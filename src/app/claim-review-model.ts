import { WRAPPED_ZEC_DECIMALS } from '../chain/constants';
import { DEFAULT_CLAIM_GROUP_SIZE, type ClaimRunProgress } from '../graduation/claim-batch';
import { displayText } from '../launch/metadata';
import { formatTokenAmount } from '../trade/amount';
import type { ClaimItem } from './claim-all';
import type { UsdRate } from './zec-usd';

export const REVIEW_FOLD = 5;

export const zecText = (atoms: bigint): string => `${formatTokenAmount(atoms, WRAPPED_ZEC_DECIMALS)} ZEC`;
export const solText = (lamports: bigint): string => `${formatTokenAmount(lamports, 9)} SOL`;

export function usdText(atoms: bigint, rate: UsdRate): string | null {
  if (rate === null) return null;
  const usd = (Number(atoms) / 10 ** WRAPPED_ZEC_DECIMALS) * rate;
  return usd < 0.01 && usd > 0 ? 'under $0.01' : `about $${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function amountWithUsd(atoms: bigint, rate: UsdRate): string {
  const usd = usdText(atoms, rate);
  return usd === null ? zecText(atoms) : `${zecText(atoms)} (${usd})`;
}

export type ClaimLine = Readonly<{ key: string; name: string; symbol: string; atoms: bigint }>;

export const lineOfItem = (item: ClaimItem): ClaimLine => {
  const meta = item.gate.record.record.metadata;
  return { key: item.key, name: displayText(meta.name), symbol: displayText(meta.symbol), atoms: item.accruedZecAtoms };
};

export type PlanBatchLike = Readonly<{ keys: readonly string[]; intent: Readonly<{ claims: readonly Readonly<{ kind: string; expectedZecAtoms: bigint }>[] }> }>;

export function linesForPlan(batches: readonly PlanBatchLike[], items: readonly ClaimItem[]): Readonly<{ lines: ClaimLine[]; totalAtoms: bigint; approximate: boolean }> {
  const byKey = new Map(items.map((i) => [i.key, i]));
  const lines: ClaimLine[] = [];
  let approximate = false;
  for (const b of batches) {
    b.keys.forEach((key, j) => {
      const claim = b.intent.claims[j];
      const item = byKey.get(key);
      const atoms = claim?.expectedZecAtoms ?? 0n;
      if (claim?.kind === 'damm-position') approximate = true;
      lines.push(item ? { ...lineOfItem(item), atoms } : { key, name: key, symbol: '', atoms });
    });
  }
  return { lines, totalAtoms: lines.reduce((s, l) => s + l.atoms, 0n), approximate };
}

export function linesForKeys(keys: readonly string[], items: readonly ClaimItem[]): ClaimLine[] {
  const byKey = new Map(items.map((i) => [i.key, i]));
  return keys.flatMap((k) => {
    const item = byKey.get(k);
    return item ? [lineOfItem(item)] : [{ key: k, name: k, symbol: '', atoms: 0n }];
  });
}

export function foldLines<T>(lines: readonly T[], fold = REVIEW_FOLD): Readonly<{ open: readonly T[]; folded: readonly T[]; moreLabel: string | null }> {
  const open = lines.slice(0, fold);
  const folded = lines.slice(fold);
  return { open, folded, moreLabel: folded.length > 0 ? `+${folded.length} more` : null };
}

export function approvalCounts(transactions: number, canSignTogether: boolean, group = DEFAULT_CLAIM_GROUP_SIZE): Readonly<{ min: number; max: number }> {
  return { min: canSignTogether ? Math.max(1, Math.ceil(transactions / group)) : transactions, max: transactions };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const times = (n: number) => (n === 1 ? 'once' : `${n} times`);

export function transactionsText(transactions: number, canSignTogether: boolean, walletName: string | null = null): string {
  const name = walletName !== null && walletName.trim() !== '' ? displayText(walletName) : 'Your wallet';
  const { min, max } = approvalCounts(transactions, canSignTogether);
  const ask = min === max ? `${name} will ask ${times(max)}` : `${name} may ask ${times(min)} (up to ${max}, depending on the wallet)`;
  return transactions === 1 ? ask : `${plural(transactions, 'transaction', 'transactions')} · ${ask}`;
}

export function signingLabel(stage: 'wallet' | 'network', walletName: string | null, position: Readonly<{ k: number; of: number }> | null = null): string {
  const name = walletName !== null && walletName.trim() !== '' ? displayText(walletName) : 'your wallet';
  const count = position !== null && position.of > 1 ? ` (${position.k} of ${position.of})` : '';
  return stage === 'wallet' ? `Approve in ${name}…${count}` : `Waiting for Solana…${count}`;
}

export function claimAllButtonLabel(progress: ClaimRunProgress | null, walletName: string | null): string {
  if (progress === null) return 'Getting ready…';
  if (progress.step === 'preparing') return 'Checking your claims…';
  const position = progress.signing === 'per-transaction' || progress.step !== 'signing' ? { k: progress.transaction, of: progress.of } : null;
  return signingLabel(progress.step === 'signing' ? 'wallet' : 'network', walletName, position);
}

export type ClaimSuccessLine = Readonly<{ text: string; signature: string; short: string }>;

export const shortSignature = (s: string): string => (s.length > 12 ? `${s.slice(0, 4)}…${s.slice(-4)}` : s);

export function successLine(atoms: bigint, rate: UsdRate, signature: string): ClaimSuccessLine {
  return { text: `Claimed ${amountWithUsd(atoms, rate)}. Signature`, signature, short: shortSignature(signature) };
}
