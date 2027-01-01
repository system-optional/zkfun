import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';

import { relayDiscovery, type RelayDiscovery } from '../chain/relay-address';
import { probeRpcCapabilities, type RpcCapabilityReport } from '../chain/rpc-capabilities';
import { DEFAULT_USER_RPC_MODE, type UserRpc, type UserRpcMode } from '../chain/rpc-routing';
import { probeLiveStream, webSocketUrlFor } from '../market/stream';
import type { AppEnvironment } from './environment';
import { readSessionRpcMode, readSessionRpcUrl, type SessionStore } from './session';

export type SessionRpc = Readonly<{
  url: string | undefined;
  mode: UserRpcMode;
  user: UserRpc | undefined;
  report: RpcCapabilityReport | null;
  probing: boolean;
  set(url: string | undefined): void;
  setMode(mode: UserRpcMode): void;
  recheck(): void;
  persistence: SessionStore['kind'];
}>;

const SessionRpcContext = createContext<SessionRpc>({
  url: undefined,
  mode: DEFAULT_USER_RPC_MODE,
  user: undefined,
  report: null,
  probing: false,
  set: () => {},
  setMode: () => {},
  recheck: () => {},
  persistence: 'memory',
});

export type CapabilityProbe = (url: string, expectedGenesisHash: string | null) => Promise<RpcCapabilityReport>;

const probes = new Map<string, Promise<RpcCapabilityReport>>();

export const browserCapabilityProbe: CapabilityProbe = (url, expectedGenesisHash) =>
  probeRpcCapabilities(url, {
    expectedGenesisHash,
    liveProbe: typeof WebSocket === 'undefined' ? null : () => probeLiveStream(webSocketUrlFor({ label: 'User RPC', url })),
  });

export function SessionRpcProvider({
  store,
  expectedGenesisHash = null,
  probe = browserCapabilityProbe,
  children,
}: {
  store: SessionStore;
  expectedGenesisHash?: string | null;
  probe?: CapabilityProbe;
  children: ReactNode;
}) {
  const [url, setUrl] = useState<string | undefined>(() => readSessionRpcUrl(store));
  const [mode, setModeState] = useState<UserRpcMode>(() => readSessionRpcMode(store));
  const [report, setReport] = useState<RpcCapabilityReport | null>(null);
  const [nonce, setNonce] = useState(0);
  const set = useCallback(
    (next: string | undefined) => {
      store.set('rpcUrl', next ?? null);
      setUrl(next);
    },
    [store],
  );
  const setMode = useCallback(
    (next: UserRpcMode) => {
      store.set('rpcMode', next);
      setModeState(next);
    },
    [store],
  );
  const recheck = useCallback(() => {
    if (url !== undefined) probes.delete(`${url}|${expectedGenesisHash ?? ''}`);
    setNonce((n) => n + 1);
  }, [url, expectedGenesisHash]);
  useEffect(() => {
    setReport(null);
    if (url === undefined) return;
    let active = true;
    const key = `${url}|${expectedGenesisHash ?? ''}`;
    let p = probes.get(key);
    if (!p) {
      p = probe(url, expectedGenesisHash);
      probes.set(key, p);
      p.catch(() => probes.delete(key));
    }
    p.then(
      (r) => active && setReport(r),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [url, expectedGenesisHash, probe, nonce]);
  const user = useMemo<UserRpc | undefined>(() => (url === undefined ? undefined : { url, mode, support: report?.support ?? null }), [url, mode, report]);
  const value = useMemo(
    () => ({ url, mode, user, report, probing: url !== undefined && report === null, set, setMode, recheck, persistence: store.kind }),
    [url, mode, user, report, set, setMode, recheck, store.kind],
  );
  return <SessionRpcContext.Provider value={value}>{children}</SessionRpcContext.Provider>;
}

export function useSessionRpc(): SessionRpc {
  return useContext(SessionRpcContext);
}

export function withSessionRpc(environment: AppEnvironment, user: UserRpc | undefined, rebuild = false): AppEnvironment {
  if (user === undefined && !rebuild) return environment;
  const descriptors = { ...Object.getOwnPropertyDescriptors(environment), ...(user === undefined ? {} : { userRpc: { value: user, enumerable: true, configurable: true, writable: true } }) };
  for (const d of Object.values(descriptors)) d.configurable = true;
  return Object.defineProperties({}, descriptors) as AppEnvironment;
}

const noSubscribe = () => () => {};
export function useRelayDiscoveryVersion(discovery: RelayDiscovery | null = relayDiscovery): number {
  return useSyncExternalStore(discovery ? discovery.subscribe : noSubscribe, discovery ? discovery.version : () => 0);
}

const RpcDrawerContext = createContext<() => void>(() => {});

export function RpcDrawerProvider({ open, children }: { open: () => void; children: ReactNode }) {
  return <RpcDrawerContext.Provider value={open}>{children}</RpcDrawerContext.Provider>;
}

export function RpcSettingsButton({ label = 'RPC settings', testId, className = 'zk-btn-sm' }: { label?: string; testId?: string; className?: string }) {
  const open = useContext(RpcDrawerContext);
  return (
    <button
      type="button"
      className={className}
      data-testid={testId}
      onClick={() => open()}
    >
      {label}
    </button>
  );
}

export function useRpcLabel(): string {
  const { url } = useSessionRpc();
  return `RPC: ${url === undefined ? 'default' : 'custom'}`;
}

export function RpcIndicator({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { url } = useSessionRpc();
  return (
    <button className="zk-btn-sm zk-rpc-indicator" data-testid="rpc-indicator" data-rpc={url === undefined ? 'default' : 'custom'} aria-expanded={open} onClick={onToggle} title="RPC provider for this browser session">
      RPC: {url === undefined ? 'default' : 'custom'}
    </button>
  );
}
