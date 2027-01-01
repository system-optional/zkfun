import { approximateUsd, formatThresholdInterval, thresholdPolicyRows, thresholdZec } from '../policy/threshold-table';
import { Collapsible } from './ui';

export const ORACLE_STATUS_TEXT: Readonly<Record<'healthy' | 'stale-grace' | 'fallback', string>> = {
  healthy: 'The last trade in the Orca ZEC/USDC pool (read from Solana) happened within the last 180 seconds. Its price selects the bonding threshold.',
  'stale-grace':
    'The last trade in the pool is older than 180 seconds but no older than 24 hours. It still selects the threshold, and the launch is labeled "Older price, still used".',
  fallback:
    'The last trade in the pool is older than 24 hours. The launch uses the fixed 20 ZEC threshold config and records no USD price. (If no price can be read at all, the launch does not start; try again.)',
};

export const ORACLE_STATUS_LABEL: Readonly<Record<'healthy' | 'stale-grace' | 'fallback', string>> = { healthy: 'Healthy', 'stale-grace': 'Older price, still used', fallback: 'Fallback' };

export function oracleStatusWords(status: string): string {
  const label = (ORACLE_STATUS_LABEL as Readonly<Record<string, string>>)[status];
  return label === undefined ? status : label.toLowerCase();
}

export const ORACLE_RECOVERY_TEXT =
  'Recovery is automatic: as soon as the pool trades again, new launches return to normal price-based selection. A pool never reprices or changes its config after launch, whatever the oracle does later.';

export const ROUNDING_NOTE = 'Rounded ranges are for readability; zkfun uses exact deterministic boundaries internally.';

export function OracleStatusExplainer({ testId }: { testId?: string }) {
  return (
    <div data-testid={testId}>
      <dl className="zk-kv">
        {(['healthy', 'stale-grace', 'fallback'] as const).map((status) => (
          <div key={status} style={{ display: 'contents' }}>
            <dt>
              <code>{ORACLE_STATUS_LABEL[status]}</code>
            </dt>
            <dd>{ORACLE_STATUS_TEXT[status]}</dd>
          </div>
        ))}
      </dl>
      <p className="zk-small zk-muted" style={{ marginTop: 10, marginBottom: 0 }}>
        {ORACLE_RECOVERY_TEXT}
      </p>
    </div>
  );
}

export function roundedRange(row: ReturnType<typeof thresholdPolicyRows>[number]): string {
  if (row.from === null) return `below ${approximateUsd(row.below!)}`;
  if (row.below === null) return `${approximateUsd(row.from)} and above`;
  return `~${approximateUsd(row.from)} – ${approximateUsd(row.below)}`;
}

export function ThresholdPolicyTable({ testId }: { testId?: string }) {
  const rows = thresholdPolicyRows();
  return (
    <div data-testid={testId}>
      <p className="zk-small">
        A new launch reads the ZEC price from the Orca ZEC/USDC pool (the last trade, read from Solana) and picks the threshold whose graduation value is closest to $100,000 (5 × threshold × price). The
        selection is deterministic integer math with no manual override. It happens once, at launch: existing pools never reprice. If the last trade in the pool is more than 24 hours old, the launch
        uses the 20 ZEC config.
      </p>
      <div className="zk-table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Approximate ZEC/USD range</th>
              <th scope="col">Graduation threshold</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.thresholdAtoms.toString()} data-testid="threshold-row">
                <td>{roundedRange(row)}</td>
                <td>
                  {thresholdZec(row)} ZEC{row.isFallback ? ' (also the oracle fallback)' : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="zk-small zk-muted">{ROUNDING_NOTE}</p>
      <Collapsible title="Technical exact thresholds" testId="threshold-exact">
        <p className="zk-small zk-muted">
          Exact boundaries as rational numbers in USD per ZEC: between neighbouring thresholds the selector switches at 40000 / (higher threshold + lower threshold), and a
          price exactly on a boundary selects the smaller threshold. The approved configs share identical economics and differ only in threshold and the curve prices
          derived from it.
        </p>
        <div className="zk-table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Price P (USD per ZEC, exact)</th>
                <th scope="col">Graduation threshold (raw ZEC atoms)</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.thresholdAtoms.toString()} data-testid="threshold-exact-row">
                  <td>
                    <code>{formatThresholdInterval(row)}</code>
                  </td>
                  <td>
                    <code>{row.thresholdAtoms.toString()}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Collapsible>
    </div>
  );
}
