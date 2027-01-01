import { ArweaveBytesRejected, ArweaveDataTooLarge, mapWithConcurrency, type ArweaveDataFetcher, type ArweaveIndex, type IndexListQuery, type IndexListResult, type IndexedItem } from '../discovery/arweave-index';
import { creatorOwnerForms } from '../discovery/launch-records';
import {
  MAX_CREATOR_INFO_REVISION_BYTES,
  MAX_CREATOR_INFO_SEQUENCE,
  parseSignedCreatorInfoRevision,
  sha256Hex,
  verifyCreatorInfoRevisionSignature,
  type CreatorInfoAnchor,
  type SignedCreatorInfoRevision,
} from './revision';

export const CREATOR_INFO_ITEM_TYPE = 'creator-info-revision';
export const CREATOR_INFO_QUERY_PAGE_SIZE = 100;
export const CREATOR_INFO_QUERY_MAX_PAGES = 5;
export const MAX_CREATOR_INFO_FETCHES = 500;
const FETCH_CONCURRENCY = 6;

export type VerifiedCreatorInfoRevision = Readonly<{ signed: SignedCreatorInfoRevision; sha256: string; ids: readonly string[] }>;
export type RejectedCreatorInfoCandidate = Readonly<{ id: string | null; sha256: string | null; reasons: readonly string[] }>;
export type CreatorInfoChainStatus = 'none' | 'linear' | 'ambiguous' | 'incomplete';

export type CreatorInfoChain = Readonly<{
  anchor: CreatorInfoAnchor;
  status: CreatorInfoChainStatus;
  history: readonly VerifiedCreatorInfoRevision[];
  current: VerifiedCreatorInfoRevision | null;
  conflicts: readonly VerifiedCreatorInfoRevision[];
  rejected: readonly RejectedCreatorInfoCandidate[];
  detail: string;
  listed: number;
  fetched: number;
  unfetched: number;
  truncated: boolean;
}>;

export type CreatorInfoCandidate = Readonly<{ id: string | null; bytes: Uint8Array }>;

export async function checkCreatorInfoCandidate(
  anchor: CreatorInfoAnchor,
  bytes: Uint8Array,
): Promise<Readonly<{ ok: true; signed: SignedCreatorInfoRevision; sha256: string } | { ok: false; sha256: string | null; reasons: readonly string[] }>> {
  const parsed = parseSignedCreatorInfoRevision(bytes);
  if (!parsed.ok) return { ok: false, sha256: null, reasons: parsed.errors };
  const sha256 = await sha256Hex(bytes);
  const r = parsed.value.revision;
  const reasons: string[] = [];
  if (!(await verifyCreatorInfoRevisionSignature(parsed.value))) reasons.push('creator-signature-invalid');
  if (r.creator !== anchor.creator) reasons.push('signed-by-other-wallet');
  if (r.baseMint !== anchor.baseMint) reasons.push('revision-for-other-token');
  if (r.launch.recordSha256 !== anchor.launchRecordSha256) reasons.push('revision-for-other-launch-record');
  if (r.launch.creationSignature !== anchor.creationSignature) reasons.push('revision-for-other-launch');
  if (r.cluster.genesisHash !== anchor.genesisHash) reasons.push('revision-for-other-cluster');
  return reasons.length > 0 ? { ok: false, sha256, reasons } : { ok: true, signed: parsed.value, sha256 };
}

export async function creatorInfoItemCheck(anchor: CreatorInfoAnchor, item: Pick<IndexedItem, 'tags'>, bytes: Uint8Array): Promise<Readonly<{ ok: true } | { ok: false; reasons: readonly string[] }>> {
  const c = await checkCreatorInfoCandidate(anchor, bytes);
  if (!c.ok) return { ok: false, reasons: c.reasons };
  const r = c.signed.revision;
  const tag = (name: string) => item.tags.find((t) => t.name === name)?.value;
  const sequence = tag('Revision-Sequence');
  const previous = tag('Previous-Revision-Sha256');
  const reasons: string[] = [];
  if (sequence !== undefined && sequence !== String(r.sequence)) reasons.push('bytes-differ-from-listed-sequence');
  if (previous !== undefined && previous !== (r.previousRevisionSha256 ?? 'none')) reasons.push('bytes-differ-from-listed-previous-revision');
  return reasons.length > 0 ? { ok: false, reasons } : { ok: true };
}

const bySha = (a: { sha256: string }, b: { sha256: string }) => (a.sha256 < b.sha256 ? -1 : a.sha256 > b.sha256 ? 1 : 0);

export async function buildCreatorInfoChain(
  anchor: CreatorInfoAnchor,
  candidates: readonly CreatorInfoCandidate[],
  meta: Readonly<{ listed?: number; fetched?: number; unfetched?: number; truncated?: boolean; rejected?: readonly RejectedCreatorInfoCandidate[] }> = {},
): Promise<CreatorInfoChain> {
  const rejected: RejectedCreatorInfoCandidate[] = [...(meta.rejected ?? [])];
  const valid = new Map<string, { signed: SignedCreatorInfoRevision; sha256: string; ids: string[] }>();
  for (const c of candidates) {
    const r = await checkCreatorInfoCandidate(anchor, c.bytes);
    if (!r.ok) {
      rejected.push({ id: c.id, sha256: r.sha256, reasons: r.reasons });
      continue;
    }
    const existing = valid.get(r.sha256);
    if (existing) {
      if (c.id !== null && !existing.ids.includes(c.id)) existing.ids.push(c.id);
    } else valid.set(r.sha256, { signed: r.signed, sha256: r.sha256, ids: c.id === null ? [] : [c.id] });
  }
  const revisions: VerifiedCreatorInfoRevision[] = [...valid.values()].map((v) => ({ ...v, ids: [...v.ids].sort() })).sort(bySha);

  const children = new Map<string, VerifiedCreatorInfoRevision[]>();
  for (const v of revisions) {
    const key = v.signed.revision.previousRevisionSha256 ?? '';
    children.set(key, [...(children.get(key) ?? []), v]);
  }
  const history: VerifiedCreatorInfoRevision[] = [];
  let conflicts: VerifiedCreatorInfoRevision[] = [];
  const reached = new Set<string>();
  let parent = '';
  while (history.length < MAX_CREATOR_INFO_SEQUENCE) {
    const expected = history.length + 1;
    const next: VerifiedCreatorInfoRevision[] = [];
    for (const child of children.get(parent) ?? []) {
      reached.add(child.sha256);
      if (child.signed.revision.sequence === expected) next.push(child);
      else rejected.push({ id: child.ids[0] ?? null, sha256: child.sha256, reasons: ['sequence-does-not-follow-previous-revision'] });
    }
    if (next.length === 0) break;
    if (next.length > 1) {
      conflicts = next;
      break;
    }
    history.push(next[0]!);
    parent = next[0]!.sha256;
  }
  for (const v of revisions) {
    if (reached.has(v.sha256)) continue;
    rejected.push({ id: v.ids[0] ?? null, sha256: v.sha256, reasons: [conflicts.length > 0 ? 'not-on-unambiguous-chain' : 'previous-revision-not-found'] });
  }
  rejected.sort((a, b) => ((a.sha256 ?? a.id ?? '') < (b.sha256 ?? b.id ?? '') ? -1 : 1));

  const unfetched = meta.unfetched ?? 0;
  const truncated = meta.truncated ?? false;
  let status: CreatorInfoChainStatus;
  let detail: string;
  if (truncated || unfetched > 0) {
    status = 'incomplete';
    detail = truncated
      ? 'More creator info candidates exist than zkfun inspects, so the latest revision cannot be established. No current creator info is shown.'
      : `${unfetched} creator info candidate(s) could not be read from Arweave gateways, so the latest revision cannot be established. No current creator info is shown.`;
  } else if (conflicts.length > 0) {
    status = 'ambiguous';
    detail = `The creator info chain forks after revision ${history.length}: ${conflicts.length} valid revisions reference the same previous revision. No branch is trusted and no current creator info is shown past revision ${history.length}.`;
  } else if (history.length === 0) {
    status = 'none';
    detail = 'The creator has not published any creator info revision.';
  } else {
    status = 'linear';
    detail = `Revision ${history.length} is the latest valid creator info revision.`;
  }
  return {
    anchor,
    status,
    history,
    current: status === 'linear' ? history.at(-1)! : null,
    conflicts,
    rejected,
    detail,
    listed: meta.listed ?? candidates.length,
    fetched: meta.fetched ?? candidates.length,
    unfetched,
    truncated,
  };
}

export async function discoverCreatorInfoChain(deps: Readonly<{ index: ArweaveIndex; fetchData: ArweaveDataFetcher }>, anchor: CreatorInfoAnchor): Promise<CreatorInfoChain> {
  const forms = await creatorOwnerForms(anchor.creator);
  const query: IndexListQuery = {
    tags: [
      { name: 'App-Name', values: ['zkfun'] },
      { name: 'Type', values: [CREATOR_INFO_ITEM_TYPE] },
      { name: 'Base-Mint', values: [anchor.baseMint] },
      { name: 'Creator', values: [anchor.creator] },
    ],
    sort: 'HEIGHT_ASC',
    pageSize: CREATOR_INFO_QUERY_PAGE_SIZE,
    maxPages: CREATOR_INFO_QUERY_MAX_PAGES,
  };
  let result: IndexListResult | null = null;
  try {
    const narrowed = await deps.index.listItems({ ...query, owners: forms.addresses });
    if (narrowed.items.length > 0) result = narrowed;
  } catch {
    result = null;
  }
  result ??= await deps.index.listItems(query);
  const rejected: RejectedCreatorInfoCandidate[] = [];
  const listedItems = result.items.filter((item) => {
    if (item.owner && item.owner.key !== forms.key) {
      rejected.push({ id: item.id, sha256: null, reasons: ['uploader-not-creator'] });
      return false;
    }
    return true;
  });
  const listed = { items: listedItems, truncated: result.truncated };
  const toFetch = listed.items.slice(0, MAX_CREATOR_INFO_FETCHES);
  const candidates: CreatorInfoCandidate[] = [];
  let unfetched = 0;
  const results = await mapWithConcurrency(toFetch, FETCH_CONCURRENCY, async (item) => {
    try {
      return { id: item.id, bytes: await deps.fetchData(item.id, MAX_CREATOR_INFO_REVISION_BYTES, { accept: async (b) => (await creatorInfoItemCheck(anchor, item, b)).ok }) };
    } catch (error) {
      if (error instanceof ArweaveBytesRejected && error.consensus !== null) return { id: item.id, bytes: error.consensus };
      return { id: item.id, error: error instanceof ArweaveDataTooLarge ? 'revision-too-large' : 'data-unavailable' };
    }
  });
  for (const r of results) {
    if ('error' in r) {
      if (r.error !== 'revision-too-large') unfetched++;
      rejected.push({ id: r.id, sha256: null, reasons: [r.error!] });
    } else if (r.bytes === null) {
      unfetched++;
      rejected.push({ id: r.id, sha256: null, reasons: ['data-not-found'] });
    } else {
      candidates.push({ id: r.id, bytes: r.bytes });
    }
  }
  return buildCreatorInfoChain(anchor, candidates, {
    listed: listed.items.length,
    fetched: toFetch.length,
    unfetched,
    truncated: listed.truncated || listed.items.length > MAX_CREATOR_INFO_FETCHES,
    rejected,
  });
}
