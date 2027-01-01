export const WALLET_CHOOSER_OPEN_EVENT = 'zkfun:open-wallet-chooser';

export function requestWalletChooser(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(WALLET_CHOOSER_OPEN_EVENT));
}
