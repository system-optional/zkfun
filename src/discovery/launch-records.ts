import { getAddressEncoder, type Address } from '@solana/kit';

import { base64Url, digest } from '../arweave/ans104';
import { parseLaunchRecordEnvelope, MAX_LAUNCH_RECORD_BYTES, type LaunchRecordEnvelope } from '../launch/record';
import { sha256Hex } from '../creator-info/revision';
import type { LaunchRecordLookup, LaunchRecordSource } from '../trade/gate';
import type { IndexListQuery, IndexListResult } from './arweave-index';
import { ArweaveBytesRejected, ArweaveDataTooLarge, MAX_INDEX_PAGES, mapWithConcurrency, type ArweaveDataFetcher, type ArweaveIndex, type IndexedItem, type TagFilter } from './arweave-index';

export const ZKFUN_APP_NAME = 'zkfun';
export const LAUNCH_RECORD_ITEM_TYPE = 'launch-record';
export const LAUNCH_RECORD_QUERY_PAGE_SIZE = 100;
export const RECORD_LOOKUP_MAX_PAGES = MAX_INDEX_PAGES;
export const RECORD_LOOKUP_MAX_UNATTRIBUTED_FETCHES = 100;
export const RECORD_LOOKUP_MAX_MINT_SIGNED = 20;
const FETCH_CONCURRENCY = 6;

export type DiscoveryDeps = Readonly<{ index: ArweaveIndex; fetchData: ArweaveDataFetcher }>;

export async function creatorOwnerForms(creator: Address): Promise<Readonly<{ addresses: readonly string[]; key: string }>> {
  const publicKey = new Uint8Array(getAddressEncoder().encode(creator));
  return { addresses: [creator, base64Url(await digest('SHA-256', publicKey))], key: base64Url(publicKey) };
}

export type AcceptedLaunchRecord = Readonly<{
  ids: readonly string[];
  bytes: Uint8Array;
  sha256: string;
  envelope: LaunchRecordEnvelope;
  mintSigned: boolean;
}>;
export type RejectedCandidate = Readonly<{ id: string | null; reasons: readonly string[] }>;

export type LaunchRecordDiscovery = Readonly<{
  accepted: readonly AcceptedLaunchRecord[];
  rejected: readonly RejectedCandidate[];
  listed: number;
  fetched: number;
  skippedOtherSigner: number;
  unfetched: number;
  unattributedCandidates: number;
  truncated: boolean;
  indexEndpoint: string;
  viaOwnerFilter: boolean;
}>;

export type LaunchRecordExpectation = Readonly<{
  baseMint?: Address;
  policySha256?: string;
  pool?: Address;
  config?: Address;
  approved?: (envelope: LaunchRecordEnvelope) => Promise<boolean>;
}>;

export type LaunchRecordQuery = LaunchRecordExpectation &
  Readonly<{
    sort: 'HEIGHT_ASC' | 'HEIGHT_DESC';
    maxPages: number;
    maxFetches: number;
  }>;

export type PrefilterResult = Readonly<{ ok: true; envelope: LaunchRecordEnvelope; sha256: string } | { ok: false; reasons: readonly string[] }>;

export async function prefilterLaunchRecord(bytes: Uint8Array, expected: Readonly<{ baseMint?: Address; policySha256?: string; pool?: Address; config?: Address }>): Promise<PrefilterResult> {
  const parsed = parseLaunchRecordEnvelope(bytes);
  if (!parsed.ok) return { ok: false, reasons: ['launch-record-malformed', ...parsed.errors.slice(0, 5)] };
  const record = parsed.value.record;
  const reasons: string[] = [];
  if (expected.baseMint !== undefined && record.baseMint !== expected.baseMint) reasons.push('record-for-other-mint');
  if (expected.policySha256 !== undefined && record.policy.sha256 !== expected.policySha256) reasons.push('record-for-other-policy');
  if (expected.pool !== undefined && record.pool !== expected.pool) reasons.push('record-for-other-pool');
  if (expected.config !== undefined && record.config !== expected.config) reasons.push('record-for-other-config');
  if (reasons.length > 0) return { ok: false, reasons };
  return { ok: true, envelope: parsed.value, sha256: await sha256Hex(bytes) };
}

const sessionHints = new Map<string, Uint8Array[]>();

export function rememberPublishedLaunchRecord(bytes: Uint8Array): boolean {
  const parsed = parseLaunchRecordEnvelope(bytes);
  if (!parsed.ok) return false;
  const list = sessionHints.get(parsed.value.record.baseMint) ?? [];
  if (list.length < 3) list.push(bytes.slice());
  sessionHints.set(parsed.value.record.baseMint, list);
  return true;
}

export function clearSessionLaunchRecordHints(): void {
  sessionHints.clear();
}

export function launchRecordTagFilters(query: Pick<LaunchRecordQuery, 'baseMint' | 'policySha256'>): TagFilter[] {
  const tags: TagFilter[] = [
    { name: 'App-Name', values: [ZKFUN_APP_NAME] },
    { name: 'Type', values: [LAUNCH_RECORD_ITEM_TYPE] },
  ];
  if (query.baseMint !== undefined) tags.push({ name: 'Base-Mint', values: [query.baseMint] });
  if (query.policySha256 !== undefined) tags.push({ name: 'Policy-Sha256', values: [query.policySha256] });
  return tags;
}

function pickEnds<T>(items: readonly T[], cap: number): T[] {
  if (items.length <= cap) return [...items];
  const head = Math.ceil(cap / 2);
  return [...items.slice(0, head), ...items.slice(items.length - (cap - head))];
}

export async function checkLaunchRecordBytes(bytes: Uint8Array, expected: LaunchRecordExpectation): Promise<PrefilterResult> {
  const r = await prefilterLaunchRecord(bytes, expected);
  if (!r.ok || expected.approved === undefined) return r;
  return (await expected.approved(r.envelope)) ? r : { ok: false, reasons: ['record-not-approved-in-creation-transaction'] };
}

type Fetched = { ok: true; id: string; bytes: Uint8Array } | { ok: false; id: string; error: 'data-not-found' | 'launch-record-too-large' | 'data-unavailable' };

export async function discoverLaunchRecords(deps: DiscoveryDeps, query: LaunchRecordQuery): Promise<LaunchRecordDiscovery> {
  const tags = launchRecordTagFilters(query);
  const owner = query.baseMint !== undefined ? await creatorOwnerForms(query.baseMint) : null;
  const sessionCandidates = (query.baseMint !== undefined ? (sessionHints.get(query.baseMint) ?? []) : []).map((bytes) => ({ id: null as string | null, bytes }));

  async function inspect(items: readonly IndexedItem[], indexTruncated: boolean, endpoint: string, withSession: boolean, unattributedLimit: number) {
    const rejected: RejectedCandidate[] = [];
    let skippedOtherSigner = 0;
    const mintSigned: IndexedItem[] = [];
    const unattributed: IndexedItem[] = [];
    for (const item of items) {
      if (owner !== null && item.owner && item.owner.key !== owner.key) {
        skippedOtherSigner++;
        rejected.push({ id: item.id, reasons: ['uploader-not-mint'] });
      } else if (owner !== null && item.owner) mintSigned.push(item);
      else unattributed.push(item);
    }
    const attributed = pickEnds(mintSigned, RECORD_LOOKUP_MAX_MINT_SIGNED);
    const toFetch = [...attributed, ...pickEnds(unattributed, unattributedLimit)];
    let unfetched = 0;
    const candidates: { id: string | null; bytes: Uint8Array; mintSigned: boolean; fetchedItem?: boolean }[] = withSession ? sessionCandidates.map((c) => ({ ...c, mintSigned: true })) : [];
    const attributedIds = new Set(attributed.map((i) => i.id));
    const fetched = await mapWithConcurrency(toFetch, FETCH_CONCURRENCY, async (item): Promise<Fetched> => {
      try {
        const bytes = await deps.fetchData(item.id, MAX_LAUNCH_RECORD_BYTES, { accept: async (b) => (await checkLaunchRecordBytes(b, query)).ok });
        if (bytes === null) return { ok: false, id: item.id, error: 'data-not-found' };
        return { ok: true, id: item.id, bytes };
      } catch (error) {
        if (error instanceof ArweaveBytesRejected && error.consensus !== null) return { ok: true, id: item.id, bytes: error.consensus };
        return { ok: false, id: item.id, error: error instanceof ArweaveDataTooLarge ? 'launch-record-too-large' : 'data-unavailable' };
      }
    });
    for (const f of fetched) {
      if (f.ok) candidates.push({ id: f.id, bytes: f.bytes, mintSigned: attributedIds.has(f.id), fetchedItem: true });
      else {
        if (f.error !== 'launch-record-too-large') unfetched++;
        rejected.push({ id: f.id, reasons: [f.error] });
      }
    }
    const accepted = new Map<string, { ids: string[]; bytes: Uint8Array; sha256: string; envelope: LaunchRecordEnvelope; mintSigned: boolean }>();
    for (const c of candidates) {
      const r = await prefilterLaunchRecord(c.bytes, { ...(query.baseMint !== undefined ? { baseMint: query.baseMint } : {}), ...(query.policySha256 !== undefined ? { policySha256: query.policySha256 } : {}) });
      if (!r.ok) {
        rejected.push({ id: c.id, reasons: r.reasons });
        if (c.fetchedItem === true && r.reasons[0] === 'launch-record-malformed') unfetched++;
        continue;
      }
      const existing = accepted.get(r.sha256);
      if (existing) {
        if (c.id !== null && !existing.ids.includes(c.id)) existing.ids.push(c.id);
        existing.mintSigned ||= c.mintSigned;
      } else accepted.set(r.sha256, { ids: c.id === null ? [] : [c.id], bytes: c.bytes, sha256: r.sha256, envelope: r.envelope, mintSigned: c.mintSigned });
    }
    return {
      accepted: [...accepted.values()].sort((a, b) => (a.sha256 < b.sha256 ? -1 : a.sha256 > b.sha256 ? 1 : 0)).map((a) => ({ ...a, ids: [...a.ids].sort() })),
      rejected,
      listed: items.length,
      fetched: toFetch.length,
      skippedOtherSigner,
      unfetched,
      unattributedCandidates: [...accepted.values()].filter((a) => !a.mintSigned).length,
      truncated: indexTruncated || unattributed.length > unattributedLimit || mintSigned.length > RECORD_LOOKUP_MAX_MINT_SIGNED,
      indexEndpoint: endpoint,
    };
  }

  async function list(q: IndexListQuery): Promise<IndexListResult> {
    const first = await deps.index.listItems(q);
    if (!first.truncated) return first;
    const other = await deps.index.listItems({ ...q, sort: q.sort === 'HEIGHT_ASC' ? 'HEIGHT_DESC' : 'HEIGHT_ASC' }).catch(() => null);
    if (other === null) return first;
    const byId = new Map<string, IndexedItem>();
    for (const item of [...first.items, ...other.items]) if (!byId.has(item.id)) byId.set(item.id, item);
    const height = (i: IndexedItem) => i.blockHeight ?? Number.MAX_SAFE_INTEGER;
    const merged = [...byId.values()].map((item, order) => ({ item, order })).sort((a, b) => height(a.item) - height(b.item) || a.order - b.order).map((x) => x.item);
    return { items: merged, truncated: true, endpoint: first.endpoint };
  }

  const listQuery = { tags, sort: query.sort, pageSize: LAUNCH_RECORD_QUERY_PAGE_SIZE, maxPages: query.maxPages };
  if (owner !== null) {
    const narrowed = await list({ ...listQuery, maxPages: 1, owners: owner.addresses }).catch(() => null);
    if (narrowed !== null && narrowed.items.length > 0) {
      const result = await inspect(narrowed.items, narrowed.truncated, narrowed.endpoint, false, 0);
      if (result.accepted.length > 0) return { ...result, viaOwnerFilter: true };
    }
  }
  const listed = await list({ ...listQuery, allEndpoints: true });
  return { ...(await inspect(listed.items, listed.truncated, listed.endpoint, true, query.maxFetches)), viaOwnerFilter: false };
}

export class LaunchRecordDiscoveryIncomplete extends Error {
  constructor(readonly discovery: LaunchRecordDiscovery) {
    super(
      `Launch-record discovery is incomplete (${discovery.listed} candidates listed, ${discovery.unfetched} unreadable${discovery.truncated ? ', more than the inspection bound' : ''}); official status cannot be established.`,
    );
    this.name = 'LaunchRecordDiscoveryIncomplete';
  }
}

export type ArweaveLaunchRecordSource = Omit<LaunchRecordSource, 'findLaunchRecords'> &
  Readonly<{
    findLaunchRecords(query: LaunchRecordLookup): Promise<Readonly<{ candidates: readonly Uint8Array[]; incomplete: boolean }>>;
    lastDiscovery(baseMint: Address): LaunchRecordDiscovery | undefined;
  }>;

export function createArweaveLaunchRecordSource(deps: DiscoveryDeps & Readonly<{ label?: string }>): ArweaveLaunchRecordSource {
  const last = new Map<string, LaunchRecordDiscovery>();
  return {
    label: deps.label ?? `Arweave indexes (${deps.index.labels.join(', ')})`,
    lastDiscovery: (baseMint) => last.get(baseMint),
    quickCandidates: async ({ baseMint }) => (sessionHints.get(baseMint) ?? []).map((b) => b.slice()),
    async findLaunchRecords({ baseMint, expected }) {
      const discovery = await discoverLaunchRecords(deps, {
        baseMint,
        ...(expected?.pool !== undefined ? { pool: expected.pool } : {}),
        ...(expected?.config !== undefined ? { config: expected.config } : {}),
        ...(expected?.approved !== undefined ? { approved: expected.approved } : {}),
        sort: 'HEIGHT_ASC',
        maxPages: RECORD_LOOKUP_MAX_PAGES,
        maxFetches: RECORD_LOOKUP_MAX_UNATTRIBUTED_FETCHES,
      });
      last.set(baseMint, discovery);
      if (discovery.accepted.length === 0 && (discovery.truncated || discovery.unfetched > 0)) throw new LaunchRecordDiscoveryIncomplete(discovery);
      return { candidates: discovery.accepted.map((a) => a.bytes), incomplete: discovery.truncated || discovery.unfetched > 0 || discovery.unattributedCandidates > 0 };
    },
  };
}
