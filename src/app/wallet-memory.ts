import type { WalletController } from '../wallet/wallet';

export const WALLET_MEMORY_KEY = 'zkfun.wallet';

const MAX_NAME_LENGTH = 128;

export type WalletMemory = Readonly<{
  kind: 'local' | 'memory';
  get(): string | null;
  set(name: string | null): void;
  subscribe(listener: (name: string | null) => void): () => void;
}>;

export function validWalletName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_NAME_LENGTH && !/[\u0000-\u001f\u007f]/.test(value);
}

export function createMemoryWalletMemory(): WalletMemory {
  let value: string | null = null;
  return {
    kind: 'memory',
    get: () => value,
    set: (name) => void (value = validWalletName(name) ? name : null),
    subscribe: () => () => {},
  };
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type EventTargetLike = Pick<Window, 'addEventListener' | 'removeEventListener'>;

export function createBrowserWalletMemory(options: Readonly<{ storage?: StorageLike | null; events?: EventTargetLike | null }> = {}): WalletMemory {
  const storage = options.storage !== undefined ? options.storage : browserStorage();
  const events = options.events !== undefined ? options.events : typeof window === 'undefined' ? null : window;
  const fallback = createMemoryWalletMemory();
  if (storage === null) return fallback;
  return {
    kind: 'local',
    get() {
      try {
        const value = storage.getItem(WALLET_MEMORY_KEY);
        return validWalletName(value) ? value : null;
      } catch {
        return fallback.get();
      }
    },
    set(name) {
      fallback.set(name);
      try {
        if (name === null || !validWalletName(name)) storage.removeItem(WALLET_MEMORY_KEY);
        else if (storage.getItem(WALLET_MEMORY_KEY) !== name) storage.setItem(WALLET_MEMORY_KEY, name);
      } catch {}
    },
    subscribe(listener) {
      if (events === null) return () => {};
      const onStorage = (event: StorageEvent) => {
        if (event.key !== WALLET_MEMORY_KEY && event.key !== null) return;
        if (event.storageArea !== undefined && event.storageArea !== null && event.storageArea !== storage) return;
        const next = event.key === null ? null : event.newValue;
        listener(validWalletName(next) ? next : null);
      };
      events.addEventListener('storage', onStorage as EventListener);
      return () => events.removeEventListener('storage', onStorage as EventListener);
    },
  };
}

export function linkWalletMemory(wallet: WalletController, memory: WalletMemory): () => void {
  const remembered = memory.get();
  if (remembered !== null) void wallet.restore(remembered);
  let connectedTo: string | null = null;
  const offWallet = wallet.subscribe(() => {
    const s = wallet.getState();
    const name = s.status === 'connected' ? (s.connected?.walletName ?? null) : null;
    if (name !== null && memory.get() !== name) memory.set(name);
    if (name === null && s.status === 'disconnected' && connectedTo !== null && memory.get() === connectedTo) memory.set(null);
    if (s.status !== 'connecting') connectedTo = name;
  });
  const offOtherTabs = memory.subscribe((name) => {
    const s = wallet.getState();
    if (name === null) {
      if (s.status !== 'disconnected') void wallet.disconnect();
      return;
    }
    if (s.status === 'disconnected') void wallet.restore(name);
  });
  return () => {
    offWallet();
    offOtherTabs();
  };
}

function browserStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}
