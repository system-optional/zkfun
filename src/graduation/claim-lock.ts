import type { Address } from '@solana/kit';

import { sendLocksOf, type SendLockHandle, type SendLocks } from '../chain/pending-sends';
import type { OfficialTradeGate } from '../trade/gate';
import type { CreatorSigner } from '../wallet/wallet';
import { confirmClaim, readClaimState, signAndSubmitClaim, type ClaimInstructionIntent, type ClaimIntent, type ClaimPreview, type ClaimResult, type ClaimState, type ClaimTarget, type SubmittedClaim } from './claim';
import type { GraduationEnvironment } from './migrate';
import { GraduationError, fail } from './tx';

export type ClaimLockIntent = Readonly<{ kind: string; baseMint: Address; pool: Address; position: Address | null }>;

export const claimLockKey = (i: ClaimLockIntent): string => JSON.stringify([i.kind, i.baseMint, i.pool, i.position]);

export const claimLockName = (network: string, claimer: Address, key: string): string => `zkfun.claim:${JSON.stringify([network, claimer])}:${key}`;

export async function withClaimLocks<T>(env: Readonly<{ label: string; sendLocks?: SendLocks }>, claimer: Address, keys: readonly string[], fn: () => Promise<T>): Promise<T> {
  const locks = sendLocksOf(env);
  const held: SendLockHandle[] = [];
  const releaseAll = () => held.splice(0).forEach((h) => h.release());
  try {
    for (const key of [...new Set(keys)].sort()) {
      let handle: SendLockHandle | null;
      try {
        handle = await locks.tryAcquire(claimLockName(env.label, claimer, key));
      } catch {
        throw fail('claim-lock-unavailable');
      }
      if (handle === null) throw fail('claim-in-progress');
      held.push(handle);
    }
  } catch (error) {
    releaseAll();
    throw error;
  }
  try {
    return await fn();
  } finally {
    releaseAll();
  }
}

export const claimTargetOfIntent = (intent: Pick<ClaimIntent, 'kind' | 'position' | 'positionNftAccount'>): ClaimTarget =>
  intent.kind === 'damm-position' ? { kind: 'damm-position', position: intent.position!, ...(intent.positionNftAccount ? { nftAccount: intent.positionNftAccount } : {}) } : { kind: intent.kind };

export async function requireClaimUnchanged(env: GraduationEnvironment, gate: OfficialTradeGate, target: ClaimTarget, intent: ClaimInstructionIntent): Promise<void> {
  let state: ClaimState;
  try {
    state = await readClaimState(env, gate, target, intent.claimer);
  } catch (error) {
    if (error instanceof GraduationError && error.code === 'nothing-to-claim') throw fail('claimed-elsewhere');
    throw error;
  }
  if (state.intentBase.expectedBaseAtoms < intent.expectedBaseAtoms || state.intentBase.expectedZecAtoms < intent.expectedZecAtoms) throw fail('claimed-elsewhere');
}

export async function claimOnceLocked(
  env: GraduationEnvironment,
  preview: ClaimPreview,
  signer: Pick<CreatorSigner, 'address' | 'signTransaction'>,
  options: Readonly<{ onSubmitted?: (submitted: SubmittedClaim) => void; timeoutMs?: number; pollMs?: number }> = {},
): Promise<Readonly<{ submitted: SubmittedClaim; result: ClaimResult }>> {
  return withClaimLocks(env, preview.intent.claimer, [claimLockKey(preview.intent)], async () => {
    await requireClaimUnchanged(env, preview.gate, claimTargetOfIntent(preview.intent), preview.intent);
    const submitted = await signAndSubmitClaim(env, preview, signer);
    options.onSubmitted?.(submitted);
    const result = await confirmClaim(env, preview, submitted, { ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}), ...(options.pollMs !== undefined ? { pollMs: options.pollMs } : {}) });
    return { submitted, result };
  });
}
