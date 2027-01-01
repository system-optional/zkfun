export const COIN_RING = Object.freeze({ cx: 15, cy: 15, r: 14, width: 1.054 });
export const COIN_INNER = Object.freeze({ cx: 15, cy: 15, r: 11.816, width: 0.868, dash: '1.19 1.264', offset: 0.075 });
export const COIN_MONOGRAM: readonly string[] = Object.freeze([
  'M8.23 13H13.31V13.79L9.99 18.22H11.35Q12.35 18.22 12.72 17.09H13.4V19H7.96V18.27L11.26 13.78H10.02Q9.08 13.78 8.84 14.91H8.23Z',
  'M13.96 11.15L16.73 11V15.75L18.63 13.92L17.43 13.65V13H20.5V13.61L19.59 13.91L17.82 15.58L20.31 18.23L21.12 18.45V19H18.94L16.73 16.45V18.18L17.52 18.39V19H14.03V18.4L15.01 18.18V12.01L13.96 11.82Z',
]);
export const WORDMARK: readonly string[] = Object.freeze([
  'M41.57 11H51.65V11.65L43.82 24.42H48.62C50.11 24.42 50.85 23.44 51.64 20.43H51.89L51.82 25H40.96V24.42L48.83 11.58H44.63C42.89 11.58 42.24 12.34 41.81 15.01H41.57Z',
  'M52.98 6.44L58.32 6V18.27L63.63 12.67C64.56 11.61 63.11 11.56 61.29 11.31V11H67.49V11.31C65.85 11.57 65.22 12.02 64.42 12.84L61.34 16.09L66.42 23.42C67 24.23 67.65 24.52 68.48 24.69V25H65.73C64.93 25 64.41 24.58 63.98 24L59.59 17.88L58.32 19.22V22.96C58.32 24.21 59.19 24.49 60.68 24.66V25H53.05V24.66C54.78 24.43 55.67 24.31 55.67 22.97V8.22C55.67 7.14 54.94 6.94 52.98 6.84Z',
  'M69.42 11.33H72.04V10.44C72.04 7.75 73.65 6 76.31 6C78.49 6 80.44 6.55 80.44 7.68C80.44 8.45 79.83 8.95 79.11 8.95C78.31 8.95 77.88 8.49 77.88 7.8C77.88 7.36 78.01 7.14 78.12 6.92C77.72 6.56 77.22 6.48 76.65 6.48C75.21 6.48 74.75 7.87 74.75 9.91V11.33H78.45V11.68H74.75V22.99C74.75 24.24 75.66 24.38 77.85 24.68V25H69.27V24.68C71.15 24.49 72.04 24.31 72.04 23.08V11.68H69.42Z',
  'M79.26 11.42L84.32 11V20.33C84.32 22.86 84.88 24.32 86.77 24.32C88.23 24.32 89.61 23.04 90.03 21.49V13.03C90.03 12.12 89.3 11.82 87.8 11.66V11.4L92.79 11V22.95C92.79 24.09 93.16 24.42 95.06 24.62V25H90.17V22.72C89.23 24.42 87.88 25 85.96 25C82.98 25 81.68 23.58 81.68 20.6V13.13C81.68 12.09 81.22 11.84 79.26 11.67Z',
  'M97.35 11.42L102.56 11V12.64C103.59 11.63 105.08 11 106.72 11C109.45 11 110.99 12.4 110.99 15.47V23.12C110.99 24.2 111.62 24.43 113.35 24.68V25H108.42V15.61C108.42 12.99 107.61 11.68 105.98 11.68C104.36 11.68 103.15 12.78 102.59 14.16V23.07C102.59 24.22 103.22 24.45 104.88 24.68V25H97.27V24.68C99.1 24.45 99.87 24.26 99.87 23.07V13.15C99.87 12.01 99.32 11.88 97.35 11.68Z',
]);

export const PRODUCT_NAME = 'zkfun';

export const MARK = Object.freeze({
  viewBox: '0 0 30 30',
  outer: Object.freeze({ r: COIN_RING.r, width: COIN_RING.width }),
  inner: Object.freeze({ r: COIN_INNER.r, width: COIN_INNER.width, dash: COIN_INNER.dash, offset: COIN_INNER.offset }),
  text: Object.freeze({ value: 'zk' }),
});

const OWNER_COIN = Object.freeze({
  dark: Object.freeze({ ring: '#c1cbc4', inner: '#315442', ink: '#e7ece8' }),
  light: Object.freeze({ ring: '#25392e', inner: '#a5c4ad', ink: '#0c1e15' }),
});

export const MARK_COLORS = Object.freeze({
  dark: Object.freeze({ ring: '#c6d0c9', accent: '#7fe0ae', ink: '#e7ece8', paper: '#0b0e0d' }),
  light: Object.freeze({ ring: '#21352a', accent: '#0b6a3c', ink: '#0c1e15', paper: '#f5f2e7' }),
});

type MarkColors = Readonly<{ ring: string; accent: string; ink: string; paper?: string }>;

const INNER_OPACITY = 0.33;

function shapes(c: MarkColors, opts: Readonly<{ fineDetail: boolean }>): string {
  const i = MARK.inner;
  const inner = opts.fineDetail
    ? `<circle cx="15" cy="15" r="${i.r}" fill="none" stroke="${c.accent}" stroke-opacity="${INNER_OPACITY}" stroke-width="${i.width}" stroke-dasharray="${i.dash}" stroke-dashoffset="${i.offset}"/>`
    : '';
  return (
    `<circle cx="15" cy="15" r="${MARK.outer.r}" fill="${c.paper ?? 'none'}" stroke="${c.ring}" stroke-width="${MARK.outer.width}"/>` +
    inner +
    `<g fill="${c.ink}">${COIN_MONOGRAM.map((d) => `<path d="${d}"/>`).join('')}</g>`
  );
}

export function markSvg(c: MarkColors = MARK_COLORS.dark, opts: Readonly<{ fineDetail?: boolean; size?: number }> = {}): string {
  const size = opts.size ?? 30;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${MARK.viewBox}" width="${size}" height="${size}">${shapes(c, { fineDetail: opts.fineDetail ?? true })}</svg>`;
}

export function faviconSvg(): string {
  const d = OWNER_COIN.dark;
  const l = OWNER_COIN.light;
  const style = `<style>.r{stroke:${d.ring}}.i{stroke:${d.inner}}.t{fill:${d.ink}}@media (prefers-color-scheme:light){.r{stroke:${l.ring}}.i{stroke:${l.inner}}.t{fill:${l.ink}}}</style>`;
  const i = MARK.inner;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${MARK.viewBox}">${style}` +
    `<circle class="r" cx="15" cy="15" r="${MARK.outer.r}" fill="none" stroke-width="${MARK.outer.width}"/>` +
    `<circle class="i" cx="15" cy="15" r="${i.r}" fill="none" stroke-width="${i.width}" stroke-dasharray="${i.dash}" stroke-dashoffset="${i.offset}"/>` +
    `<g class="t">${COIN_MONOGRAM.map((p) => `<path d="${p}"/>`).join('')}</g></svg>`
  );
}

export function faviconDataUri(): string {
  return `data:image/svg+xml,${encodeURIComponent(faviconSvg())}`;
}
