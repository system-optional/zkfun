import type { ArweaveByteCheck, ArweaveDataFetcher } from '../discovery/arweave-index';
import { storedBytes } from '../discovery/local-launches';

export const ARWEAVE_RETRY_PAUSES_MS: readonly number[] = [1_000, 2_500, 5_000];

export type RetryOptions = Readonly<{ accept?: ArweaveByteCheck; pausesMs?: readonly number[]; sleep?: (ms: number) => Promise<void>; isCancelled?: () => boolean }>;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function fetchArweaveWithRetry(fetchData: ArweaveDataFetcher, id: string, maxBytes: number, options: RetryOptions = {}): Promise<Uint8Array | null> {
  const stored = storedBytes(id);
  if (stored !== null && stored.length <= maxBytes) return stored;
  const pauses = options.pausesMs ?? ARWEAVE_RETRY_PAUSES_MS;
  const sleep = options.sleep ?? wait;
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= pauses.length; attempt++) {
    if (attempt > 0) {
      await sleep(pauses[attempt - 1]!);
      if (options.isCancelled?.()) return null;
      const late = storedBytes(id);
      if (late !== null && late.length <= maxBytes) return late;
    }
    try {
      const bytes = await fetchData(id, maxBytes, { ...(attempt > 0 ? { reload: true } : {}), ...(options.accept ? { accept: options.accept } : {}) });
      if (bytes !== null) return bytes;
      lastError = null;
    } catch (error) {
      if (error instanceof Error && error.name === 'ArweaveDataTooLarge') throw error;
      lastError = error;
    }
  }
  if (lastError !== null) throw lastError;
  return null;
}
