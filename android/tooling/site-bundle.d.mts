export const MIME: Readonly<Record<string, string>>;
export function siteFileList(dist: string): string[];
export function siteFileRecords(dist: string): { path: string; bytes: number; sha256: string }[];
export type SiteConfigOptions = { sequence?: number; origin?: string };
export function siteConfig(dist: string, options?: SiteConfigOptions): { index: string; origin: string; sequence: number; headers: Record<string, string>; mime: Record<string, string>; usedExtensions: string[] };
export function siteConfigText(dist: string, options?: SiteConfigOptions): string;
export function networkSecurityConfigStub(aapt2: string, dir: string, env: Record<string, string | undefined>): string;
