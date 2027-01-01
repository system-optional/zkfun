import { useCallback, useEffect, useMemo, useRef } from 'react';

export type Overlay = 'menu' | 'rpc';

export type HistoryLike = {
  readonly state: unknown;
  pushState(state: unknown, title: string): void;
  replaceState(state: unknown, title: string, url?: string): void;
  back(): void;
};

const overlayOf = (state: unknown): Overlay | null => {
  const o = state && typeof state === 'object' ? (state as { zkOverlay?: unknown }).zkOverlay : undefined;
  return o === 'menu' || o === 'rpc' ? o : null;
};

export class OverlayHistory {
  #entry: Overlay | null = null;
  readonly #history: HistoryLike;
  constructor(history: HistoryLike) {
    this.#history = history;
  }

  setActive(active: Overlay | null): void {
    if (active) {
      if (this.#entry === null) this.#history.pushState({ zkOverlay: active }, '');
      else if (this.#entry !== active && overlayOf(this.#history.state)) this.#history.replaceState({ zkOverlay: active }, '');
      this.#entry = active;
    } else if (this.#entry !== null) {
      const ours = overlayOf(this.#history.state) !== null;
      this.#entry = null;
      if (ours) this.#history.back();
    }
  }

  popped(): boolean {
    if (this.#entry === null) return false;
    this.#entry = null;
    return true;
  }

  consume(href: string): boolean {
    if (this.#entry === null || overlayOf(this.#history.state) === null) return false;
    this.#entry = null;
    this.#history.replaceState(null, '', href);
    return true;
  }
}

export function useOverlayHistory(active: Overlay | null, onPop: () => void): (href: string) => boolean {
  const oh = useMemo(() => new OverlayHistory(history), []);
  const onPopRef = useRef(onPop);
  onPopRef.current = onPop;
  useEffect(() => oh.setActive(active), [oh, active]);
  useEffect(() => {
    const onPopState = () => {
      if (oh.popped()) onPopRef.current();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [oh]);
  return useCallback((href: string) => oh.consume(href), [oh]);
}
