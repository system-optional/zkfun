import { useLayoutEffect, type RefObject } from 'react';

export const HEADER_COMFORT_PX = 32;

export function headerFits(naturalWidth: number, availableWidth: number, comfort = HEADER_COMFORT_PX): boolean {
  return naturalWidth + comfort <= availableWidth;
}

export function fitHeader(header: HTMLElement): boolean {
  const available = header.clientWidth;
  header.dataset.compact = 'false';
  header.classList.add('zk-header-measure');
  const natural = Math.ceil(header.getBoundingClientRect().width);
  header.classList.remove('zk-header-measure');
  const compact = !headerFits(natural, available);
  header.dataset.compact = compact ? 'true' : 'false';
  header.dataset.naturalWidth = String(natural);
  header.dataset.brand = 'full';
  if (compact && compactRowWraps(header)) header.dataset.brand = 'mark';
  return compact;
}

export function compactRowWraps(header: HTMLElement): boolean {
  const items = Array.from(header.children).filter((el) => {
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.position !== 'absolute' && style.position !== 'fixed';
  });
  const first = items[0]?.getBoundingClientRect();
  if (!first) return false;
  return items.some((el) => el.getBoundingClientRect().top > first.top + first.height / 2);
}

export function useHeaderFit(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const header = ref.current;
    if (!header) return;
    fitHeader(header);
    if (typeof ResizeObserver === 'undefined') return;
    let width = header.clientWidth;
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fitHeader(header));
    };
    const resize = new ResizeObserver(() => {
      if (header.clientWidth === width) return;
      width = header.clientWidth;
      later();
    });
    resize.observe(header);
    const content = new MutationObserver(later);
    for (const child of Array.from(header.children)) content.observe(child, { childList: true, subtree: true, characterData: true });
    void document.fonts?.ready.then(later);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      content.disconnect();
    };
  }, [ref]);
}
