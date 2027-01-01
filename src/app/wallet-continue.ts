import { useSyncExternalStore } from 'react';

type Pending = Readonly<{ walletName: string; resolve: () => void; reject: (error: Error) => void }>;

let pending: Pending | null = null;
let tapNeeded = false;
let tracking = false;

function trackTaps(): void {
  if (tracking || typeof document === 'undefined') return;
  tracking = true;
  const clear = () => void (tapNeeded = false);
  document.addEventListener('pointerdown', clear, true);
  document.addEventListener('keydown', clear, true);
}

export function noteWalletRequestFinished(): void {
  tapNeeded = true;
}
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const WALLET_CONTINUE_CANCELLED = 'Cancelled before the wallet app opened. Nothing was signed or sent.';

export function hasUserActivation(nav: unknown = typeof navigator === 'undefined' ? undefined : navigator): boolean {
  const ua = (nav as { userActivation?: { isActive?: boolean } } | undefined)?.userActivation;
  return ua === undefined || typeof ua.isActive !== 'boolean' ? true : ua.isActive;
}

export function requestWalletContinue(walletName: string, activation: () => boolean = hasUserActivation): Promise<void> {
  trackTaps();
  if (!tapNeeded && activation()) return Promise.resolve();
  pending?.reject(new Error(WALLET_CONTINUE_CANCELLED));
  return new Promise<void>((resolve, reject) => {
    pending = {
      walletName,
      resolve: () => ((pending = null), (tapNeeded = false), emit(), resolve()),
      reject: (error) => ((pending = null), emit(), reject(error)),
    };
    emit();
  });
}

export const walletContinueState = (): Pending | null => pending;

export function useWalletContinue(): Pending | null {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    walletContinueState,
    walletContinueState,
  );
}
