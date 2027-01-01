import { useMemo } from 'react';

import { createTurboClient, type TurboClient } from '../arweave/turbo';
import { DEFAULT_ARWEAVE_INDEX_ENDPOINTS, DEFAULT_ARWEAVE_READ_GATEWAYS, createArweaveDataFetcher, createArweaveIndex, type ArweaveDataFetcher, type ArweaveIndex } from '../discovery/arweave-index';
import { storedBytes } from '../discovery/local-launches';
import type { AppEnvironment } from './environment';

export type DiscoveryServices = Readonly<{ index: ArweaveIndex; fetchData: ArweaveDataFetcher; turbo: TurboClient }>;

export function createDiscoveryServices(environment: AppEnvironment): DiscoveryServices {
  return {
    index: createArweaveIndex({ endpoints: environment.arweaveIndexEndpoints ?? DEFAULT_ARWEAVE_INDEX_ENDPOINTS }),
    fetchData: ((fetcher: ArweaveDataFetcher): ArweaveDataFetcher => async (id, maxBytes, options) => storedBytes(id) ?? fetcher(id, maxBytes, options))(createArweaveDataFetcher({ gateways: readGatewaysFor(environment.turboEndpoints.gatewayUrl) })),
    turbo: createTurboClient({ endpoints: environment.turboEndpoints }),
  };
}

export function readGatewaysFor(gatewayUrl: string): readonly string[] {
  return gatewayUrl.replace(/\/+$/, '') === 'https://arweave.net' ? DEFAULT_ARWEAVE_READ_GATEWAYS : [gatewayUrl];
}

export function useDiscoveryServices(environment: AppEnvironment): DiscoveryServices {
  return useMemo(() => createDiscoveryServices(environment), [environment]);
}
