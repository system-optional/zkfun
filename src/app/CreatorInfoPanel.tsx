import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

import type { StorageQuote } from '../arweave/turbo';
import type { CreatorInfoCandidate } from '../creator-info/chain';
import { discoverCreatorInfoChain, type CreatorInfoChain } from '../creator-info/chain';
import {
  CreatorInfoError,
  CreatorPublishStopped,
  creatorPublishStatus,
  describeCreatorChanges,
  estimateCreatorInfoStorage,
  recoverPendingPublications,
  quoteCreatorInfoStorage,
  runCreatorPublish,
  type CreatorPublishStep,
  type PreparedCreatorInfoRevision,
} from '../creator-info/publish';
import { canSavePendingPublish, encodeItemBytes, loadVerifiedPending, prunePendingPublishes, removePendingPublishes, savePendingPublish, type PendingPublish, type VerifiedPending } from '../creator-info/pending-publish';
import {
  CREATOR_INFO_FIELDS,
  CREATOR_LINK_KINDS,
  CREATOR_LINK_LABELS,
  EMPTY_CREATOR_INFO,
  changedCreatorInfoFields,
  creatorInfoAnchorFromRecord,
  normalizeCreatorLink,
  validateCreatorInfoInput,
  type CreatorInfo,
  type CreatorInfoAnchor,
  type CreatorInfoField,
  type CreatorLinkKind,
} from '../creator-info/revision';
import { LaunchError, topUpStorage } from '../launch/flow';
import { formatTokenAmount } from '../trade/amount';
import type { OfficialTradeGate } from '../trade/gate';
import type { WalletController } from '../wallet/wallet';
import { createLaunchEnvironment, type AppEnvironment } from './environment';
import { canonicalizeLinkInput, isWeb3Name } from './link-input';
import type { DiscoveryServices } from './services';
import { SEND_LOCKS_MISSING_TEXT, useSendReadiness } from './pending-sends-storage';
import { AddressText, Collapsible, FoldCard, KeyValues, PendingStorageBlocked, SafeExternalLink, shortAddress, useAsync } from './ui';
import { pendingSendsOf, sendLocksOf } from '../chain/pending-sends';
import type { UserRpc } from '../chain/rpc-routing';

const PLAIN_CODES = new Set(['pending-state-unsaved', 'send-in-progress', 'send-lock-unavailable']);
const describe = (e: unknown) =>
  e instanceof CreatorInfoError || e instanceof LaunchError ? (PLAIN_CODES.has(e.code) ? e.message : `${e.message} [${e.code}]`) : e instanceof Error ? e.message : String(e);

class PublishRefused extends Error {
  constructor(readonly code: 'saved-revision-ahead' | 'pending-record-unsaved') {
    super(code);
  }
}

const LINK_PLACEHOLDERS: Readonly<Record<CreatorLinkKind, string>> = {
  website: 'example.com or name.sns',
  x: '@username or x.com/username',
  telegram: '@channel or t.me/channel',
  discord: 'discord.gg/invite-code',
  github: 'github.com/owner/project',
};

function CreatorInfoView({ info, testId }: { info: CreatorInfo; testId?: string }) {
  const links = CREATOR_LINK_KINDS.filter((k) => info[k] !== null);
  if (links.length === 0 && info.message === null) return <p data-testid={testId}>No links or message in this revision.</p>;
  return (
    <div data-testid={testId}>
      {links.length > 0 && (
        <ul className="zk-link-list">
          {links.map((k) => (
            <li key={k}>
              <span className="zk-muted">{CREATOR_LINK_LABELS[k]}</span> <SafeExternalLink href={info[k]!} testId={testId ? `${testId}-${k}` : undefined} />
              {isWeb3Name(info[k]!) && (
                <span className="zk-small zk-muted" title="Web3 names open only in browsers or extensions that resolve them">
                  {' '}
                  (Web3 name)
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {info.message !== null && <p style={{ whiteSpace: 'pre-wrap', margin: '8px 0 0' }}>{info.message}</p>}
    </div>
  );
}

export function keepResultInView(el: Pick<HTMLElement, 'scrollIntoView'> | null): boolean {
  if (!el || typeof el.scrollIntoView !== 'function') return false;
  el.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  return true;
}

export function creatorFooterNote(input: { connected: string | null; creator: string; hasAnchor: boolean; hasChain: boolean; chainStatus: string }): string | null {
  if (input.connected === input.creator && input.hasAnchor && input.hasChain) return null;
  if (input.connected === null) return 'Creators: connect the original creator wallet to update the links and message.';
  if (input.connected === input.creator) return input.chainStatus === 'loading' ? null : 'Loading creator info…';
  return `Only the original creator wallet (${shortAddress(input.creator)}) can update the links and message. The connected wallet is not the creator.`;
}

export function CreatorInfoPanel({
  gate,
  environment,
  wallet,
  services,
  userRpc,
  onCurrent,
}: {
  gate: OfficialTradeGate;
  environment: AppEnvironment;
  wallet: WalletController;
  services: DiscoveryServices;
  userRpc?: UserRpc;
  onCurrent?: (info: CreatorInfo | null) => void;
}) {
  const walletState = useSyncExternalStore(wallet.subscribe, wallet.getState);
  const anchor = useAsync(gate.recordSha256, () => creatorInfoAnchorFromRecord(gate.record));
  const [refresh, setRefresh] = useState(0);
  const [staleNote, setStaleNote] = useState<string | null>(null);
  const [sentNote, setSentNote] = useState<string | null>(null);
  const [droppedNote, setDroppedNote] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState<boolean | null>(null);
  const [recheck, setRecheck] = useState(0);
  const [saved, setSaved] = useState<{ loaded: boolean; recs: readonly VerifiedPending[] }>({ loaded: false, recs: [] });
  const [session, setSession] = useState<readonly VerifiedPending[]>([]);
  const [successShas, setSuccessShas] = useState<readonly string[]>([]);
  const [inflight, setInflight] = useState<string | null>(null);
  const [lastPublishedSha, setLastPublishedSha] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<{ key: string; state: 'checking' } | { key: string; state: 'ready'; chain: CreatorInfoChain; extra: readonly CreatorInfoCandidate[] } | { key: string; state: 'failed'; reason: string } | null>(null);
  const chain = useAsync<CreatorInfoChain>(anchor.value ? `${anchor.value.launchRecordSha256}:${refresh}` : null, () => discoverCreatorInfoChain(services, anchor.value!));
  useEffect(() => {
    document.body.dataset.creatorInfoStatus = chain.status === 'done' ? chain.value!.status : chain.status;
  }, [chain.status, chain.value]);
  const connected = walletState.status === 'connected' ? (walletState.connected?.accounts[0]?.address ?? null) : null;
  const c = chain.value;
  const chainCurrent = c?.status === 'linear' ? (c.current?.signed.revision.info ?? null) : null;
  const baseMint = anchor.value?.baseMint ?? null;
  useEffect(() => {
    if (!anchor.value) return;
    let live = true;
    loadVerifiedPending(anchor.value).then((recs) => live && setSaved({ loaded: true, recs }));
    return () => {
      live = false;
    };
  }, [anchor.value, refresh, session]);
  useEffect(() => {
    if (baseMint && c) prunePendingPublishes(baseMint, c.history, Date.now());
  }, [baseMint, c]);
  const allRecs = useMemo(() => {
    const m = new Map<string, VerifiedPending>();
    for (const r of [...saved.recs, ...session]) m.set(r.sha256, r);
    return [...m.values()].sort((x, y) => x.sequence - y.sequence);
  }, [saved.recs, session]);
  const unlisted = allRecs.filter((r) => !c?.history.some((h) => h.sha256 === r.sha256));
  const unlistedKey = unlisted.map((r) => r.sha256).join(',');
  const recoveryOk = recovery?.key === unlistedKey ? recovery : null;
  const confirmed = unlisted.filter((r) => successShas.includes(r.sha256) || recoveryOk?.state === 'ready');
  const boxRec = confirmed.at(-1) ?? null;
  const listedBox = boxRec === null && lastPublishedSha !== null && c ? (allRecs.find((r) => r.sha256 === lastPublishedSha && c.history.some((h) => h.sha256 === r.sha256)) ?? null) : null;
  const pendingInfo = boxRec && (!c || c.status === 'none' || c.status === 'linear') && boxRec.sequence > (c?.current?.signed.revision.sequence ?? 0) ? boxRec.info : null;
  const current = pendingInfo ?? chainCurrent;
  useEffect(() => {
    if (chain.status !== 'loading' && saved.loaded) onCurrent?.(current);
  }, [current, chain.status, saved.loaded, onCurrent]);
  const publishedBox = boxRec ?? listedBox;
  const boxIsCurrent = publishedBox !== null && (pendingInfo !== null || (c?.current?.sha256 ?? null) === publishedBox.sha256);
  useEffect(() => {
    if (inflight !== null) return;
    if (!saved.loaded || unlisted.length === 0 || !c || !anchor.value || (c.status !== 'none' && c.status !== 'linear')) {
      setRecovery(null);
      return;
    }
    let live = true;
    setRecovery({ key: unlistedKey, state: 'checking' });
    recoverPendingPublications(services, anchor.value, allRecs, c).then(
      (r) => {
        if (!live) return;
        if (r.status === 'ready') {
          setRecovery({ key: unlistedKey, state: 'ready', chain: r.chain, extra: r.extra });
          setSentNote(null);
          if (r.dropped.length > 0) {
            removePendingPublishes(anchor.value!.baseMint, r.dropped.map((d) => d.sha256));
            setSession((list) => list.filter((x) => !r.dropped.some((d) => d.sha256 === x.sha256)));
            setDroppedNote(r.dropped[0]!.notice);
          }
        } else setRecovery({ key: unlistedKey, state: 'failed', reason: r.reason });
      },
      (e) => live && setRecovery({ key: unlistedKey, state: 'failed', reason: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unlistedKey, saved.loaded, c, recheck, inflight]);
  const formChain = recoveryOk?.state === 'ready' ? recoveryOk.chain : c;
  const formAvailable = saved.loaded && (unlisted.length === 0 || recoveryOk?.state === 'ready' || inflight !== null);
  const showForm = formOpen ?? publishedBox === null;
  const footerNote = creatorFooterNote({ connected, creator: gate.creator, hasAnchor: !!anchor.value, hasChain: !!c, chainStatus: chain.status });
  const publishedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (lastPublishedSha !== null) keepResultInView(publishedRef.current);
  }, [lastPublishedSha, publishedBox?.id]);
  const extraCandidates = useMemo(() => allRecs.map((r) => ({ id: r.id, bytes: r.revisionBytes })), [allRecs]);
  useEffect(() => {
    if (unlisted.length === 0 || !anchor.value) return;
    const timer = setInterval(() => {
      discoverCreatorInfoChain(services, anchor.value!).then(
        (latest) => {
          if (unlisted.some((r) => latest.history.some((h) => h.sha256 === r.sha256))) setRefresh((n) => n + 1);
        },
        () => undefined,
      );
    }, 45_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unlistedKey, anchor.value, services]);

  return (
    <FoldCard
      testId="creator-info"
      headingId="creator-info-heading"
      title="Creator links & message"
      hint="Set by the creator · signed updates · not token data"
      defaultOpen={connected !== null && connected === gate.creator}
      data={{ 'data-status': c?.status ?? chain.status }}
    >
      {chain.status === 'loading' && <p className="zk-muted">Finding and verifying creator info revisions…</p>}
      {chain.status === 'error' && (
        <p role="alert" className="zk-alert" data-testid="creator-info-error">
          Creator info could not be checked: {chain.error} <button onClick={chain.reload}>Try again</button>
        </p>
      )}
      {c && (
        <>
          {!boxIsCurrent && c.status === 'linear' && c.current && (
            <>
              <CreatorInfoView info={c.current.signed.revision.info} testId="creator-info-current" />
              <p className="zk-small zk-muted" data-testid="creator-info-current-meta" style={{ marginTop: 10, marginBottom: 0 }}>
                {c.history.length === 1
                  ? 'Signed update 1, published by the creator wallet after launch.'
                  : `Latest signed update (${c.current.signed.revision.sequence} of ${c.history.length}), published by the creator wallet. Earlier updates stay listed below.`}
              </p>
            </>
          )}
          {!boxIsCurrent && c.status === 'none' && (
            <p className="zk-muted" data-testid="creator-info-none">
              No signed updates yet. Links and a message set at launch, if any, are shown under “From the launch” above.
            </p>
          )}
          {(c.status === 'ambiguous' || c.status === 'incomplete') && (
            <p role="alert" className="zk-alert" data-testid="creator-info-alert">
              {c.detail}
            </p>
          )}
          <p className="zk-small zk-muted" data-testid="creator-info-explainer" style={{ margin: '10px 0 0' }}>
            The permanent launch information never changes. These links and the message are separate: the original creator wallet can publish signed updates, and every
            earlier version stays visible. Nothing is overwritten.
          </p>
          {(c.history.length > 0 || c.conflicts.length > 0 || c.rejected.length > 0) && (
          <Collapsible title={c.history.length > 0 ? `Signed update history (${c.history.length})` : 'Rejected or conflicting updates'} testId="creator-history-section">
            {c.history.length === 0 ? (
              <p className="zk-small">No valid revisions.</p>
            ) : (
              <ol data-testid="creator-info-history" data-count={c.history.length}>
                {c.history.map((rev) => (
                  <li key={rev.sha256} data-testid="creator-info-history-item" style={{ marginBottom: 10 }}>
                    <p className="zk-small" style={{ margin: '4px 0' }}>
                      <strong>Update {rev.signed.revision.sequence}</strong>
                    </p>
                    <CreatorInfoView info={rev.signed.revision.info} />
                    <details className="zk-small">
                      <summary>Verification data</summary>
                      <p style={{ margin: '4px 0', overflowWrap: 'anywhere' }}>
                        SHA-256 <code>{rev.sha256}</code>
                        {rev.ids.length > 0 && (
                          <>
                            {' '}
                            · Arweave <code>{rev.ids[0]}</code>
                          </>
                        )}{' '}
                        · previous {rev.signed.revision.previousRevisionSha256 ? <code>{rev.signed.revision.previousRevisionSha256}</code> : 'none'}
                      </p>
                    </details>
                  </li>
                ))}
              </ol>
            )}
            {c.conflicts.length > 0 && (
              <details open data-testid="creator-info-conflicts">
                <summary>{c.conflicts.length} conflicting revisions (not trusted)</summary>
                <ul>
                  {c.conflicts.map((rev) => (
                    <li key={rev.sha256}>
                      revision {rev.signed.revision.sequence} · SHA-256 <code>{rev.sha256}</code>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {c.rejected.length > 0 && (
              <details data-testid="creator-info-rejected" data-count={c.rejected.length}>
                <summary>{c.rejected.length} candidate revision(s) rejected</summary>
                <ul>
                  {c.rejected.map((rej, i) => (
                    <li key={`${rej.sha256 ?? rej.id ?? 'x'}-${i}`} className="zk-small">
                      <code>{rej.id ?? rej.sha256?.slice(0, 16) ?? 'unknown'}</code>: {rej.reasons.join(', ')}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </Collapsible>
          )}
        </>
      )}
      {staleNote && (
        <p role="alert" className="zk-alert zk-alert-bad" data-testid="creator-error">
          {staleNote}
        </p>
      )}
      {droppedNote && (
        <p role="alert" className="zk-alert zk-alert-bad" data-testid="creator-dropped-note">
          {droppedNote}
        </p>
      )}
      {sentNote && recoveryOk?.state !== 'ready' && (
        <p role="alert" className="zk-alert zk-alert-bad" data-testid="creator-error">
          {sentNote}
        </p>
      )}
      {publishedBox && (
        <div className="zk-creator-published" data-testid="creator-published" role="status" ref={publishedRef}>
          <h4>Published</h4>
          <p>{boxRec ? 'Published; other people may see it in a few minutes.' : 'Published. Everyone can see it now.'}</p>
          <CreatorInfoView info={publishedBox.info} testId="creator-published-info" />
          <p className="zk-small">
            <a href={publishedBox.uri} target="_blank" rel="noopener noreferrer nofollow ugc" referrerPolicy="no-referrer" data-testid="creator-published-link">
              Permanent copy
            </a>
          </p>
          <details className="zk-small zk-creator-tech" data-testid="creator-published-technical">
            <summary>Technical details</summary>
            <p className="zk-creator-wrap">
              Permanent Arweave id <code>{publishedBox.id}</code>
            </p>
          </details>
        </div>
      )}
      {unlisted.length > 0 && recoveryOk?.state === 'failed' && (
        <div className="zk-alert zk-creator-error" role="alert" data-testid="creator-recovery-failed">
          <p>{recoveryOk.reason}</p>
          <p className="zk-small">The form for the next update stays closed until your published message is confirmed.</p>
          <button type="button" data-testid="creator-check-again" onClick={() => setRecheck((n) => n + 1)}>
            Check again
          </button>
        </div>
      )}
      {unlisted.length > 0 && c && inflight === null && recoveryOk?.state !== 'failed' && recoveryOk?.state !== 'ready' && (
        <p role="status" className="zk-small zk-muted" data-testid="creator-recovery-checking">
          Checking that your message is saved...
        </p>
      )}
      {connected === gate.creator && anchor.value && c && formChain && formAvailable && publishedBox && !showForm && (
        <button type="button" data-testid="creator-change-again" onClick={() => setFormOpen(true)}>
          Change again
        </button>
      )}
      {connected === gate.creator && anchor.value && c && formChain && formAvailable && showForm && (
        <Collapsible title="Update creator links & message (original creator wallet)" testId="creator-publish-section" open>
          <CreatorRevisionForm
            key={`${formChain.current?.sha256 ?? 'none'}:${formChain.status}`}
            anchor={anchor.value}
            chain={formChain}
            wallet={wallet}
            environment={environment}
            services={services}
            userRpc={userRpc}
            extraCandidates={extraCandidates}
            onSending={(rec) => {
              if (!savePendingPublish(anchor.value!.baseMint, { id: rec.id, uri: rec.uri, sha256: rec.sha256, sequence: rec.sequence, info: rec.info, publishedAt: rec.publishedAt, item: rec.item })) return false;
              setInflight(rec.sha256);
              setSession((list) => [...list.filter((r) => r.sha256 !== rec.sha256), rec]);
              return true;
            }}
            onMaybeSent={(note) => {
              setInflight(null);
              setSentNote(note);
              setFormOpen(false);
              setRecheck((n) => n + 1);
            }}
            onPublished={(rec) => {
              setInflight(null);
              setSuccessShas((l) => [...l, rec.sha256]);
              setLastPublishedSha(rec.sha256);
              setStaleNote(null);
              setSentNote(null);
              setDroppedNote(null);
              setFormOpen(false);
              setRefresh((n) => n + 1);
            }}
            onStale={(note) => {
              setStaleNote(note);
              setRefresh((n) => n + 1);
            }}
          />
        </Collapsible>
      )}
      {footerNote !== null && (
        <p className="zk-small zk-muted" data-testid="creator-info-not-creator" style={{ marginTop: 12, marginBottom: 0 }}>
          {footerNote}
        </p>
      )}
    </FoldCard>
  );
}

export function CreatorPublishSummary({
  lines,
  price,
  children,
}: {
  lines: readonly string[];
  price: { state: 'loading' } | { state: 'error'; error: string } | { state: 'ready'; quote: StorageQuote };
  children?: ReactNode;
}) {
  const quote = price.state === 'ready' ? price.quote : null;
  return (
    <div className="zk-creator-summary" data-testid="creator-summary">
      <p className="zk-creator-summary-title">You are about to publish:</p>
      <ul className="zk-creator-changes" data-testid="creator-changes">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p>This is permanent and public. Every earlier version stays visible, nothing is overwritten, and it cannot be deleted.</p>
      <p data-testid="creator-storage-cost">
        {price.state === 'loading' && 'Working out the storage cost...'}
        {price.state === 'error' && `The storage cost could not be read (${price.error}).`}
        {quote && quote.items.every((i) => i.free) && 'Storage cost: free.'}
        {quote && !quote.items.every((i) => i.free) && quote.shortfallWinc === 0n && `Storage cost: ${quote.totalWinc.toString()} winc, covered by the storage credit in your creator wallet.`}
        {quote && quote.shortfallWinc > 0n && `Storage cost: ${quote.totalWinc.toString()} winc.`}
      </p>
      {quote && quote.shortfallWinc > 0n && (
        <p data-testid="creator-topup-note">
          The creator wallet&apos;s Turbo storage credit is short. A top-up of {formatTokenAmount(quote.topUpLamports, 9)} SOL is needed first. It is a separate payment that you press yourself;
          Publish never makes it.
        </p>
      )}
      {children}
    </div>
  );
}

type FormError = { text: string; technical: string };

function toPending(p: PreparedCreatorInfoRevision): VerifiedPending {
  return {
    id: p.item.id,
    uri: p.uri,
    sha256: p.sha256,
    sequence: p.signed.revision.sequence,
    info: p.signed.revision.info,
    publishedAt: Date.now(),
    item: encodeItemBytes(p.item.bytes),
    itemBytes: p.item.bytes,
    revisionBytes: p.item.data,
  };
}

function CreatorRevisionForm({
  anchor,
  chain,
  wallet,
  environment,
  services,
  userRpc,
  extraCandidates,
  onSending,
  onMaybeSent,
  onPublished,
  onStale,
}: {
  anchor: CreatorInfoAnchor;
  chain: CreatorInfoChain;
  wallet: WalletController;
  environment: AppEnvironment;
  services: DiscoveryServices;
  userRpc?: UserRpc;
  extraCandidates: readonly CreatorInfoCandidate[];
  onSending: (rec: VerifiedPending) => boolean;
  onMaybeSent: (note: string) => void;
  onPublished: (rec: VerifiedPending) => void;
  onStale: (note: string) => void;
}) {
  const current = chain.current?.signed.revision.info ?? EMPTY_CREATOR_INFO;
  const [form, setForm] = useState<Record<CreatorInfoField, string>>(() => Object.fromEntries(CREATOR_INFO_FIELDS.map((f) => [f, current[f] ?? ''])) as Record<CreatorInfoField, string>);
  const [prepared, setPrepared] = useState<PreparedCreatorInfoRevision | null>(null);
  const [realQuote, setRealQuote] = useState<StorageQuote | null>(null);
  const [step, setStep] = useState<CreatorPublishStep | null>(null);
  const [topUpBusy, setTopUpBusy] = useState(false);
  const [error, setError] = useState<FormError | null>(null);
  const [tick, setTick] = useState(0);
  const [estimate, setEstimate] = useState<{ key: string; price: { state: 'loading' } | { state: 'error'; error: string } | { state: 'ready'; quote: StorageQuote } } | null>(null);
  const canonical = useMemo(
    () => Object.fromEntries(CREATOR_INFO_FIELDS.map((f) => [f, f === 'message' ? form[f] : canonicalizeLinkInput(f, form[f])])) as Record<CreatorInfoField, string>,
    [form],
  );
  const validation = validateCreatorInfoInput(canonical);
  const blocked = chain.status === 'ambiguous' || chain.status === 'incomplete';
  const changes = useMemo(() => (validation.ok ? changedCreatorInfoFields(current, validation.value) : []), [validation, current]);
  const canPublish = !blocked && validation.ok && changes.length > 0;
  const formKey = JSON.stringify(canonical);
  const launchEnv = useMemo(() => createLaunchEnvironment(environment, userRpc), [environment, userRpc]);
  const readiness = useSendReadiness(launchEnv, pendingSendsOf(launchEnv));
  const storageOk = readiness === 'ok';
  const busy = step !== null || topUpBusy;
  const walletName = wallet.getSigner()?.walletName ?? '';

  useEffect(() => {
    if (!canPublish) {
      setEstimate(null);
      return;
    }
    let live = true;
    setEstimate({ key: formKey, price: { state: 'loading' } });
    const timer = setTimeout(() => {
      estimateCreatorInfoStorage({ anchor, chain, input: canonical, creator: anchor.creator, turbo: services.turbo }).then(
        (quote) => live && setEstimate({ key: formKey, price: { state: 'ready', quote } }),
        (e) => live && setEstimate({ key: formKey, price: { state: 'error', error: describe(e) } }),
      );
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canPublish, formKey, tick, services.turbo, anchor, chain]);

  const signer = () => {
    const s = wallet.getSigner();
    if (s === null) throw new Error('The connected wallet cannot sign messages and transactions.');
    return s;
  };
  const edit = (field: CreatorInfoField, value: string) => {
    setForm({ ...form, [field]: value });
    setPrepared(null);
    setRealQuote(null);
    setError(null);
  };

  const price = realQuote ? ({ state: 'ready', quote: realQuote } as const) : estimate?.key === formKey ? estimate.price : ({ state: 'loading' } as const);
  const quote = price.state === 'ready' ? price.quote : null;
  const short = quote !== null && quote.shortfallWinc > 0n;

  const publish = async (reuse: PreparedCreatorInfoRevision | null) => {
    const s = wallet.getSigner();
    if (s === null) {
      setError({ text: 'Nothing was signed or published. The connected wallet cannot sign messages.', technical: 'no-signer' });
      return;
    }
    if (readiness === 'tabs') {
      setError({ text: `${SEND_LOCKS_MISSING_TEXT} Nothing was signed or published.`, technical: 'no-cross-tab-locks' });
      return;
    }
    if (!canSavePendingPublish()) {
      setError({ text: 'This browser cannot keep a saved copy of your message, so a lost upload could not be recovered. Nothing was signed or published.', technical: 'pending-record-unsaved' });
      return;
    }
    setError(null);
    setStep(reuse ? 'uploading' : 'revision');
    let release: (() => void) | null = null;
    try {
      const locks = sendLocksOf(launchEnv);
      const held = locks.available?.() === false ? undefined : await locks.tryAcquire(`zkfun-creator-publish:${anchor.baseMint}`).catch(() => undefined);
      if (held === undefined) {
        setError({ text: `${SEND_LOCKS_MISSING_TEXT} Nothing was signed or published.`, technical: 'no-cross-tab-locks' });
        return;
      }
      if (held === null) {
        setError({ text: 'Another tab is publishing for this token. Wait for it, then reload this page. Nothing was published.', technical: 'creator-publish-lock-held' });
        return;
      }
      release = () => held.release();
      const next = (chain.current?.signed.revision.sequence ?? 0) + 1;
      const checkSaved = async (sha: string | undefined) => {
        const saved = await loadVerifiedPending(anchor);
        if (saved.some((r) => r.sequence >= next && r.sha256 !== sha && !chain.history.some((h) => h.sha256 === r.sha256))) throw new PublishRefused('saved-revision-ahead');
        return saved;
      };
      const savedNow = await checkSaved(reuse?.sha256);
      const extra = [...extraCandidates, ...savedNow.map((r) => ({ id: r.id, bytes: r.revisionBytes }))];
      const r = await runCreatorPublish({
        deps: services,
        anchor,
        chain,
        input: canonical,
        signer: s,
        prepared: reuse,
        onProgress: setStep,
        options: {
          extraCandidates: extra,
          beforeUpload: async (p) => {
            await checkSaved(p.sha256);
            if (!onSending(toPending(p))) throw new PublishRefused('pending-record-unsaved');
          },
        },
      });
      setPrepared(null);
      setRealQuote(null);
      onPublished(toPending(r.prepared));
    } catch (e) {
      if (!(e instanceof CreatorPublishStopped)) {
        setError({ text: 'Nothing was published.', technical: describe(e) });
      } else if (e.stage === 'signing') {
        setPrepared(null);
        setError({ text: 'Nothing was signed or published. The wallet did not finish both approvals.', technical: describe(e.reason) });
      } else if (e.stage === 'top-up-needed') {
        setPrepared(e.prepared);
        setRealQuote(e.quote);
      } else if (e.reason instanceof PublishRefused) {
        setPrepared(null);
        setRealQuote(null);
        setError({
          text:
            e.reason.code === 'saved-revision-ahead'
              ? 'Published from another tab, reload. Nothing was published.'
              : 'This browser cannot keep a saved copy of your message, so a lost upload could not be recovered. Nothing was published.',
          technical: e.reason.code,
        });
      } else if (e.sent) {
        setPrepared(null);
        onMaybeSent('It may have been sent. zkfun keeps checking; do not publish again yet.');
      } else if (e.stale) {
        setPrepared(null);
        setRealQuote(null);
        onStale('Someone published since you started. Review the new text and publish again; your wallet will ask again. Nothing was published.');
      } else if (e.stage === 'price') {
        setPrepared(e.prepared);
        setError({ text: 'The storage cost could not be read. Nothing was published. Your approvals are kept: Try again will not ask your wallet again.', technical: describe(e.reason) });
      } else {
        setPrepared(e.prepared);
        setError({ text: 'Nothing was published. Your approvals are kept: Try again will not ask your wallet again.', technical: describe(e.reason) });
      }
    } finally {
      release?.();
      setStep(null);
    }
  };

  const payTopUp = async () => {
    if (quote === null) return;
    setTopUpBusy(true);
    setError(null);
    try {
      await topUpStorage(launchEnv, quote, signer());
      if (prepared) setRealQuote(await quoteCreatorInfoStorage(services.turbo, prepared));
      else setTick((n) => n + 1);
    } catch (e) {
      setError({ text: 'The storage top-up did not go through. Nothing was published.', technical: describe(e) });
    } finally {
      setTopUpBusy(false);
    }
  };

  const status = step ? creatorPublishStatus(step, walletName) : null;
  const nextSequence = (chain.current?.signed.revision.sequence ?? 0) + 1;
  const previousSha = chain.current?.sha256 ?? null;

  return (
    <div data-testid="creator-revision-form" className="zk-creator-form">
      <p className="zk-small">Publish a new version of your links and message. It does not change the token.</p>
      <p className="zk-small zk-muted">Your wallet will ask you to approve twice, then the message is uploaded.</p>
      {blocked && (
        <p role="alert" className="zk-alert" data-testid="creator-revision-blocked">
          Publishing is disabled: {chain.detail}
        </p>
      )}
      <div className="zk-form-grid">
        {CREATOR_LINK_KINDS.map((field) => {
          const err = !validation.ok ? validation.errors[field] : undefined;
          const id = `creator-field-${field}`;
          const saved = normalizeCreatorLink(field, canonical[field]);
          return (
            <div key={field} className="zk-field">
              <label htmlFor={id}>{CREATOR_LINK_LABELS[field]} (optional)</label>
              <input id={id} data-testid={id} value={form[field]} placeholder={LINK_PLACEHOLDERS[field]} disabled={busy || blocked} autoComplete="off" spellCheck={false} onChange={(e) => edit(field, e.target.value)} />
              {saved.ok && saved.value !== null && saved.value !== form[field].trim() && (
                <span className="zk-small zk-muted" data-testid={`${id}-saved`}>
                  Will be saved as {saved.value}
                </span>
              )}
              {err && form[field] !== '' && (
                <span role="alert" className="zk-field-error" data-testid={`${id}-error`}>
                  {err}
                </span>
              )}
            </div>
          );
        })}
      </div>
      <div className="zk-field">
        <label htmlFor="creator-field-message">{CREATOR_LINK_LABELS.message} (optional, up to 280 characters)</label>
        <textarea id="creator-field-message" data-testid="creator-field-message" rows={3} value={form.message} disabled={busy || blocked} onChange={(e) => edit('message', e.target.value)} />
        {!validation.ok && validation.errors.message && form.message !== '' && (
          <span role="alert" className="zk-field-error" data-testid="creator-field-message-error">
            {validation.errors.message}
          </span>
        )}
      </div>
      <p className="zk-small zk-muted">Links are optional. X and Telegram accept @username. A website can be a traditional https site or a Web3 name such as name.sns (Web3 names open only in browsers or extensions that resolve them); zkfun does not host or register either.</p>

      {canPublish && (
        <CreatorPublishSummary lines={describeCreatorChanges(changes, CREATOR_LINK_LABELS)} price={price}>
          {price.state === 'error' && (
            <button type="button" data-testid="creator-estimate-retry" disabled={busy} onClick={() => setTick((n) => n + 1)}>
              Try again
            </button>
          )}
          {short && !storageOk && <PendingStorageBlocked testId="creator-storage-blocked" reason={readiness} />}
          {short && (
            <button type="button" data-testid="creator-topup" disabled={busy || !storageOk} onClick={() => void payTopUp()}>
              Pay storage top-up ({formatTokenAmount(quote!.topUpLamports, 9)} SOL)
            </button>
          )}
        </CreatorPublishSummary>
      )}

      {error && (
        <div role="alert" className="zk-alert zk-alert-bad zk-creator-error" data-testid="creator-error">
          <p>{error.text}</p>
          <details className="zk-small">
            <summary>Details</summary>
            <p className="zk-creator-wrap">{error.technical}</p>
          </details>
          <button type="button" data-testid="creator-retry" disabled={busy} onClick={() => void publish(prepared)}>
            Try again
          </button>
        </div>
      )}
      {status && (
        <p role="status" data-testid="creator-status">
          {status.line}
        </p>
      )}
      {readiness === 'tabs' && <PendingStorageBlocked testId="creator-locks-missing" reason="tabs" />}
      <p className="zk-small zk-muted" data-testid="creator-one-device">
        Publish from one device at a time; a new message from another device can take a few minutes to appear here.
      </p>
      <div className="zk-creator-actions">
        <button
          type="button"
          className="zk-btn zk-btn-primary"
          data-testid="creator-publish"
          aria-busy={step !== null ? true : undefined}
          disabled={step !== null || topUpBusy || !canPublish || quote === null || short || readiness === 'tabs'}
          onClick={() => void publish(prepared)}
        >
          {status ? status.button : 'Publish message'}
        </button>
      </div>

      {canPublish && (
        <details className="zk-small zk-creator-tech" data-testid="creator-technical">
          <summary>Technical details</summary>
          <KeyValues
            items={[
              ['Creator wallet', <AddressText full value={anchor.creator} testId="creator-preview-wallet" />],
              ['Token mint', <AddressText full value={anchor.baseMint} />],
              ['Revision number', <span data-testid="creator-preview-sequence">{nextSequence}</span>],
              ['Previous revision', <code data-testid="creator-preview-previous">{previousSha ?? 'none (first revision)'}</code>],
              ['Launch record SHA-256', <code>{anchor.launchRecordSha256}</code>],
              ...(prepared
                ? ([
                    ['Permanent Arweave id', <code data-testid="creator-preview-id">{prepared.item.id}</code>],
                    ['Permanent URI', <code data-testid="creator-preview-uri">{prepared.uri}</code>],
                    ['Revision SHA-256', <code>{prepared.sha256}</code>],
                    ['Size', `${prepared.item.bytes.length} bytes signed data item (${prepared.bytes.length} bytes revision)`],
                  ] as const)
                : []),
            ]}
          />
          {prepared && (
            <>
              <p>Exact revision bytes</p>
              <pre data-testid="creator-revision-bytes">{prepared.text}</pre>
            </>
          )}
        </details>
      )}
    </div>
  );
}
