import type { ClaimTarget } from '../graduation/claim';
import type { ClaimBatchOutcome, ClaimRequest, ClaimRunResult, ClaimSkip } from '../graduation/claim-batch';
import type { OfficialTradeGate } from '../trade/gate';

export type ClaimSection = 'creator' | 'operator';

export type ClaimItem = Readonly<{
  key: string;
  gate: OfficialTradeGate;
  target: ClaimTarget;
  label: string;
  accruedZecAtoms: bigint;
  section: ClaimSection;
  facts?: Readonly<{ pool: string; position?: string; nftAccount?: string; claimedToDateZecAtoms?: bigint; transferredIn?: boolean }>;
}>;

export const MEASURED_CLAIMS_PER_TRANSACTION: Readonly<Record<ClaimTarget['kind'], number>> = { 'damm-position': 2, 'dbc-creator': 2, 'dbc-partner': 2 };

export type ClaimAllPlan = Readonly<{ items: readonly ClaimItem[]; count: number; totalZecAtoms: bigint; estimatedTransactions: number }>;

export function planClaimAll(candidates: readonly ClaimItem[]): ClaimAllPlan {
  const items = candidates.filter((c) => c.accruedZecAtoms > 0n);
  const byKind = new Map<ClaimTarget['kind'], number>();
  for (const i of items) byKind.set(i.target.kind, (byKind.get(i.target.kind) ?? 0) + 1);
  const estimatedTransactions = [...byKind].reduce((sum, [kind, n]) => sum + Math.ceil(n / MEASURED_CLAIMS_PER_TRANSACTION[kind]), 0);
  return { items, count: items.length, totalZecAtoms: items.reduce((sum, i) => sum + i.accruedZecAtoms, 0n), estimatedTransactions };
}

export const claimRequests = (items: readonly ClaimItem[]): ClaimRequest[] => items.map(({ key, gate, target }) => ({ key, gate, target }));

export type ClaimItemStatus =
  | Readonly<{ state: 'claimed'; signature: string; transaction: number }>
  | Readonly<{ state: 'declined' }>
  | Readonly<{ state: 'failed'; message: string }>
  | Readonly<{ state: 'not-sent' }>
  | Readonly<{ state: 'skipped'; message: string }>
  | Readonly<{ state: 'uncertain'; message: string }>;

const SKIP_TEXT: Readonly<Record<string, string>> = {
  'nothing-to-claim': 'Nothing left to claim (already claimed).',
  'not-claim-authority': 'This wallet no longer holds this fee right (it was transferred), so it was not included.',
  'position-not-official': 'This position no longer belongs to the official graduated pool, so it was not included.',
  'not-graduated': 'This token has not graduated.',
  'duplicate-claim-request': 'Listed twice; this fee right is claimed once.',
};

export const skipText = (s: ClaimSkip) => SKIP_TEXT[s.code] ?? s.message;

export function claimStatuses(reviewedKeys: readonly string[], run: ClaimRunResult): ReadonlyMap<string, ClaimItemStatus> {
  const out = new Map<string, ClaimItemStatus>();
  for (const o of run.outcomes as ClaimBatchOutcome[]) {
    const tx = o.transaction;
    for (const key of o.keys) {
      out.set(
        key,
        o.status === 'claimed'
          ? { state: 'claimed', signature: o.signature, transaction: tx }
          : o.status === 'declined'
            ? { state: 'declined' }
            : o.status === 'failed'
              ? { state: 'failed', message: o.message }
              : o.status === 'expired'
                ? { state: 'failed', message: 'The transaction expired without landing; nothing in it was claimed.' }
                : { state: 'uncertain', message: o.message },
      );
    }
  }
  for (const s of run.skipped) if (!out.has(s.key)) out.set(s.key, { state: 'skipped', message: skipText(s) });
  for (const key of reviewedKeys) if (!out.has(key)) out.set(key, { state: 'not-sent' });
  return out;
}

export const SPLIT_OFF_LABEL = 'split-off share of a fee right (post-graduation)';
export const splitOffLabel = (label: string): string => label.replace('your launch’s fee right (post-graduation)', SPLIT_OFF_LABEL).replace('fee right transferred to you (post-graduation)', SPLIT_OFF_LABEL);
