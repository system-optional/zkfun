import type { Signature } from '@solana/kit';
import { Fragment, useState } from 'react';

import { WRAPPED_ZEC_DECIMALS } from '../chain/constants';
import { BASE_TOKEN_DECIMALS } from '../launch/constants';
import { PRICE_DECIMALS, executionZecPerToken, formatCompactPrice, formatPrice } from '../market/candles';
import type { LivePoolState } from '../market/feed';
import type { MarketTrade } from '../market/trades';
import { formatZecAtoms } from '../policy/selector';
import { formatTokenAmount } from '../trade/amount';
import type { OfficialTradeGate } from '../trade/gate';
import type { AppEnvironment } from './environment';
import { useNowSeconds } from './refresh';
import { compactNumber } from './terminal-model';
import type { GraduationMark } from '../market/lifecycle';
import { FEES } from './fees';
import { FoldCard, NumText, ProgressBar, compactDecimal, formatAge, formatBps, shortAddress } from './ui';

const PAGE = 25;
const MAX_SHOWN = 200;

type Explorer = NonNullable<AppEnvironment['explorer']>;

export function ExplorerLink({ explorer, path, label, testId }: { explorer: Explorer; path: string; label: string; testId?: string }) {
  let url: URL | null = null;
  try {
    url = new URL(path, explorer.baseUrl);
  } catch {
    url = null;
  }
  if (url === null || url.protocol !== 'https:') return <span data-testid={testId}>{label}</span>;
  return (
    <a href={url.href} title={url.href} target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer" data-testid={testId}>
      {label}
    </a>
  );
}

export function RecentTrades({
  trades,
  explorer,
  symbol,
  pending,
  closed = false,
  graduation = null,
  dammComplete = null,
}: {
  trades: readonly MarketTrade[];
  explorer: Explorer | null;
  symbol: string;
  pending: ReadonlySet<Signature>;
  closed?: boolean;
  graduation?: GraduationMark | null;
  dammComplete?: boolean | null;
}) {
  const [shown, setShown] = useState(PAGE);
  const now = useNowSeconds();
  const newest = [...trades].reverse().slice(0, Math.min(shown, MAX_SHOWN));
  const continued = graduation !== null;
  const dividerBefore = continued ? newest.findIndex((t) => t.venue !== 'damm') : -1;
  const showDivider = continued && dividerBefore > 0;
  return (
    <FoldCard
      testId="recent-trades"
      headingId="trades-heading"
      title={closed && !continued ? 'Bonding-curve trades' : 'Recent trades'}
      hint={
        <span data-testid="recent-trades-venue" data-continued={continued ? 'true' : 'false'}>
          {continued
            ? `Meteora’s standard pool since graduation${dammComplete === false ? ' (older pool trades load on request)' : ', then the bonding curve before it'} · public Solana transactions`
            : closed
              ? 'Bonding curve (closed). Trades in Meteora’s standard pool appear here once the graduation is verified.'
              : 'Public Solana transactions of this pool'}
        </span>
      }
      defaultOpen={!closed || continued}
      data={{ 'data-count': newest.length }}
    >
      {trades.length === 0 ? (
        <p className="zk-muted" data-testid="recent-trades-empty">
          No trades loaded.
        </p>
      ) : (
        <div className="zk-table-wrap">
          <table className="zk-trades">
            <thead>
              <tr>
                <th scope="col">Side</th>
                {continued && <th scope="col">Market</th>}
                <th scope="col">Status</th>
                <th scope="col">Age</th>
                <th scope="col">{symbol}</th>
                <th scope="col">Wrapped ZEC</th>
                <th scope="col">Price (wrapped ZEC)</th>
                <th scope="col">Wallet</th>
                <th scope="col">Tx</th>
              </tr>
            </thead>
            <tbody>
              {newest.map((t, i) => (
                <Fragment key={t.id}>
                {showDivider && i === dividerBefore && (
                  <tr data-testid="trades-graduation-divider">
                    <td colSpan={9} className="zk-small zk-muted" style={{ textAlign: 'center' }}>
                      ▲ Meteora DAMM v2 · Graduated {new Date(Number(graduation!.atSeconds) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC · Bonding curve ▼
                    </td>
                  </tr>
                )}
                <tr data-testid="trade-row" data-venue={t.venue ?? 'dbc'} data-signature={t.signature} data-side={t.side} data-zec-atoms={t.zecAtoms.toString()} data-token-atoms={t.tokenAtoms.toString()} data-finality={pending.has(t.signature) ? 'confirmed' : 'finalized'}>
                  <td className={t.side === 'buy' ? 'zk-buy' : 'zk-sell'}>{t.side === 'buy' ? 'BUY' : 'SELL'}</td>
                  {continued && (
                    <td>
                      <span className="zk-pill" title={t.venue === 'damm' ? `Meteora DAMM v2 pool (fee ${FEES.postGrad.total})` : `Meteora DBC bonding curve (fee ${FEES.preGrad.total})`}>
                        {t.venue === 'damm' ? 'DAMM v2' : 'Curve'}
                      </span>
                    </td>
                  )}
                  <td>
                    {pending.has(t.signature) ? (
                      <span className="zk-pill zk-pill-pending" title="Confirmed by Solana validators; not finalized yet (usually about 13 seconds)">
                        Confirmed
                      </span>
                    ) : (
                      <span className="zk-pill" title="Finalized on Solana">
                        Finalized
                      </span>
                    )}
                  </td>
                  <td title={new Date(Number(t.timestamp) * 1000).toISOString()}>{formatAge(BigInt(now) - t.timestamp)}</td>
                  <td title={`${formatTokenAmount(t.tokenAtoms, BASE_TOKEN_DECIMALS)} (${t.tokenAtoms} raw)`}>{compactNumber(Number(t.tokenAtoms) / 10 ** BASE_TOKEN_DECIMALS)}</td>
                  <td title={`${formatTokenAmount(t.zecAtoms, WRAPPED_ZEC_DECIMALS)} (${t.zecAtoms} raw${t.side === 'buy' ? ', paid incl. fee' : ', received after fee'}; fee ${formatTokenAmount(t.feeAtoms, WRAPPED_ZEC_DECIMALS)})`}>
                    {compactDecimal(formatTokenAmount(t.zecAtoms, WRAPPED_ZEC_DECIMALS), 4)}
                  </td>
                  <td title={`${formatPrice(executionZecPerToken(t.zecAtoms, t.tokenAtoms), PRICE_DECIMALS)} wrapped ZEC per token (exact)`}><NumText text={formatCompactPrice(executionZecPerToken(t.zecAtoms, t.tokenAtoms))} /></td>
                  <td>{explorer ? <ExplorerLink explorer={explorer} path={`/account/${t.trader}`} label={shortAddress(t.trader)} /> : <code title={t.trader}>{shortAddress(t.trader)}</code>}</td>
                  <td>{explorer ? <ExplorerLink explorer={explorer} path={`/tx/${t.signature}`} label={shortAddress(t.signature)} /> : <code title={t.signature}>{shortAddress(t.signature)}</code>}</td>
                </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="zk-row zk-between zk-small" style={{ marginTop: 10 }}>
        <span className="zk-muted">
          {newest.length} of {trades.length} loaded trades. ZEC includes the trading fee on buys and is net of it on sells ({continued ? `bonding curve ${FEES.preGrad.total}, DAMM v2 ${FEES.postGrad.total}` : FEES.preGrad.total}). Public Solana transactions.
        </span>
        {newest.length < Math.min(trades.length, MAX_SHOWN) && (
          <button className="zk-btn-sm" data-testid="recent-trades-more" onClick={() => setShown((n) => n + PAGE)}>
            Show more
          </button>
        )}
      </div>
    </FoldCard>
  );
}

export function CurveCard({ gate, live }: { gate: OfficialTradeGate; live: LivePoolState | null }) {
  const trading = live?.trading ?? gate.trading;
  const reserve = live?.quoteReserve ?? gate.quoteReserve;
  const progress = live?.progressBps ?? (gate.thresholdAtoms === 0n ? 0n : (gate.quoteReserve * 10_000n) / gate.thresholdAtoms);
  return (
    <section className="zk-card zk-curve-card" aria-labelledby="curve-heading" data-testid="curve-card" data-trading={trading}>
      <h2 id="curve-heading">Bonding curve</h2>
      <ProgressBar bps={progress > 10_000n ? 10_000n : progress} label="Bonding curve progress" />
      <p style={{ margin: '8px 0 4px' }} data-testid="market-reserve">
        {`${formatZecAtoms(reserve)} of ${formatZecAtoms(gate.thresholdAtoms)} wrapped ZEC (${formatBps(progress > 10_000n ? 10_000n : progress)})`}
      </p>
      <p className="zk-small zk-muted" data-testid="curve-graduation">
        {trading === 'active'
          ? 'Graduates to Meteora’s standard pool with permanently locked liquidity when the reserve reaches the threshold. No graduation fee.'
          : trading === 'curve-complete'
            ? 'Graduating: the curve is full and the token is moving to Meteora’s standard pool. Bonding-curve trading is closed.'
            : 'Bonding curve finished. The token moved to Meteora’s standard pool (see Graduation).'}
      </p>
      <p className="zk-small zk-dim" style={{ margin: 0 }}>
        {live ? 'Live curve state, read from Solana.' : 'Curve state from the verified launch read.'}
      </p>
    </section>
  );
}
