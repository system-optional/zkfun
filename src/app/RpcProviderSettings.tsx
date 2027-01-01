import { useState } from 'react';

import { JOB_LABELS } from '../chain/rpc-capabilities';
import { parseUserRpcUrl } from '../chain/rpc';
import { RPC_JOBS, WALLET_SPECIFIC_JOBS, routeTable, type UserRpcJob as RpcJob, type UserRpcMode } from '../chain/rpc-routing';
import type { AppEnvironment } from './environment';
import { useSessionRpc } from './SessionRpc';

const MODE_TEXT: Readonly<Record<UserRpcMode, readonly [string, string]>> = {
  'public-fallback': ['Your RPC first; the free public nodes for public token data it cannot serve', 'Wallet requests (Positions, fee rights, simulation, sending) stay on your RPC. The zkfun relay is never used.'],
  'full-fallback': ['Your RPC first; the free public nodes for anything it cannot serve', 'Includes wallet requests: the public nodes would then see your wallet address. The zkfun relay is never used.'],
  strict: ['Strict: only your RPC', 'Every request about tokens, prices and your wallet goes only to your RPC. Anything your RPC cannot do shows as unsupported.'],
};

const SHOWN_JOBS: readonly RpcJob[] = ['reads', 'discovery', 'history', 'wallet', 'simulation', 'live'];

export function RpcProviderSettings({ testIdPrefix, environment }: { testIdPrefix: string; environment?: AppEnvironment }) {
  const { url: value, set: onChange, persistence, report, probing, mode, setMode, recheck, user } = useSessionRpc();
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const apply = () => {
    if (input.trim() === '') {
      setError(null);
      onChange(undefined);
      return;
    }
    const parsed = parseUserRpcUrl(input);
    if (parsed.ok) {
      setError(null);
      onChange(parsed.url);
    } else setError(parsed.error);
  };
  let host: string | null = null;
  try {
    host = value === undefined ? null : new URL(value).host;
  } catch {
    host = null;
  }
  const relay = environment?.endpoints.some((e) => e.kind === 'relay') ?? false;
  const routes = environment ? routeTable(environment.endpoints, user) : null;
  const restricted = routes ? RPC_JOBS.filter((j) => routes[j].restricted !== null) : [];
  const inputId = `${testIdPrefix}-rpc-url`;
  return (
    <section data-testid={`${testIdPrefix}-rpc-section`} aria-labelledby={`${testIdPrefix}-rpc-heading`}>
      <h2 id={`${testIdPrefix}-rpc-heading`}>RPC provider</h2>
      <p className="zk-small zk-muted" data-testid={`${testIdPrefix}-rpc-intro`}>
        Optional, and most people never need it. If you have a paid or trusted RPC, put it first for speed or to choose who sees your requests.
      </p>
      <div className="zk-row">
        <label htmlFor={inputId} className="zk-small">
          RPC URL (https; http only for localhost)
        </label>
        <input id={inputId} data-testid={`${testIdPrefix}-rpc-input`} value={input} onChange={(e) => setInput(e.target.value)} size={40} autoComplete="off" spellCheck={false} />
        <button data-testid={`${testIdPrefix}-rpc-apply`} onClick={apply}>
          Use
        </button>
        {value !== undefined && (
          <button
            data-testid={`${testIdPrefix}-rpc-clear`}
            onClick={() => {
              setInput('');
              setError(null);
              onChange(undefined);
            }}
          >
            Use defaults
          </button>
        )}
      </div>
      <p className="zk-small zk-muted" data-testid={`${testIdPrefix}-rpc-current`} style={{ margin: '8px 0 0' }}>
        {host !== null ? `Using your RPC provider first (${host}) on every page of this tab.` : relay ? 'Using zkfun’s default path: public endpoints first, and the zkfun RPC relay for the token list and history.' : 'Using the default public RPC providers.'}
      </p>
      {error && (
        <p role="alert" className="zk-field-error" data-testid={`${testIdPrefix}-rpc-error`}>
          {error}
        </p>
      )}
      {value !== undefined && (
        <div data-testid={`${testIdPrefix}-rpc-capabilities`} data-state={probing ? 'checking' : (report?.class ?? 'unknown')} style={{ marginTop: 10 }}>
          {probing || report === null ? (
            <p className="zk-small zk-muted" style={{ margin: 0 }}>
              Checking what your RPC can do…
            </p>
          ) : (
            <>
              <p className="zk-small" style={{ margin: '0 0 4px' }}>
                <strong data-testid={`${testIdPrefix}-rpc-class`}>{report.class === 'full' ? 'FULL' : report.class === 'limited' ? 'LIMITED' : 'UNUSABLE'}</strong>
                {' · '}
                {report.class === 'full'
                  ? 'it does everything zkfun needs.'
                  : report.class === 'limited'
                    ? 'it works for some jobs; the ones marked UNSUPPORTED use the choice below.'
                    : report.problem === 'wrong-cluster'
                      ? 'it serves a different Solana cluster.'
                      : report.problem === 'not-an-rpc'
                        ? 'it answered, but not as a Solana RPC — check the address.'
                        : 'it could not be reached.'}{' '}
                <button className="zk-btn-sm" data-testid={`${testIdPrefix}-rpc-recheck`} onClick={recheck}>
                  Check again
                </button>
              </p>
              <ul className="zk-small" style={{ margin: 0, paddingLeft: 18 }}>
                {SHOWN_JOBS.map((j) => (
                  <li key={j} data-testid={`${testIdPrefix}-rpc-job-${j}`} data-support={report.support[j]}>
                    <strong>{JOB_LABELS[j]}:</strong> {report.support[j] === 'yes' ? 'supported' : report.support[j] === 'no' ? `UNSUPPORTED FOR ${JOB_LABELS[j].toUpperCase()}` : 'not checked'} — {report.details[j]}
                  </li>
                ))}
              </ul>
            </>
          )}
          <fieldset style={{ border: 0, padding: 0, margin: '10px 0 0' }} data-testid={`${testIdPrefix}-rpc-mode`} data-mode={mode}>
            <legend className="zk-small">
              <strong>When your RPC cannot do something</strong>
            </legend>
            {(Object.keys(MODE_TEXT) as UserRpcMode[]).map((m) => (
              <label key={m} className="zk-small" style={{ display: 'block', margin: '4px 0' }}>
                <input type="radio" name={`${testIdPrefix}-rpc-mode`} value={m} checked={mode === m} onChange={() => setMode(m)} data-testid={`${testIdPrefix}-rpc-mode-${m}`} /> {MODE_TEXT[m][0]}
                <span className="zk-muted"> — {MODE_TEXT[m][1]}</span>
              </label>
            ))}
          </fieldset>
          {restricted.length > 0 && (
            <p className="zk-alert zk-small" data-testid={`${testIdPrefix}-rpc-restricted`} style={{ marginTop: 8 }}>
              {restricted.map((j) => JOB_LABELS[j]).join(', ')}: your RPC does not support {restricted.length === 1 ? 'this' : 'these'}, and{' '}
              {mode === 'strict' ? 'strict mode keeps zkfun from asking anyone else' : 'a free public node cannot take over (wallet requests only if you allow fallback above), and zkfun never uses its relay with your RPC'}, so{' '}
              {restricted.some((j) => WALLET_SPECIFIC_JOBS.has(j)) ? 'Positions, fee rights or transactions may not work' : 'that part of zkfun shows as unsupported'}.
            </p>
          )}
        </div>
      )}
      <details className="zk-small" style={{ marginTop: 10 }}>
        <summary>How this works</summary>
        <ul className="zk-small" data-testid={`${testIdPrefix}-rpc-scope`}>
          <li>
            <strong>Default path:</strong> {relay ? 'public endpoints first for current reads, wallet reads, simulation, sending and live updates (the zkfun RPC relay is the fallback for all but live updates), and the zkfun RPC relay for the full token list and history. The site ships no private API key; the relay keeps its providers’ keys on its server and keeps no request log.' : 'keyless public endpoints only. The site ships no private API key.'}
          </li>
          <li>
            <strong>Used for:</strong> every zkfun page in this browser tab, including sending the transactions you sign. Official-launch verification, the cluster check and the checks of every transaction before your wallet signs still run in your browser.
          </li>
          <li data-testid={`${testIdPrefix}-rpc-persistence`}>
            <strong>Kept:</strong>{' '}
            {persistence === 'browser'
              ? 'only in this tab’s session storage, until you close the tab or press Use defaults. It is never saved to local storage, cookies or an export, and never sent to zkfun: your browser connects to the provider directly.'
              : 'in this page’s memory only, cleared when you reload or close the page.'}
          </li>
          <li>
            <strong>Short version:</strong> your provider sees your IP address and every request, and a key in the URL does not make requests private.{' '}
            <a href="#/privacy">Who sees your requests: Privacy page →</a>
          </li>
        </ul>
      </details>
    </section>
  );
}
