import { useEffect, useMemo, useSyncExternalStore } from 'react';

import { createMarketFeed, type MarketFeed, type MarketFeedState } from '../market/feed';
import { createSolanaWebSocketStream, webSocketUrlFor } from '../market/stream';
import type { OfficialTradeGate } from '../trade/gate';
import { createRoutedMarketChain, liveEndpoint, type AppEnvironment } from './environment';
import type { UserRpc } from '../chain/rpc-routing';
import { routingKey } from '../chain/rpc-routing';

const noSubscribe = () => () => {};
const noState = () => null;

export function useMarketFeed(gate: OfficialTradeGate | null, environment: AppEnvironment, userRpc: UserRpc | undefined): Readonly<{ feed: MarketFeed | null; state: MarketFeedState | null }> {
  const key = gate ? `${gate.pool}|${routingKey(userRpc)}` : null;
  const feed = useMemo(() => {
    if (gate === null) return null;
    const chain = createRoutedMarketChain(environment, userRpc);
    const first = liveEndpoint(environment, userRpc);
    const stream = first ? createSolanaWebSocketStream({ url: webSocketUrlFor(first), label: first.label }) : null;
    return createMarketFeed({ target: { pool: gate.pool, config: gate.config, baseMint: gate.baseMint, thresholdAtoms: gate.thresholdAtoms }, chain, stream });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, environment]);
  useEffect(() => {
    if (!feed) return;
    feed.start();
    return () => feed.stop();
  }, [feed]);
  const state = useSyncExternalStore(feed ? feed.subscribe : noSubscribe, feed ? feed.getState : noState);
  return { feed, state };
}
