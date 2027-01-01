import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

export const LIST_REFRESH_MS = 20_000;
export const TOKEN_MARKET_REFRESH_MS = 10_000;

export type VisibilitySource = Readonly<{ isVisible(): boolean; subscribe(listener: () => void): () => void }>;

export const documentVisibility: VisibilitySource = {
  isVisible: () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
  subscribe: (listener) => {
    if (typeof document === 'undefined') return () => {};
    document.addEventListener('visibilitychange', listener);
    return () => document.removeEventListener('visibilitychange', listener);
  },
};

export type SchedulerClock = Readonly<{
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}>;

const realClock: SchedulerClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type RefreshScheduler = Readonly<{
  start(): void;
  stop(): void;
  refreshNow(): Promise<void>;
  lastAttemptAt(): number | null;
}>;

export function createRefreshScheduler(
  run: () => Promise<void>,
  options: Readonly<{ intervalMs: number; visibility?: VisibilitySource; clock?: SchedulerClock }>,
): RefreshScheduler {
  const visibility = options.visibility ?? documentVisibility;
  const clock = options.clock ?? realClock;
  let timer: unknown = null;
  let inFlight: Promise<void> | null = null;
  let lastAttempt: number | null = null;
  let started = false;
  let unsubscribe: (() => void) | null = null;

  const clear = () => {
    if (timer !== null) clock.clearTimeout(timer);
    timer = null;
  };
  const schedule = () => {
    clear();
    if (!started || inFlight !== null || (lastAttempt !== null && !visibility.isVisible())) return;
    const due = lastAttempt === null ? 0 : Math.max(0, lastAttempt + options.intervalMs - clock.now());
    timer = clock.setTimeout(() => {
      timer = null;
      void execute();
    }, due);
  };
  const execute = (): Promise<void> => {
    if (inFlight !== null) return inFlight;
    lastAttempt = clock.now();
    inFlight = run()
      .catch(() => undefined)
      .finally(() => {
        inFlight = null;
        schedule();
      });
    return inFlight;
  };
  const onVisibility = () => {
    if (!started) return;
    if (visibility.isVisible()) schedule();
    else clear();
  };

  return {
    start() {
      if (started) return;
      started = true;
      unsubscribe = visibility.subscribe(onVisibility);
      schedule();
    },
    stop() {
      started = false;
      clear();
      unsubscribe?.();
      unsubscribe = null;
    },
    refreshNow: () => execute(),
    lastAttemptAt: () => lastAttempt,
  };
}

export type AutoRefreshState<T> = Readonly<{
  value: T | null;
  error: string | null;
  loading: boolean;
  updatedAt: number | null;
  refresh: () => void;
}>;

export function useAutoRefresh<T>(key: string | null, load: () => Promise<T>, intervalMs: number, visibility: VisibilitySource = documentVisibility): AutoRefreshState<T> {
  const [state, setState] = useState<{ value: T | null; error: string | null; loading: boolean; updatedAt: number | null }>({ value: null, error: null, loading: key !== null, updatedAt: null });
  const loadRef = useRef(load);
  loadRef.current = load;
  const schedulerRef = useRef<RefreshScheduler | null>(null);

  useEffect(() => {
    setState({ value: null, error: null, loading: key !== null, updatedAt: null });
    if (key === null) return;
    let active = true;
    const scheduler = createRefreshScheduler(
      async () => {
        setState((s) => ({ ...s, loading: true }));
        try {
          const value = await loadRef.current();
          if (active) setState({ value, error: null, loading: false, updatedAt: Date.now() });
        } catch (error) {
          if (active) setState((s) => ({ ...s, error: error instanceof Error ? error.message : String(error), loading: false }));
        }
      },
      { intervalMs, visibility },
    );
    schedulerRef.current = scheduler;
    scheduler.start();
    return () => {
      active = false;
      scheduler.stop();
      schedulerRef.current = null;
    };
  }, [key, intervalMs, visibility]);

  const refresh = useCallback(() => {
    void schedulerRef.current?.refreshNow();
  }, []);
  return { ...state, refresh };
}

export function useNowSeconds(visibility: VisibilitySource = documentVisibility): number {
  const subscribe = useCallback(
    (listener: () => void) => {
      const tick = setInterval(() => {
        if (visibility.isVisible()) listener();
      }, 1_000);
      const off = visibility.subscribe(listener);
      return () => {
        clearInterval(tick);
        off();
      };
    },
    [visibility],
  );
  return useSyncExternalStore(subscribe, () => Math.floor(Date.now() / 1000));
}

export function formatAgo(updatedAtMs: number | null, nowSeconds: number): string {
  if (updatedAtMs === null) return 'not updated yet';
  const seconds = Math.max(0, nowSeconds - Math.floor(updatedAtMs / 1000));
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds} seconds ago`;
  const minutes = Math.floor(seconds / 60);
  return minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`;
}

export function createActivityThrottle(fire: () => void, options: Readonly<{ delayMs: number; minGapMs: number; settleMs: number; clock?: SchedulerClock }>) {
  const clock = options.clock ?? realClock;
  let lastFire = -Infinity;
  let pending: unknown = null;
  let settle: unknown = null;
  let stopped = false;
  const run = () => {
    if (stopped) return;
    lastFire = clock.now();
    fire();
  };
  return {
    signal() {
      if (stopped) return;
      if (pending === null) {
        const due = Math.max(options.delayMs, lastFire + options.minGapMs - clock.now());
        pending = clock.setTimeout(() => {
          pending = null;
          run();
        }, due);
      }
      if (settle !== null) clock.clearTimeout(settle);
      settle = clock.setTimeout(() => {
        settle = null;
        if (pending === null) run();
      }, options.settleMs);
    },
    stop() {
      stopped = true;
      if (pending !== null) clock.clearTimeout(pending);
      if (settle !== null) clock.clearTimeout(settle);
      pending = settle = null;
    },
  };
}

export const FEE_ACTIVITY_REFRESH = Object.freeze({ delayMs: 6_000, minGapMs: 10_000, settleMs: 20_000 });
export const AUDIT_ACTIVITY_REFRESH = Object.freeze({ delayMs: 6_000, minGapMs: 30_000, settleMs: 20_000 });

export function useActivityTick(signal: string | bigint | null, options: Readonly<{ delayMs: number; minGapMs: number; settleMs: number }>): number {
  const [tick, setTick] = useState(0);
  const throttle = useRef<ReturnType<typeof createActivityThrottle> | null>(null);
  const baseline = useRef<string | bigint | null>(null);
  const { delayMs, minGapMs, settleMs } = options;
  useEffect(() => {
    const t = createActivityThrottle(() => setTick((n) => n + 1), { delayMs, minGapMs, settleMs });
    throttle.current = t;
    return () => {
      t.stop();
      throttle.current = null;
    };
  }, [delayMs, minGapMs, settleMs]);
  useEffect(() => {
    if (signal === null) return;
    if (baseline.current === null) {
      baseline.current = signal;
      return;
    }
    if (signal === baseline.current) return;
    baseline.current = signal;
    throttle.current?.signal();
  }, [signal]);
  return tick;
}
