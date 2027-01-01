export const MOBILE_CONNECT_CANCELLED_MESSAGE = 'Wallet connection cancelled. Try again.';
export const MOBILE_CONNECT_TIMEOUT_MESSAGE = 'The wallet app did not answer. Nothing was connected. Try again.';

export const DEFAULT_RETURN_GRACE_MS = 6_000;
export const DEFAULT_FOCUS_RETURN_GRACE_MS = 30_000;
export const DEFAULT_CONNECT_TIMEOUT_MS = 120_000;

export type AbandonReason = 'returned' | 'timeout';

export type PageSignals = Readonly<{
  isHidden(): boolean;
  hasFocus?(): boolean;
  on(event: 'visibilitychange' | 'blur' | 'focus', listener: () => void): () => void;
}>;

export type PendingConnectGuard = Readonly<{
  watch(onAbandon: (reason: AbandonReason) => void): () => void;
  closeWalletUi(): void;
}>;

export function createPendingConnectGuard(
  options: Readonly<{ page: PageSignals; closeWalletUi: () => void; returnGraceMs?: number; focusReturnGraceMs?: number; timeoutMs?: number }>,
): PendingConnectGuard {
  const { page } = options;
  const returnGraceMs = options.returnGraceMs ?? DEFAULT_RETURN_GRACE_MS;
  const focusReturnGraceMs = options.focusReturnGraceMs ?? DEFAULT_FOCUS_RETURN_GRACE_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  return {
    closeWalletUi: options.closeWalletUi,
    watch(onAbandon) {
      let done = false;
      let wasHidden = page.isHidden();
      let lostFocus = !wasHidden && page.hasFocus?.() === false;
      let visibleGrace: ReturnType<typeof setTimeout> | null = null;
      let focusGrace: ReturnType<typeof setTimeout> | null = null;
      let failsafe: ReturnType<typeof setTimeout> | null = null;
      const clearGraces = () => {
        if (visibleGrace !== null) clearTimeout(visibleGrace);
        if (focusGrace !== null) clearTimeout(focusGrace);
        visibleGrace = focusGrace = null;
      };
      const walletFlowSeen = () => {
        if (failsafe !== null) clearTimeout(failsafe);
        failsafe = null;
      };
      const abandon = (reason: AbandonReason) => {
        if (done) return;
        stop();
        onAbandon(reason);
      };
      const startReturnGraces = () => {
        if (wasHidden && visibleGrace === null) visibleGrace = setTimeout(() => abandon('returned'), returnGraceMs);
        if (lostFocus && focusGrace === null) focusGrace = setTimeout(() => abandon('returned'), focusReturnGraceMs);
      };
      const offs = [
        page.on('visibilitychange', () => {
          if (done) return;
          if (page.isHidden()) {
            wasHidden = true;
            walletFlowSeen();
            clearGraces();
          } else if (wasHidden && visibleGrace === null) {
            visibleGrace = setTimeout(() => abandon('returned'), returnGraceMs);
          }
        }),
        page.on('blur', () => {
          if (done) return;
          lostFocus = true;
          walletFlowSeen();
          clearGraces();
        }),
        page.on('focus', () => {
          if (done || page.isHidden()) return;
          startReturnGraces();
        }),
      ];
      if (wasHidden || lostFocus) walletFlowSeen();
      else {
        failsafe = setTimeout(() => {
          if (!page.isHidden()) abandon('timeout');
        }, timeoutMs);
      }
      const stop = () => {
        if (done) return;
        done = true;
        offs.forEach((off) => off());
        walletFlowSeen();
        clearGraces();
      };
      return stop;
    },
  };
}

export function browserPendingConnectGuard(): PendingConnectGuard | null {
  if (typeof document === 'undefined') return null;
  return createPendingConnectGuard({
    page: {
      isHidden: () => document.visibilityState === 'hidden',
      hasFocus: () => document.hasFocus(),
      on(event, listener) {
        const target: EventTarget = event === 'visibilitychange' ? document : window;
        target.addEventListener(event, listener);
        return () => target.removeEventListener(event, listener);
      },
    },
    closeWalletUi: () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    },
  });
}
