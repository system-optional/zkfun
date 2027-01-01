import { formatUsd } from '../launch/flow';
import type { OracleSelection } from '../oracle/orca';
import { formatAgeSeconds, formatRationalUsd, oracleStatusExplanation, oracleStatusLabel, thresholdBoundaries } from '../oracle/summary';
import { formatZecAtoms } from '../policy/selector';
import { formatAgo, useNowSeconds } from './refresh';
import { Badge, KeyValues, formatLocalTime, formatUtc } from './ui';

export type OracleRead = Readonly<{ selection: OracleSelection; readAtMs: number }> | Readonly<{ error: string; readAtMs: number }>;

export function OracleSummary({ read, loading, onRefresh, testNote }: { read: OracleRead | null; loading: boolean; onRefresh: () => void; testNote?: string | null }) {
  const now = useNowSeconds();
  const selection = read !== null && 'selection' in read ? read.selection : null;
  const accepted = selection !== null && selection.status !== 'fallback' ? selection : null;
  const bounds = selection !== null ? thresholdBoundaries(selection.thresholdAtoms) : null;
  const label = selection ? oracleStatusLabel(selection) : null;
  return (
    <section className="zk-card" aria-labelledby="launch-oracle-heading" data-testid="launch-oracle-summary" data-status={label ?? (read && 'error' in read ? 'unavailable' : 'not-read')} style={{ marginBottom: 16 }}>
      <div className="zk-section-head">
        <h3 id="launch-oracle-heading" style={{ margin: 0 }}>
          ZEC reference and graduation threshold
        </h3>
        <button className="zk-btn-sm" data-testid="launch-oracle-refresh" disabled={loading} onClick={onRefresh}>
          {loading ? 'Reading the price…' : 'Refresh price'}
        </button>
      </div>
      {testNote && (
        <p className="zk-alert zk-small" data-testid="launch-oracle-test-note" style={{ marginTop: 0 }}>
          {testNote}
        </p>
      )}
      {read === null ? (
        <p className="zk-small zk-muted" data-testid="launch-oracle-summary-empty">
          {loading ? 'Reading the ZEC price from the Orca ZEC/USDC pool…' : 'Press Refresh price to load the ZEC reference and the threshold a launch would use now.'}
        </p>
      ) : 'error' in read ? (
        <p className="zk-alert" role="status" data-testid="launch-oracle-summary-error">
          The ZEC price could not be read right now: {read.error}
        </p>
      ) : (
        <>
          <div className="zk-metrics zk-metrics-oracle" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))' }}>
            <div className="zk-metric" data-testid="launch-oracle-price">
              <div className="zk-metric-label">ZEC reference</div>
              <div className="zk-metric-value">{accepted ? `$${formatUsd(accepted.usdPerZec)}` : 'Not used'}</div>
              <div className="zk-metric-hint">Orca ZEC/USDC pool, last trade</div>
            </div>
            <div className="zk-metric" data-testid="launch-oracle-updated">
              <div className="zk-metric-label">Updated</div>
              <div className="zk-metric-value">{accepted ? formatAgeSeconds(BigInt(now) - accepted.updateBlockTime) : 'No usable update'}</div>
              <div className="zk-metric-hint">
                {accepted ? (
                  <>
                    Last trade:{' '}
                    <span data-testid="launch-oracle-local-time" title={`${formatUtc(accepted.updateBlockTime)} · shown in your browser’s time zone`}>
                      {formatLocalTime(accepted.updateBlockTime)}
                    </span>
                  </>
                ) : (
                  'Last trade'
                )}{' '}
                · checked {formatAgo(read.readAtMs, now)}
              </div>
            </div>
            <div className="zk-metric" data-testid="launch-oracle-status">
              <div className="zk-metric-label">Status</div>
              <div className="zk-metric-value">
                <Badge kind={label === 'HEALTHY' ? 'official' : label === 'STALE-GRACE' ? 'unavailable' : 'invalid'}>{label === 'STALE-GRACE' ? 'OLDER PRICE, STILL USED' : label}</Badge>
              </div>
              <div className="zk-metric-hint">{oracleStatusExplanation(selection!)}</div>
            </div>
            <div className="zk-metric" data-testid="launch-oracle-threshold">
              <div className="zk-metric-label">Selected graduation threshold</div>
              <div className="zk-metric-value">{formatZecAtoms(selection!.thresholdAtoms)} ZEC</div>
              <div className="zk-metric-hint">For a launch started now; fixed forever once launched</div>
            </div>
          </div>
          <p className="zk-small zk-muted" data-testid="launch-oracle-ema-note" style={{ margin: '10px 0 0' }}>
            This is the price of the last trade in the Orca ZEC/USDC pool, read from Solana. A large trade can move it for a moment.
            {bounds && (bounds.atOrAbove || bounds.below) && accepted ? (
              <>
                {' '}
                Next threshold boundaries:{' '}
                <span data-testid="launch-oracle-boundaries">
                  {bounds.atOrAbove ? `Price ${formatRationalUsd(bounds.atOrAbove.price)} or higher → ${formatZecAtoms(bounds.atOrAbove.thresholdAtoms)} ZEC` : ''}
                  {bounds.atOrAbove && bounds.below ? '; ' : ''}
                  {bounds.below ? `Price below ${formatRationalUsd(bounds.below.price)} → ${formatZecAtoms(bounds.below.thresholdAtoms)} ZEC` : ''}
                </span>
                .
              </>
            ) : null}
          </p>
          <details className="zk-small" data-testid="launch-oracle-details" style={{ marginTop: 8 }}>
            <summary>Details</summary>
            <KeyValues
              items={[
                ['Orca ZEC/USDC pool', <code>{selection!.pool}</code>],
                ['Read at', `finalized slot ${selection!.contextSlot.toString()} (block time ${formatUtc(selection!.contextBlockTime)})`],
                accepted && ['Last trade time (UTC)', `${formatUtc(accepted.updateBlockTime)} · unix ${accepted.updateBlockTime.toString()} · ${accepted.ageSeconds.toString()} s before the read`],
                accepted && ['Last trade at slot', accepted.updateSlot.toString()],
                accepted && ['Pool price after the trade (raw)', <code>{`sqrt price ${accepted.sqrtPrice.toString()}`}</code>],
                selection!.status === 'fallback' && ['Fallback reason', selection!.reason],
                bounds?.atOrAbove ? ['Upper boundary (exact)', `40,000 ÷ (${formatZecAtoms(selection!.thresholdAtoms)} + ${formatZecAtoms(bounds.atOrAbove.thresholdAtoms)}) USD per ZEC`] : null,
                bounds?.below ? ['Lower boundary (exact)', `40,000 ÷ (${formatZecAtoms(bounds.below.thresholdAtoms)} + ${formatZecAtoms(selection!.thresholdAtoms)}) USD per ZEC`] : null,
              ]}
            />
          </details>
        </>
      )}
    </section>
  );
}
