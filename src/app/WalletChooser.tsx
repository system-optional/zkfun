import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

import { MOBILE_WALLET_ADAPTER_NAME, sameNameMessage, type DiscoveredWallet } from '../wallet/wallet';

const ICON_PATTERN = /^data:image\/(?:svg\+xml|webp|png|gif|jpeg)(?:;[a-z0-9=._+-]+)*[;,]/i;
const MAX_ICON_LENGTH = 262_144;

export function walletIconSrc(icon: unknown): string | null {
  return typeof icon === 'string' && icon.length <= MAX_ICON_LENGTH && ICON_PATTERN.test(icon) ? icon : null;
}

export function orderWallets(wallets: readonly DiscoveredWallet[], lastUsed: string | null | undefined): DiscoveredWallet[] {
  const byName = (a: DiscoveredWallet, b: DiscoveredWallet) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const rest = [...wallets].sort(byName);
  const index = lastUsed ? rest.findIndex((w) => w.name === lastUsed) : -1;
  return index > 0 ? [rest[index]!, ...rest.slice(0, index), ...rest.slice(index + 1)] : rest;
}

function WalletIcon({ wallet }: { wallet: DiscoveredWallet }) {
  const src = walletIconSrc(wallet.icon);
  if (src !== null) {
    return <img className="zk-wallet-icon" src={src} alt="" width={28} height={28} draggable={false} referrerPolicy="no-referrer" data-testid={`wallet-icon-${wallet.name}`} data-icon="wallet" />;
  }
  return (
    <svg className="zk-wallet-icon zk-wallet-icon-empty" viewBox="0 0 28 28" aria-hidden="true" data-testid={`wallet-icon-${wallet.name}`} data-icon="placeholder">
      <rect x="4" y="8" width="20" height="14" rx="3" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M4 12h20M18 16.5h3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export type WalletChooserProps = Readonly<{
  wallets: readonly DiscoveredWallet[];
  onPick: (name: string) => void;
  onClose: () => void;
  lastUsed?: string | null;
  connecting?: Readonly<{ name: string | null }> | null;
  failed?: Readonly<{ name: string | null; message: string }> | null;
}>;

export function WalletChooser({ wallets, onPick, onClose, lastUsed = null, connecting = null, failed = null }: WalletChooserProps) {
  const root = useRef<HTMLDivElement>(null);
  const ordered = orderWallets(wallets, lastUsed);
  const [active, setActive] = useState(0);
  const rows = () => [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  useEffect(() => {
    (rows()[0] ?? root.current?.querySelector<HTMLElement>('a'))?.focus();
  }, []);
  const move = (to: number) => {
    const list = rows();
    if (list.length === 0) return;
    const next = (to + list.length) % list.length;
    setActive(next);
    list[next]!.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    const list = rows();
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    if (event.key === 'ArrowDown') (event.preventDefault(), move(at + 1));
    else if (event.key === 'ArrowUp') (event.preventDefault(), move(at - 1));
    else if (event.key === 'Home') (event.preventDefault(), move(0));
    else if (event.key === 'End') (event.preventDefault(), move(list.length - 1));
  };
  const hasMobile = wallets.some((w) => w.name === MOBILE_WALLET_ADAPTER_NAME);
  return (
    <div className="zk-wallet-chooser" ref={root} role="dialog" aria-label="Connect a wallet" data-testid="wallet-chooser" data-count={wallets.length} onKeyDown={onKeyDown}>
      {connecting && (
        <div className="zk-wallet-status" role="status" data-testid="wallet-connecting" data-wallet-name={connecting.name ?? undefined}>
          <span className="zk-wallet-spinner" aria-hidden="true" />
          <span>
            <strong>{connecting.name ? (connecting.name === MOBILE_WALLET_ADAPTER_NAME ? 'Approve in your wallet app' : `Approve in ${connecting.name}`) : 'Reconnecting your wallet…'}</strong>
            <span className="zk-small zk-muted">{connecting.name ? ' Waiting for the wallet. Nothing is signed or sent.' : ' Checking whether it already trusts zkfun.'}</span>
          </span>
        </div>
      )}
      {!connecting && failed && failed.name === MOBILE_WALLET_ADAPTER_NAME && failed.message.startsWith('Connection was not completed') && (
        <div className="zk-wallet-failed" data-testid="wallet-failed">
          <p role="alert" className="zk-small" data-testid="wallet-failed-message">
            The wallet app closed without connecting. Nothing was connected. Tap Mobile Wallet Adapter to try again.
          </p>
        </div>
      )}
      {!connecting && failed && !(failed.name === MOBILE_WALLET_ADAPTER_NAME && failed.message.startsWith('Connection was not completed')) && (
        <div className="zk-wallet-failed" data-testid="wallet-failed">
          {failed.name && <p className="zk-small zk-muted">Could not connect {failed.name.slice(0, 64)}. Pick a wallet to try again.</p>}
          <p role="alert" className="zk-small" data-testid="wallet-failed-message">
            {failed.message}
          </p>
        </div>
      )}
      {wallets.length === 0 ? (
        <div data-testid="wallet-chooser-empty">
          <p className="zk-wallet-chooser-title">No compatible Solana wallet found.</p>
          <p className="zk-small zk-muted">zkfun shows compatible Solana wallets installed in this browser. Install a Solana-compatible wallet, then refresh this page.</p>
          <p className="zk-small zk-muted" data-testid="wallet-chooser-phone-hint">
            On an Android phone, install a Solana wallet app; it connects through Mobile Wallet Adapter.
          </p>
        </div>
      ) : (
        <>
          <p className="zk-small zk-muted" data-testid="wallet-chooser-caption">
            {hasMobile ? 'In this browser, or a wallet app on this phone' : 'Installed in this browser'}
          </p>
          <div className="zk-wallet-list" role="menu" aria-label="Wallets" data-testid="wallet-list">
            {ordered.map((w, index) => {
              const isLast = lastUsed !== null && w.name === lastUsed && index === 0;
              const waiting = connecting?.name === w.name;
              const same = w.sameName > 1;
              return (
                <button
                  key={w.name}
                  type="button"
                  role="menuitem"
                  className="zk-wallet-row"
                  tabIndex={index === Math.min(active, ordered.length - 1) ? 0 : -1}
                  aria-disabled={waiting ? true : undefined}
                  data-testid={`wallet-connect-${w.name}`}
                  data-same-name={same ? w.sameName : undefined}
                  data-last-used={isLast ? 'true' : undefined}
                  data-state={waiting ? 'connecting' : undefined}
                  title={same ? sameNameMessage(w.name, w.sameName) : undefined}
                  onFocus={() => setActive(index)}
                  onClick={() => {
                    if (!waiting) onPick(w.name);
                  }}
                >
                  <WalletIcon wallet={w} />
                  <span className="zk-wallet-row-text">
                    <span className="zk-wallet-row-name">
                      {w.name}
                      {same && ` (${w.sameName} wallets use this name)`}
                    </span>
                    {w.name === MOBILE_WALLET_ADAPTER_NAME && !same && (
                      <span className="zk-small zk-muted" style={{ display: 'block' }} data-testid="wallet-mwa-hint">
                        Opens your Solana wallet app (for example Backpack, Solflare, Phantom or Jupiter). If more than one is installed, Android asks which one. Some wallet apps, such as Trust Wallet, can't connect this way yet.
                      </span>
                    )}
                    {same && <span className="zk-small zk-muted" style={{ display: 'block' }}>zkfun will not connect: it cannot tell which one is real</span>}
                  </span>
                  {waiting ? (
                    <span className="zk-small zk-muted zk-wallet-row-tag">Waiting…</span>
                  ) : (
                    isLast && (
                      <span className="zk-small zk-muted zk-wallet-row-tag" data-testid="wallet-last-used">
                        Last used
                      </span>
                    )
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}
      <a className="zk-small" href="#/docs/wallets" data-testid="wallet-help-link" onClick={onClose}>
        {wallets.length === 0 ? "Don't have a wallet? Wallet help" : "Don't see your wallet? Wallet help"}
      </a>
    </div>
  );
}
