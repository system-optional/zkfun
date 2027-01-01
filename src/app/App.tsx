import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { WALLET_CONTINUE_CANCELLED, useWalletContinue } from './wallet-continue';
import { type WalletController } from '../wallet/wallet';
import { RpcProviderSettings } from './RpcProviderSettings';
import { WalletChooser } from './WalletChooser';
import { createMemorySessionStore, type SessionStore } from './session';
import { createMemoryWalletMemory, linkWalletMemory, type WalletMemory } from './wallet-memory';
import { useOverlayHistory } from './overlay-history';
import { RpcDrawerProvider, RpcIndicator, SessionRpcProvider, useRelayDiscoveryVersion, useRpcLabel, useSessionRpc, withSessionRpc } from './SessionRpc';
import { HeaderMenuPanel, MenuButton } from './HeaderMenu';
import { WALLET_CHOOSER_OPEN_EVENT } from './wallet-chooser-open';
import type { AppEnvironment } from './environment';
import { DocsPage } from './DocsPage';
import { PaperPage, PapersPage } from './PapersPage';
import { paperBySlug, paperName } from './papers';
import { HomePage, NetworkStatus } from './HomePage';
import { FaqPage, PrivacyPage, VerifyPage } from './InfoPages';
import { useHeaderFit } from './header-fit';
import { LaunchPage } from './LaunchPage';
import { PositionsPage } from './ListingPages';
import { NetworkPage } from './NetworkPage';
import { usePref } from './prefs';
import { parseRoute, type Route } from './route';
import { StatsPage } from './StatsPage';
import { TerminalPage } from './TerminalPage';
import { useApplyTheme } from './theme-mode';
import { TokenRoute } from './TokenRoute';
import { installAppStyles } from './theme';
import { AddressText, BrandMark } from './ui';

const TITLES: Readonly<Record<Exclude<Route['name'], 'token' | 'dev'>, string>> = {
  home: 'zkfun',
  terminal: 'Terminal',
  trenches: 'Terminal',
  trending: 'Terminal',
  launch: 'Launch',
  positions: 'Positions',
  launches: 'Positions',
  verify: 'Verify',
  stats: 'Stats',
  docs: 'Docs',
  privacy: 'Privacy',
  faq: 'FAQ',
  network: 'Network status',
  papers: 'Papers',
  paper: 'Paper',
  'invalid-token': 'Invalid token address',
};

function ThemeSwitch({ testId = 'theme-switch' }: { testId?: string }) {
  const [theme, setTheme] = usePref('theme');
  const options = [
    ['system', 'Auto', 'Follow the system colour scheme'],
    ['dark', 'Dark', 'Dark theme'],
    ['light', 'Light', 'Light theme'],
  ] as const;
  return (
    <div className="zk-theme-switch" role="group" aria-label="Colour theme" data-testid={testId} data-theme-choice={theme}>
      {options.map(([value, label, title]) => (
        <button key={value} type="button" aria-pressed={theme === value} title={title} data-testid={`${testId}-${value}`} onClick={() => setTheme(value)}>
          {label}
        </button>
      ))}
    </div>
  );
}

export { WalletChooser };

export function WalletMenu({ wallet, onUserDisconnect, memory }: { wallet: WalletController; onUserDisconnect?: () => void; memory?: WalletMemory }) {
  const state = useSyncExternalStore(wallet.subscribe, wallet.getState);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const lastConnected = useRef<string | null>(null);
  const wasOpen = useRef(false);
  const address = state.status === 'connected' ? (state.connected?.accounts[0]?.address ?? null) : null;
  if (state.status === 'connected' && state.connected) lastConnected.current = state.connected.walletName;
  const close = useCallback(() => setOpen(false), []);
  const isConnected = address !== null;
  useEffect(() => {
    if (isConnected) {
      setOpen(false);
      setPicked(null);
    }
  }, [isConnected]);
  useEffect(() => {
    if (wasOpen.current && !open) button.current?.focus();
    wasOpen.current = open;
  }, [open]);
  useEffect(() => {
    const request = () => {
      window.scrollTo?.(0, 0);
      setOpen(true);
    };
    window.addEventListener(WALLET_CHOOSER_OPEN_EVENT, request);
    return () => window.removeEventListener(WALLET_CHOOSER_OPEN_EVENT, request);
  }, []);
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => {
      if (event.target instanceof Node && !box.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  if (address !== null) {
    return (
      <div className="zk-wallet" data-testid="wallet-menu" data-wallet="connected">
        <span className="zk-dot" aria-hidden="true" />
        <AddressText value={address} testId="wallet-address" />
        <button
          className="zk-btn-sm"
          data-testid="wallet-disconnect"
          onClick={() => {
            onUserDisconnect?.();
            void wallet.disconnect();
          }}
        >
          Disconnect
        </button>
      </div>
    );
  }
  const connecting = state.status === 'connecting';
  const lastUsed = lastConnected.current ?? memory?.get() ?? null;
  return (
    <div className="zk-wallet" data-testid="wallet-menu" data-wallet={state.status} ref={box}>
      <button
        ref={button}
        className="zk-btn-primary"
        data-testid="wallet-open"
        aria-expanded={open}
        aria-haspopup="dialog"
        disabled={connecting}
        onClick={() => setOpen((o) => !o)}
      >
        {connecting ? 'Connecting…' : 'Connect wallet'}
      </button>
      {open && (
        <WalletChooser
          wallets={state.wallets}
          lastUsed={lastUsed}
          connecting={connecting ? { name: picked } : null}
          failed={state.error ? { name: picked, message: state.error } : null}
          onPick={(name) => {
            setPicked(name);
            void wallet.connect(name);
          }}
          onClose={close}
        />
      )}
    </div>
  );
}

function WalletContinuePrompt() {
  const pending = useWalletContinue();
  if (!pending) return null;
  return (
    <div className="zk-wallet-continue" role="alertdialog" aria-label="Continue in your wallet app" data-testid="wallet-continue-prompt">
      <p>The next step needs your wallet app again.</p>
      <div className="zk-row">
        <button className="zk-btn zk-btn-primary" data-testid="wallet-continue" onClick={() => pending.resolve()}>
          Continue in wallet app
        </button>
        <button className="zk-btn-sm" data-testid="wallet-continue-cancel" onClick={() => pending.reject(new Error(WALLET_CONTINUE_CANCELLED))}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function RpcDrawer({ onClose, environment }: { onClose: () => void; environment: AppEnvironment }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      opener?.focus?.({ preventScroll: true });
    };
  }, [onClose]);
  return (
    <>
      <div className="zk-drawer-backdrop" data-testid="rpc-backdrop" onClick={onClose} />
      <div className="zk-rpc-panel" data-testid="rpc-panel" role="dialog" aria-label="RPC provider settings" tabIndex={-1} ref={ref}>
        <button className="zk-btn-sm zk-drawer-close" data-testid="rpc-panel-close" onClick={onClose}>
          Close
        </button>
        <RpcProviderSettings testIdPrefix="session" environment={environment} />
      </div>
    </>
  );
}

export function App({
  wallet,
  environment,
  session,
  walletMemory,
}: {
  wallet: WalletController;
  environment: AppEnvironment;
  session?: SessionStore;
  walletMemory?: WalletMemory;
}) {
  const store = useMemo(() => session ?? createMemorySessionStore(), [session]);
  const memory = useMemo(() => walletMemory ?? createMemoryWalletMemory(), [walletMemory]);
  return (
    <SessionRpcProvider store={store} expectedGenesisHash={environment.policy?.genesisHash ?? null}>
      <AppShell wallet={wallet} environment={environment} memory={memory} />
    </SessionRpcProvider>
  );
}

function useWalletSession(wallet: WalletController, memory: WalletMemory) {
  useEffect(() => linkWalletMemory(wallet, memory), [wallet, memory]);
  return useCallback(() => memory.set(null), [memory]);
}

function AppShell({ wallet, environment: baseEnvironment, memory }: { wallet: WalletController; environment: AppEnvironment; memory: WalletMemory }) {
  const rpc = useSessionRpc();
  const relayVersion = useRelayDiscoveryVersion();
  const environment = useMemo(() => withSessionRpc(baseEnvironment, rpc.user, relayVersion > 0), [baseEnvironment, rpc.user, relayVersion]);
  const pageEnvironment = useMemo(() => withSessionRpc(baseEnvironment, undefined, relayVersion > 0), [baseEnvironment, relayVersion]);
  const forgetWallet = useWalletSession(wallet, memory);
  const [rpcOpen, setRpcOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const rpcLabel = useRpcLabel();
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuPanelRef = useRef<HTMLElement>(null);
  const restoreMenuFocus = useRef(false);
  const wasMenuOpen = useRef(false);
  const closeMenu = useCallback((restoreFocus: boolean) => {
    restoreMenuFocus.current = restoreFocus;
    setMenuOpen(false);
  }, []);
  const toggleMenu = useCallback(() => {
    restoreMenuFocus.current = true;
    setMenuOpen((o) => !o);
  }, []);
  const openRpcFromMenu = useCallback(() => {
    menuButtonRef.current?.focus({ preventScroll: true });
    closeMenu(false);
    setRpcOpen(true);
  }, [closeMenu]);
  useEffect(() => {
    if (menuOpen) {
      (menuPanelRef.current?.querySelector('a') ?? menuPanelRef.current)?.focus({ preventScroll: true });
    } else if (wasMenuOpen.current && restoreMenuFocus.current) {
      menuButtonRef.current?.focus({ preventScroll: true });
    }
    wasMenuOpen.current = menuOpen;
  }, [menuOpen]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu(true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen, closeMenu]);
  const devTools = baseEnvironment.developerTools ?? null;
  const resolveRoute = useCallback((): Route => {
    const parsed = parseRoute(location.pathname, location.hash);
    if (parsed.name !== 'dev' || devTools !== null) return parsed;
    if (location.hash.startsWith('#/')) history.replaceState(history.state, '', `${location.pathname}${location.search}#/`);
    return { name: 'home' };
  }, [devTools]);
  const [route, setRoute] = useState<Route>(resolveRoute);
  const mainRef = useRef<HTMLElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  if (typeof document !== 'undefined') installAppStyles();
  useHeaderFit(headerRef);
  useApplyTheme();
  const openRpc = useCallback(() => setRpcOpen(true), []);
  const closeRpc = useCallback(() => setRpcOpen(false), []);
  const popOverlays = useCallback(() => {
    setRpcOpen(false);
    closeMenu(false);
  }, [closeMenu]);
  const takeOverlayEntry = useOverlayHistory(rpcOpen ? 'rpc' : menuOpen ? 'menu' : null, popOverlays);
  useEffect(() => {
    const update = () =>
      setRoute((prev) => {
        const next = resolveRoute();
        return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
      });
    window.addEventListener('hashchange', update);
    window.addEventListener('popstate', update);
    return () => {
      window.removeEventListener('hashchange', update);
      window.removeEventListener('popstate', update);
    };
  }, [resolveRoute]);
  useEffect(() => {
    document.title = route.name === 'token' ? `Token ${route.mint.slice(0, 4)}…${route.mint.slice(-4)} — zkfun` : route.name === 'home' ? 'zkfun' : route.name === 'paper' ? `${paperName(paperBySlug(route.slug)!)} — zkfun` : `${route.name === 'dev' ? (devTools?.diagnosticsTitle ?? 'zkfun') : TITLES[route.name]} — zkfun`;
    window.scrollTo?.(0, 0);
  }, [route, devTools]);

  return (
    <RpcDrawerProvider open={openRpc}>
    <div className="zk-app">
      <WalletContinuePrompt />
      <a
        className="zk-skip"
        href="#zk-main"
        onClick={(e) => {
          e.preventDefault();
          mainRef.current?.focus();
        }}
      >
        Skip to content
      </a>
      <header className="zk-header" ref={headerRef} data-testid="site-header" data-menu={menuOpen ? 'open' : 'closed'}>
        <a className="zk-brand" href="#/" aria-label="zkfun home">
          <BrandMark />
        </a>
        {environment.testNetwork && devTools && <devTools.TestNetworkBadge label={environment.testNetwork.label} />}
        <div className="zk-header-actions">
          <ThemeSwitch />
          <RpcIndicator open={rpcOpen} onToggle={() => setRpcOpen((o) => !o)} />
          <WalletMenu wallet={wallet} onUserDisconnect={forgetWallet} memory={memory} />
        </div>
        <MenuButton open={menuOpen} onToggle={toggleMenu} buttonRef={menuButtonRef} />
        <HeaderMenuPanel
          route={route.name === 'docs' ? { name: 'docs', section: route.section } : { name: route.name }}
          open={menuOpen}
          rpcLabel={rpcLabel}
          themeSwitch={<ThemeSwitch testId="nav-theme-switch" />}
          onNavigate={(e) => {
            const href = e.currentTarget.getAttribute('href');
            const plain = e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.defaultPrevented;
            if (plain && href && takeOverlayEntry(href)) {
              e.preventDefault();
              setRoute(resolveRoute());
            }
            closeMenu(false);
          }}
          onOpenRpc={openRpcFromMenu}
          panelRef={menuPanelRef}
        />
      </header>
      {menuOpen && <div className="zk-menu-backdrop" data-testid="nav-backdrop" aria-hidden="true" onClick={() => closeMenu(true)} />}
      {rpcOpen && <RpcDrawer onClose={closeRpc} environment={environment} />}
      <main id="zk-main" ref={mainRef} tabIndex={-1} data-route={route.name}>
        {route.name === 'home' && <HomePage environment={environment} />}
        {route.name === 'token' && <TokenRoute key={route.mint} mint={route.mint} environment={pageEnvironment} wallet={wallet} />}
        {route.name === 'invalid-token' && (
          <>
            <h1>Token</h1>
            <p role="alert">This is not a valid token mint address.</p>
          </>
        )}
        {route.name === 'launch' && <LaunchPage wallet={wallet} environment={pageEnvironment} />}
        {(route.name === 'terminal' || route.name === 'trenches') && <TerminalPage key="terminal" environment={environment} />}
        {route.name === 'trending' && <TerminalPage key="trending" environment={environment} legacyTab="trending" />}
        {route.name === 'positions' && <PositionsPage key="positions" environment={environment} wallet={wallet} />}
        {route.name === 'launches' && <PositionsPage key="launches" environment={environment} wallet={wallet} initialTab="launches" />}
        {route.name === 'verify' && <VerifyPage environment={environment} />}
        {route.name === 'papers' && <PapersPage />}
        {route.name === 'paper' && <PaperPage key={route.slug} slug={route.slug} />}
        {route.name === 'stats' && <StatsPage environment={environment} />}
        {route.name === 'docs' && <DocsPage section={route.section ?? 'start'} environment={environment} />}
        {route.name === 'privacy' && <PrivacyPage environment={environment} />}
        {route.name === 'faq' && <FaqPage />}
        {route.name === 'network' && <NetworkPage environment={environment} />}
        {route.name === 'dev' && devTools && <devTools.DiagnosticsPage endpoints={environment.endpoints} />}
      </main>
      <footer className="zk-footer" data-testid="footer">
        <div className="zk-footer-cols">
          <div>
            <a className="zk-brand" href="#/" aria-label="zkfun home" style={{ fontSize: 22 }}>
              <BrandMark />
            </a>
          </div>
          <nav aria-label="Product">
            <h2>Product</h2>
            <ul>
              <li>
                <a href="#/terminal">Terminal</a>
              </li>
              <li>
                <a href="#/launch">Launch</a>
              </li>
              <li>
                <a href="#/positions">Positions</a>
              </li>
              <li>
                <a href="#/stats">Stats</a>
              </li>
            </ul>
          </nav>
          <nav aria-label="Learn">
            <h2>Learn</h2>
            <ul>
              <li>
                <a href="#/docs">Docs</a>
              </li>
              <li>
                <a href="#/faq">FAQ</a>
              </li>
              <li>
                <a href="#/privacy">Privacy</a>
              </li>
              <li>
                <a href="#/docs/papers">Papers</a>
              </li>
            </ul>
          </nav>
          <nav aria-label="Tools">
            <h2>Tools</h2>
            <ul>
              <li>
                <a href="#/verify">Verify</a>
              </li>
              <li>
                <a href="#/network">Network status</a>
              </li>
              <li>
                <button className="zk-btn-link" data-testid="footer-rpc" onClick={() => setRpcOpen(true)}>
                  RPC settings
                </button>
              </li>
            </ul>
          </nav>
        </div>
        {environment.testNetwork && (
          <p className="zk-footer-note" data-testid="footer-note">
            {environment.label}.
          </p>
        )}
        {route.name === 'home' && <NetworkStatus environment={environment} />}
      </footer>
    </div>
    </RpcDrawerProvider>
  );
}
