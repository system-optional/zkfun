import { PRODUCTION_TURBO_ENDPOINTS, createTurboClient, type TurboEndpoints } from '../arweave/turbo';
import { PRODUCTION_BOOST_CONFIG, type BoostConfig } from '../boost/config';
import type { BoostEnvironment } from '../boost/flow';
import { createLaunchChain, type LaunchChain } from '../chain/launch-rpc';
import { createProgramAccountsChain, type ProgramAccountsChain } from '../chain/program-accounts';
import { DEFAULT_RPC_ENDPOINTS, createReadOnlyChain, type ReadOnlyChain, type RpcEndpoint } from '../chain/rpc';
import { relayDiscovery, type RelayDiscovery } from '../chain/relay-address';
import { routeFor, routesFor, type RpcJob, type UserRpc } from '../chain/rpc-routing';
import { createHoldingsReader, type HoldingsReader } from '../discovery/holdings';
import { createMarketChain, type MarketChain } from '../market/rpc';
import { DEFAULT_ARWEAVE_INDEX_ENDPOINTS, createArweaveDataFetcher, createArweaveIndex, type ArweaveDataFetcher, type ArweaveIndexEndpoint } from '../discovery/arweave-index';
import { createArweaveLaunchRecordSource } from '../discovery/launch-records';
import { sharedVerificationCache, type VerificationCache } from '../discovery/verification-cache';
import type { GraduationEnvironment } from '../graduation/migrate';
import { createGraduationChain } from '../graduation/rpc';
import type { LaunchEnvironment } from '../launch/flow';
import { browserDraftStore } from '../launch/launch-draft-store';
import { storedBytes } from '../discovery/local-launches';
import { PRODUCTION_POLICY, type VerifiedPolicy } from '../launch/policy';
import { PRODUCTION_CONFIG_REGISTRY, type ApprovedConfigRegistry } from '../policy/selector';
import type { LaunchRecordSource, TradeEnvironment } from '../trade/gate';
import type { DeveloperTools } from './developer-tools';
import { browserPendingSends } from './pending-sends-storage';
import { browserSendLocks } from './send-locks';

export type AppEnvironment = Readonly<{
  label: string;
  endpoints: readonly RpcEndpoint[];
  policy: VerifiedPolicy | null;
  registry: ApprovedConfigRegistry;
  turboEndpoints: TurboEndpoints;
  launchRecords?: LaunchRecordSource | null;
  arweaveIndexEndpoints?: readonly ArweaveIndexEndpoint[];
  explorer?: Readonly<{ name: string; baseUrl: string }> | null;
  testNetwork?: Readonly<{ label: string }> | null;
  testOracleNote?: string | null;
  developerTools?: DeveloperTools | null;
  verificationCache?: VerificationCache;
  userRpc?: UserRpc;
  boost?: BoostConfig | null;
}>;

export function defaultEndpoints(relayUrl: string | undefined = import.meta.env.VITE_ZKFUN_RELAY_URL, mainRelayUrl: string | null = null): readonly RpcEndpoint[] {
  const relay = typeof relayUrl === 'string' && /^https:\/\/[^\s?#]+$/.test(relayUrl) ? relayUrl : null;
  const relayJobs = ['reads', 'discovery', 'history', 'wallet', 'simulation', 'send', 'verify'] as const satisfies readonly RpcJob[];
  return Object.freeze([
    ...(mainRelayUrl ? [{ label: 'zkfun relay (main)', url: mainRelayUrl, kind: 'relay' as const, jobs: relayJobs }] : []),
    ...(relay ? [{ label: 'zkfun backup relay (Cloudflare)', url: relay, kind: 'relay' as const, jobs: relayJobs }] : []),
    ...DEFAULT_RPC_ENDPOINTS,
  ]);
}

export function discoveredEndpoints(relayUrl: string | undefined, discovery: Pick<RelayDiscovery, 'url'> | null): () => readonly RpcEndpoint[] {
  let key: string | null | undefined;
  let list: readonly RpcEndpoint[] = defaultEndpoints(relayUrl);
  return () => {
    const url = discovery?.url() ?? null;
    if (url !== key) {
      key = url;
      list = defaultEndpoints(relayUrl, url);
    }
    return list;
  };
}
const productionEndpoints = discoveredEndpoints(import.meta.env.VITE_ZKFUN_RELAY_URL, relayDiscovery);

const storedFirst = (fetcher: ArweaveDataFetcher): ArweaveDataFetcher => async (id, maxBytes, options) => storedBytes(id) ?? fetcher(id, maxBytes, options);

export const PRODUCTION_APP_ENVIRONMENT: AppEnvironment = Object.freeze({
  label: 'Solana mainnet',
  get endpoints() {
    return productionEndpoints();
  },
  policy: PRODUCTION_POLICY,
  registry: PRODUCTION_CONFIG_REGISTRY,
  turboEndpoints: PRODUCTION_TURBO_ENDPOINTS,
  launchRecords: createArweaveLaunchRecordSource({
    index: createArweaveIndex({ endpoints: DEFAULT_ARWEAVE_INDEX_ENDPOINTS }),
    fetchData: storedFirst(createArweaveDataFetcher({ gateways: PRODUCTION_TURBO_ENDPOINTS.readGatewayUrls ?? [PRODUCTION_TURBO_ENDPOINTS.gatewayUrl] })),
  }),
  arweaveIndexEndpoints: DEFAULT_ARWEAVE_INDEX_ENDPOINTS,
  explorer: { name: 'Solscan', baseUrl: 'https://solscan.io' },
  boost: PRODUCTION_BOOST_CONFIG,
});

export function usdTestNote(app: AppEnvironment): string | null {
  return app.testNetwork ? (app.developerTools?.usdFallbackTestNote ?? null) : null;
}

export function endpointsFor(app: AppEnvironment, job: RpcJob, user: UserRpc | undefined = app.userRpc): readonly RpcEndpoint[] {
  return routeFor(app.endpoints, job, user).endpoints;
}

export function createRoutedReadChain(app: AppEnvironment, user: UserRpc | undefined = app.userRpc, job: RpcJob = 'reads'): ReadOnlyChain {
  return createReadOnlyChain({ endpoints: endpointsFor(app, job, user) });
}

export function createRoutedListReadChain(app: AppEnvironment, user: UserRpc | undefined = app.userRpc): ReadOnlyChain {
  return createReadOnlyChain({ endpoints: endpointsFor(app, 'reads', user), blockTimeAnchorSlots: 100 });
}

export function createRoutedLaunchChain(app: AppEnvironment, user: UserRpc | undefined = app.userRpc): LaunchChain {
  return createLaunchChain({ endpoints: endpointsFor(app, 'reads', user), routes: routesFor(app.endpoints, user) });
}

export function createRoutedMarketChain(app: AppEnvironment, user: UserRpc | undefined = app.userRpc): MarketChain {
  return createMarketChain({ endpoints: endpointsFor(app, 'reads', user), routes: routesFor(app.endpoints, user) });
}

export function createRoutedHoldingsReader(app: AppEnvironment, user: UserRpc | undefined = app.userRpc): HoldingsReader {
  return createHoldingsReader({ endpoints: endpointsFor(app, 'wallet', user) });
}

export function liveEndpoint(app: AppEnvironment, user: UserRpc | undefined = app.userRpc): RpcEndpoint | null {
  return endpointsFor(app, 'live', user)[0] ?? null;
}

export function createTradeEnvironment(app: AppEnvironment, user: UserRpc | undefined = app.userRpc): TradeEnvironment {
  const turbo = createTurboClient({ endpoints: app.turboEndpoints });
  return {
    label: app.label,
    readChain: createRoutedReadChain(app, user),
    chain: createLaunchChain({ endpoints: endpointsFor(app, 'reads', user), routes: routesFor(app.endpoints, user) }),
    policy: app.policy,
    launchRecords: app.launchRecords ?? null,
    fetchArweave: async (id, accept) => storedBytes(id) ?? turbo.fetchData(id, accept),
    verificationCache: app.verificationCache ?? sharedVerificationCache(),
    pendingSends: browserPendingSends(),
    sendLocks: browserSendLocks(),
  };
}

export function createDiscoveryChain(app: AppEnvironment, user: UserRpc | undefined = app.userRpc): ProgramAccountsChain {
  return createProgramAccountsChain({ endpoints: endpointsFor(app, 'discovery', user) });
}

export function createBoostEnvironment(app: AppEnvironment, user: UserRpc | undefined = app.userRpc): BoostEnvironment {
  return {
    label: app.label,
    chain: createLaunchChain({ endpoints: endpointsFor(app, 'reads', user), routes: routesFor(app.endpoints, user) }),
    boost: app.boost ?? null,
    pendingSends: browserPendingSends(),
    sendLocks: browserSendLocks(),
  };
}

export function createLaunchEnvironment(app: AppEnvironment, user: UserRpc | undefined = app.userRpc): LaunchEnvironment {
  return {
    label: app.label,
    readChain: createRoutedReadChain(app, user),
    chain: createLaunchChain({ endpoints: endpointsFor(app, 'reads', user), routes: routesFor(app.endpoints, user) }),
    policy: app.policy,
    turbo: createTurboClient({ endpoints: app.turboEndpoints }),
    pendingSends: browserPendingSends(),
    sendLocks: browserSendLocks(),
    drafts: browserDraftStore(),
  };
}

export function createGraduationEnvironment(app: AppEnvironment, user: UserRpc | undefined = app.userRpc): GraduationEnvironment {
  return { ...createTradeEnvironment(app, user), graduation: createGraduationChain({ endpoints: endpointsFor(app, 'wallet', user), routes: routesFor(app.endpoints, user) }) };
}
