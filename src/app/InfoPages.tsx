import { isAddress, type Address } from '@solana/kit';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

import { BOOST_HINTS_KEY } from './boost-hints';
import { PENDING_SEND_KEY_PREFIX } from '../chain/pending-sends';
import { DRAFT_DB_NAME } from '../launch/launch-draft-store';
import { FEE_RIGHT_TRANSFER_KEY_PREFIX } from '../graduation/transfer';
import { PENDING_SENDS_PROBE_KEY } from './pending-sends-storage';
import { discoverCreatorInfoChain } from '../creator-info/chain';
import { MAX_CACHED_FACTS, VERIFICATION_CACHE_DB, sharedVerificationCache, sharedVerificationCacheProblem, type CacheStats } from '../discovery/verification-cache';
import { MAX_IMPORT_BYTES, applyLocalDataImport, buildLocalDataExport, exportFileName, parseLocalDataImport } from './local-data';
import { RECORD_STATE_LABELS, parseArweaveReference, verifyArweaveRecord, type RecordVerification } from '../discovery/verify-record';
import { readGraduationStatus, type GraduationStatus } from '../graduation/verify';
import { displayText } from '../launch/metadata';
import { launchRecordApprovalCheck, resolveTradeGate, type TradeGate } from '../trade/gate';
import { providerLabels } from '../chain/rpc-routing';
import { createTradeEnvironment, type AppEnvironment } from './environment';
import { GraduationEvidencePanel } from './GraduationPanels';
import { PREFS_STORAGE_KEY, appPrefs } from './prefs';
import { routeQuery, tokenHref } from './route';
import { SESSION_STORAGE_KEYS } from './session';
import { WALLET_MEMORY_KEY } from './wallet-memory';
import { useDiscoveryServices } from './services';
import { LaunchEvidence, PermanentRecord } from './TokenDetails';
import { AddressText, Badge, CopyAddress, FaqAccordion, KeyValues, type BadgeKind } from './ui';
import { CHECK_STATE_LABELS, buildVerifyChecks, type Check } from './verify-model';
import { explainFailure, explainUnavailable } from './verify-explain';
import { RpcSettingsButton } from './SessionRpc';

const RESULT_BADGE: Readonly<Record<RecordVerification['state'], BadgeKind>> = {
  verified: 'official',
  'valid-historical-revision': 'info',
  invalid: 'invalid',
  unrelated: 'neutral',
  unavailable: 'unavailable',
};

function RecordResult({ result }: { result: RecordVerification }) {
  const artifact = result.artifact === 'launch-record' ? 'zkfun launch record' : result.artifact === 'creator-info-revision' ? 'Creator info revision' : 'Unrecognized item';
  return (
    <section className={`zk-card zk-result zk-result-${result.state}`} data-testid="record-verify-result" data-state={result.state} aria-live="polite" style={{ marginTop: 16 }}>
      <div className="zk-row" style={{ marginBottom: 8 }}>
        <Badge kind={RESULT_BADGE[result.state]} testId="record-verify-label">
          {RECORD_STATE_LABELS[result.state]}
        </Badge>
        <strong>{artifact}</strong>
      </div>
      <p data-testid="record-verify-summary">{result.summary}</p>
      <KeyValues
        items={[
          ['Arweave id', <code>{result.id}</code>],
          result.sha256 !== null ? ['SHA-256', <code>{result.sha256}</code>] : null,
          result.mint ? ['Token mint', <a href={tokenHref(result.mint)}><AddressText full value={result.mint} /></a>] : null,
          result.creator ? ['Original creator (claimed by the item)', <AddressText full value={result.creator} />] : null,
          result.artifact === 'launch-record'
            ? result.officialLaunch === true
              ? ['Approved by the creator', 'yes, inside the launch transaction']
              : null
            : result.creatorSignatureValid !== undefined
              ? ['Creator signature', result.creatorSignatureValid ? 'valid' : 'invalid']
              : null,
          result.officialLaunch !== undefined ? ['Official zkfun launch', result.officialLaunch ? 'yes (verified)' : 'no'] : null,
          result.artifact === 'creator-info-revision' && result.launchRecordSha256 ? ['References launch record', <code>{result.launchRecordSha256}</code>] : null,
          result.sequence !== undefined ? ['Revision number', String(result.sequence)] : null,
          result.previousRevisionSha256 !== undefined ? ['Previous revision', result.previousRevisionSha256 ? <code>{result.previousRevisionSha256}</code> : 'none (first revision)'] : null,
          result.currentRevisionSha256 !== undefined ? ['Current revision', result.currentRevisionSha256 ? <code>{result.currentRevisionSha256}</code> : 'not established'] : null,
        ]}
      />
      {result.reasons.length > 0 && (
        <details style={{ marginTop: 10 }}>
          <summary>Reasons ({result.reasons.length})</summary>
          <ul data-testid="record-verify-reasons">
            {result.reasons.map((r, i) => (
              <li key={`${r}-${i}`} className="zk-small">
                <code>{r}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

const MARK: Readonly<Record<Check['state'], string>> = { verified: '✓', problem: '✕', unavailable: '!', 'not-applicable': '–', pending: '…' };

function FailureList({ check }: { check: Check }) {
  return (
    <div data-testid={`verify-explain-${check.id}`}>
      {check.failures.map((f) => {
        const e = explainFailure(f, check.id);
        return (
          <dl key={f} className="zk-explain">
            <dt>Expected</dt>
            <dd>{e.expected}</dd>
            <dt>Found</dt>
            <dd>
              {e.found} <code className="zk-dim">{e.code}</code>
            </dd>
          </dl>
        );
      })}
    </div>
  );
}

function UnavailableNote({ reason, detail, providers }: { reason: string | null; detail: string; providers: readonly string[] }) {
  return (
    <dl className="zk-explain" data-testid="verify-unavailable-explain">
      <dt>Why</dt>
      <dd>{explainUnavailable(reason)}</dd>
      <dt>Reported</dt>
      <dd>{detail}</dd>
      <dt>Asked</dt>
      <dd>{providers.join(', ')}</dd>
      <dt>What to try</dt>
      <dd>
        Try again later, or use an RPC provider with full transaction history. <RpcSettingsButton className="zk-btn-link" label="RPC settings" />
      </dd>
    </dl>
  );
}

export function CheckRow({ check, children }: { check: Check; children?: ReactNode }) {
  const body = check.failures.length > 0 || children;
  const head = (
    <>
      <span className="zk-check-mark" aria-hidden="true">
        {MARK[check.state]}
      </span>
      <span>
        <span className="zk-check-title">{check.title}</span>
        <span className="zk-check-detail">{check.detail}</span>
      </span>
      <span className="zk-check-state">{CHECK_STATE_LABELS[check.state]}</span>
    </>
  );
  return (
    <li className="zk-check" data-testid={`verify-check-${check.id}`} data-state={check.state}>
      {body ? (
        <details open={check.state === 'problem' || undefined}>
          <summary>{head}</summary>
          <div className="zk-check-body">
            {check.failures.length > 0 && <FailureList check={check} />}
            {children}
          </div>
        </details>
      ) : (
        <div>{head}</div>
      )}
    </li>
  );
}

type TokenCheck = Readonly<{ mint: Address; gate: TradeGate | null; graduation: GraduationStatus | null; error: string | null }>;

function TokenChecklist({ result, environment }: { result: TokenCheck; environment: AppEnvironment }) {
  const services = useDiscoveryServices(environment);
  if (result.error !== null) {
    return (
      <p role="alert" className="zk-alert" data-testid="verify-token-error">
        Verification could not run: {result.error}
      </p>
    );
  }
  if (result.gate === null) return <p className="zk-empty" data-testid="verify-token-running">Running the checks in your browser…</p>;
  const verdict = buildVerifyChecks(result.gate, result.graduation);
  const official = result.gate.status === 'official' ? result.gate : null;
  return (
    <section aria-labelledby="verify-verdict" data-testid="verify-result" data-verdict={verdict.kind}>
      <div className="zk-verdict">
        <Badge kind={verdict.kind === 'verified' ? 'official' : verdict.kind === 'unavailable' ? 'unavailable' : 'non-official'} testId="verify-verdict-badge">
          {verdict.kind === 'verified' ? 'VERIFIED' : verdict.kind === 'unavailable' ? 'UNAVAILABLE' : verdict.kind === 'problem' ? 'PROBLEM' : 'NOT A zkfun LAUNCH'}
        </Badge>
        <h2 id="verify-verdict">{official ? displayText(official.record.record.metadata.name) : verdict.headline}</h2>
        {official && <span className="zk-symbol">{displayText(official.record.record.metadata.symbol)}</span>}
        <span className="zk-small zk-muted">
          <CopyAddress value={result.mint} />
        </span>
        <a className="zk-small" href={tokenHref(result.mint)} data-testid="verify-open-token">
          Open token page →
        </a>
      </div>
      <ul className="zk-checks">
        {verdict.checks.map((c) => (
          <CheckRow key={c.id} check={c}>
            {official && c.id === 'provenance' && <LaunchEvidence gate={official} environment={environment} services={services} />}
            {official && c.id === 'mint' && <PermanentRecord gate={official} />}
            {official && c.id === 'graduation' && result.graduation?.phase === 'graduated' && <GraduationEvidencePanel status={result.graduation} explorer={environment.explorer ?? null} />}
            {c.state === 'unavailable' && (c.id === 'chain' || (c.id === 'graduation' && result.gate?.status === 'official')) && (
              <UnavailableNote
                reason={result.gate?.status === 'unavailable' ? result.gate.reason : result.graduation?.phase === 'unavailable' ? result.graduation.reason : null}
                detail={c.detail}
                providers={providerLabels(environment.endpoints, environment.userRpc)}
              />
            )}
          </CheckRow>
        ))}
      </ul>
      <p className="zk-small zk-muted" style={{ marginTop: 12 }}>
        Verified means the launch followed zkfun's published rules. It never means a token is safe, endorsed or valuable.
      </p>
    </section>
  );
}

export function VerifyPage({ environment }: { environment: AppEnvironment }) {
  const initialMint = useMemo(() => routeQuery(location.hash).get('mint') ?? '', []);
  const [mint, setMint] = useState(initialMint);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<TokenCheck | null>(null);
  const [reference, setReference] = useState('');
  const [referenceError, setReferenceError] = useState<string | null>(null);
  const [result, setResult] = useState<RecordVerification | null>(null);
  const [checking, setChecking] = useState(false);
  const services = useDiscoveryServices(environment);
  const tradeEnv = useMemo(() => createTradeEnvironment(environment), [environment]);

  const runToken = async (raw: string) => {
    const value = raw.trim();
    if (!isAddress(value)) {
      setError('Enter a valid Solana token mint address.');
      return;
    }
    setError(null);
    setCheck({ mint: value, gate: null, graduation: null, error: null });
    try {
      const gate = await resolveTradeGate(tradeEnv, value);
      setCheck({ mint: value, gate, graduation: null, error: null });
      if (gate.status === 'official') {
        const graduation = await readGraduationStatus(tradeEnv, gate).catch((e: unknown) => ({ phase: 'unavailable' as const, reason: 'rpc-unavailable' as const, detail: e instanceof Error ? e.message : String(e) }));
        setCheck({ mint: value, gate, graduation, error: null });
      }
    } catch (e) {
      setCheck({ mint: value, gate: null, graduation: null, error: e instanceof Error ? e.message : String(e) });
    }
  };
  useEffect(() => {
    if (initialMint !== '') void runToken(initialMint);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const verifyRecord = async () => {
    const parsed = parseArweaveReference(reference);
    setResult(null);
    if (!parsed.ok) {
      setReferenceError(parsed.error);
      return;
    }
    setReferenceError(null);
    setChecking(true);
    try {
      setResult(
        await verifyArweaveRecord(
          {
            fetchData: services.fetchData,
            policy: environment.policy,
            resolveGate: (m, candidate) =>
              resolveTradeGate(
                candidate
                  ? { ...tradeEnv, launchRecords: { label: 'record under verification', findLaunchRecords: async () => [candidate.bytes] } }
                  : tradeEnv,
                m,
              ),
            discoverChain: (anchor) => discoverCreatorInfoChain(services, anchor),
            launchRecordApproved: launchRecordApprovalCheck(tradeEnv.chain),
          },
          parsed.id,
        ),
      );
    } catch (e) {
      setResult({ state: 'unavailable', id: parsed.id, sha256: null, artifact: 'unknown', summary: `Verification could not complete: ${e instanceof Error ? e.message : String(e)}`, reasons: ['verification-unavailable'] });
    } finally {
      setChecking(false);
    }
  };

  return (
    <div data-testid="verify-page">
      <div className="zk-page-head">
        <div>
          <h1>Verify</h1>
          <p className="zk-muted">Your browser checks the evidence itself against Solana and Arweave. No zkfun server decides.</p>
        </div>
        <a className="zk-small" href="#/docs/verification">
          How verification works →
        </a>
      </div>
      {environment.policy === null && (
        <p className="zk-alert" data-testid="verify-policy-unpublished">
          zkfun's launch policy is not published on {environment.label} yet, so no token or record can currently be verified as a zkfun launch here.
        </p>
      )}
      <form
        className="zk-inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          void runToken(mint);
        }}
        aria-label="Verify a token"
      >
        <input id="verify-mint" aria-label="Token mint address" placeholder="Token mint address" data-testid="verify-mint" value={mint} onChange={(e) => setMint(e.target.value)} autoComplete="off" spellCheck={false} />
        <button type="submit" className="zk-btn zk-btn-primary" data-testid="verify-open">
          Verify token
        </button>
      </form>
      {error && (
        <p role="alert" className="zk-field-error" style={{ marginTop: 8 }}>
          {error}
        </p>
      )}
      <div style={{ marginTop: 20 }}>{check && <TokenChecklist result={check} environment={environment} />}</div>

      <section className="zk-section" aria-labelledby="verify-record-heading">
        <h2 id="verify-record-heading">Verify an Arweave record</h2>
        <p className="zk-small zk-muted">A launch record or creator-link revision, by Arweave id, ar:// URI or gateway URL. Arweave tags are never treated as proof.</p>
        <form
          className="zk-inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            void verifyRecord();
          }}
        >
          <input id="record-verify-input" aria-label="Arweave id or URI" placeholder="Arweave id or URI" data-testid="record-verify-input" value={reference} onChange={(e) => setReference(e.target.value)} autoComplete="off" spellCheck={false} />
          <button type="submit" className="zk-btn" data-testid="record-verify-submit" disabled={checking}>
            {checking ? 'Verifying…' : 'Verify record'}
          </button>
        </form>
        {referenceError && (
          <p role="alert" className="zk-field-error" data-testid="record-verify-error" style={{ marginTop: 8 }}>
            {referenceError}
          </p>
        )}
        {result && <RecordResult result={result} />}
      </section>
    </div>
  );
}

const isZkfunApp = () => document.documentElement.dataset.zkfunApp === '1';
export const APP_EXPORT_SAVED_EVENT = 'zkfun:export-saved';
export function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export const PRIVACY_FACTS: readonly (readonly ['good' | 'warn', string, string, string])[] = [
  ['good', 'No account or login', 'No sign-up, username, email, phone or social login. Browsing and verifying need no wallet at all; trading and launching need only your Solana wallet.', 'privacy-no-account'],
  ['good', 'No profile database', 'zkfun has no user database, so there is no profile of you to sell, leak or mine.', 'privacy-no-database'],
  ['good', 'No tracking or ad tech', 'No analytics, tracking pixels, fingerprinting, cookies or ad networks. zkfun is paid by its published product fees, not by data about you.', 'privacy-no-profile'],
  ['good', 'No ID, age or location checks', 'zkfun never asks for an ID document, a selfie or your age, does not ask where you are and does not block anyone by country or region. Your wallet or exchange may have its own rules.', 'privacy-no-documents'],
  ['warn', 'Solana activity is public', 'Wallet addresses, balances, and every trade, launch, and claim are public data anyone can analyse. zkfun does not hide them.', 'privacy-public-chain'],
  ['warn', 'Providers see requests', 'The services your browser talks to (Solana RPC providers, Arweave gateways, Turbo) each see what they are asked, such as a wallet address. The RPC section below explains who sees what.', 'privacy-providers'],
  ['warn', 'Funding paths matter', 'A wallet funded from a KYC exchange or another linked source may stay attributable. zkfun cannot erase existing links and provides no bridge or on-ramp.', 'privacy-funding-path'],
  ['warn', 'zkfun’s relay passes requests', 'When you have not set your own RPC, some requests pass through zkfun’s relay; what it sees and keeps is under Who sees what below. Setting your own RPC skips it.', 'privacy-relay-passes'],
];

function DeviceStorage() {
  const store = appPrefs();
  const prefs = useSyncExternalStore(store.subscribe, store.get, store.get);
  const [cleared, setCleared] = useState(false);
  const [cacheCleared, setCacheCleared] = useState(false);
  const [stats, setStats] = useState<CacheStats | null>(null);
  const [nonce, setNonce] = useState(0);
  const [importText, setImportText] = useState<string | null>(null);
  const [message, setMessage] = useState<Readonly<{ tone: 'ok' | 'bad'; text: string }> | null>(null);
  const [busy, setBusy] = useState(false);
  const importInput = useRef<HTMLInputElement>(null);
  const pendingExport = useRef<Readonly<{ name: string; kb: number; text: string }> | null>(null);
  const [canCopy, setCanCopy] = useState(false);
  const cache = sharedVerificationCache();
  useEffect(() => {
    const onSaved = (e: Event) => {
      const pending = pendingExport.current;
      if (!pending) return;
      pendingExport.current = null;
      const saved = (e as CustomEvent<{ saved?: boolean } | null>).detail?.saved === true;
      setCanCopy(false);
      setMessage(saved ? { tone: 'ok', text: `Saved ${pending.name} (${pending.kb} KB).` } : { tone: 'bad', text: 'Not saved. Nothing was changed.' });
    };
    window.addEventListener(APP_EXPORT_SAVED_EVENT, onSaved);
    return () => window.removeEventListener(APP_EXPORT_SAVED_EVENT, onSaved);
  }, []);
  const copyInstead = async () => {
    const pending = pendingExport.current;
    if (!pending) return;
    try {
      await navigator.clipboard.writeText(pending.text);
      pendingExport.current = null;
      setCanCopy(false);
      setMessage({ tone: 'ok', text: `Copied ${pending.name} (${pending.kb} KB) to the clipboard. Paste it into a notes app and save it as a .json file; "Import local zkfun data" reads that file.` });
    } catch {
      setMessage({ tone: 'bad', text: 'The phone refused to copy the export to the clipboard.' });
    }
  };
  useEffect(() => {
    let active = true;
    void cache.stats().then((s) => active && setStats(s));
    return () => {
      active = false;
    };
  }, [cache, nonce]);
  const problem = sharedVerificationCacheProblem();
  const exportData = async () => {
    setBusy(true);
    try {
      const text = await buildLocalDataExport({ prefs: store, cache });
      if (isZkfunApp()) {
        const name = exportFileName();
        pendingExport.current = { name, kb: Math.ceil(text.length / 1024), text };
        setCanCopy(true);
        const a = document.createElement('a');
        a.href = `data:application/json;base64,${utf8ToBase64(text)}`;
        a.download = name;
        a.rel = 'noopener';
        document.body.append(a);
        a.click();
        a.remove();
        setMessage({ tone: 'ok', text: `Choose where to save ${name} in the box that opens.` });
        return;
      }
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = exportFileName();
      a.rel = 'noopener';
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setMessage({ tone: 'ok', text: `Saved ${a.download} (${Math.ceil(text.length / 1024)} KB) to your device.` });
    } finally {
      setBusy(false);
    }
  };
  const importData = async (text: string) => {
    setBusy(true);
    try {
      const parsed = await parseLocalDataImport(text);
      if (!parsed.ok) {
        setMessage({ tone: 'bad', text: parsed.error });
        return;
      }
      const r = await applyLocalDataImport(parsed.file, { prefs: store, cache });
      const c = r.cache;
      setMessage({
        tone: 'ok',
        text: `Imported ${r.preferencesApplied} display ${r.preferencesApplied === 1 ? 'setting' : 'settings'}${r.preferencesIgnored ? ` (${r.preferencesIgnored} unknown ignored)` : ''}${c ? ` and ${c.accepted} verification ${c.accepted === 1 ? 'item' : 'items'}${c.skippedExisting ? ` (${c.skippedExisting} already here)` : ''}${c.rejected ? `; ${c.rejected} invalid ${c.rejected === 1 ? 'item was' : 'items were'} rejected` : ''}` : ''}. Imported items are re-verified before any token is shown as verified.`,
      });
      setNonce((n) => n + 1);
    } finally {
      setBusy(false);
      setImportText(null);
    }
  };
  return (
    <section className="zk-section" aria-labelledby="privacy-device-heading" data-testid="privacy-device">
      <h2 id="privacy-device-heading">Local data on this device</h2>
      <p className="zk-muted">Settings, copies of public verification evidence, and short-lived records of transactions you approved, kept in this browser. They are never sent anywhere.</p>
      <div className="zk-table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">What</th>
              <th scope="col">Where</th>
              <th scope="col">Cleared</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Display settings: colour theme; whether market values show in ZEC or as a USD reference (one choice for every page); Terminal tab, layout, sort and page size; chart interval, Price/FDV and volume; how token links open; the post-graduation trade slippage preset</td>
              <td>
                Browser local storage, <code>{PREFS_STORAGE_KEY}</code>
              </td>
              <td>When you reset them below or clear site data</td>
            </tr>
            <tr>
              <td>Your custom RPC URL and what zkfun may do when it cannot serve a request, if you set one</td>
              <td>
                Tab session storage, <code>{SESSION_STORAGE_KEYS.rpcUrl}</code>, <code>{SESSION_STORAGE_KEYS.rpcMode}</code>
              </td>
              <td>When the tab closes</td>
            </tr>
            <tr>
              <td>
                The name of the wallet you last connected (for example “Phantom”), never its address or keys. It lets a reload, a new tab and your other zkfun tabs
                ask that wallet to reconnect; the wallet decides whether to allow it without asking you.
              </td>
              <td>
                Browser local storage, <code>{WALLET_MEMORY_KEY}</code>
              </td>
              <td>When you disconnect (in any tab) or clear site data</td>
            </tr>
            <tr data-testid="privacy-pending-sends-row">
              <td>
                Only while a launch, trade or boost payment you approved may still be on its way: its transaction signature, a public Solana value it was signed with (so zkfun can ask Solana itself whether it has really expired), your wallet address, what it
                was for (the new token, the pool, or the boosted token and boost amount) and when it expires. It stops a reload or a new tab from paying, launching or trading a
                second time before the first one has a final result. It can only make zkfun check the chain; it never counts anything as paid. If it cannot be saved,
                nothing is sent.
              </td>
              <td>
                Browser local storage, one <code>{PENDING_SEND_KEY_PREFIX}…</code> entry per pending transaction (and, for a moment before such a send, a one-character test entry{' '}
                <code>{PENDING_SENDS_PROBE_KEY}</code> that is removed straight away)
              </td>
              <td>As soon as that transaction has a final result (landed, failed or expired), at the latest after 7 days, or when you clear site data</td>
            </tr>
            <tr data-testid="privacy-creator-published-row">
              <td>
                Only after you publish a creator message (and just before its upload starts): the message and links, the permanent Arweave id and link, and the signed
                copy that is uploaded (all of it is public on Arweave anyway, signed by your creator wallet, never a key). One entry per token holds a short list. It
                keeps the message showing as published after a reload until other people can see it too, lets zkfun send the same signed copy again if storage lost it,
                without asking your wallet, and stops a second update from being built on an older version.
              </td>
              <td>
                Browser local storage, one <code>zkfun.creatorPublished.v1.…</code> entry per token
              </td>
              <td>Each message is removed once the public index lists it and it is 24 hours old, or when you clear site data</td>
            </tr>
            <tr data-testid="privacy-launch-draft-row">
              <td>
                An unfinished launch, so closing the page does not lose it: the token picture, its details and the launch record you approved (all of it becomes public
                on Arweave anyway, signed by the new token's own key), the creator wallet address and the new token's public address. If the page is closed after
                the launch was sent, the next visit finishes the job from this copy. It never holds a key or a signature that can move anything. If it cannot be saved,
                the launch still works.
              </td>
              <td>
                Browser database (IndexedDB), <code>{DRAFT_DB_NAME}</code>
              </td>
              <td>As soon as the launch is finished (final on Solana), or when it never reached the network and you open the Launch page again; at the latest after 7 days, or when you clear site data</td>
            </tr>
            <tr data-testid="privacy-fee-right-transfer-row">
              <td>
                Only while a “Send fee right” transaction you signed is not final yet: its transaction signature, the destination wallet address and the time it was saved.
                It stops a reload or a new tab from sending the same fee right a second time. It can only make zkfun check the chain; nothing is counted as sent until the
                chain says so. If it cannot be saved, nothing is sent.
              </td>
              <td>
                Browser local storage, one <code>{FEE_RIGHT_TRANSFER_KEY_PREFIX}…</code> entry per fee right being sent
              </td>
              <td>As soon as that send is final or expired, or when you clear site data. A record older than 7 days is ignored and removed the next time you open Positions → Earnings</td>
            </tr>
            <tr data-testid="privacy-boost-hints-row">
              <td>
                Signatures of public boost payments this browser recently verified (paid placement, see Docs → Boosting), so the Boosted section can appear sooner on your
                next visit. Each one is checked on Solana again before anything is shown. Nothing about you or your wallet.
              </td>
              <td>
                Browser local storage, <code>{BOOST_HINTS_KEY}</code>
              </td>
              <td>Replaced on every check; removed when no boost is active, or when you clear site data</td>
            </tr>
            <tr data-testid="privacy-verification-cache-row">
              <td>
                Public verification evidence this browser already checked: each verified token's launch record, and the graduation transaction of each graduated pool.
                Saves searching for them again; every item is checked again before use. Nothing about you or your wallet. Kept to the most recent{' '}
                {MAX_CACHED_FACTS.toLocaleString('en-US')} items (about 1.5 KB each); older ones are removed first and are simply checked again if needed.
              </td>
              <td>
                Browser database (IndexedDB), <code>{VERIFICATION_CACHE_DB}</code>
              </td>
              <td>When you clear it below or clear site data</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="zk-small zk-muted" data-testid="privacy-cache-stats" data-facts={stats?.facts ?? ''} data-imported={stats?.imported ?? ''} data-records={stats?.records ?? ''} data-kind={stats?.kind ?? ''} style={{ margin: '8px 0 0' }}>
        {stats === null
          ? 'Reading the verification cache…'
          : `Verification cache: ${stats.records.toLocaleString('en-US')} launch ${stats.records === 1 ? 'record' : 'records'} and ${stats.migrations.toLocaleString('en-US')} graduation ${stats.migrations === 1 ? 'proof' : 'proofs'}${stats.imported ? ` (${stats.imported} imported, not yet re-verified)` : ''}, about ${Math.max(1, Math.round(stats.approxBytes / 1024)).toLocaleString('en-US')} KB${problem ? `. This browser does not allow zkfun's cache storage (${problem}), so it lasts only until the page closes` : ''}.`}
      </p>
      <h3 style={{ marginTop: 18 }}>Your local zkfun data</h3>
      <div className="zk-row" style={{ marginTop: 8 }} data-testid="privacy-local-data">
        <button className="zk-btn-sm" data-testid="privacy-export" disabled={busy} onClick={() => void exportData()}>
          Export local zkfun data
        </button>
        <button className="zk-btn-sm" type="button" data-testid="privacy-import" disabled={busy} onClick={() => importInput.current?.click()}>
          Import local zkfun data
        </button>
        {canCopy && (
          <button className="zk-btn-sm" type="button" data-testid="privacy-export-copy" onClick={() => void copyInstead()}>
            Copy instead
          </button>
        )}
        <input
          ref={importInput}
          type="file"
          accept="application/json,.json"
          data-testid="privacy-import-file"
          aria-label="Import local zkfun data file"
          tabIndex={-1}
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            if (file.size > MAX_IMPORT_BYTES) {
              setMessage({ tone: 'bad', text: 'The file is too large to be a zkfun export.' });
              return;
            }
            void file.text().then((text) => {
              setImportText(text);
              setMessage(null);
            });
          }}
        />
        <button
          className="zk-btn-sm"
          data-testid="privacy-clear-prefs"
          onClick={() => {
            store.clear();
            setCleared(true);
          }}
        >
          Reset local preferences
        </button>
        <button
          className="zk-btn-sm"
          data-testid="privacy-clear-verification-cache"
          onClick={() => {
            void cache.clear().then(() => {
              setCacheCleared(true);
              setNonce((n) => n + 1);
            });
          }}
        >
          Clear verification cache
        </button>
      </div>
      {importText !== null && (
        <div className="zk-review" data-testid="privacy-import-confirm" style={{ marginTop: 10 }}>
          <p style={{ margin: '0 0 6px' }}>
            Load this file into this browser? Display settings in it replace yours (a trade slippage setting in a file is never applied); verification items are added as
            unverified hints and checked again before any token is shown as verified.
          </p>
          <p className="zk-row" style={{ margin: 0 }}>
            <button className="zk-btn zk-btn-primary" data-testid="privacy-import-apply" disabled={busy} onClick={() => void importData(importText)}>
              Import
            </button>
            <button className="zk-btn-sm" onClick={() => setImportText(null)}>
              Cancel
            </button>
          </p>
        </div>
      )}
      {message && (
        <p role={message.tone === 'bad' ? 'alert' : 'status'} className={message.tone === 'bad' ? 'zk-field-error' : 'zk-small'} data-testid="privacy-import-result" data-tone={message.tone} style={{ marginTop: 8 }}>
          {message.text}
        </p>
      )}
      <p className="zk-small zk-muted" style={{ margin: '8px 0 0' }}>
        {cacheCleared && (
          <span data-testid="privacy-cache-state">Cleared. Tokens are searched for and verified from scratch again. </span>
        )}
        <span data-testid="privacy-prefs-state">
          {cleared
            ? 'Reset. zkfun’s display settings are back to their defaults.'
            : `Currently: theme ${prefs.theme === 'system' ? 'auto' : prefs.theme}, values in ${prefs.displayUnit === 'usd' ? 'USD (reference)' : 'ZEC'}, Terminal ${prefs.terminalView}, chart ${prefs.chartInterval}, tokens open in ${prefs.openTokens === 'new' ? 'a new tab' : 'the same tab'}.`}
        </span>
      </p>
      <ul className="zk-small zk-muted zk-bullets" data-testid="privacy-local-data-explain">
        <li>The export is a file saved on your device. It stays there unless you move it; zkfun never receives it.</li>
        <li>It holds your display settings and the public verification cache only: never wallet keys, wallet data, your custom RPC URL or any API key.</li>
        <li>Clearing this browser’s site data removes the cache and settings. Clearing them here does not remove anything from Solana or Arweave.</li>
        <li>Importing never bypasses verification: imported items are only hints, and every token is still checked before it is shown as verified.</li>
      </ul>
      <p className="zk-small zk-muted" style={{ margin: '8px 0 0' }} data-testid="privacy-reset-explain">
        Reset clears the zkfun display settings saved in this browser on this device. It does not touch your wallet, your tokens, or anything on Solana or Arweave.
      </p>
    </section>
  );
}

export const WHAT_REMAINS: readonly (readonly [string, string])[] = [
  ['Your internet provider and network', 'They can see that you connect to zkfun’s host, to RPC providers and to Arweave gateways, and when.'],
  ['Your browser and operating system', 'They run the page and may have their own telemetry, sync and extensions.'],
  ['Your wallet software', 'It sees your wallet addresses and the transactions you approve, and may contact its own services.'],
  ['Solana RPC providers', 'They receive the chain reads and the transactions you send. See the RPC section below.'],
  ['Arweave gateways, indexes and Turbo', 'They serve token images and records, answer searches and accept uploads. Your browser contacts them directly, so they see your IP address.'],
  ['Bridges, exchanges and on-ramps', 'Any identity checks they ran stay linked to your wallet.'],
  ['zkfun’s relay', 'When you have not set your own RPC, some requests pass through zkfun’s relay. What it sees and keeps is under Who sees what below. Your own RPC skips it.'],
  ['Device platforms and app stores', 'The phone or computer platform you use, and any store you install a wallet or browser from, have their own rules and data collection. zkfun itself does not require an app store.'],
];

function WhatRemains() {
  return (
    <section className="zk-section" aria-labelledby="privacy-remains-heading" data-testid="privacy-remains">
      <h2 id="privacy-remains-heading">What zkfun cannot remove</h2>
      <p className="zk-muted">
        zkfun adds no identity or tracking layer of its own, but it cannot remove the infrastructure every Web3 app depends on. Each of these has its own privacy policy, which
        zkfun does not control.
      </p>
      <dl className="zk-remains">
        {WHAT_REMAINS.map(([title, text]) => (
          <div key={title}>
            <dt>{title}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function RpcChoice({ relay }: { relay: boolean }) {
  return (
    <section className="zk-section" aria-labelledby="privacy-rpc-heading" data-testid="privacy-rpc" data-relay={relay ? 'configured' : 'none'}>
      <h2 id="privacy-rpc-heading">Choosing your RPC provider (optional)</h2>
      <p>Using your own RPC is the best way to use zkfun: it's faster, you choose who sees your requests, and it helps keep zkfun fresh for everyone.</p>
      {relay ? (
        <p data-testid="privacy-relay">
          By default zkfun uses public endpoints and the zkfun RPC relay. The site ships no private API key: the relay keeps its providers’ keys on its server.
        </p>
      ) : (
        <p data-testid="privacy-relay">By default zkfun uses keyless public endpoints only. The site ships no private API key.</p>
      )}
      <h3 data-testid="privacy-who-sees">Who sees what</h3>
      <ul className="zk-plain-list" data-testid="privacy-who-sees-list">
        <li>Whoever answers a request sees it, including a wallet address when zkfun asks about a wallet (for example to list your tokens on Positions).</li>
        <li>Public endpoints and your own RPC are contacted by your browser itself, so they also see your IP address.</li>
        <li>Through the zkfun relay, the relay sees your IP address while it handles a request and keeps no log. To limit abuse it keeps only a scrambled form of your IP address in memory and forgets it about a minute after your last request (the backup relay at its next request at the latest), never on disk. The providers behind it see the relay’s address, not yours, but still see the requests.</li>
        <li>Every request to the zkfun relay travels through Cloudflare (the relay on zkfun’s computer is reached through a Cloudflare tunnel, and the backup relay is a Cloudflare Worker), so Cloudflare also sees your IP address and the request, but not the providers’ keys. zkfun’s code writes no request logs, and Cloudflare’s Workers logging is switched off for the backup.</li>
        <li>An API key does not make requests private. It only stops a key from being exposed; the provider still sees every request, and a broken or dishonest provider can hide or delay data, so pick providers you trust.</li>
      </ul>
      <p>Your own RPC is kept only for this browser tab and is never sent to zkfun. Every launch check still runs in your browser.</p>
      <RpcSettingsButton className="zk-btn-sm" testId="privacy-rpc-open" />
    </section>
  );
}

export function PrivacyPage({ environment }: { environment?: AppEnvironment } = {}) {
  return (
    <div data-testid="privacy-page">
      <div className="zk-page-head">
        <div>
          <h1>Privacy</h1>
          <p className="zk-lead" data-testid="privacy-lead">
            zkfun was built by removing the Web2 gatekeepers: accounts, profiles, tracking and ads. What can't be removed is listed below.
          </p>
        </div>
      </div>
      <div data-testid="privacy-points">
        {([['good', 'What zkfun removed'], ['warn', 'What is still visible']] as const).map(([group, heading]) => (
          <section key={group} className="zk-section" aria-labelledby={`privacy-${group}-heading`} data-testid={`privacy-group-${group}`}>
            <h2 id={`privacy-${group}-heading`}>{heading}</h2>
            <div className="zk-feature-grid zk-privacy-grid">
              {PRIVACY_FACTS.filter(([tone]) => tone === group).map(([tone, title, text, testId]) => (
                <article key={title} className={tone === 'warn' ? 'zk-feature zk-feature-warn' : 'zk-feature'} data-testid={testId}>
                  <span className="zk-feature-icon" aria-hidden="true">
                    {tone === 'warn' ? '!' : '✓'}
                  </span>
                  <h3>{title}</h3>
                  <p>{text}</p>
                </article>
              ))}
            </div>
          </section>
        ))}
      </div>
      <WhatRemains />
      <RpcChoice relay={environment?.endpoints.some((e) => e.kind === 'relay') ?? false} />
      <DeviceStorage />
      <p className="zk-small zk-muted" style={{ marginTop: 24 }}>
        Connecting a wallet gives this page your public address. It is kept in memory, and in this browser only briefly while a transaction you signed is still pending (see the table above). Nobody, zkfun included, can delete
        data from Solana or Arweave. <a href="#/docs/privacy">Data model in Docs →</a>
      </p>
    </div>
  );
}

const FAQ_LINKS: readonly (readonly [string, string])[] = [
  ['Docs → The zkfun experiment', '#/docs/papers'],
  ['Docs → Graduation and locked liquidity', '#/docs/graduation'],
  ['Docs → Creator ownership and fee rights', '#/docs/ownership'],
  ['Docs → Launching and costs', '#/docs/launching'],
  ['Docs → RPC providers', '#/docs/rpc'],
  ['Docs → Verification', '#/docs/verification'],
  ['Docs → Boosting', '#/docs/boosting'],
  ['Docs → Terminal', '#/docs/terminal'],
  ['Docs → Wallets', '#/docs/wallets'],
  ['Docs → Why ZEC', '#/docs/zec'],
  ['Docs → Fees', '#/docs/fees'],
  ['Privacy page', '#/privacy'],
  ['Verify page', '#/verify'],
];
const FAQ_LINK_PATTERN = new RegExp(`(${FAQ_LINKS.map(([label]) => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`);

export function faqAnswer(text: string): ReactNode {
  return text.split(FAQ_LINK_PATTERN).map((part, i) => {
    const link = FAQ_LINKS.find(([label]) => label === part);
    return link ? (
      <a key={i} href={link[1]}>
        {part}
      </a>
    ) : (
      part
    );
  });
}

export const FAQ: readonly (readonly [string, string])[] = [
  [
    'Why does zkfun exist?',
    'zkfun is an experiment: how much of the Web2 machinery behind a web app (accounts, profiles, ads, tracking, a user database) can be left out while a launchpad still works well? You launch and trade from your own wallet. Some things cannot be removed, and the Privacy page lists them. The reasoning is in Docs → The zkfun experiment.',
  ],
  [
    'What did zkfun remove, and what did it keep?',
    'Removed: email and login, ID and age checks, analytics, ads and tracking cookies, and any user database. In their place zkfun has published product fees and clearly labelled Boosts (paid placement that never changes the organic order). What cannot be removed: Solana is public, and your internet provider, wallet, RPC providers and Arweave gateways each see what they handle. The Privacy page lists them.',
  ],
  [
    'How is zkfun different from other launchpads?',
    'Mostly in what it left out: no accounts, profiles, ads or tracking, and published fees instead of income from your data. The launch and trading mechanics are familiar. You can also check every launch yourself on the Verify page. Why it was built this way: Docs → The zkfun experiment.',
  ],
  [
    'What do I need to launch?',
    'A Solana Wallet Standard wallet, some SOL, at least 0.001 wrapped ZEC for the launch fee, and a name, symbol and image. The Launch page shows every cost before you sign. Steps: Docs → Launching and costs.',
  ],
  [
    'What does it cost?',
    'A launch is 0.001 wrapped ZEC plus about 0.015 SOL of network and account costs. Trading is 1.25% per trade on the bonding curve and 0.50% after graduation. zkfun charges no graduation fee; Meteora takes 0.20% of the migrated liquidity as its migration fee. Who gets what: Docs → Fees and Docs → Launching and costs.',
  ],
  ['Why does zkfun charge a launch fee?', 'Together with zkfun’s fixed share of trading fees, it is how zkfun is paid, instead of harvesting your data, sharing or selling it, tracking you and targeting you with ads.'],
  ['Where does the launch fee go?', 'To a fixed zkfun wallet named in the published launch policy, paid inside the launch transaction. Every launch’s fee payment is public on Solana and checked on the Verify page.'],
  ['Do creators get tokens?', 'No. Creators start with zero tokens, no vesting, and no bundled buy. They can buy later on the same curve and fees as everyone.'],
  [
    'Can token details change after launch?',
    'No. Name, symbol, image, description, supply, fees and every launch fact are permanent. Creator links and the message can get new signed revisions; nothing is overwritten and every earlier revision stays visible.',
  ],
  ['What happens at graduation?', 'When the curve fills, it moves once to Meteora’s standard pool (DAMM v2), normally automatically, and the liquidity is locked forever. Details: Docs → Graduation and locked liquidity.'],
  ['Can I trade after graduation?', 'Yes, on the same token page, with the same review before your wallet signs. The pool is public, so Meteora’s own page or any app that supports Meteora’s standard pools works too.'],
  ['Who earns a token’s fees after graduation?', 'Whoever holds the creator fee right, an NFT that can be transferred. The liquidity stays locked. Details: Docs → Creator ownership and fee rights.'],
  ['How do I know a token is real?', 'Every token page runs the full launch checks in your browser. Paste any mint on the Verify page to see the checklist and the evidence.'],
  ['Does zkfun require identity or age verification?', 'No. zkfun asks for no ID document, selfie or age check. Wallets, exchanges and on-ramps you choose to use have their own policies.'],
  ['Does zkfun block users by country or location?', 'No. zkfun does not ask where you are and does not block anyone by country or region. A wallet, exchange or on-ramp you use alongside it may have its own location rules.'],
  ['What does zkfun collect?', 'Nothing on a zkfun server: there is no account, login or user database. Your own browser keeps a few settings and short records of transactions still pending; the Privacy page lists them and can clear them.'],
  ['What information is public?', 'Everything on Solana and Arweave: wallet addresses, balances, trades, launches, claims and token metadata.'],
  ['What can others still see?', 'Your internet provider, browser, wallet software, RPC providers, Arweave gateways, and any exchange or bridge you used each have their own view. zkfun removes its own tracking, not theirs. See the Privacy page.'],
  [
    'Does zkfun hold my funds?',
    'No. zkfun does not custody user wallets or trading balances. Your wallet signs each action, assets settle according to the public on-chain programs, and zkfun receives only its published fees.',
  ],
  ['Why does zkfun use RPC providers?', 'Your browser needs a Solana node to read the chain and send what you sign. Each provider sees the requests it answers; providers behind the zkfun relay see the relay’s address instead of yours. Who sees what: Privacy page.'],
  ['Can I use my own RPC?', 'Yes, and it is the best way to use zkfun. Open RPC settings in the header. It cannot bypass any check. Details: Docs → RPC providers.'],
  ['What if a provider cannot verify old history?', 'The check shows Unavailable, which is not a verdict, and zkfun offers no trading until it passes. An RPC provider with full transaction history fixes it.'],
  [
    'Is there an official zkfun token?',
    'No. zkfun has no platform token. Tokens the zkfun team launches for testing, demonstrations or examples are ordinary launches, not an “official zkfun token”. Anyone selling one is not speaking for zkfun.',
  ],
  ['Does zkfun add token taxes, snipe decay or engagement points?', 'No. There are no token taxes, no snipe-decay mechanic and no engagement-points system. Every trade pays the same fixed, published fee (Docs → Fees).'],
  [
    'Which wallets work with zkfun?',
    'On a computer (browser extension): Phantom, Backpack, Solflare and Trust Wallet; other Solana wallets that support the Wallet Standard also appear automatically. On an Android phone (wallet app, the zkfun app or Chrome): a wallet app that supports Mobile Wallet Adapter, such as Backpack, Solflare, Phantom, Jupiter Mobile or Espresso Cash, installed from Google Play. Backpack also offers its Android app as a direct download at backpack.exchange/download for phones without Google Play. Trust Wallet’s phone app can’t connect this way yet. If more than one is installed, Android asks which one to open. On a Solana Seeker, its built-in Seed Vault Wallet and Backpack both connected from the zkfun app. Details: Docs → Wallets.',
  ],
  ['Can I see prices in USD?', 'Yes, as a reference only: you always pay, receive and claim in wrapped ZEC. Choose ZEC or USD in the Terminal (Docs → Terminal).'],
  [
    'Will zkfun keep changing?',
    'Yes. zkfun is still being improved, so expect regular updates. Each new version is uploaded to Arweave and zkfun.sns is pointed to it; the Android app picks up new pages by itself (Docs → Android app). You can check any launch yourself on the Verify page.',
  ],
];

export function FaqPage() {
  return (
    <div data-testid="faq-page">
      <div className="zk-page-head">
        <div>
          <h1>FAQ</h1>
        </div>
        <a className="zk-small" href="#/docs">
          Docs →
        </a>
      </div>
      <div className="zk-faq">
        <FaqAccordion items={FAQ.map(([q, a]) => [q, faqAnswer(a)] as const)} testId="faq-list" />
      </div>
      <p className="zk-more" style={{ marginTop: 18 }}>
        <a href="#/docs/start" data-testid="faq-docs-link">Read the Docs →</a>
      </p>
    </div>
  );
}
