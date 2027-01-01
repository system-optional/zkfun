export const VERIFY_PRIORITY = Object.freeze({ visible: 0, next: 1, newTab: 2, trending: 3, graduating: 4, search: 5, active: 6, history: 7 });
const LEVELS = 8;
export const FOREGROUND_BELOW = 2;

export type VerifyQueueStats = Readonly<{
  queued: number;
  running: number;
  runningForeground: number;
  completed: number;
  byPriority: readonly number[];
}>;

export type VerifyQueue<K> = Readonly<{
  add(entries: Iterable<readonly [K, number]>, requeue?: boolean): void;
  demand(source: string, keys: readonly K[], priority: number): void;
  remove(key: K): void;
  poke(): void;
  isQueued(key: K): boolean;
  isRunning(key: K): boolean;
  priorityOf(key: K): number | null;
  stats(): VerifyQueueStats;
  idle(): Promise<void>;
  close(): void;
}>;

export type VerifyQueueOptions<K> = Readonly<{
  run: (key: K, priority: number) => Promise<void>;
  concurrency?: number;
  reservedForeground?: number;
  backgroundAllowed?: () => boolean;
}>;

export const DEFAULT_VERIFY_CONCURRENCY = 4;

export function createVerifyQueue<K>(options: VerifyQueueOptions<K>): VerifyQueue<K> {
  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_VERIFY_CONCURRENCY);
  const reserved = Math.min(concurrency - 1, Math.max(0, options.reservedForeground ?? 1));
  const backgroundAllowed = options.backgroundAllowed ?? (() => true);
  const buckets: Set<K>[] = Array.from({ length: LEVELS }, () => new Set<K>());
  const base = new Map<K, number>();
  const demands = new Map<string, Readonly<{ priority: number; keys: ReadonlySet<K> }>>();
  const level = new Map<K, number>();
  const running = new Map<K, boolean>();
  const done = new Set<K>();
  let completed = 0;
  let closed = false;
  let idleWaiters: (() => void)[] = [];

  const clamp = (p: number) => Math.min(LEVELS - 1, Math.max(0, Math.floor(p)));
  const effective = (key: K): number => {
    let p = base.get(key) ?? VERIFY_PRIORITY.history;
    for (const d of demands.values()) if (d.priority < p && d.keys.has(key)) p = d.priority;
    return clamp(p);
  };
  const place = (key: K) => {
    const now = level.get(key);
    if (now === undefined) return;
    const next = effective(key);
    if (next === now) return;
    buckets[now]!.delete(key);
    buckets[next]!.add(key);
    level.set(key, next);
  };
  const foregroundRunning = () => {
    let n = 0;
    for (const fg of running.values()) if (fg) n++;
    return n;
  };
  const settleIdle = () => {
    if (level.size === 0 && running.size === 0) {
      const w = idleWaiters;
      idleWaiters = [];
      for (const f of w) f();
    }
  };
  const pump = () => {
    if (closed) return;
    while (running.size < concurrency) {
      let picked: K | undefined;
      let pickedLevel = -1;
      for (let l = 0; l < LEVELS; l++) {
        const first = buckets[l]!.values().next();
        if (!first.done) {
          picked = first.value;
          pickedLevel = l;
          break;
        }
      }
      if (picked === undefined) break;
      const foreground = pickedLevel < FOREGROUND_BELOW;
      if (!foreground) {
        const backgroundRunning = running.size - foregroundRunning();
        if (backgroundRunning >= concurrency - reserved || !backgroundAllowed()) break;
      }
      buckets[pickedLevel]!.delete(picked);
      level.delete(picked);
      running.set(picked, foreground);
      const key = picked;
      void options
        .run(key, pickedLevel)
        .catch(() => undefined)
        .finally(() => {
          running.delete(key);
          done.add(key);
          completed++;
          pump();
          settleIdle();
        });
    }
    settleIdle();
  };

  return {
    add(entries, requeue = false) {
      for (const [key, p] of entries) {
        base.set(key, p);
        if (level.has(key)) place(key);
        else if (!running.has(key) && (requeue || !done.has(key))) {
          done.delete(key);
          const l = effective(key);
          buckets[l]!.add(key);
          level.set(key, l);
        }
      }
      pump();
    },
    demand(source, keys, priority) {
      const before = demands.get(source)?.keys ?? new Set<K>();
      const after = new Set(keys);
      if (after.size === 0) demands.delete(source);
      else demands.set(source, { priority: clamp(priority), keys: after });
      for (const k of before) if (!after.has(k)) place(k);
      for (const k of after) place(k);
      pump();
    },
    remove(key) {
      const l = level.get(key);
      if (l !== undefined) buckets[l]!.delete(key);
      level.delete(key);
      base.delete(key);
      done.delete(key);
      settleIdle();
    },
    poke: () => pump(),
    isQueued: (key) => level.has(key),
    isRunning: (key) => running.has(key),
    priorityOf: (key) => (level.has(key) ? level.get(key)! : null),
    stats: () => ({ queued: level.size, running: running.size, runningForeground: foregroundRunning(), completed, byPriority: buckets.map((b) => b.size) }),
    idle: () => (level.size === 0 && running.size === 0 ? Promise.resolve() : new Promise<void>((r) => idleWaiters.push(r))),
    close() {
      closed = true;
    },
  };
}
