export type ArweaveIndexEndpoint = Readonly<{ label: string; graphqlUrl: string }>;

export const DEFAULT_ARWEAVE_INDEX_ENDPOINTS: readonly ArweaveIndexEndpoint[] = Object.freeze([
  { label: 'arweave.net GraphQL', graphqlUrl: 'https://arweave.net/graphql' },
  { label: 'ardrive.net GraphQL (AR.IO)', graphqlUrl: 'https://ardrive.net/graphql' },
]);

export const MAX_INDEX_PAGE_SIZE = 100;
export const MAX_INDEX_PAGES = 20;
export const MAX_INDEX_RESPONSE_BYTES = 2_000_000;
export const DEFAULT_ARWEAVE_TIMEOUT_MS = 15_000;
const MAX_TAG_FILTERS = 10;
const MAX_TAGS_PER_ITEM = 256;
const ARWEAVE_ID = /^[A-Za-z0-9_-]{43}$/;

export const DISCOVERY_QUERY =
  'query ZkfunDiscovery($tags: [TagFilter!], $first: Int, $after: String, $sort: SortOrder) { transactions(tags: $tags, first: $first, after: $after, sort: $sort) { pageInfo { hasNextPage } edges { cursor node { id owner { address key } tags { name value } block { height } } } } }';
export const DISCOVERY_QUERY_BY_OWNERS =
  'query ZkfunDiscoveryByOwners($owners: [String!], $tags: [TagFilter!], $first: Int, $after: String, $sort: SortOrder) { transactions(owners: $owners, tags: $tags, first: $first, after: $after, sort: $sort) { pageInfo { hasNextPage } edges { cursor node { id owner { address key } tags { name value } block { height } } } } }';

export type TagFilter = Readonly<{ name: string; values: readonly string[] }>;
export type ItemTag = Readonly<{ name: string; value: string }>;
export type ItemOwner = Readonly<{ address: string; key: string }>;
export type IndexedItem = Readonly<{ id: string; owner?: ItemOwner | null; tags: readonly ItemTag[]; blockHeight: number | null }>;

export type IndexListQuery = Readonly<{
  tags: readonly TagFilter[];
  owners?: readonly string[];
  sort: 'HEIGHT_ASC' | 'HEIGHT_DESC';
  pageSize: number;
  maxPages: number;
  allEndpoints?: boolean;
}>;

export type IndexListResult = Readonly<{ items: readonly IndexedItem[]; truncated: boolean; endpoint: string }>;

export interface ArweaveIndex {
  readonly labels: readonly string[];
  listItems(query: IndexListQuery): Promise<IndexListResult>;
}

export class ArweaveUnavailable extends Error {
  constructor(readonly failures: readonly string[]) {
    super(`Arweave index/gateway unavailable: ${failures.join('; ')}`);
    this.name = 'ArweaveUnavailable';
  }
}

export class ArweaveBytesRejected extends ArweaveUnavailable {
  constructor(
    failures: readonly string[],
    readonly consensus: Uint8Array | null,
  ) {
    super(failures);
    this.name = 'ArweaveBytesRejected';
  }
}

export class ArweaveDataTooLarge extends Error {
  constructor(readonly id: string, readonly maxBytes: number) {
    super(`Arweave item ${id} is larger than ${maxBytes} bytes`);
    this.name = 'ArweaveDataTooLarge';
  }
}

type FetchImpl = (input: string, init?: RequestInit) => Promise<Response>;
const defaultFetch: FetchImpl = (input, init) => fetch(input, init);

export async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (response.body === null) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.length > maxBytes ? null : bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function matchesTags(tags: readonly ItemTag[], filters: readonly TagFilter[]): boolean {
  return filters.every((f) => tags.some((t) => t.name === f.name && f.values.includes(t.value)));
}

type ParsedPage = { items: IndexedItem[]; hasNextPage: boolean; endCursor: string | null };

export function parseIndexPage(value: unknown, filters: readonly TagFilter[], pageSize: number): ParsedPage {
  if (!isRecord(value)) throw new Error('response is not a JSON object');
  if (value.errors !== undefined) throw new Error(`GraphQL errors: ${JSON.stringify(value.errors).slice(0, 200)}`);
  const transactions = isRecord(value.data) ? value.data.transactions : undefined;
  if (!isRecord(transactions) || !isRecord(transactions.pageInfo) || !Array.isArray(transactions.edges)) throw new Error('missing transactions page');
  const hasNextPage = transactions.pageInfo.hasNextPage;
  if (typeof hasNextPage !== 'boolean') throw new Error('invalid pageInfo.hasNextPage');
  if (transactions.edges.length > pageSize) throw new Error('more edges than requested');
  const items: IndexedItem[] = [];
  let endCursor: string | null = null;
  for (const edge of transactions.edges as unknown[]) {
    if (!isRecord(edge) || !isRecord(edge.node)) throw new Error('invalid edge');
    if (typeof edge.cursor !== 'string' || edge.cursor.length === 0 || edge.cursor.length > 2048) throw new Error('invalid cursor');
    const node = edge.node;
    if (typeof node.id !== 'string' || !ARWEAVE_ID.test(node.id)) throw new Error('invalid item id');
    if (!Array.isArray(node.tags) || node.tags.length > MAX_TAGS_PER_ITEM) throw new Error('invalid item tags');
    const tags: ItemTag[] = [];
    for (const tag of node.tags as unknown[]) {
      if (!isRecord(tag) || typeof tag.name !== 'string' || typeof tag.value !== 'string' || tag.name.length > 1024 || tag.value.length > 3072) {
        throw new Error('invalid tag');
      }
      tags.push({ name: tag.name, value: tag.value });
    }
    let owner: ItemOwner | null = null;
    if (node.owner !== null && node.owner !== undefined) {
      const o = node.owner;
      if (!isRecord(o) || typeof o.address !== 'string' || o.address.length > 128 || typeof o.key !== 'string' || o.key.length > 1024 || !/^[A-Za-z0-9_-]*$/.test(o.key)) throw new Error('invalid owner');
      owner = { address: o.address, key: o.key };
    }
    let blockHeight: number | null = null;
    if (node.block !== null && node.block !== undefined) {
      if (!isRecord(node.block) || typeof node.block.height !== 'number' || !Number.isSafeInteger(node.block.height) || node.block.height < 0) {
        throw new Error('invalid block');
      }
      blockHeight = node.block.height;
    }
    endCursor = edge.cursor;
    if (matchesTags(tags, filters)) items.push({ id: node.id, owner, tags, blockHeight });
  }
  if (hasNextPage && endCursor === null) throw new Error('hasNextPage without a cursor');
  return { items, hasNextPage, endCursor };
}

function validateQuery(query: IndexListQuery): void {
  if (query.tags.length === 0 || query.tags.length > MAX_TAG_FILTERS) throw new RangeError(`1-${MAX_TAG_FILTERS} tag filters are required`);
  for (const f of query.tags) {
    if (f.name.length === 0 || f.values.length === 0 || f.values.some((v) => v.length === 0)) throw new RangeError('tag filters need a name and non-empty values');
  }
  if (query.owners !== undefined && (query.owners.length === 0 || query.owners.length > MAX_TAG_FILTERS || query.owners.some((o) => o.length === 0 || o.length > 128))) {
    throw new RangeError(`owners must be 1-${MAX_TAG_FILTERS} non-empty addresses`);
  }
  if (!Number.isInteger(query.pageSize) || query.pageSize < 1 || query.pageSize > MAX_INDEX_PAGE_SIZE) throw new RangeError(`pageSize must be 1-${MAX_INDEX_PAGE_SIZE}`);
  if (!Number.isInteger(query.maxPages) || query.maxPages < 1 || query.maxPages > MAX_INDEX_PAGES) throw new RangeError(`maxPages must be 1-${MAX_INDEX_PAGES}`);
}

export function createArweaveIndex(
  options: Readonly<{ endpoints: readonly ArweaveIndexEndpoint[]; fetchImpl?: FetchImpl; timeoutMs?: number; maxResponseBytes?: number }>,
): ArweaveIndex {
  if (options.endpoints.length === 0) throw new Error('at least one Arweave index endpoint is required');
  for (const e of options.endpoints) {
    const url = new URL(e.graphqlUrl);
    const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('Arweave index endpoints must use https (http only for localhost)');
  }
  const doFetch = options.fetchImpl ?? defaultFetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_ARWEAVE_TIMEOUT_MS;
  const maxBytes = options.maxResponseBytes ?? MAX_INDEX_RESPONSE_BYTES;

  async function page(endpoint: ArweaveIndexEndpoint, query: IndexListQuery, after: string | null): Promise<ParsedPage> {
    const variables = { ...(query.owners ? { owners: [...query.owners] } : {}), tags: query.tags.map((t) => ({ name: t.name, values: [...t.values] })), first: query.pageSize, after, sort: query.sort };
    const response = await doFetch(endpoint.graphqlUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: query.owners ? DISCOVERY_QUERY_BY_OWNERS : DISCOVERY_QUERY, variables }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`HTTP ${response.status}`);
    }
    const bytes = await readBoundedBytes(response, maxBytes);
    if (bytes === null) throw new Error('response too large');
    let json: unknown;
    try {
      json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw new Error('response is not valid JSON');
    }
    return parseIndexPage(json, query.tags, query.pageSize);
  }

  return {
    labels: options.endpoints.map((e) => e.label),
    async listItems(query) {
      validateQuery(query);
      const failures: string[] = [];
      const listOne = async (endpoint: ArweaveIndexEndpoint): Promise<IndexListResult> => {
        const items: IndexedItem[] = [];
        const seen = new Set<string>();
        let after: string | null = null;
        for (let n = 0; n < query.maxPages; n++) {
          const p = await page(endpoint, query, after);
          for (const item of p.items) {
            if (seen.has(item.id)) continue;
            seen.add(item.id);
            items.push(item);
          }
          if (!p.hasNextPage) return { items, truncated: false, endpoint: endpoint.label };
          after = p.endCursor;
        }
        return { items, truncated: true, endpoint: endpoint.label };
      };
      if (query.allEndpoints === true) {
        const answers: IndexListResult[] = [];
        for (const endpoint of options.endpoints) {
          try {
            answers.push(await listOne(endpoint));
          } catch (error) {
            failures.push(`${endpoint.label}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        if (answers.length === 0) throw new ArweaveUnavailable(failures);
        const byId = new Map<string, IndexedItem>();
        for (const a of answers) for (const item of a.items) if (!byId.has(item.id)) byId.set(item.id, item);
        return { items: [...byId.values()], truncated: failures.length > 0 || answers.some((a) => a.truncated), endpoint: answers.map((a) => a.endpoint).join(' + ') };
      }
      let empty: IndexListResult | null = null;
      for (const endpoint of options.endpoints) {
        try {
          const result = await listOne(endpoint);
          if (result.items.length > 0 || result.truncated) return result;
          empty ??= result;
        } catch (error) {
          failures.push(`${endpoint.label}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (empty !== null) return failures.length > 0 ? { ...empty, truncated: true } : empty;
      throw new ArweaveUnavailable(failures);
    },
  };
}

export const DEFAULT_ARWEAVE_READ_GATEWAYS: readonly string[] = ['https://turbo-gateway.com', 'https://ardrive.net', 'https://arweave.net'];

export type ArweaveByteCheck = (bytes: Uint8Array) => boolean | Promise<boolean>;

export const sha256Check =
  (sha256: string): ArweaveByteCheck =>
  async (bytes) => {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
    return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') === sha256;
  };

export const ARWEAVE_HEDGE_DELAY_MS = 2_500;
export const ARWEAVE_READ_OVERALL_TIMEOUT_MS = 22_000;

export type GatewayReadOptions = Readonly<{
  id: string;
  gateways: readonly string[];
  doFetch: FetchImpl;
  maxBytes: number;
  perAttemptMs: number;
  hedgeMs?: number;
  overallMs?: number;
  accept?: ArweaveByteCheck | undefined;
  init?: RequestInit;
}>;

export function readFromGateways(o: GatewayReadOptions): Promise<Uint8Array | null> {
  const n = o.gateways.length;
  const hedgeMs = o.hedgeMs ?? ARWEAVE_HEDGE_DELAY_MS;
  const overallMs = o.overallMs ?? ARWEAVE_READ_OVERALL_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const all = new AbortController();
    const failures: string[] = [];
    let notFound = 0;
    let tooLarge = 0;
    const rejected: Uint8Array[] = [];
    let settled = 0;
    let started = 0;
    let done = false;
    let hedgeTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(hedgeTimer);
      clearTimeout(overallTimer);
      all.abort();
      fn();
    };
    const overallTimer = setTimeout(() => finish(() => reject(new ArweaveUnavailable([...failures, `no valid answer within ${Math.round(overallMs / 1000)} s`]))), overallMs);

    const attempt = async (gateway: string): Promise<Uint8Array | 'not-found' | Readonly<{ rejected: Uint8Array }>> => {
      const own = new AbortController();
      const stop = () => own.abort();
      all.signal.addEventListener('abort', stop, { once: true });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const work = (async () => {
          const response = await o.doFetch(`${gateway.replace(/\/+$/, '')}/${o.id}`, { ...o.init, signal: own.signal });
          if (response.status === 404) {
            await response.body?.cancel().catch(() => undefined);
            return 'not-found' as const;
          }
          if (response.status !== 200) {
            await response.body?.cancel().catch(() => undefined);
            throw new Error(`HTTP ${response.status}`);
          }
          const bytes = await readBoundedBytes(response, o.maxBytes);
          if (bytes === null) throw new ArweaveDataTooLarge(o.id, o.maxBytes);
          if (o.accept && !(await o.accept(bytes))) return { rejected: bytes };
          return bytes;
        })();
        work.catch(() => undefined);
        const limit = new Promise<never>((_, rej) => {
          timer = setTimeout(() => { own.abort(); rej(new Error(`no answer within ${Math.round(o.perAttemptMs / 1000)} s`)); }, o.perAttemptMs);
        });
        return await Promise.race([work, limit]);
      } finally {
        clearTimeout(timer);
        all.signal.removeEventListener('abort', stop);
      }
    };

    const conclude = () =>
      finish(() => {
        if (notFound === n) return resolve(null);
        if (tooLarge === n) return reject(new ArweaveDataTooLarge(o.id, o.maxBytes));
        if (rejected.length + tooLarge === n) {
          const same = rejected.length === n && rejected.every((b) => sameBytes(b, rejected[0]!));
          return reject(new ArweaveBytesRejected(failures, same ? rejected[0]! : null));
        }
        reject(new ArweaveUnavailable(failures.length > 0 ? failures : ['not found on some gateways']));
      });
    const startNext = () => {
      if (done || started >= n) return;
      const gateway = o.gateways[started++]!;
      clearTimeout(hedgeTimer);
      if (started < n) hedgeTimer = setTimeout(startNext, hedgeMs);
      attempt(gateway).then(
        (result) => {
          if (done) return;
          if (result === 'not-found') notFound++;
          else if (result instanceof Uint8Array) return finish(() => resolve(result));
          else {
            rejected.push(result.rejected);
            failures.push(`${gateway}: bytes failed the hash check`);
          }
          next();
        },
        (error: unknown) => {
          if (done) return;
          if (error instanceof ArweaveDataTooLarge) tooLarge++;
          failures.push(`${gateway}: ${error instanceof Error ? error.message : String(error)}`);
          next();
        },
      );
    };
    const next = () => {
      settled++;
      if (settled >= n) conclude();
      else if (settled >= started) startNext();
    };
    startNext();
  });
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export type ArweaveDataFetcher = (id: string, maxBytes: number, options?: Readonly<{ reload?: boolean; accept?: ArweaveByteCheck }>) => Promise<Uint8Array | null>;

export function createArweaveDataFetcher(options: Readonly<{ gateways: readonly string[]; fetchImpl?: FetchImpl; timeoutMs?: number; hedgeMs?: number; overallMs?: number }>): ArweaveDataFetcher {
  if (options.gateways.length === 0) throw new Error('at least one Arweave gateway is required');
  const doFetch = options.fetchImpl ?? defaultFetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_ARWEAVE_TIMEOUT_MS;
  return async (id, maxBytes, fetchOptions) => {
    if (!ARWEAVE_ID.test(id)) throw new Error('invalid Arweave id');
    return readFromGateways({
      id,
      gateways: options.gateways,
      doFetch,
      maxBytes,
      perAttemptMs: timeoutMs,
      ...(options.hedgeMs !== undefined ? { hedgeMs: options.hedgeMs } : {}),
      ...(options.overallMs !== undefined ? { overallMs: options.overallMs } : {}),
      accept: fetchOptions?.accept,
      init: fetchOptions?.reload ? { cache: 'reload' as const } : {},
    });
  };
}

export async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return results;
}
