import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

export async function iconSvgs() {
  const brand = await import(join(ROOT, 'src', 'app', 'brand.ts'));
  return [
    { dir: 'mipmap-xxxhdpi', name: 'ic_launcher', px: 192, markPx: 192, svg: brand.markSvg(brand.MARK_COLORS.dark, { size: 192 }) },
    { dir: 'mipmap-xxxhdpi', name: 'ic_launcher_foreground', px: 432, markPx: 240, svg: brand.markSvg(brand.MARK_COLORS.dark, { size: 240 }) },
  ];
}
