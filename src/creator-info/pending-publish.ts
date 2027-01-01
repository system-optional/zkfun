import { verifyDataItem } from '../arweave/ans104';
import { arweaveUri } from '../launch/metadata';
import { checkCreatorInfoCandidate } from './chain';
import { itemIsCreatorsRevision } from './item-check';
import { CREATOR_INFO_FIELDS, type CreatorInfo, type CreatorInfoAnchor } from './revision';

export type PendingPublish = Readonly<{
  id: string;
  uri: string;
  sha256: string;
  sequence: number;
  info: CreatorInfo;
  publishedAt: number;
  item?: string;
}>;

export function encodeItemBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeItemBytes(text: string): Uint8Array | null {
  try {
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export const pendingPublishKey = (baseMint: string) => `zkfun.creatorPublished.v1.${baseMint}`;

const defaultStorage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

export const PENDING_PUBLISH_KEEP_MS = 24 * 60 * 60 * 1000;
const MAX_RECORDS = 50;

function parseRecord(v: unknown): PendingPublish | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Partial<PendingPublish>;
  if (typeof r.id !== 'string' || typeof r.uri !== 'string' || typeof r.sha256 !== 'string' || typeof r.sequence !== 'number' || typeof r.publishedAt !== 'number') return null;
  const i = r.info as Record<string, unknown> | undefined;
  if (!i || typeof i !== 'object' || CREATOR_INFO_FIELDS.some((f) => i[f] !== null && typeof i[f] !== 'string')) return null;
  if (typeof r.item !== 'string') return null;
  return { id: r.id, uri: r.uri, sha256: r.sha256, sequence: r.sequence, info: i as unknown as CreatorInfo, publishedAt: r.publishedAt, item: r.item };
}

export function readPendingPublishes(baseMint: string, storage: Storage | null = defaultStorage()): PendingPublish[] {
  try {
    if (storage === null) return [];
    const raw = storage.getItem(pendingPublishKey(baseMint));
    if (raw === null) return [];
    const v = JSON.parse(raw) as unknown;
    return (Array.isArray(v) ? v : [v]).map(parseRecord).filter((r): r is PendingPublish => r !== null).slice(-MAX_RECORDS);
  } catch {
    return [];
  }
}

function writeAll(baseMint: string, list: readonly PendingPublish[], storage: Storage | null): boolean {
  try {
    if (storage === null) return false;
    if (list.length === 0) storage.removeItem(pendingPublishKey(baseMint));
    else storage.setItem(pendingPublishKey(baseMint), JSON.stringify(list.slice(-MAX_RECORDS)));
    return true;
  } catch {
    return false;
  }
}

export function savePendingPublish(baseMint: string, rec: PendingPublish, storage: Storage | null = defaultStorage()): boolean {
  const others = readPendingPublishes(baseMint, storage).filter((r) => r.sha256 !== rec.sha256);
  return writeAll(baseMint, [...others, rec], storage);
}

export function prunePendingPublishes(baseMint: string, history: readonly Readonly<{ sha256: string }>[], now: number, storage: Storage | null = defaultStorage()): void {
  const all = readPendingPublishes(baseMint, storage);
  const keep = all.filter((r) => !(history.some((h) => h.sha256 === r.sha256) && now - r.publishedAt > PENDING_PUBLISH_KEEP_MS));
  if (keep.length !== all.length) writeAll(baseMint, keep, storage);
}

export function removePendingPublishes(baseMint: string, shas: readonly string[], storage: Storage | null = defaultStorage()): void {
  const all = readPendingPublishes(baseMint, storage);
  const keep = all.filter((r) => !shas.includes(r.sha256));
  if (keep.length !== all.length) writeAll(baseMint, keep, storage);
}

export function canSavePendingPublish(storage: Storage | null = defaultStorage()): boolean {
  try {
    if (storage === null) return false;
    const key = 'zkfun.creatorPublished.v1.probe';
    storage.setItem(key, '1');
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function clearPendingPublish(baseMint: string, storage: Storage | null = defaultStorage()): void {
  try {
    storage?.removeItem(pendingPublishKey(baseMint));
  } catch {}
}

export type VerifiedPending = Readonly<{
  id: string;
  uri: string;
  sha256: string;
  sequence: number;
  info: CreatorInfo;
  publishedAt: number;
  item: string;
  itemBytes: Uint8Array;
  revisionBytes: Uint8Array;
}>;

export async function verifyPendingPublish(anchor: CreatorInfoAnchor, rec: PendingPublish): Promise<VerifiedPending | null> {
  try {
    const itemBytes = rec.item ? decodeItemBytes(rec.item) : null;
    if (itemBytes === null) return null;
    const v = await verifyDataItem(itemBytes);
    if (!v.ok || v.id !== rec.id) return null;
    const c = await checkCreatorInfoCandidate(anchor, v.item.data);
    if (!c.ok || c.sha256 !== rec.sha256) return null;
    if (!itemIsCreatorsRevision(anchor, v.item, c.signed)) return null;
    return {
      id: v.id,
      uri: arweaveUri(v.id),
      sha256: c.sha256,
      sequence: c.signed.revision.sequence,
      info: c.signed.revision.info,
      publishedAt: rec.publishedAt,
      item: rec.item!,
      itemBytes,
      revisionBytes: v.item.data,
    };
  } catch {
    return null;
  }
}

export async function loadVerifiedPending(anchor: CreatorInfoAnchor, storage: Storage | null = defaultStorage()): Promise<VerifiedPending[]> {
  const out: VerifiedPending[] = [];
  for (const r of readPendingPublishes(anchor.baseMint, storage)) {
    const v = await verifyPendingPublish(anchor, r);
    if (v !== null) out.push(v);
  }
  return out.sort((a, b) => a.sequence - b.sequence);
}
