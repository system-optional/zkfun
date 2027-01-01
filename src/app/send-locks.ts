import type { SendLocks } from '../chain/pending-sends';

type LockManagerLike = Readonly<{
  request(name: string, options: { ifAvailable: true; mode: 'exclusive' }, callback: (lock: unknown) => Promise<void> | void): Promise<unknown>;
}>;

export function createBrowserSendLocks(manager: LockManagerLike | null = browserLockManager()): SendLocks {
  if (manager === null) {
    return {
      kind: 'web-locks',
      available: () => false,
      tryAcquire: async () => {
        throw new Error('cross-tab locks are unavailable');
      },
    };
  }
  return {
    kind: 'web-locks',
    available: () => true,
    tryAcquire: (name) =>
      new Promise((resolve, reject) => {
        manager
          .request(name, { ifAvailable: true, mode: 'exclusive' }, (lock) => {
            if (lock === null) return resolve(null);
            return new Promise<void>((done) => resolve({ release: () => done() }));
          })
          .catch(reject);
      }),
  };
}

let pageLocks: SendLocks | null = null;

export const browserSendLocks = (): SendLocks => (pageLocks ??= createBrowserSendLocks());

function browserLockManager(): LockManagerLike | null {
  try {
    const locks = typeof navigator === 'undefined' ? undefined : (navigator as { locks?: LockManagerLike }).locks;
    return locks !== undefined && typeof locks.request === 'function' ? locks : null;
  } catch {
    return null;
  }
}
