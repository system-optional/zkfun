import type { RpcEndpoint } from './rpc';

export const RPC_JOBS = ['reads', 'discovery', 'history', 'live', 'wallet', 'simulation', 'send'] as const;
export type UserRpcJob = (typeof RPC_JOBS)[number];
export type RpcJob = UserRpcJob | 'verify';

export const SOLANA_OWN_NODE_HOST = 'api.mainnet-beta.solana.com';
const isSolanaOwnNode = (endpoint: RpcEndpoint): boolean => {
  try {
    return new URL(endpoint.url).host === SOLANA_OWN_NODE_HOST;
  } catch {
    return false;
  }
};

export function canVerify(endpoint: RpcEndpoint): boolean {
  return ((endpoint.kind === 'relay' || endpoint.kind === 'local') && endpointSupports(endpoint, 'verify')) || isSolanaOwnNode(endpoint);
}

export const WALLET_SPECIFIC_JOBS: ReadonlySet<RpcJob> = new Set<RpcJob>(['wallet', 'simulation', 'send']);

export const USER_RPC_MODES = ['public-fallback', 'full-fallback', 'strict'] as const;
export type UserRpcMode = (typeof USER_RPC_MODES)[number];
export const DEFAULT_USER_RPC_MODE: UserRpcMode = 'public-fallback';

export type JobSupport = 'yes' | 'no' | 'unknown';
export type UserRpcSupport = Readonly<Record<UserRpcJob, JobSupport>>;

export type UserRpc = Readonly<{
  url: string;
  mode: UserRpcMode;
  support: UserRpcSupport | null;
}>;

export const USER_RPC_LABEL = 'User RPC';

export const PUBLIC_FIRST_JOBS: ReadonlySet<RpcJob> = new Set<RpcJob>(['reads', 'wallet', 'simulation', 'send']);
function orderForJob(endpoints: readonly RpcEndpoint[], job: RpcJob): readonly RpcEndpoint[] {
  const demoted = PUBLIC_FIRST_JOBS.has(job) ? 'relay' : 'public';
  return endpoints
    .map((e, i) => ({ e, i, rank: e.kind === demoted ? 1 : 0 }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.e);
}

export function endpointSupports(endpoint: RpcEndpoint, job: RpcJob): boolean {
  return endpoint.jobs === undefined || endpoint.jobs.includes(job);
}

export type RpcRoute = Readonly<{
  job: RpcJob;
  endpoints: readonly RpcEndpoint[];
  usesUserRpc: boolean;
  usesDefault: boolean;
  restricted: 'strict' | 'wallet-fallback-not-allowed' | 'no-public-fallback' | null;
}>;

export function routeFor(defaults: readonly RpcEndpoint[], job: RpcJob, user?: UserRpc): RpcRoute {
  if (job === 'verify') {
    if (user !== undefined) return { job, endpoints: [{ label: USER_RPC_LABEL, url: user.url, kind: 'user' }], usesUserRpc: true, usesDefault: false, restricted: null };
    return { job, endpoints: defaults.filter(canVerify), usesUserRpc: false, usesDefault: true, restricted: null };
  }
  const capable = orderForJob(defaults.filter((e) => endpointSupports(e, job)), job);
  if (user === undefined) {
    const endpoints = capable.length > 0 ? capable : defaults;
    if (endpoints.length === 0) throw new Error('at least one RPC endpoint is required');
    return { job, endpoints, usesUserRpc: false, usesDefault: true, restricted: null };
  }
  const own: RpcEndpoint = { label: USER_RPC_LABEL, url: user.url, kind: 'user' };
  const support = user.support?.[job] ?? 'unknown';
  const fallbackAllowed = user.mode === 'strict' ? false : WALLET_SPECIFIC_JOBS.has(job) ? user.mode === 'full-fallback' : true;
  const publicNodes = fallbackAllowed ? capable.filter((e) => e.kind === 'public') : [];
  if (support === 'no') {
    if (publicNodes.length > 0) return { job, endpoints: publicNodes, usesUserRpc: false, usesDefault: true, restricted: null };
    const restricted = user.mode === 'strict' ? 'strict' : !fallbackAllowed ? 'wallet-fallback-not-allowed' : 'no-public-fallback';
    return { job, endpoints: [own], usesUserRpc: true, usesDefault: false, restricted };
  }
  return { job, endpoints: [own, ...publicNodes], usesUserRpc: true, usesDefault: publicNodes.length > 0, restricted: null };
}

export function routeTable(defaults: readonly RpcEndpoint[], user?: UserRpc): Readonly<Record<UserRpcJob, RpcRoute>> {
  return Object.fromEntries(RPC_JOBS.map((job) => [job, routeFor(defaults, job, user)])) as Record<UserRpcJob, RpcRoute>;
}

export function providerLabels(defaults: readonly RpcEndpoint[], user?: UserRpc): readonly string[] {
  if (user === undefined) return defaults.map((e) => e.label);
  const table = routeTable(defaults, user);
  return [...new Set(RPC_JOBS.flatMap((j) => table[j].endpoints.map((e) => e.label)))];
}

export function routingKey(user?: UserRpc): string {
  if (user === undefined) return 'default';
  let h = 0;
  for (const c of user.url) h = (Math.imul(h, 31) + c.charCodeAt(0)) | 0;
  return `user:${(h >>> 0).toString(36)}:${user.mode}:${RPC_JOBS.map((j) => (user.support?.[j] ?? 'unknown')[0]).join('')}`;
}

export type RpcRoutes = Readonly<Partial<Record<RpcJob, readonly RpcEndpoint[]>>>;

export function routesFor(defaults: readonly RpcEndpoint[], user?: UserRpc): RpcRoutes {
  return Object.fromEntries([...RPC_JOBS, 'verify' as const].map((job) => [job, routeFor(defaults, job, user).endpoints])) as RpcRoutes;
}

export function createProviderPool<C>(base: readonly RpcEndpoint[], routes: RpcRoutes | undefined, client: (url: string) => C): (job: RpcJob) => readonly Readonly<{ label: string; rpc: C; kind?: RpcEndpoint['kind']; url: string }>[] {
  const clients = new Map<string, C>();
  const providerOf = (e: RpcEndpoint) => {
    let c = clients.get(e.url);
    if (c === undefined) clients.set(e.url, (c = client(e.url)));
    return { label: e.label, rpc: c, kind: e.kind, url: e.url };
  };
  const all = base.map(providerOf);
  const byJob = new Map<RpcJob, readonly Readonly<{ label: string; rpc: C; kind?: RpcEndpoint['kind']; url: string }>[]>();
  return (job) => {
    const list = routes?.[job];
    if (list === undefined || list.length === 0) return all;
    let p = byJob.get(job);
    if (p === undefined) byJob.set(job, (p = list.map(providerOf)));
    return p;
  };
}
