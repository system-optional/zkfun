import type { Address, Signature } from '@solana/kit';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { createReadOnlyChain } from '../chain/rpc';
import type { LivePoolState } from '../market/feed';
import { formatZecAtoms } from '../policy/selector';
import type { DbcTradingState, TradeGate } from '../trade/gate';
import type { WalletController } from '../wallet/wallet';
import { AuditPanel } from './AuditPanel';
import { BoostPanel } from './BoostPanel';
import { CreatorInfoPanel } from './CreatorInfoPanel';
import type { CreatorInfo } from '../creator-info/revision';
import { CREATOR_LINK_KINDS } from '../creator-info/revision';
import type { GraduationStatus } from '../graduation/verify';
import { displayText } from '../launch/metadata';
import { GraduatedEconomicsStrip, GraduationEvidencePanel, GraduationStatusCard, PostGraduationTrading, graduationHeadline, useGraduation } from './GraduationPanels';
import { usdTestNote, type AppEnvironment } from './environment';
import { CurveCard, RecentTrades } from './MarketPanels';
import { ExactMarketValues, MarketTerminal } from './MarketTerminal';
import { AUDIT_ACTIVITY_REFRESH, FEE_ACTIVITY_REFRESH, TOKEN_MARKET_REFRESH_MS, useActivityTick } from './refresh';
import { RpcSettingsButton, useSessionRpc } from './SessionRpc';
import { useDiscoveryServices } from './services';
import { AboutCard, LaunchEvidence, LaunchTermsPanel, PermanentRecord, TokenHero, useLaunchMetadata } from './TokenDetails';
import { readTokenRouteState, type TokenRouteState } from './token-state';
import { TradePanel } from './TradePanel';
import { useMarketFeed } from './useMarketFeed';
import { useDammMarket, useDammMarketFeed, useThrottledValue } from './usePostGrad';
import { combineMarketStates, lifecycleFeed, type GraduationMark } from '../market/lifecycle';
import { FlatFoldContext } from './ui';
import { routeQuery } from './route';
import { useZecUsdReference } from './zec-usd';
import { createLaunchEnvironment, createRoutedReadChain } from './environment';
import { draftsOf, itemsOfDraft } from '../launch/launch-draft-store';
import { parseLaunchRecordEnvelope } from '../launch/record';
import { storedBytes } from '../discovery/local-launches';
import { displayMultilineText } from '../launch/metadata';
import { MSG_FAILED_ON_CHAIN, MSG_LIVE, MSG_LIVE_SOON, MSG_TOO_SLOW, launchTrackOf, resumeLaunchTracking, subscribeLaunchTracks } from '../launch/one-button';

const text = (value: unknown) => JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2);

type PanelLiveState = Readonly<{ contextSlot: bigint; quoteReserveAtoms: bigint; trading: DbcTradingState }>;

function useTradePanelLiveState(live: LivePoolState | null): PanelLiveState | null {
  const [emitted, setEmitted] = useState<Readonly<{ slot: bigint; trading: DbcTradingState; at: number }> | null>(null);
  const trading = live?.trading ?? null;
  const slot = live?.slot ?? null;
  useEffect(() => {
    if (slot === null || trading === null) return;
    if (emitted === null || emitted.trading !== trading) return void setEmitted({ slot, trading, at: Date.now() });
    if (slot === emitted.slot) return;
    const handle = setTimeout(() => setEmitted({ slot, trading, at: Date.now() }), Math.max(0, emitted.at + TOKEN_MARKET_REFRESH_MS - Date.now()));
    return () => clearTimeout(handle);
  }, [slot, trading, emitted]);
  const reserve = live?.quoteReserve ?? null;
  return useMemo(() => (emitted !== null && reserve !== null ? { contextSlot: emitted.slot, quoteReserveAtoms: reserve, trading: emitted.trading } : null), [emitted, reserve]);
}

function holdsFeeRight(status: GraduationStatus | null, owner: Address | null): boolean {
  if (owner === null || status === null || status.phase === 'unavailable') return false;
  if (owner === status.dbc.poolCreator || owner === status.dbc.feeClaimer) return true;
  const p = status.phase === 'graduated' ? status.evidence.positions : null;
  return p !== null && (p.creator.currentHolder === owner || p.zkfun.currentHolder === owner);
}

export function TokenRoute({ mint, environment, wallet }: { mint: Address; environment: AppEnvironment; wallet: WalletController }) {
  const { user: userRpc } = useSessionRpc();
  const [state, setState] = useState<TokenRouteState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gate, setGate] = useState<TradeGate | null>(null);
  const [gateError, setGateError] = useState<string | null>(null);
  const [chainNonce, setChainNonce] = useState(0);
  const readChain = useMemo(() => createRoutedReadChain(environment, userRpc), [userRpc, environment]);
  const services = useDiscoveryServices(environment);
  const launchEnv = useMemo(() => createLaunchEnvironment(environment, userRpc), [environment, userRpc]);
  const track = useSyncExternalStore(subscribeLaunchTracks, () => launchTrackOf(mint));
  useEffect(() => {
    void resumeLaunchTracking(launchEnv, mint);
    const wake = () => {
      if (document.visibilityState === 'visible') void resumeLaunchTracking(launchEnv, mint);
    };
    document.addEventListener('visibilitychange', wake);
    return () => document.removeEventListener('visibilitychange', wake);
  }, [launchEnv, mint]);
  const launchWaiting = track !== null && (track.phase === 'checking' || track.phase === 'confirmed' || track.phase === 'slow' || track.phase === 'unknown');
  const [launchPreview, setLaunchPreview] = useState<Readonly<{ name: string; symbol: string; description: string | null; imageUrl: string | null }> | null>(null);
  useEffect(() => {
    if (track === null || launchPreview !== null) return;
    let cancelled = false;
    void (async () => {
      const draft = await draftsOf(launchEnv).get(mint).catch(() => null);
      if (draft === null || cancelled) return;
      const parsed = parseLaunchRecordEnvelope(draft.envelope);
      if (!parsed.ok) return;
      const m = parsed.value.record.metadata;
      const items = await itemsOfDraft(draft).catch(() => []);
      const bytesOf = (id: string) => storedBytes(id) ?? items.find((i) => i.id === id)?.data ?? null;
      const image = bytesOf(m.imageId);
      let description: string | null = null;
      try {
        const meta = bytesOf(m.metadataId);
        const json = meta === null ? null : (JSON.parse(new TextDecoder().decode(meta)) as { description?: unknown });
        if (typeof json?.description === 'string' && json.description.length > 0) description = displayMultilineText(json.description);
      } catch {
        description = null;
      }
      if (cancelled) return;
      setLaunchPreview({ name: displayText(m.name), symbol: displayText(m.symbol), description, imageUrl: image === null ? null : URL.createObjectURL(new Blob([new Uint8Array(image)], { type: m.imageType })) });
    })();
    return () => {
      cancelled = true;
    };
  }, [launchEnv, mint, track === null]);
  const confirmedAt = useRef<number | null>(null);
  if (track?.phase === 'confirmed' && confirmedAt.current === null) confirmedAt.current = Date.now();
  const [tickNow, setTickNow] = useState(Date.now());
  const finalizedAt = useRef<number | null>(null);
  if (track?.phase === 'finalized' && finalizedAt.current === null) finalizedAt.current = Date.now();
  const awaitingVerdict = track?.phase === 'finalized' && (gate === null || gate.status === 'unavailable' || gateError !== null);
  useEffect(() => {
    if (!launchWaiting && !awaitingVerdict) return;
    const timer = window.setInterval(() => setTickNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [launchWaiting, awaitingVerdict]);
  const launchSlow = launchWaiting && confirmedAt.current !== null && tickNow - confirmedAt.current > 30_000;

  useEffect(() => {
    setState(null);
    setError(null);
  }, [readChain, mint, environment]);

  useEffect(() => {
    let cancelled = false;
    document.body.dataset.tokenRouteStatus = 'loading';
    document.body.dataset.tokenRouteMint = mint;
    readTokenRouteState(readChain, mint, environment.registry)
      .then((result) => {
        if (cancelled) return;
        setState(result);
        setError(null);
        document.body.dataset.tokenRouteStatus = 'done';
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
        document.body.dataset.tokenRouteStatus = 'error';
      });
    return () => {
      cancelled = true;
    };
  }, [readChain, mint, environment, chainNonce]);

  const official = gate?.status === 'official' ? gate : null;
  const market = useMarketFeed(official, environment, userRpc);
  const live = official ? (market.state?.pool ?? null) : null;
  const liveState = useTradePanelLiveState(live);
  const liveActivity = live === null ? null : `${live.quoteReserve}:${live.sqrtPrice}:${live.trading}`;
  const feeActivity = useActivityTick(liveActivity, FEE_ACTIVITY_REFRESH);
  const auditActivity = useActivityTick(liveActivity, AUDIT_ACTIVITY_REFRESH);
  const walletState = useSyncExternalStore(wallet.subscribe, wallet.getState);
  const owner = walletState.status === 'connected' ? (walletState.connected?.accounts[0]?.address ?? null) : null;
  const lastGraduation = useRef<GraduationStatus | null>(null);
  const graduation = useGraduation(official, environment, userRpc, live?.trading ?? null, feeActivity, holdsFeeRight(lastGraduation.current, owner));
  lastGraduation.current = graduation.value;
  const dammResolution = useDammMarket(official, graduation.value);
  const dammMarket = dammResolution?.status === 'verified' ? dammResolution.market : null;
  const damm = useDammMarketFeed(dammMarket, environment, userRpc);
  useEffect(() => {
    if (damm.feed) market.feed?.endLive?.();
  }, [damm.feed, market.feed]);
  const graduationMark = useMemo<GraduationMark | null>(
    () => (dammMarket ? { atSeconds: dammMarket.migration.blockTime ?? dammMarket.curveCompletedAt ?? 0n, migrationSignature: dammMarket.migration.signature, dammInitialSqrtPrice: dammMarket.migration.initialSqrtPrice } : null),
    [dammMarket],
  );
  const lifecycleState = useMemo(() => (market.state ? combineMarketStates(market.state, damm.state, graduationMark) : null), [market.state, damm.state, graduationMark]);
  const chartFeed = useMemo(() => (market.feed ? lifecycleFeed(market.feed, damm.feed) : null), [market.feed, damm.feed]);
  const displayLive = official ? (lifecycleState?.pool ?? null) : null;
  const dammLiveSlot = useThrottledValue(damm.state?.pool?.slot ?? null, TOKEN_MARKET_REFRESH_MS);
  const dammFeedRef = useRef(damm.feed);
  dammFeedRef.current = damm.feed;
  const graduationNonce = graduation.nonce;
  const onDammTraded = useCallback((signature?: Signature) => {
    if (signature !== undefined) void dammFeedRef.current?.noteOwnTransaction?.(signature, { finalized: true });
    void dammFeedRef.current?.refresh();
    graduationNonce();
  }, [graduationNonce]);
  const launchMetadata = useLaunchMetadata(official, services);
  const [creatorInfo, setCreatorInfo] = useState<CreatorInfo | null | undefined>(undefined);
  const onCreatorInfo = useCallback((info: CreatorInfo | null) => setCreatorInfo(info), []);
  const creatorLinks = useMemo(() => {
    if (creatorInfo) {
      const links = CREATOR_LINK_KINDS.filter((k) => creatorInfo[k] !== null).map((k) => ({ kind: k, href: creatorInfo[k]! }));
      if (links.length > 0) return { source: 'revision' as const, links };
    }
    const md = launchMetadata.value;
    return md && md.links.length > 0 ? { source: 'launch' as const, links: md.links } : null;
  }, [creatorInfo, launchMetadata.value]);
  const creatorMessage = creatorInfo ? (creatorInfo.message === null ? null : displayMultilineText(creatorInfo.message)) : (launchMetadata.value?.message ?? null);
  const zecUsd = useZecUsdReference(environment, userRpc, liveState?.contextSlot ?? null);

  const lastGateSlot = useRef<bigint | null>(null);
  const feedRef = useRef(market.feed);
  feedRef.current = market.feed;
  useEffect(() => {
    if (!official) return;
    if (lastGateSlot.current === null && error !== null) setChainNonce((n) => n + 1);
    if (lastGateSlot.current !== null && lastGateSlot.current !== official.contextSlot) {
      setChainNonce((n) => n + 1);
      void feedRef.current?.refresh();
    }
    lastGateSlot.current = official.contextSlot;
  }, [official]);

  const detailsRef = useRef<HTMLDetailsElement>(null);
  const wantsCreator = () => routeQuery(location.hash).get('section') === 'creator';
  const [creatorJump, setCreatorJump] = useState(wantsCreator);
  useEffect(() => {
    const onHash = () => {
      if (wantsCreator()) setCreatorJump(true);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    if (!creatorJump || !official || !detailsRef.current) return;
    setCreatorJump(false);
    detailsRef.current.open = true;
    let tries = 0;
    const timer = window.setInterval(() => {
      const target = document.getElementById('creator-info-heading');
      if (target || ++tries > 40) {
        window.clearInterval(timer);
        target?.scrollIntoView({ block: 'start' });
      }
    }, 100);
  }, [creatorJump, official]);

  const chainState = (
    <>
      <p>
        Mint (identity): <code data-testid="token-mint">{mint}</code>
      </p>
      <p className="zk-small zk-muted">Names, symbols, and images are creator-provided metadata. They never identify a token; the mint address does.</p>
      {error && <p role="alert">Could not read this token from Solana: {error}</p>}
      {!state && !error && <p>Reading the token from Solana…</p>}
      {state && (
        <>
          <h3>Mint (final on Solana)</h3>
          {state.mintAccount.kind === 'spl-mint' ? (
            <ul data-testid="token-mint-state">
              <li>Supply (raw): {state.mintAccount.supply.toString()}</li>
              <li>Decimals: {state.mintAccount.decimals}</li>
              <li>Mint authority: {state.mintAccount.mintAuthority ?? 'none (revoked)'}</li>
              <li>Freeze authority: {state.mintAccount.freezeAuthority ?? 'none'}</li>
            </ul>
          ) : (
            <p data-testid="token-mint-state">{state.mintAccount.kind === 'missing' ? 'No account exists at this address.' : 'This address is not an SPL token mint.'}</p>
          )}
          <h3>On-chain metadata (untrusted display text)</h3>
          {state.metadata ? (
            <ul data-testid="token-metadata">
              <li>Name: <bdi>{displayText(state.metadata.name)}</bdi></li>
              <li>Symbol: <bdi>{displayText(state.metadata.symbol)}</bdi></li>
              <li>URI: <bdi>{displayText(state.metadata.uri)}</bdi></li>
              <li>Immutable: {state.metadata.immutable ? 'yes' : 'no'}</li>
            </ul>
          ) : (
            <p data-testid="token-metadata">No token metadata account.</p>
          )}
          <h3>Bonding-curve pool</h3>
          <p data-testid="token-pool">
            {state.pool.kind === 'no-approved-configs'
              ? 'No approved zkfun configs are published for this network yet.'
              : state.pool.kind === 'not-found'
                ? 'No pool exists under an approved zkfun config for this mint.'
                : `Pool ${state.pool.address} under the approved ${formatZecAtoms(state.pool.thresholdAtoms)} ZEC config (${state.pool.migrationProgress ?? 'unreadable'}). Official recognition also requires a verified launch record.`}
          </p>
          <details>
            <summary>Raw state</summary>
            <pre>{text(state)}</pre>
          </details>
        </>
      )}
      {displayLive && <ExactMarketValues pool={displayLive} />}
      <p className="zk-row" style={{ marginTop: 12 }}>
        <button data-testid="token-chain-refresh" onClick={() => setChainNonce((n) => n + 1)}>
          Re-read chain state
        </button>
        <RpcSettingsButton testId="token-rpc-settings" label="RPC provider…" />
        <span className="zk-small zk-muted">Reads use this tab’s RPC setting.</span>
      </p>
    </>
  );

  const liveDot = <span className="zk-live-dot" aria-hidden="true" />;
  const launchBanner =
    track === null ? null : track.phase === 'confirmed' ? (
      <p className="zk-alert zk-alert-ok" role="status" data-testid="token-launch-banner" data-phase="confirmed" data-slow={launchSlow ? 'true' : undefined}>
        {liveDot}
        {launchSlow ? 'Your token is live. Solana is taking longer than usual to finalize it. Trading opens by itself; there is no need to reload.' : MSG_LIVE_SOON}
      </p>
    ) : track.phase === 'unknown' ? (
      <p className="zk-alert" role="status" data-testid="token-launch-banner" data-phase="unknown">
        Sent. Checking the result. Do not launch again.{' '}
        <button type="button" className="zk-btn-sm" data-testid="token-launch-check-again" onClick={() => void resumeLaunchTracking(launchEnv, mint)}>
          Check again
        </button>
      </p>
    ) : track.phase === 'slow' ? (
      <p className="zk-alert" role="status" data-testid="token-launch-banner" data-phase="slow">
        Your token is live. Solana has not given the final result yet; trading opens once it does.{' '}
        <button type="button" className="zk-btn-sm" data-testid="token-launch-check-again" onClick={() => void resumeLaunchTracking(launchEnv, mint)}>
          Check again
        </button>
      </p>
    ) : track.phase === 'checking' ? (
      <p className="zk-alert" role="status" data-testid="token-launch-banner" data-phase="checking">
        {liveDot}Checking your launch…
      </p>
    ) : track.phase === 'finalized' ? (
      <p className="zk-alert zk-alert-ok" role="status" data-testid="token-launch-banner" data-phase="finalized" data-open={official !== null ? 'true' : 'false'}>
        {official !== null ? 'Trading is open.' : <>{liveDot}Final on Solana. Opening trading…</>}
      </p>
    ) : (
      <p className="zk-alert zk-alert-bad" role="alert" data-testid="token-launch-banner" data-phase={track.phase}>
        {track.phase === 'failed' ? MSG_FAILED_ON_CHAIN : MSG_TOO_SLOW} <a href="#/launch">Back to Launch</a>
      </p>
    );
  const showLaunchPreview = launchPreview !== null && (launchWaiting || (awaitingVerdict && official === null && finalizedAt.current !== null && tickNow - finalizedAt.current < 60_000));

  return (
    <article aria-labelledby="token-heading" data-testid="token-page" data-official={gateError ? 'error' : (gate?.status ?? 'checking')}>
      {launchBanner}
      {showLaunchPreview || launchWaiting ? (
        <header data-testid="token-launch-waiting" style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap', margin: '14px 0' }}>
          {launchPreview?.imageUrl && <img className="zk-img" data-testid="token-launch-image" src={launchPreview.imageUrl} alt="" width={96} height={96} />}
          <div style={{ minWidth: 0, flex: '1 1 240px' }}>
            <h1 id="token-heading" data-testid="token-launch-name" style={{ marginBottom: 4 }}>
              {launchPreview ? <bdi>{launchPreview.name}</bdi> : 'Your new token'}
              {launchPreview && <span className="zk-muted" style={{ fontSize: '0.55em', marginLeft: 10 }}><bdi>{launchPreview.symbol}</bdi></span>}
            </h1>
            {launchPreview?.description && <p data-testid="token-launch-description" style={{ margin: '4px 0', whiteSpace: 'pre-wrap' }}>{launchPreview.description}</p>}
            <p className="zk-small zk-muted" style={{ margin: '4px 0 0' }}>
              Mint <code data-testid="token-mint-waiting" style={{ overflowWrap: 'anywhere' }}>{mint}</code>
            </p>
          </div>
        </header>
      ) : (
      <TokenHero mint={mint} gate={gate} gateError={gateError} onChainMetadata={state?.metadata ?? null} services={services} live={displayLive} usd={zecUsd} lifecycle={graduationHeadline(graduation.value)} creatorLinks={creatorLinks} environment={environment} />
      )}
      <div className="zk-token-layout" data-graduated={graduation.value?.phase === 'graduated' ? 'true' : undefined}>
        <div className="zk-token-main">
          {official && <GraduatedEconomicsStrip status={graduation.value} />}
          {official && chartFeed && lifecycleState && <MarketTerminal gate={official} feed={chartFeed} state={lifecycleState} usd={zecUsd} lifecycle={graduation.value} usdTestNote={usdTestNote(environment)} />}
          {official && !lifecycleState && <div className="zk-chart-box" aria-label="Loading chart" />}
          {official && lifecycleState && (
            <RecentTrades
              trades={lifecycleState.trades}
              explorer={environment.explorer ?? null}
              symbol={displayText(official.record.record.metadata.symbol)}
              pending={lifecycleState.pendingSignatures}
              closed={(live?.trading ?? official.trading) !== 'active'}
              graduation={lifecycleState.graduation}
              dammComplete={lifecycleState.venues.damm?.complete ?? null}
            />
          )}
          {official && <BoostPanel gate={official} environment={environment} wallet={wallet} userRpc={userRpc} />}
          <div className="zk-token-lower">
            {official && (
              <details className="zk-group" data-testid="token-group-details" ref={detailsRef}>
                <summary>
                  <h2>Details</h2>
                  <span className="zk-group-hint">Terms and fees · audit facts · creator links and message</span>
                </summary>
                <div className="zk-group-body">
                  <FlatFoldContext.Provider value={true}>
                    <LaunchTermsPanel gate={official} metadata={launchMetadata} />
                    <AuditPanel gate={official} environment={environment} userRpc={userRpc} activity={auditActivity} />
                    <CreatorInfoPanel gate={official} environment={environment} wallet={wallet} services={services} userRpc={userRpc} onCurrent={onCreatorInfo} />
                  </FlatFoldContext.Provider>
                </div>
              </details>
            )}
            {official && (
              <details className="zk-group" data-testid="token-group-verification">
                <summary>
                  <h2>Verification</h2>
                  <span className="zk-group-hint">Launch checks passed in this browser{graduation.value?.phase === 'graduated' ? ` · graduation ${graduation.value.evidence.status}` : ''} · permanent record · raw evidence</span>
                </summary>
                <div className="zk-group-body">
                  <p className="zk-row" style={{ marginBottom: 6 }}>
                    <a className="zk-btn zk-btn-sm" href={`#/verify?mint=${mint}`} target="_blank" rel="noopener" data-testid="token-open-verify">
                      Open in Verify ↗
                    </a>
                    <span className="zk-small zk-muted">Re-runs every check as a checklist in a new tab.</span>
                  </p>
                  <GraduationEvidencePanel status={graduation.value} explorer={environment.explorer ?? null} />
                  <PermanentRecord gate={official} />
                  <LaunchEvidence gate={official} environment={environment} services={services} />
                </div>
              </details>
            )}
            <details className="zk-group" data-testid="chain-state-section">
              <summary>
                <h2>Chain state</h2>
                <span className="zk-group-hint">Mint, metadata and pool state · exact market values · raw data</span>
              </summary>
              <div className="zk-group-body">{chainState}</div>
            </details>
          </div>
        </div>
        <aside className="zk-token-side" aria-label="Trade">
          {launchWaiting ? (
            <p className="zk-small zk-muted" data-testid="token-trade-waiting">
              Trading opens when the launch is final on Solana.
            </p>
          ) : (
          <TradePanel
            mint={mint}
            environment={environment}
            wallet={wallet}
            userRpc={userRpc}
            symbol={state?.metadata?.symbol !== undefined ? displayText(state.metadata.symbol) : null}
            liveState={liveState}
            onGateChange={(next, err) => {
              setGate(next);
              setGateError(err);
            }}
            postGrad={{ resolution: dammResolution, liveSlot: dammLiveSlot, onTraded: onDammTraded }}
            onOwnTrade={(signature) => void feedRef.current?.noteOwnTransaction?.(signature, { finalized: true })}
          />
          )}
          {official && <AboutCard description={launchMetadata.value?.description ?? null} message={creatorMessage} />}
          {official && <PostGraduationTrading status={graduation.value} environment={environment} market={dammMarket} />}
          {official && <GraduationStatusCard gate={official} graduation={graduation} environment={environment} wallet={wallet} userRpc={userRpc} />}
          {official && <CurveCard gate={official} live={live} />}
        </aside>
      </div>
    </article>
  );
}
