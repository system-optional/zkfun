import { useCallback, useSyncExternalStore } from 'react';

import { CANDLE_INTERVALS, DEFAULT_CANDLE_INTERVAL, type CandleIntervalId } from '../market/candles';

export const PREFS_STORAGE_KEY = 'zkfun.prefs';
export const PREFS_VERSION = 1;

export const TERMINAL_TABS = ['new', 'trending', 'graduating', 'graduated', 'all'] as const;
export type TerminalTab = (typeof TERMINAL_TABS)[number];
export const TERMINAL_SORTS = ['auto', 'newest', 'fdv', 'price', 'volume', 'progress', 'trending', 'name', 'creator'] as const;
export type TerminalSort = (typeof TERMINAL_SORTS)[number];
export const TERMINAL_PAGE_SIZES = [36, 72, 144] as const;
export type TerminalPageSize = (typeof TERMINAL_PAGE_SIZES)[number];

export const SLIPPAGE_PRESETS = [50, 100, 300, 500] as const;

export const DISPLAY_UNITS = ['zec', 'usd'] as const;
export type DisplayUnit = (typeof DISPLAY_UNITS)[number];

export type Prefs = Readonly<{
  terminalTab: TerminalTab;
  terminalView: 'cards' | 'table';
  terminalSort: TerminalSort;
  terminalSortDir: 'desc' | 'asc';
  terminalPageSize: TerminalPageSize;
  displayUnit: DisplayUnit;
  openTokens: 'same' | 'new';
  chartInterval: CandleIntervalId;
  chartDisplay: 'price' | 'fdv';
  chartVolume: boolean;
  theme: 'system' | 'dark' | 'light';
  tradeSlippageBps: (typeof SLIPPAGE_PRESETS)[number];
}>;

export type PrefKey = keyof Prefs;

export const DEFAULT_PREFS: Prefs = Object.freeze({
  terminalTab: 'new',
  terminalView: 'cards',
  terminalSort: 'auto',
  terminalSortDir: 'desc',
  terminalPageSize: 36,
  displayUnit: 'zec',
  openTokens: 'same',
  chartInterval: DEFAULT_CANDLE_INTERVAL,
  chartDisplay: 'price',
  chartVolume: true,
  theme: 'system',
  tradeSlippageBps: 100,
});

const ALLOWED: { readonly [K in PrefKey]: readonly Prefs[K][] } = {
  terminalTab: TERMINAL_TABS,
  terminalView: ['cards', 'table'],
  terminalSort: TERMINAL_SORTS,
  terminalSortDir: ['desc', 'asc'],
  terminalPageSize: TERMINAL_PAGE_SIZES,
  displayUnit: DISPLAY_UNITS,
  openTokens: ['same', 'new'],
  chartInterval: CANDLE_INTERVALS.map((i) => i.id),
  chartDisplay: ['price', 'fdv'],
  chartVolume: [true, false],
  theme: ['system', 'dark', 'light'],
  tradeSlippageBps: SLIPPAGE_PRESETS,
};

export function isValidPref<K extends PrefKey>(key: K, value: unknown): value is Prefs[K] {
  return (ALLOWED[key] as readonly unknown[]).includes(value);
}

export function sanitizePrefs(values: unknown): Prefs {
  const source = typeof values === 'object' && values !== null ? (values as Record<string, unknown>) : {};
  const out: Record<string, unknown> = { ...DEFAULT_PREFS };
  for (const key of Object.keys(DEFAULT_PREFS) as PrefKey[]) if (isValidPref(key, source[key])) out[key] = source[key];
  return out as Prefs;
}

function withDisplayUnit(values: unknown): unknown {
  if (typeof values !== 'object' || values === null) return values;
  const v = values as Record<string, unknown>;
  if ('displayUnit' in v || !('terminalUnit' in v)) return values;
  return { ...v, displayUnit: v.terminalUnit };
}

export function migratePrefs(text: string | null): Readonly<{ prefs: Prefs; writable: boolean }> {
  if (text === null) return { prefs: DEFAULT_PREFS, writable: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { prefs: DEFAULT_PREFS, writable: true };
  }
  const v = (parsed as { v?: unknown } | null)?.v;
  if (typeof v === 'number' && Number.isInteger(v) && v > PREFS_VERSION) return { prefs: DEFAULT_PREFS, writable: false };
  if (v === 1) return { prefs: sanitizePrefs(withDisplayUnit((parsed as { values?: unknown }).values)), writable: true };
  return { prefs: DEFAULT_PREFS, writable: true };
}

export type PrefsStore = Readonly<{
  kind: 'local' | 'memory';
  get(): Prefs;
  set<K extends PrefKey>(key: K, value: Prefs[K]): void;
  clear(): void;
  subscribe(listener: () => void): () => void;
}>;

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function createPrefsStore(storage: StorageLike | null): PrefsStore {
  const listeners = new Set<() => void>();
  let writable = true;
  let current: Prefs = DEFAULT_PREFS;
  try {
    const read = migratePrefs(storage?.getItem(PREFS_STORAGE_KEY) ?? null);
    current = read.prefs;
    writable = read.writable;
  } catch {
    current = DEFAULT_PREFS;
  }
  const emit = () => listeners.forEach((l) => l());
  return {
    kind: storage === null ? 'memory' : 'local',
    get: () => current,
    set(key, value) {
      if (!isValidPref(key, value) || current[key] === value) return;
      current = { ...current, [key]: value };
      if (storage !== null && writable) {
        try {
          storage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ v: PREFS_VERSION, values: current }));
        } catch {}
      }
      emit();
    },
    clear() {
      current = DEFAULT_PREFS;
      writable = true;
      try {
        storage?.removeItem(PREFS_STORAGE_KEY);
      } catch {}
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function browserStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

let shared: PrefsStore | null = null;

export function appPrefs(): PrefsStore {
  shared ??= createPrefsStore(browserStorage());
  return shared;
}

export function usePref<K extends PrefKey>(key: K): readonly [Prefs[K], (value: Prefs[K]) => void] {
  const store = appPrefs();
  const value = useSyncExternalStore(store.subscribe, () => store.get()[key], () => DEFAULT_PREFS[key]);
  const set = useCallback((next: Prefs[K]) => store.set(key, next), [store, key]);
  return [value, set] as const;
}
