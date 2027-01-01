import type { LaunchChain } from './launch-rpc';

export const EXPIRY_MARGIN_BLOCKS = 20n;

type Status = Awaited<ReturnType<LaunchChain['getSignatureStatus']>>;
export type ExpiryVerdict = Readonly<{ state: 'expired' }> | Readonly<{ state: 'not-expired' }> | Readonly<{ state: 'unknown' }> | Readonly<{ state: 'seen'; status: NonNullable<Status> }>;

export async function checkExpired(
  chain: Pick<LaunchChain, 'getBlockHeight' | 'getSignatureStatus' | 'isBlockhashValid'>,
  signature: Parameters<LaunchChain['getSignatureStatus']>[0],
  lastValidBlockHeight: bigint,
  blockhash: string | undefined,
): Promise<ExpiryVerdict> {
  try {
    const height = await chain.getBlockHeight();
    if (height <= lastValidBlockHeight + EXPIRY_MARGIN_BLOCKS) return { state: 'not-expired' };
    if (blockhash === undefined) return { state: 'unknown' };
    if ((await chain.isBlockhashValid(blockhash)) !== false) return { state: 'not-expired' };
    const again = await chain.getSignatureStatus(signature);
    return again === null ? { state: 'expired' } : { state: 'seen', status: again };
  } catch {
    return { state: 'unknown' };
  }
}

export async function followUntilExpired(
  chain: Pick<LaunchChain, 'getBlockHeight' | 'getSignatureStatus' | 'isBlockhashValid'>,
  signature: Parameters<LaunchChain['getSignatureStatus']>[0],
  lastValidBlockHeight: bigint,
  blockhash: string | undefined,
  options: Readonly<{ pollMs?: number; maxMs?: number }> = {},
): Promise<'expired' | 'seen' | 'unknown'> {
  const deadline = Date.now() + (options.maxMs ?? 45_000);
  for (;;) {
    let status: Status;
    try {
      status = await chain.getSignatureStatus(signature);
    } catch {
      return 'unknown';
    }
    if (status !== null) return 'seen';
    const verdict = await checkExpired(chain, signature, lastValidBlockHeight, blockhash);
    if (verdict.state === 'expired') return 'expired';
    if (verdict.state === 'seen') return 'seen';
    if (verdict.state === 'unknown' || Date.now() > deadline) return 'unknown';
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 1_000));
  }
}
