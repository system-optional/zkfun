import type { MouseEvent, ReactNode, Ref } from 'react';

export const MENU_PAGES = [
  { name: 'home', href: '#/', label: 'Home', match: ['home'] },
  { name: 'terminal', href: '#/terminal', label: 'Terminal', match: ['terminal', 'trenches', 'trending'] },
  { name: 'launch', href: '#/launch', label: 'Launch', match: ['launch'] },
  { name: 'positions', href: '#/positions', label: 'Positions', match: ['positions', 'launches'] },
  { name: 'verify', href: '#/verify', label: 'Verify', match: ['verify'] },
] as const;

export const MENU_LEARN = [
  { name: 'docs', href: '#/docs', label: 'Docs' },
  { name: 'faq', href: '#/faq', label: 'FAQ' },
  { name: 'privacy', href: '#/privacy', label: 'Privacy' },
  { name: 'papers', href: '#/docs/papers', label: 'Papers' },
] as const;

export const MENU_NETWORK = { name: 'network', href: '#/network', label: 'Network status' } as const;

export function menuEntryCurrent(entry: string, route: { name: string; section?: string }): boolean {
  switch (entry) {
    case 'docs':
      return route.name === 'docs' && route.section !== 'papers';
    case 'papers':
      return route.name === 'papers' || route.name === 'paper' || (route.name === 'docs' && route.section === 'papers');
    default:
      return route.name === entry;
  }
}

function MenuIcon({ open }: { open: boolean }) {
  return (
    <svg className="zk-menu-icon" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
      {open ? <path d="M4 4l10 10M14 4L4 14" /> : <path d="M2.5 5h13M2.5 9h13M2.5 13h13" />}
    </svg>
  );
}

export function MenuButton({ open, onToggle, buttonRef }: { open: boolean; onToggle: () => void; buttonRef: Ref<HTMLButtonElement> }) {
  return (
    <button ref={buttonRef} type="button" className="zk-menu-btn" aria-expanded={open} aria-controls="zk-nav" data-testid="nav-menu" onClick={onToggle}>
      <MenuIcon open={open} />
      <span>{open ? 'Close' : 'Menu'}</span>
    </button>
  );
}

export function HeaderMenuPanel({
  route,
  open,
  rpcLabel,
  themeSwitch,
  onNavigate,
  onOpenRpc,
  panelRef,
}: {
  route: { name: string; section?: string };
  open: boolean;
  rpcLabel: string;
  themeSwitch: ReactNode;
  onNavigate: (e: MouseEvent<HTMLAnchorElement>) => void;
  onOpenRpc: () => void;
  panelRef?: Ref<HTMLElement>;
}) {
  const link = (entry: { name: string; href: string; label: string }, current: boolean, testId: string) => (
    <li key={entry.name}>
      <a href={entry.href} data-testid={testId} aria-current={current ? 'page' : undefined} onClick={onNavigate}>
        {entry.label}
      </a>
    </li>
  );
  return (
    <nav aria-label="Main" className="zk-nav" id="zk-nav" data-open={open ? 'true' : 'false'} data-testid="nav-panel" tabIndex={-1} ref={panelRef}>
      <div className="zk-nav-group">
        <p className="zk-nav-group-label" id="zk-nav-pages">
          Pages
        </p>
        <ul aria-labelledby="zk-nav-pages">{MENU_PAGES.map((item) => link(item, (item.match as readonly string[]).includes(route.name), `nav-${item.name}`))}</ul>
      </div>
      <div className="zk-nav-group zk-nav-extra">
        <p className="zk-nav-group-label" id="zk-nav-learn">
          Learn
        </p>
        <ul aria-labelledby="zk-nav-learn">{MENU_LEARN.map((item) => link(item, menuEntryCurrent(item.name, route), `nav-${item.name}`))}</ul>
      </div>
      <div className="zk-nav-group zk-nav-extra">
        <p className="zk-nav-group-label" id="zk-nav-tools">
          Tools
        </p>
        <ul aria-labelledby="zk-nav-tools">
          {link(MENU_NETWORK, menuEntryCurrent('network', route), 'nav-network')}
          <li>
            <button type="button" className="zk-nav-rpc" data-testid="nav-rpc" onClick={onOpenRpc}>
              <span>RPC provider</span>
              <span className="zk-nav-rpc-state">{rpcLabel}</span>
            </button>
          </li>
        </ul>
      </div>
      <div className="zk-nav-theme zk-nav-extra">
        <span className="zk-small zk-muted">Theme</span> {themeSwitch}
      </div>
    </nav>
  );
}
