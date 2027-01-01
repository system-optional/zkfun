import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { WRAPPED_ZEC_DECIMALS } from '../chain/constants';
import { BASE_TOKEN_DECIMALS } from '../launch/constants';
import { readAuditFacts } from '../market/audit';
import { formatTokenAmount } from '../trade/amount';
import type { OfficialTradeGate } from '../trade/gate';
import type { AppEnvironment } from './environment';
import { ExplorerLink } from './MarketPanels';
import { AddressText, Badge, Collapsible, FoldCard, KeyValues, compactDecimal, formatBps } from './ui';
import type { UserRpc } from '../chain/rpc-routing';
import { routingKey } from '../chain/rpc-routing';
import { createRoutedMarketChain, createRoutedReadChain } from './environment';

export function AuditPanel({ gate, environment, userRpc, activity = 0 }: { gate: OfficialTradeGate; environment: AppEnvironment; userRpc?: UserRpc; activity?: number }) {
  const [nonce, setNonce] = useState(0);
  const deps = useMemo(
    () => ({ readChain: createRoutedReadChain(environment, userRpc), marketChain: createRoutedMarketChain(environment, userRpc) }),
    [environment, userRpc],
  );
  const facts = useLatestAsync(`${gate.pool}|${routingKey(userRpc)}`, nonce + activity, () => readAuditFacts(deps, gate));
  const f = facts.value;
  const explorer = environment.explorer ?? null;
  const tokens = (atoms: bigint) => compactDecimal(formatTokenAmount(atoms, BASE_TOKEN_DECIMALS), 2);
  return (
    <FoldCard testId="audit-facts" headingId="audit-heading" title="Audit facts" hint="Authorities, creator holding, top holders, lifetime fees" data={{ 'data-status': facts.status }}>
      <div className="zk-row" style={{ justifyContent: 'flex-end', marginBottom: 8 }}>
        <button className="zk-btn-sm" data-testid="audit-refresh" disabled={facts.status === 'loading'} onClick={() => setNonce((n) => n + 1)}>
          {facts.status === 'loading' ? 'Reading…' : 'Re-read'}
        </button>
      </div>
      {facts.status === 'error' && (
        <p className="zk-alert" role="alert" data-testid="audit-error">
          Audit facts could not be read: {facts.error}
        </p>
      )}
      <KeyValues
        testId="audit-list"
        items={[
          ['Official launch', <span><Badge kind="official">OFFICIAL</Badge> launch record approved by the creator in the launch, verified in this browser</span>],
          ['Creator allocation at launch', <span data-testid="audit-creator-allocation">0 tokens (verified launch record; no vesting, no bundled buy)</span>],
          ['Mint authority', f ? <span data-testid="audit-mint-authority">{f.mintAuthorityRevoked ? 'Revoked' : 'ACTIVE (not revoked)'}</span> : '…'],
          ['Freeze authority', f ? <span data-testid="audit-freeze-authority">{f.freezeAuthorityRevoked ? 'Revoked' : 'ACTIVE (not revoked)'}</span> : '…'],
          [
            'Creator current holding',
            f ? (
              <span data-testid="audit-creator-holding" data-atoms={f.creatorHoldingAtoms.toString()}>
                {tokens(f.creatorHoldingAtoms)} tokens ({formatBps(f.creatorHoldingBps)} of supply) in the creator wallet’s main token account; other token accounts of that wallet are not counted
              </span>
            ) : (
              '…'
            ),
          ],
          [
            'Top 10 token accounts',
            f === null ? (
              '…'
            ) : f.concentration.status === 'ok' ? (
              <span data-testid="audit-top10" data-bps={f.concentration.topBps.toString()}>
                {formatBps(f.concentration.topBps)} of supply, not counting the bonding-curve reserve ({formatBps(f.concentration.curveVaultBps)}). Token accounts, not wallets: one wallet can hold several.
              </span>
            ) : (
              <span data-testid="audit-top10" data-unavailable="true">
                Unavailable: {f.concentration.reason}
              </span>
            ),
          ],
          [
            'Lifetime trading fees',
            f ? (
              <span data-testid="audit-fees" data-atoms={f.lifetimeFeeAtoms.toString()}>
                {compactDecimal(formatTokenAmount(f.lifetimeFeeAtoms, WRAPPED_ZEC_DECIMALS), 6)} ZEC (Meteora {compactDecimal(formatTokenAmount(f.lifetimeMeteoraFeeAtoms, WRAPPED_ZEC_DECIMALS), 6)}, zkfun + creator{' '}
                {compactDecimal(formatTokenAmount(f.lifetimePartnerCreatorFeeAtoms, WRAPPED_ZEC_DECIMALS), 6)}) from the pool’s own counters
              </span>
            ) : (
              '…'
            ),
          ],
          ['Creator wallet (public)', <AddressText value={gate.creator} />],
          ...(gate.poolCreator !== gate.creator
            ? [
                [
                  'Creator role now held by',
                  <span data-testid="audit-pool-creator">
                    <AddressText value={gate.poolCreator} /> (the launch creator transferred the bonding-curve creator role; this wallet receives the creator fees)
                  </span>,
                ] as [string, ReactNode],
              ]
            : []),
          ['Pool / config', <span><AddressText value={gate.pool} /> / <AddressText value={gate.config} /></span>],
        ]}
      />
      <p className="zk-small zk-muted" style={{ marginTop: 10 }}>
        {f ? 'Read from Solana. ' : ''}The number of holders and trader-behavior analytics are not shown: they need a full historical
        token-account index, which zkfun does not run.
      </p>
      <Collapsible title="External analysis links" testId="external-links">
        {explorer ? (
          <>
            <ul data-testid="external-links-list">
              <li>
                <ExplorerLink explorer={explorer} path={`/token/${gate.baseMint}`} label={`Token on ${explorer.name}`} testId="external-token" />
              </li>
              <li>
                <ExplorerLink explorer={explorer} path={`/account/${gate.pool}`} label={`Pool on ${explorer.name}`} testId="external-pool" />
              </li>
              <li>
                <ExplorerLink explorer={explorer} path={`/account/${gate.creator}`} label={`Creator wallet on ${explorer.name}`} testId="external-creator" />
              </li>
              <li>
                <ExplorerLink explorer={explorer} path={`/tx/${gate.creation.signature}`} label={`Launch transaction on ${explorer.name}`} testId="external-launch-tx" />
              </li>
            </ul>
            <p className="zk-small zk-muted" style={{ margin: 0 }}>
              {explorer.name} is a general Solana block explorer; every public account and transaction has a page there. It is an independent convenience tool, not zkfun
              verification. Market-analysis sites are not linked because zkfun cannot confirm whether they list a given pool.
            </p>
          </>
        ) : (
          <p className="zk-small zk-muted" data-testid="external-links-none" style={{ margin: 0 }}>
            No external explorer is configured for {environment.label}.
          </p>
        )}
      </Collapsible>
    </FoldCard>
  );
}

type LatestAsync<T> = Readonly<{ status: 'loading' | 'done' | 'error'; value: T | null; error: string | null }>;

function useLatestAsync<T>(key: string, runCounter: number, load: () => Promise<T>): LatestAsync<T> {
  const [state, setState] = useState<LatestAsync<T> & { key: string }>({ key, status: 'loading', value: null, error: null });
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    let cancelled = false;
    setState((s) => (s.key === key ? { ...s, status: 'loading' } : { key, status: 'loading', value: null, error: null }));
    loadRef.current().then(
      (value) => !cancelled && setState({ key, status: 'done', value, error: null }),
      (error: unknown) => !cancelled && setState((s) => ({ key, status: 'error', value: s.key === key ? s.value : null, error: error instanceof Error ? error.message : String(error) })),
    );
    return () => {
      cancelled = true;
    };
  }, [key, runCounter]);
  return state.key === key ? state : { status: 'loading', value: null, error: null };
}
