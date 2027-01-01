import { parseUserRpcUrl } from '../chain/rpc';
import { DEFAULT_USER_RPC_MODE, USER_RPC_MODES, type UserRpcMode } from '../chain/rpc-routing';

export type SessionKey = 'rpcUrl' | 'rpcMode';

export const SESSION_STORAGE_KEYS: Readonly<Record<SessionKey, string>> = Object.freeze({ rpcUrl: 'zkfun.session.rpcUrl', rpcMode: 'zkfun.session.rpcMode' });

export type SessionStore = Readonly<{
  kind: 'browser' | 'memory';
  get(key: SessionKey): string | null;
  set(key: SessionKey, value: string | null): void;
}>;

const MAX_VALUE_LENGTH = 2048;

export function createMemorySessionStore(): SessionStore {
  const values = new Map<SessionKey, string>();
  return {
    kind: 'memory',
    get: (key) => values.get(key) ?? null,
    set: (key, value) => void (value === null ? values.delete(key) : values.set(key, value)),
  };
}

export function createBrowserSessionStore(): SessionStore {
  const fallback = createMemorySessionStore();
  const storage = (): Storage | null => {
    try {
      return typeof window === 'undefined' ? null : window.sessionStorage;
    } catch {
      return null;
    }
  };
  return {
    kind: 'browser',
    get(key) {
      try {
        const s = storage();
        if (s === null) return fallback.get(key);
        const value = s.getItem(SESSION_STORAGE_KEYS[key]);
        return value !== null && value.length <= MAX_VALUE_LENGTH ? value : null;
      } catch {
        return fallback.get(key);
      }
    },
    set(key, value) {
      fallback.set(key, value);
      try {
        const s = storage();
        if (s === null) return;
        if (value === null) s.removeItem(SESSION_STORAGE_KEYS[key]);
        else if (value.length <= MAX_VALUE_LENGTH) s.setItem(SESSION_STORAGE_KEYS[key], value);
      } catch {}
    },
  };
}

export function readSessionRpcUrl(store: SessionStore): string | undefined {
  const raw = store.get('rpcUrl');
  if (raw === null) return undefined;
  const parsed = parseUserRpcUrl(raw);
  if (parsed.ok) return parsed.url;
  store.set('rpcUrl', null);
  return undefined;
}

export function readSessionRpcMode(store: SessionStore): UserRpcMode {
  const raw = store.get('rpcMode');
  return (USER_RPC_MODES as readonly string[]).includes(raw ?? '') ? (raw as UserRpcMode) : DEFAULT_USER_RPC_MODE;
}
