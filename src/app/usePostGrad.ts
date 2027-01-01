import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import type { UserRpc } from '../chain/rpc-routing';
import { routingKey } from '../chain/rpc-routing';
import type { GraduationStatus } from '../graduation/verify';
import { createDammMarketFeed, type MarketFeed, type MarketFeedState } from '../market/feed';
import { createSolanaWebSocketStream, webSocketUrlFor } from '../market/stream';
import { resolveDammMarket, type DammMarketResolution, type VerifiedDammMarket } from '../postgrad/market';
import type { OfficialTradeGate } from '../trade/gate';
import { createRoutedMarketChain, liveEndpoint, type AppEnvironment } from './environment';

export function useDammMarket(gate: OfficialTradeGate | null, status: GraduationStatus | null): DammMarketResolution | null {
  const [resolution, setResolution] = useState<DammMarketResolution | null>(null);
  const stable = useRef<VerifiedDammMarket | null>(null);
  useEffect(() => {
    if (gate === null) {
      stable.current = null;
      return setResolution(null);
    }
    let cancelled = false;
    resolveDammMarket(gate, status).then((next) => {
      if (cancelled) return;
      if (next.status === 'verified') {
        const prev = stable.current;
        const market = prev !== null && prev.pool === next.market.pool && prev.migration.signature === next.market.migration.signature ? prev : next.market;
        stable.current = market;
        return setResolution((r) => (r?.status === 'verified' && r.market === market ? r : { status: 'verified', market }));
      }
      if (next.status === 'unavailable' && stable.current !== null) return;
      stable.current = null;
      setResolution(next);
    });
    return () => {
      cancelled = true;
    };
  }, [gate, status]);
  return resolution;
}

const noSubscribe = () => () => {};
const noState = () => null;

export function useDammMarketFeed(market: VerifiedDammMarket | null, environment: AppEnvironment, userRpc: UserRpc | undefined): Readonly<{ feed: MarketFeed | null; state: MarketFeedState | null }> {
  const key = market ? `${market.pool}|${market.migration.signature}|${routingKey(userRpc)}` : null;
  const feed = useMemo(() => {
    if (market === null) return null;
    const chain = createRoutedMarketChain(environment, userRpc);
    const first = liveEndpoint(environment, userRpc);
    const stream = first ? createSolanaWebSocketStream({ url: webSocketUrlFor(first), label: first.label }) : null;
    return createDammMarketFeed({ target: { pool: market.pool, baseMint: market.baseMint, migrationSignature: market.migration.signature, migrationSlot: market.migration.slot, initialSqrtPrice: market.migration.initialSqrtPrice }, chain, stream });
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

export function useThrottledValue<T>(value: T, minMs: number): T {
  const [emitted, setEmitted] = useState<Readonly<{ value: T; at: number }>>({ value, at: Date.now() });
  useEffect(() => {
    if (Object.is(value, emitted.value)) return;
    const handle = setTimeout(() => setEmitted({ value, at: Date.now() }), Math.max(0, emitted.at + minMs - Date.now()));
    return () => clearTimeout(handle);
  }, [value, emitted, minMs]);
  return emitted.value;
}
