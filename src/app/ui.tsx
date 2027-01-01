import { storedBytes } from '../discovery/local-launches';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { sha256Check, type ArweaveDataFetcher } from '../discovery/arweave-index';
import { sha256Hex } from '../creator-info/revision';
import { MAX_IMAGE_BYTES, sniffImage } from '../launch/metadata';
import { COIN_INNER, COIN_MONOGRAM, COIN_RING, PRODUCT_NAME, WORDMARK } from './brand';
import { PENDING_STORAGE_BLOCKED_TEXT, SEND_LOCKS_MISSING_TEXT } from './pending-sends-storage';
import { usePref } from './prefs';
import { formatAgo, useNowSeconds } from './refresh';
import { tokenHref } from './route';

export { APP_CSS } from './theme';

export function PendingStorageBlocked({ testId = 'pending-storage-blocked', reason = 'storage' }: { testId?: string; reason?: 'storage' | 'tabs' | 'ok' }) {
  return (
    <p role="alert" className="zk-alert zk-alert-bad zk-small" data-testid={testId} data-reason={reason}>
      {reason === 'tabs' ? SEND_LOCKS_MISSING_TEXT : PENDING_STORAGE_BLOCKED_TEXT}
    </p>
  );
}

export function shortAddress(value: string): string {
  return value.length > 12 ? `${value.slice(0, 4)}…${value.slice(-4)}` : value;
}

export function AddressText({ value, full = false, testId }: { value: string; full?: boolean; testId?: string }) {
  return (
    <code title={value} data-testid={testId}>
      {full ? value : shortAddress(value)}
    </code>
  );
}

export type BadgeKind = 'official' | 'non-official' | 'unverified' | 'unavailable' | 'checking' | 'neutral' | 'info' | 'invalid';

export function Badge({ kind, children, testId }: { kind: BadgeKind; children: ReactNode; testId?: string }) {
  return (
    <span className={`zk-badge zk-badge-${kind}`} data-testid={testId} data-badge={kind}>
      {children}
    </span>
  );
}

export function SafeExternalLink({ href, testId }: { href: string; testId?: string }) {
  let url: URL | null = null;
  try {
    url = new URL(href);
  } catch {
    url = null;
  }
  if (url === null || url.protocol !== 'https:' || url.username !== '' || url.password !== '') {
    return <span data-testid={testId}>{href}</span>;
  }
  return (
    <a href={url.href} target="_blank" rel="noopener noreferrer nofollow ugc" referrerPolicy="no-referrer" data-testid={testId}>
      {url.href}
    </a>
  );
}

export function KeyValues({ items, testId }: { items: readonly (readonly [string, ReactNode] | null | false)[]; testId?: string }) {
  return (
    <dl className="zk-kv" data-testid={testId}>
      {items
        .filter((x): x is readonly [string, ReactNode] => Array.isArray(x))
        .map(([label, value]) => (
          <div key={label} style={{ display: 'contents' }}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
    </dl>
  );
}

function keepInView(target: HTMLElement, ms = 2500): void {
  if (typeof ResizeObserver === 'undefined') return;
  const start = target.getBoundingClientRect().top;
  const stop = () => {
    observer.disconnect();
    clearTimeout(timer);
    for (const e of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) window.removeEventListener(e, stop);
  };
  const observer = new ResizeObserver(() => {
    if (Math.abs(target.getBoundingClientRect().top - start) > 2) target.scrollIntoView({ block: 'start' });
  });
  observer.observe(document.body);
  const timer = setTimeout(stop, ms);
  for (const e of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) window.addEventListener(e, stop, { passive: true });
}

export function JumpLink({ to, children, testId }: { to: string | readonly string[]; children: ReactNode; testId?: string }) {
  return (
    <button
      type="button"
      className="zk-btn-link"
      data-testid={testId}
      onClick={() => {
        const target = (typeof to === 'string' ? [to] : to).map((id) => document.getElementById(id)).find((el) => el !== null) ?? null;
        for (let el = target?.parentElement ?? null; el; el = el.parentElement) if (el instanceof HTMLDetailsElement) el.open = true;
        if (!target) return;
        target.scrollIntoView({ block: 'start' });
        keepInView(target);
      }}
    >
      {children}
    </button>
  );
}

const SUBSCRIPT_RUN = /([₀₁₂₃₄₅₆₇₈₉]+)/;

export function NumText({ text }: { text: string }) {
  if (!SUBSCRIPT_RUN.test(text)) return <>{text}</>;
  return (
    <span className="zk-numtext">
      {text.split(SUBSCRIPT_RUN).map((part, i) =>
        i % 2 === 1 ? (
          <sub key={i} className="zk-zeros" title={`${[...part].map((c) => '₀₁₂₃₄₅₆₇₈₉'.indexOf(c)).join('')} zeros`}>
            {[...part].map((c) => '₀₁₂₃₄₅₆₇₈₉'.indexOf(c)).join('')}
          </sub>
        ) : (
          part
        ),
      )}
    </span>
  );
}

export function Metric({ label, value, hint, testId, tone }: { label: string; value: ReactNode; hint?: ReactNode; testId?: string; tone?: 'good' | 'accent' }) {
  return (
    <div className={`zk-metric${tone ? ` zk-metric-${tone}` : ''}`} data-testid={testId}>
      <div className="zk-metric-label">{label}</div>
      <div className="zk-metric-value">{value}</div>
      {hint !== undefined && <div className="zk-metric-hint">{hint}</div>}
    </div>
  );
}

export const FlatFoldContext = createContext(false);

export function FoldCard({
  title,
  headingId,
  hint,
  testId,
  defaultOpen = false,
  data,
  children,
}: {
  title: ReactNode;
  headingId: string;
  hint?: ReactNode;
  testId: string;
  defaultOpen?: boolean;
  data?: Readonly<Record<`data-${string}`, string | number>>;
  children: ReactNode;
}) {
  const flat = useContext(FlatFoldContext);
  if (flat) {
    return (
      <section className="zk-subsection" aria-labelledby={headingId} data-testid={testId} {...data}>
        <div className="zk-subsection-head">
          <h3 id={headingId}>{title}</h3>
          {hint !== undefined && <span className="zk-small zk-muted">{hint}</span>}
        </div>
        {children}
      </section>
    );
  }
  return (
    <details className="zk-card zk-fold" aria-labelledby={headingId} data-testid={testId} open={defaultOpen || undefined} {...data}>
      <summary className="zk-fold-summary">
        <h2 id={headingId}>{title}</h2>
        {hint !== undefined && <span className="zk-small zk-muted">{hint}</span>}
      </summary>
      <div className="zk-fold-body">{children}</div>
    </details>
  );
}

export function Collapsible({ title, children, testId, open }: { title: ReactNode; children: ReactNode; testId?: string; open?: boolean }) {
  return (
    <details className="zk-collapse" data-testid={testId} open={open}>
      <summary>{title}</summary>
      <div className="zk-collapse-body">{children}</div>
    </details>
  );
}

export function FreshnessBar({
  updatedAt,
  loading,
  error,
  onRefresh,
  testId,
}: {
  updatedAt: number | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  testId: string;
}) {
  const now = useNowSeconds();
  return (
    <div className="zk-fresh" data-testid={testId} data-updated-at={updatedAt ?? ''} data-error={error ? 'true' : 'false'}>
      <span className={`zk-dot${error ? ' zk-dot-bad' : loading ? ' zk-dot-busy' : ''}`} aria-hidden="true" />
      <span data-testid={`${testId}-ago`}>{updatedAt === null ? (loading ? 'Loading…' : 'Not loaded') : `Updated ${formatAgo(updatedAt, now)}`}</span>
      {error && (
        <span className="zk-fresh-error" data-testid={`${testId}-error`}>
          Refresh failed: {error}
          {updatedAt !== null ? ' (showing the last good data)' : ''}
        </span>
      )}
      <button className="zk-btn-sm" onClick={onRefresh} disabled={loading} data-testid={`${testId}-refresh`}>
        {loading && updatedAt !== null ? 'Refreshing…' : 'Refresh'}
      </button>
    </div>
  );
}

export function formatLocalTime(unixSeconds: bigint | string | number, timeZone?: string): string {
  const ms = Number(BigInt(unixSeconds)) * 1000;
  if (!Number.isFinite(ms)) return String(unixSeconds);
  return new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short', timeZone }).format(ms);
}

export function formatUtc(unixSeconds: bigint | string | number): string {
  const ms = Number(BigInt(unixSeconds)) * 1000;
  if (!Number.isFinite(ms)) return String(unixSeconds);
  return `${new Date(ms).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, '')} UTC`;
}

export function formatBps(bps: bigint): string {
  return `${bps / 100n}.${(bps % 100n).toString().padStart(2, '0')}%`;
}

export function formatAge(seconds: bigint | number): string {
  const s = Math.max(0, Number(seconds));
  if (s < 60) return `${Math.floor(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86_400)}d`;
}

export function compactDecimal(text: string, maxFraction = 4): string {
  const negative = text.startsWith('-');
  const [whole = '0', fraction = ''] = (negative ? text.slice(1) : text).split('.');
  let out: string;
  if (whole !== '0' || fraction === '') {
    const f = fraction.slice(0, maxFraction).replace(/0+$/, '');
    out = f ? `${whole}.${f}` : whole;
  } else {
    const firstNonZero = fraction.search(/[1-9]/);
    out = firstNonZero < 0 ? '0' : `0.${fraction.slice(0, firstNonZero + 4).replace(/0+$/, '')}`;
  }
  return negative ? `-${out}` : out;
}

export type AsyncState<T> = Readonly<{ status: 'loading' | 'done' | 'error'; value: T | null; error: string | null; reload: () => void }>;

export function useAsync<T>(key: string | null, run: () => Promise<T>): AsyncState<T> {
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<{ status: 'loading' | 'done' | 'error'; value: T | null; error: string | null }>({ status: 'loading', value: null, error: null });
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    setState({ status: 'loading', value: null, error: null });
    runRef
      .current()
      .then((value) => {
        if (!cancelled) setState({ status: 'done', value, error: null });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ status: 'error', value: null, error: error instanceof Error ? error.message : String(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [key, nonce]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}

const imageCache = new Map<string, Promise<string | null>>();

export function loadVerifiedImage(fetchData: ArweaveDataFetcher, id: string, sha256: string, mime: string, reload = false): Promise<string | null> {
  const key = `${id}:${sha256}`;
  let entry = imageCache.get(key);
  if (!entry) {
    entry = (async () => {
      const stored = storedBytes(id);
      let bytes: Uint8Array | null = stored !== null && stored.length <= MAX_IMAGE_BYTES ? stored : null;
      if (bytes === null) bytes = await fetchData(id, MAX_IMAGE_BYTES, { ...(reload ? { reload: true } : {}), accept: sha256Check(sha256) }).catch(() => null);
      if (bytes === null || (await sha256Hex(bytes)) !== sha256 || sniffImage(bytes) !== mime) return null;
      return URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }));
    })();
    imageCache.set(key, entry);
    entry.then(
      (url) => {
        if (url === null) imageCache.delete(key);
      },
      () => imageCache.delete(key),
    );
  }
  return entry;
}

export const IMAGE_RETRY_PAUSES_MS: readonly number[] = [15_000, 30_000, 45_000, 60_000, 90_000, 120_000, 120_000, 120_000, 0];

export function imagePlaceholderLetters(symbol: string | null | undefined): string {
  return Array.from((symbol ?? '').trim()).slice(0, 4).join('').toUpperCase();
}

type ImageSchedule = { attempt: number; nextAt: number; timer: ReturnType<typeof setTimeout> | null; running: boolean; listeners: Set<(url: string) => void>; pauses: readonly number[]; fetchData: ArweaveDataFetcher; image: Readonly<{ id: string; sha256: string; mime: string }> };
const imageSchedules = new Map<string, ImageSchedule>();
const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';

function pumpImage(key: string): void {
  const sch = imageSchedules.get(key);
  if (!sch || sch.timer !== null || sch.running || sch.listeners.size === 0) return;
  const fire = () => {
    sch.timer = null;
    if (sch.listeners.size === 0) return;
    if (!visible()) return void document.addEventListener('visibilitychange', () => pumpImage(key), { once: true });
    sch.running = true;
    const n = sch.attempt++;
    void loadVerifiedImage(sch.fetchData, sch.image.id, sch.image.sha256, sch.image.mime, n > 0).then((url) => {
      sch.running = false;
      if (url !== null) {
        imageSchedules.delete(key);
        for (const l of sch.listeners) l(url);
        return;
      }
      if (sch.attempt > sch.pauses.length) return;
      sch.nextAt = Date.now() + sch.pauses[Math.min(sch.attempt - 1, sch.pauses.length - 1)]!;
      pumpImage(key);
    });
  };
  sch.timer = setTimeout(fire, Math.max(0, sch.nextAt - Date.now()));
}

export function watchVerifiedImage(fetchData: ArweaveDataFetcher, image: Readonly<{ id: string; sha256: string; mime: string }>, onUrl: (url: string) => void, pauses: readonly number[] = IMAGE_RETRY_PAUSES_MS): () => void {
  const key = `${image.id}:${image.sha256}`;
  let sch = imageSchedules.get(key);
  if (!sch) {
    sch = { attempt: 0, nextAt: 0, timer: null, running: false, listeners: new Set(), pauses, fetchData, image };
    imageSchedules.set(key, sch);
  }
  sch.listeners.add(onUrl);
  pumpImage(key);
  return () => {
    const cur = imageSchedules.get(key);
    if (!cur) return;
    cur.listeners.delete(onUrl);
    if (cur.listeners.size === 0 && cur.timer !== null) {
      clearTimeout(cur.timer);
      cur.timer = null;
    }
  };
}

export function VerifiedTokenImage({
  fetchData,
  image,
  alt,
  size,
  testId,
  symbol,
  retryPausesMs = IMAGE_RETRY_PAUSES_MS,
}: {
  fetchData: ArweaveDataFetcher;
  image: Readonly<{ id: string; sha256: string; mime: string }>;
  alt: string;
  size: number;
  testId?: string;
  symbol?: string | null;
  retryPausesMs?: readonly number[];
}) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    return watchVerifiedImage(fetchData, image, setUrl, retryPausesMs);
  }, [fetchData, image.id, image.sha256, image.mime, retryPausesMs]);
  if (url === null) {
    const letters = imagePlaceholderLetters(symbol);
    return (
      <span className="zk-img zk-img-empty" style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size / (letters.length > 3 ? 4.2 : 3.2))) }} aria-hidden="true" data-testid={testId} data-image="pending" data-letters={letters || undefined}>
        {letters}
      </span>
    );
  }
  return <img className="zk-img" src={url} alt={alt} width={size} height={size} data-testid={testId} data-image="verified" />;
}

export function ProgressBar({ bps, label }: { bps: bigint; label: string }) {
  const pct = Number(bps > 10_000n ? 10_000n : bps) / 100;
  return (
    <div className="zk-progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} data-near={bps >= 7_500n ? 'true' : undefined}>
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

export function CopyButton({ value, label = 'Copy', testId, className = 'zk-btn-sm', describedAs }: { value: string; label?: string; testId?: string; className?: string; describedAs?: string }) {
  const [done, setDone] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (done === 'idle') return;
    const t = setTimeout(() => setDone('idle'), 1600);
    return () => clearTimeout(t);
  }, [done]);
  return (
    <button
      type="button"
      className={className}
      data-testid={testId}
      aria-label={`${describedAs ?? label}: ${value}`}
      title={`${describedAs ?? label}: ${value}`}
      onClick={() => {
        const write = navigator.clipboard?.writeText?.(value);
        if (!write) return setDone('failed');
        write.then(
          () => setDone('copied'),
          () => setDone('failed'),
        );
      }}
    >
      {done === 'copied' ? 'Copied' : done === 'failed' ? 'Select and copy' : label}
    </button>
  );
}

export function TokenCa({ mint, testId }: { mint: string; testId?: string }) {
  return (
    <span className="zk-ca" data-testid={testId} data-mint={mint}>
      <span className="zk-ca-label">CA</span>
      <code title={mint}>{shortAddress(mint)}</code>
      <CopyButton value={mint} label="Copy" describedAs="Copy token contract address (mint)" className="zk-ca-copy" testId={testId ? `${testId}-copy` : undefined} />
    </span>
  );
}

export function CopyAddress({ value, full = false, testId }: { value: string; full?: boolean; testId?: string }) {
  return (
    <span className="zk-copy">
      <AddressText value={value} full={full} testId={testId} />
      <CopyButton value={value} testId={testId ? `${testId}-copy` : undefined} />
    </span>
  );
}

export function TokenLink({ mint, children, className, testId }: { mint: string; children: ReactNode; className?: string; testId?: string }) {
  const [open] = usePref('openTokens');
  return (
    <a href={tokenHref(mint as Parameters<typeof tokenHref>[0])} className={className} data-testid={testId} {...(open === 'new' ? { target: '_blank', rel: 'noopener' } : {})}>
      {children}
    </a>
  );
}

export function BrandMark() {
  return (
    <svg className="zk-mark" viewBox="0 0 114 30" preserveAspectRatio="xMinYMid slice" role="img" aria-label={PRODUCT_NAME} style={{ width: 114, height: 30 }}>
      <circle cx={COIN_RING.cx} cy={COIN_RING.cy} r={COIN_RING.r} fill="none" strokeWidth={COIN_RING.width} style={{ stroke: 'var(--fg-2)' }} />
      <circle
        cx={COIN_INNER.cx}
        cy={COIN_INNER.cy}
        r={COIN_INNER.r}
        fill="none"
        strokeWidth={COIN_INNER.width}
        strokeDasharray={COIN_INNER.dash}
        strokeDashoffset={COIN_INNER.offset}
        style={{ stroke: 'color-mix(in srgb, var(--mint) 33%, var(--bg))' }}
      />
      <g style={{ fill: 'var(--fg)' }}>
        {[...COIN_MONOGRAM, ...WORDMARK].map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
    </svg>
  );
}

export function NoteOrnament({ testId }: { testId?: string }) {
  return (
    <svg className="zk-note-mark" viewBox="0 0 48 20" aria-hidden="true" data-testid={testId}>
      <path d="M2 10H11M37 10H46" fill="none" style={{ stroke: 'var(--fg-2)' }} strokeOpacity=".55" strokeWidth=".7" />
      <path d="M24 1.2 36.8 10 24 18.8 11.2 10Z" fill="none" style={{ stroke: 'var(--fg-2)' }} strokeOpacity=".8" strokeWidth=".9" />
      <path d="M24 4.2 32.4 10 24 15.8 15.6 10Z" fill="none" style={{ stroke: 'var(--mint)' }} strokeOpacity=".85" strokeWidth=".6" strokeDasharray=".9 1.1" />
      <path d="M24 7.6 27.4 10 24 12.4 20.6 10Z" style={{ fill: 'var(--mint)' }} />
    </svg>
  );
}

export function FaqAccordion({ items, testId, actions }: { items: readonly (readonly [string, ReactNode])[]; testId: string; actions?: ReactNode }) {
  const [open, setOpen] = useState<readonly boolean[]>(() => items.map(() => false));
  const all = open.length > 0 && open.every(Boolean);
  return (
    <div data-testid={testId}>
      <div className="zk-faq-tools" data-testid={`${testId}-tools`}>
        {actions}
        <button className="zk-btn-sm" data-testid={`${testId}-toggle-all`} aria-pressed={all} onClick={() => setOpen(items.map(() => !all))}>
          {all ? 'Collapse all' : 'Expand all'}
        </button>
      </div>
      {items.map(([q, a], i) => (
        <details
          key={q}
          className="zk-collapse"
          open={open[i] ?? false}
          onToggle={(e) => {
            const now = (e.currentTarget as HTMLDetailsElement).open;
            if (now !== open[i]) setOpen((o) => o.map((v, k) => (k === i ? now : v)));
          }}
        >
          <summary>{q}</summary>
          <div className="zk-collapse-body">
            <p style={{ margin: 0 }}>{a}</p>
          </div>
        </details>
      ))}
    </div>
  );
}
