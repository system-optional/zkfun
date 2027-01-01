import { canonicalJson, type JsonValue } from '../launch/canonical-json';
import type { ImportReport, PortableFact, VerificationCache } from '../discovery/verification-cache';
import { DEFAULT_PREFS, PREFS_VERSION, isValidPref, type PrefKey, type PrefsStore } from './prefs';

export const LOCAL_DATA_FORMAT = 'zkfun-local-data';
export const LOCAL_DATA_VERSION = 1;
export const MAX_IMPORT_BYTES = 80 * 1024 * 1024;
export const MAX_IMPORT_FACTS = 200_000;

export type LocalDataContents = Readonly<{
  preferences: Readonly<{ v: number; values: Readonly<Record<string, unknown>> }> | null;
  verificationCache: Readonly<{ schema: number; facts: readonly PortableFact[] }> | null;
  watchlist: Readonly<{ v: number; items: readonly unknown[] }>;
}>;

export type LocalDataFile = Readonly<{
  format: typeof LOCAL_DATA_FORMAT;
  version: number;
  exportedAt: string;
  contents: LocalDataContents;
  integrity: Readonly<{ algorithm: 'SHA-256'; contentsSha256: string }>;
}>;

async function sha256Hex(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

function exportablePrefs(prefs: PrefsStore): Record<string, unknown> {
  const current = prefs.get();
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(DEFAULT_PREFS) as PrefKey[]) if (current[key] !== DEFAULT_PREFS[key]) out[key] = current[key];
  return out;
}

export type ExportCategories = Readonly<{ preferences: boolean; verificationCache: boolean }>;

export async function buildLocalDataExport(o: Readonly<{ prefs: PrefsStore; cache: VerificationCache; categories?: ExportCategories; now?: () => Date }>): Promise<string> {
  const categories = o.categories ?? { preferences: true, verificationCache: true };
  const contents: LocalDataContents = {
    preferences: categories.preferences ? { v: PREFS_VERSION, values: exportablePrefs(o.prefs) } : null,
    verificationCache: categories.verificationCache ? { schema: 2, facts: await o.cache.exportFacts() } : null,
    watchlist: { v: 1, items: [] },
  };
  const file: LocalDataFile = {
    format: LOCAL_DATA_FORMAT,
    version: LOCAL_DATA_VERSION,
    exportedAt: (o.now ?? (() => new Date()))().toISOString(),
    contents,
    integrity: { algorithm: 'SHA-256', contentsSha256: await sha256Hex(canonicalJson(contents as unknown as JsonValue)) },
  };
  return `${JSON.stringify(file, null, 1)}\n`;
}

export type ParsedImport = Readonly<{ ok: true; file: LocalDataFile } | { ok: false; error: string }>;

export async function parseLocalDataImport(text: string): Promise<ParsedImport> {
  if (typeof text !== 'string' || text.length === 0) return { ok: false, error: 'The file is empty.' };
  if (text.length > MAX_IMPORT_BYTES) return { ok: false, error: 'The file is too large to be a zkfun export.' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'The file is not valid JSON.' };
  }
  const f = parsed as Partial<LocalDataFile> | null;
  if (f === null || typeof f !== 'object' || f.format !== LOCAL_DATA_FORMAT) return { ok: false, error: 'This is not a zkfun local data file.' };
  if (typeof f.version !== 'number' || !Number.isInteger(f.version) || f.version < 1) return { ok: false, error: 'The file has no valid format version.' };
  if (f.version > LOCAL_DATA_VERSION) return { ok: false, error: 'This file was made by a newer zkfun version; update zkfun to load it.' };
  const c = f.contents as Partial<LocalDataContents> | undefined;
  if (c === undefined || c === null || typeof c !== 'object') return { ok: false, error: 'The file has no contents.' };
  if (f.integrity?.algorithm !== 'SHA-256' || typeof f.integrity.contentsSha256 !== 'string') return { ok: false, error: 'The file has no integrity hash.' };
  let canonical: string;
  try {
    canonical = canonicalJson(c as unknown as JsonValue);
  } catch {
    return { ok: false, error: 'The file contents are not plain JSON data.' };
  }
  if ((await sha256Hex(canonical)) !== f.integrity.contentsSha256) return { ok: false, error: 'The file was changed or damaged after export (integrity check failed). Nothing was imported.' };
  const prefsOk = c.preferences === null || c.preferences === undefined || (typeof c.preferences === 'object' && typeof c.preferences.values === 'object' && c.preferences.values !== null);
  const cacheOk = c.verificationCache === null || c.verificationCache === undefined || (typeof c.verificationCache === 'object' && Array.isArray(c.verificationCache.facts) && c.verificationCache.facts.length <= MAX_IMPORT_FACTS);
  if (!prefsOk || !cacheOk) return { ok: false, error: 'The file contents have an unexpected shape.' };
  return {
    ok: true,
    file: {
      format: LOCAL_DATA_FORMAT,
      version: f.version,
      exportedAt: typeof f.exportedAt === 'string' ? f.exportedAt : '',
      contents: { preferences: c.preferences ?? null, verificationCache: c.verificationCache ?? null, watchlist: { v: 1, items: [] } },
      integrity: f.integrity,
    },
  };
}

export const NOT_IMPORTED_PREFS: ReadonlySet<string> = new Set(['tradeSlippageBps']);

export type ImportResult = Readonly<{ preferencesApplied: number; preferencesIgnored: number; cache: ImportReport | null }>;

export async function applyLocalDataImport(file: LocalDataFile, o: Readonly<{ prefs: PrefsStore; cache: VerificationCache; categories?: ExportCategories }>): Promise<ImportResult> {
  const categories = o.categories ?? { preferences: true, verificationCache: true };
  let applied = 0;
  let ignored = 0;
  if (categories.preferences && file.contents.preferences) {
    for (const [key, value] of Object.entries(file.contents.preferences.values)) {
      if (Object.hasOwn(DEFAULT_PREFS, key) && !NOT_IMPORTED_PREFS.has(key) && isValidPref(key as PrefKey, value)) {
        o.prefs.set(key as PrefKey, value as never);
        applied++;
      } else ignored++;
    }
  }
  const cache = categories.verificationCache && file.contents.verificationCache ? await o.cache.importFacts(file.contents.verificationCache.facts) : null;
  return { preferencesApplied: applied, preferencesIgnored: ignored, cache };
}

export const exportFileName = (now = new Date()) => `zkfun-local-data-${now.toISOString().slice(0, 10)}.json`;
