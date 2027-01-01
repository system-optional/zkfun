import type { ReactNode } from 'react';

import { useSessionRpc, RpcSettingsButton } from './SessionRpc';
import { providerLabels } from '../chain/rpc-routing';
import type { AppEnvironment } from './environment';
import { useNetworkChecks } from './network-checks';
import { Badge, type BadgeKind } from './ui';

const json = (value: unknown) =>
  JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? `<${v.length} bytes>` : v), 2);

const ORACLE_LABEL: Readonly<Record<string, string>> = { healthy: 'Healthy', 'stale-grace': 'Older price, still used', fallback: 'Fallback', unavailable: 'Unavailable', error: 'Unavailable' };

function StatusRow({ title, state, kind, children, testId }: { title: string; state: string; kind: BadgeKind; children: ReactNode; testId: string }) {
  return (
    <li data-testid={testId} data-state={kind}>
      <strong>{title}</strong>
      <Badge kind={kind}>{state}</Badge>
      <p>{children}</p>
    </li>
  );
}

export function NetworkPage({ environment }: { environment: AppEnvironment }) {
  const NetworkTools = environment.developerTools?.NetworkTools ?? null;
  const { check, rerun } = useNetworkChecks(environment);
  const { url, user } = useSessionRpc();
  const providers = providerLabels(environment.endpoints, user);
  const reading = check === null;
  return (
    <div data-testid="network-page">
      <div className="zk-page-head">
        <div>
          <h1>Network status</h1>
          <p className="zk-muted">Live checks your browser runs against {environment.label}. Nothing here is reported to zkfun.</p>
        </div>
        <button className="zk-btn-sm" data-testid="network-recheck" onClick={rerun} disabled={reading}>
          {reading ? 'Checking…' : 'Check again'}
        </button>
      </div>
      <ul className="zk-status-list" data-testid="network-status">
        <StatusRow testId="network-rpc" title="Solana RPC providers" kind={url ? 'info' : 'official'} state={url ? 'Your provider first' : 'Default providers'}>
          This browser reads Solana through {providers.join(', ')}. Providers your browser contacts directly see your IP address and the requests this page makes; through the zkfun relay, the relay sees your IP address and the providers behind it see the relay’s address instead, but still see the requests.{' '}
          <RpcSettingsButton className="zk-btn-link" label="Change RPC provider" testId="network-rpc-settings" />
        </StatusRow>
        <StatusRow testId="network-zec" title="Wrapped ZEC" kind={reading ? 'checking' : check.zecMintOk ? 'official' : 'unverified'} state={reading ? 'Checking…' : check.zecMintOk ? 'Verified' : 'Not verified'}>
          Every zkfun pool trades against the canonical wrapped ZEC mint on Solana. Its bridge and custodian keep an active mint authority; that risk is inherited, not
          controlled by zkfun.
        </StatusRow>
        <StatusRow
          testId="network-oracle"
          title="ZEC price (Orca ZEC/USDC pool)"
          kind={reading ? 'checking' : check.oracleStatus === 'healthy' ? 'official' : check.oracleStatus === 'unavailable' || check.oracleStatus === 'error' ? 'unverified' : 'unavailable'}
          state={reading ? 'Checking…' : (ORACLE_LABEL[check.oracleStatus] ?? check.oracleStatus)}
        >
          Sets each new launch’s graduation threshold once, at launch.
          {check?.thresholdZec ? ` A launch started now would graduate at ${check.thresholdZec} ZEC in its curve.` : ''} “Older price, still used” means the last trade on the ZEC/USDC pool zkfun reads the price from is between 3 minutes and 24
          hours old, and that price is still used. It and “Fallback” are documented states, not errors; see Docs → Launching.
        </StatusRow>
        <StatusRow testId="network-damm" title="Graduation pool config (Meteora DAMM v2)" kind={reading ? 'checking' : check.dammConfigOk ? 'official' : 'unverified'} state={reading ? 'Checking…' : check.dammConfigOk ? 'Verified' : 'Not verified'}>
          Graduated tokens move to Meteora’s standard pool (DAMM v2) under this approved config, with permanently locked liquidity.
        </StatusRow>
        <StatusRow testId="network-policy" title="zkfun launch policy" kind={environment.policy === null ? 'unavailable' : 'official'} state={environment.policy === null ? 'Not published yet' : 'Pinned'}>
          {environment.policy === null
            ? `zkfun’s launch policy and configs are not published on ${environment.label} yet, so no token can be verified or launched here.`
            : 'The launch policy every launch is checked against. Its fingerprint is built into this page.'}
        </StatusRow>
      </ul>

      <details className="zk-collapse" style={{ marginTop: 28 }} data-testid="network-advanced">
        <summary>Advanced diagnostics</summary>
        <div className="zk-collapse-body">
          <p className="zk-small zk-muted">The raw results of the checks above, as read from Solana.</p>
          <pre data-testid="network-raw">{check ? json(check.raw) : 'Reading…'}</pre>
        </div>
      </details>

      {NetworkTools && <NetworkTools />}
    </div>
  );
}
