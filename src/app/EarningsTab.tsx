import type { Address } from '@solana/kit';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

import { WRAPPED_ZEC_DECIMALS } from '../chain/constants';
import type { ArweaveDataFetcher } from '../discovery/arweave-index';
import { prepareClaimBatches, recheckClaimRun, runClaimBatches, runHasUncertain, type ClaimBatchPlan, type ClaimPlanChange, type ClaimRunProgress, type ClaimRunResult } from '../graduation/claim-batch';
import { transferCandidates, type TransferResult } from '../graduation/transfer';
import { SEND_UNCERTAIN_TEXT } from '../graduation/tx';
import type { WalletFeeRights } from '../graduation/positions';
import { GraduationError } from '../graduation/tx';
import { displayText } from '../launch/metadata';
import { formatTokenAmount } from '../trade/amount';
import type { WalletController } from '../wallet/wallet';
import { ClaimPanel, ClaimTrigger, claimPanelVisible, useClaimFlow, type ClaimFlow } from './ClaimAction';
import { ClaimReviewBox } from './ClaimReviewBox';
import { claimAllButtonLabel, linesForPlan, shortSignature, transactionsText } from './claim-review-model';
import { ExplorerLink } from './MarketPanels';
import { claimRequests, claimStatuses, planClaimAll, skipText, splitOffLabel, type ClaimItem, type ClaimItemStatus } from './claim-all';
import { createGraduationEnvironment, type AppEnvironment } from './environment';
import { clearExpiredFeeRightTransfers } from './pending-sends-storage';
import { TransferFeeRight } from './TransferFeeRight';
import type { TransferredOut } from './positions-data';
import type { useAutoRefresh } from './refresh';
import { AddressText, CopyAddress, TokenLink, VerifiedTokenImage } from './ui';
import type { UsdRate } from './zec-usd';

const zec = (atoms: bigint) => `${formatTokenAmount(atoms, WRAPPED_ZEC_DECIMALS)} ZEC`;
const usdRef = (atoms: bigint, rate: UsdRate): string => {
  if (rate === null) return '';
  const usd = (Number(atoms) / 10 ** WRAPPED_ZEC_DECIMALS) * rate;
  return ` ≈ $${usd < 0.01 && usd > 0 ? '<0.01' : usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD reference`;
};
const sol = (lamports: bigint) => `${formatTokenAmount(lamports, 9)} SOL`;
const describe = (e: unknown) => (e instanceof GraduationError ? e.message : e instanceof Error ? e.message : String(e));
export const CLAIM_LIST_PAGE = 25;

type Phase =
  | Readonly<{ step: 'idle' }>
  | Readonly<{ step: 'preparing' }>
  | Readonly<{ step: 'review'; plan: ClaimBatchPlan; items: readonly ClaimItem[]; changed?: Readonly<{ changes: readonly ClaimPlanChange[]; claimedBefore: number; reason?: 'wallet-checks-too-large' }> }>
  | Readonly<{ step: 'running'; plan: ClaimBatchPlan; items: readonly ClaimItem[]; progress: ClaimRunProgress | null }>
  | Readonly<{ step: 'done'; plan: ClaimBatchPlan; run: ClaimRunResult }>;

const STATUS_TEXT = (s: ClaimItemStatus): string =>
  s.state === 'claimed'
    ? `Claimed in transaction ${s.transaction} (finalized)`
    : s.state === 'declined'
      ? 'Not claimed — you declined'
      : s.state === 'not-sent'
        ? 'Not claimed — not sent'
        : s.state === 'skipped'
          ? s.message
          : s.state === 'uncertain'
            ? s.message
            : `Not claimed — ${s.message}`;

const CHANGE_TEXT = (c: ClaimPlanChange): string =>
  c.kind === 'transactions'
    ? `More transactions: ${c.now} instead of the ${c.reviewed} you reviewed.`
    : c.kind === 'deposit'
      ? `A larger token-account deposit: ${sol(c.now)} instead of ${sol(c.reviewed)}.`
      : c.kind === 'temporary-sol'
        ? `More SOL needed for a moment during a transaction: ${sol(c.now)} instead of ${sol(c.reviewed)}.`
        : c.kind === 'network-fee'
          ? `Higher network fees: about ${sol(c.now)} instead of ${sol(c.reviewed)}.`
          : `${c.now} token ${c.now === 1n ? 'account' : 'accounts'} your review did not show.`;

export function ClaimAllBox({
  testId,
  phase,
  walletName,
  canSignTogether,
  usdRate,
  onConfirm,
  onCancel,
}: {
  testId: string;
  phase: Extract<Phase, Readonly<{ step: 'review' | 'running' }>>;
  walletName: string | null;
  canSignTogether: boolean;
  usdRate: UsdRate;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const running = phase.step === 'running';
  const { lines, approximate } = linesForPlan(phase.plan.batches, phase.items);
  const totals = phase.plan.totals;
  return (
    <ClaimReviewBox
      testId={`${testId}-review`}
      title={lines.length === 1 ? 'Review your claim' : `Review your ${lines.length} claims`}
      stage={!running ? 'review' : phase.progress !== null && phase.progress.step !== 'signing' && phase.progress.step !== 'preparing' ? 'network' : 'wallet'}
      lines={lines}
      totalAtoms={totals.zecAtoms}
      approximate={approximate}
      usdRate={usdRate}
      amountTestId={`${testId}-review-amount`}
      wallet={phase.plan.claimer}
      networkCost={`${totals.feeEstimated ? 'about ' : ''}${sol(totals.networkFeeLamports)}${totals.newTokenAccounts > 0 ? ` plus a ${sol(totals.rentLamports)} token-account deposit (see Details)` : ''}`}
      transactions={transactionsText(totals.transactions, canSignTogether, walletName)}
      notice={
        phase.step === 'review' && phase.changed ? (
          <div className="zk-alert zk-small" role="alert" data-testid={`${testId}-changed`} style={{ margin: '0 0 8px' }}>
              {phase.changed.reason === 'wallet-checks-too-large' ? (
                <>
                  <strong>Your wallet needs smaller transactions.</strong> It adds its own safety checks, and with them a transaction became too large for Solana, so it was not
                  sent. The remaining claims are split over more transactions, and your wallet asks for up to {phase.plan.totals.transactions}{' '}
                  {phase.plan.totals.transactions === 1 ? 'approval' : 'approvals'}.
                </>
              ) : (
                <>
                  <strong>Things changed since your review.</strong> Nothing more was signed.
                </>
              )}
              {phase.changed.claimedBefore > 0 && ` ${phase.changed.claimedBefore} ${phase.changed.claimedBefore === 1 ? 'claim was' : 'claims were'} already claimed before the change and stay claimed.`}
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                {phase.changed.changes.map((c) => (
                  <li key={c.kind} data-change={c.kind}>
                    {CHANGE_TEXT(c)}
                  </li>
                ))}
              </ul>
              The updated plan is below. Sign again only if you agree with it.
            </div>
        ) : null
      }
      details={
        <>
          <p data-testid={`${testId}-exact`} className="zk-claim-exact">
            <strong>
              {phase.plan.totals.claims} {phase.plan.totals.claims === 1 ? 'claim' : 'claims'} in {phase.plan.totals.transactions} {phase.plan.totals.transactions === 1 ? 'transaction' : 'transactions'}
            </strong>{' '}
            (up to {phase.plan.totals.maxClaimsPerTransaction} per transaction).{' '}
            {phase.plan.totals.transactions === 1 ? 'Your wallet asks for 1 approval.' : `Your wallet asks for up to ${phase.plan.totals.transactions} approvals: one per transaction, or fewer if it can sign several at once.`}
          </p>
          <ul className="zk-small" style={{ margin: '0 0 6px', paddingLeft: 18 }} data-testid={`${testId}-cost`}>
            <li>{approximate ? <>You receive about {zec(phase.plan.totals.zecAtoms)} (fee positions pay everything accrued at signing, which can be a little more).</> : <>You receive {zec(phase.plan.totals.zecAtoms)}.</>}</li>
            <li>
              Network fees {phase.plan.totals.feeEstimated ? 'about ' : ''}
              {sol(phase.plan.totals.networkFeeLamports)} for {phase.plan.totals.transactions} {phase.plan.totals.transactions === 1 ? 'transaction' : 'transactions'}.
            </li>
            <li data-testid={`${testId}-accounts`}>
              {phase.plan.totals.newTokenAccounts === 0
                ? 'No new token accounts stay in your wallet.'
                : `${phase.plan.totals.newTokenAccounts} new token ${phase.plan.totals.newTokenAccounts === 1 ? 'account stays' : 'accounts stay'} in your wallet: ${sol(phase.plan.totals.rentLamports)} deposit (Solana rent). It stays inside ${phase.plan.totals.newTokenAccounts === 1 ? 'that account' : 'those accounts'} for as long as ${phase.plan.totals.newTokenAccounts === 1 ? 'it exists' : 'they exist'}; zkfun does not close accounts for you.`}
              {phase.plan.totals.temporaryTokenAccounts > 0 &&
                ` Meteora's claim also needs an account for each launched token even though these fees are paid only in wrapped ZEC: ${phase.plan.totals.temporaryTokenAccounts} such ${phase.plan.totals.temporaryTokenAccounts === 1 ? 'account is' : 'accounts are'} opened and closed again in the same transaction, so ${phase.plan.totals.temporaryTokenAccounts === 1 ? 'its' : 'their'} rent comes straight back (your wallet needs up to ${sol(phase.plan.totals.temporaryRentLamports)} for a moment).`}
            </li>
            <li>Destinations: only this wallet’s own token accounts. Locked liquidity never moves; only accrued fees do.</li>
          </ul>
          {phase.plan.skipped.length > 0 && (
            <p className="zk-small zk-muted" data-testid={`${testId}-skipped`} style={{ margin: '0 0 6px' }}>
              Not included ({phase.plan.skipped.length}): {[...new Set(phase.plan.skipped.map(skipText))].join(' ')}
            </p>
          )}
          <details className="zk-small" data-testid={`${testId}-transactions`}>
            <summary>Transactions</summary>
            <ol>
              {phase.plan.batches.map((b) => (
                <li key={b.index}>
                  {b.keys.length} {b.keys.length === 1 ? 'claim' : 'claims'}: {b.keys.map((k) => phase.items.find((i) => i.key === k)?.label ?? k).join('; ')} · {b.tx.sizeBytes} bytes
                </li>
              ))}
            </ol>
          </details>
        </>
      }
      primary={{ label: running ? claimAllButtonLabel(phase.progress, walletName) : `Claim ${zec(totals.zecAtoms)}`, testId: `${testId}-confirm`, onClick: onConfirm, busy: running }}
      {...(running ? {} : { cancel: { testId: `${testId}-cancel`, onClick: onCancel, disabled: false } })}
      progress={
        running && (
          <p className="zk-small zk-claim-progress" role="status" data-testid={`${testId}-progress`}>
          {phase.progress === null
            ? 'Starting…'
            : phase.progress.step === 'preparing'
              ? `Re-reading the remaining claims from Solana…`
              : `Transaction ${phase.progress.transaction} of ${phase.progress.of} — ${phase.progress.step === 'signing' ? (phase.progress.signing === 'one-request' ? 'waiting for your wallet (several transactions in one request)…' : 'waiting for your wallet…') : phase.progress.step === 'sending' ? 'sending…' : phase.progress.step === 'confirming' ? 'waiting for finalization…' : 'done'}`}
        </p>
        )
      }
    />
  );
}

function ClaimAllPanel({
  section,
  title,
  items,
  loading,
  environment,
  wallet,
  onClaimed,
  usdRate = null,
}: {
  section: 'creator' | 'operator';
  title: string;
  items: readonly ClaimItem[];
  loading: boolean;
  environment: AppEnvironment;
  wallet: WalletController;
  onClaimed: () => void;
  usdRate?: UsdRate;
}) {
  const estimate = planClaimAll(items);
  const [phase, setPhase] = useState<Phase>({ step: 'idle' });
  const [error, setError] = useState<string | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const walletState = useSyncExternalStore(wallet.subscribe, wallet.getState, wallet.getState);
  const testId = `claim-all-${section}`;
  const statuses = phase.step === 'done' ? claimStatuses(phase.plan.batches.flatMap((b) => b.keys), phase.run) : null;
  const order = phase.step === 'done' ? phase.plan.batches.flatMap((b) => b.keys) : [];
  const planOrder = (key: string) => (order.includes(key) ? order.indexOf(key) : order.length);
  const retryItems = phase.step === 'done' ? estimate.items.filter((i) => phase.run.remainingKeys.includes(i.key)) : [];

  const review = async (targets: readonly ClaimItem[]) => {
    const signer = wallet.getSigner();
    if (signer === null) return;
    setError(null);
    setPhase({ step: 'preparing' });
    try {
      const plan = await prepareClaimBatches(createGraduationEnvironment(environment), claimRequests(targets), signer.address);
      setPhase(plan.totals.claims === 0 ? { step: 'idle' } : { step: 'review', plan, items: targets });
      if (plan.totals.claims === 0) setError(`Nothing to claim right now. ${plan.skipped.map(skipText).filter((t, i, a) => a.indexOf(t) === i).join(' ')}`.trim());
    } catch (e) {
      setError(describe(e));
      setPhase({ step: 'idle' });
    }
  };
  const start = async (plan: ClaimBatchPlan, targets: readonly ClaimItem[]) => {
    const signer = wallet.getSigner();
    if (signer === null) return;
    const connectedAs = signer.address;
    setPhase({ step: 'running', plan, items: targets, progress: null });
    try {
      const run = await runClaimBatches(createGraduationEnvironment(environment), plan, claimRequests(targets), signer, {
        onProgress: (progress) => setPhase({ step: 'running', plan, items: targets, progress }),
        stillConnected: () => wallet.getSigner()?.address === connectedAs,
      });
      if (run.stopped?.code === 'state-changed' && run.replan && run.replan.totals.claims > 0) {
        const keys = new Set(run.replan.batches.flatMap((b) => b.keys));
        setPhase({ step: 'review', plan: run.replan, items: targets.filter((i) => keys.has(i.key)), changed: { changes: run.changes ?? [], claimedBefore: run.claimedKeys.length, ...(run.replanReason ? { reason: run.replanReason } : {}) } });
      } else setPhase({ step: 'done', plan, run });
    } catch (e) {
      setError(describe(e));
      setPhase({ step: 'idle' });
    }
    onClaimed();
  };

  const recheck = async (plan: ClaimBatchPlan, run: ClaimRunResult) => {
    setError(null);
    setRechecking(true);
    try {
      setPhase({ step: 'done', plan, run: await recheckClaimRun(createGraduationEnvironment(environment), run) });
    } catch (e) {
      setError(describe(e));
    } finally {
      setRechecking(false);
      onClaimed();
    }
  };
  const uncertain = phase.step === 'done' && runHasUncertain(phase.run);

  const connected = walletState.status === 'connected' && wallet.getSigner() !== null;
  const t = phase.step === 'review' || phase.step === 'running' || phase.step === 'done' ? phase.plan.totals : null;
  return (
    <div className="zk-claim-all" data-testid={testId} data-count={estimate.count} data-estimated-transactions={estimate.estimatedTransactions} data-step={phase.step} data-transactions={t?.transactions ?? ''}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start', width: '100%' }}>
        <div>
          <p className="zk-small zk-muted" style={{ margin: 0 }}>{title}</p>
          <strong data-testid={`${testId}-total`}>{loading && estimate.count === 0 ? 'Loading…' : zec(estimate.totalZecAtoms)}</strong>
          {usdRate !== null && estimate.totalZecAtoms > 0n && (
            <span className="zk-small zk-muted" data-testid={`${testId}-usd`}>
              {usdRef(estimate.totalZecAtoms, usdRate)}
            </span>
          )}
          <p className="zk-small zk-muted" role="status" style={{ margin: '2px 0 0' }} data-testid={`${testId}-summary`}>
            {loading
              ? 'Reading fee rights…'
              : estimate.count === 0
                ? 'Nothing to claim right now.'
                : `${estimate.count} eligible ${estimate.count === 1 ? 'claim' : 'claims'} · estimated ${estimate.estimatedTransactions} ${estimate.estimatedTransactions === 1 ? 'transaction' : 'transactions'}`}
          </p>
          {estimate.count > 1 && <p className="zk-small zk-muted" style={{ margin: '2px 0 0' }}>Your wallet may ask once, or once per transaction, depending on the wallet.</p>}
        </div>
        {estimate.count > 0 && (phase.step === 'idle' || phase.step === 'preparing') && (
          <button className="zk-btn zk-btn-primary" data-testid={`${testId}-start`} disabled={!connected || loading || phase.step === 'preparing'} onClick={() => void review(estimate.items)}>
            {phase.step === 'preparing' ? 'Preparing from Solana…' : loading ? 'Reading every claim…' : 'Review Claim All'}
          </button>
        )}
      </div>
      {(phase.step === 'review' || phase.step === 'running') && (
        <ClaimAllBox testId={testId} phase={phase} walletName={wallet.getSigner()?.walletName ?? null} canSignTogether={wallet.getSigner()?.signTransactions !== undefined} usdRate={usdRate} onConfirm={() => phase.step === 'review' && void start(phase.plan, phase.items)} onCancel={() => setPhase({ step: 'idle' })} />
      )}
      {phase.step === 'done' && (
        <div style={{ width: '100%' }} data-testid={`${testId}-result`} data-claimed={phase.run.claimedKeys.length} data-remaining={phase.run.remainingKeys.length} data-stopped={phase.run.stopped?.code ?? ''}>
          <p className="zk-small" role="status" style={{ margin: '8px 0 4px' }}>
            {phase.run.claimedKeys.length} of {phase.plan.totals.claims} claimed
            {phase.run.outcomes.filter((o) => o.status === 'claimed').length > 0 ? ` in ${phase.run.outcomes.filter((o) => o.status === 'claimed').length} finalized ${phase.run.outcomes.filter((o) => o.status === 'claimed').length === 1 ? 'transaction' : 'transactions'}` : ''}.
            {phase.run.stopped ? ` Stopped: ${phase.run.stopped.message}` : ''} The list below was re-read from Solana.
          </p>
          <p className="zk-small zk-muted" data-testid={`${testId}-session-note`} style={{ margin: '0 0 4px' }}>
            This result is shown only on this page visit: it disappears when you reload or leave the page. zkfun keeps no claim history; what is still claimable is always read again from Solana.
          </p>
          {uncertain ? (
            <p className="zk-row" style={{ margin: '4px 0 0' }} data-testid={`${testId}-uncertain`}>
              <span className="zk-small">{SEND_UNCERTAIN_TEXT} No claim is offered again until its transaction is resolved.</span>
              <button className="zk-btn zk-btn-primary" data-testid={`${testId}-recheck`} disabled={rechecking} onClick={() => void recheck(phase.plan, phase.run)}>
                {rechecking ? 'Checking the network…' : 'Check again'}
              </button>
            </p>
          ) : (
            retryItems.length > 0 && (
              <button className="zk-btn zk-btn-primary" data-testid={`${testId}-retry`} onClick={() => void review(retryItems)}>
                Retry remaining ({retryItems.length})
              </button>
            )
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="zk-field-error" data-testid={`${testId}-error`} style={{ width: '100%' }}>
          {error}
        </p>
      )}
      {statuses && (
        <ul className="zk-small" data-testid={`${testId}-statuses`} style={{ width: '100%', margin: '6px 0 0', paddingLeft: 18 }}>
          {[...statuses].sort(([a], [b]) => planOrder(a) - planOrder(b)).map(([key, s]) => (
            <li key={key} data-testid="claim-status" data-claim={key} data-state={s.state}>
              {items.find((i) => i.key === key)?.label ?? key}: {STATUS_TEXT(s)}
              {s.state === 'claimed' && (
                <>
                  {' '}· signature{' '}
                  {environment.explorer ? <ExplorerLink explorer={environment.explorer} path={`/tx/${s.signature}`} label={shortSignature(s.signature)} /> : <code title={s.signature}>{shortSignature(s.signature)}</code>}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ClaimRow(props: Omit<ClaimRowViewProps, 'flow'> & { environment: AppEnvironment; wallet: WalletController; onClaimed: () => void }) {
  const { environment, wallet, onClaimed, item } = props;
  const flow = useClaimFlow({
    gate: item.gate,
    target: item.target,
    label: 'Accrued',
    accruedZecAtoms: item.accruedZecAtoms,
    environment,
    wallet,
    testId: item.target.kind === 'dbc-creator' ? 'positions-claim-dbc' : item.target.kind === 'dbc-partner' ? 'positions-claim-partner' : 'positions-claim-damm',
    onClaimed,
    kind: claimKind(item),
  });
  return <ClaimRowView {...props} flow={flow} />;
}

function claimKind(item: ClaimItem): string {
  const symbol = displayText(item.gate.record.record.metadata.symbol);
  const rest = item.label.startsWith(`${symbol} · `) ? item.label.slice(symbol.length + 3) : item.label;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

export type ClaimRowViewProps = {
  item: ClaimItem;
  flow: ClaimFlow;
  onRow: boolean;
  isOpen: boolean;
  onToggle: () => void;
  usdRate?: UsdRate;
  fetchData?: ArweaveDataFetcher;
  sendButton?: ReactNode;
  below?: ReactNode;
};

export function ClaimRowView({ item, flow, onRow, isOpen, onToggle, usdRate = null, fetchData, sendButton, below }: ClaimRowViewProps) {
  const meta = item.gate.record.record.metadata;
  const symbol = displayText(meta.symbol);
  const trigger = <ClaimTrigger flow={flow} />;
  return (
    <tbody className="zk-launch-group zk-earn-group">
      <tr className="zk-earn-row" data-testid="claim-item" data-claim={item.key} data-mint={item.gate.baseMint} data-state="pending">
        <td>
          <div className="zk-cell-token">
            {fetchData ? (
              <VerifiedTokenImage fetchData={fetchData} image={{ id: meta.imageId, sha256: meta.imageSha256, mime: meta.imageType }} alt="" symbol={displayText(meta.symbol)} size={32} />
            ) : (
              <span className="zk-img zk-img-empty" style={{ width: 32, height: 32 }} aria-hidden="true" data-image="pending" />
            )}
            <span>
              <TokenLink mint={item.gate.baseMint}>{displayText(meta.name)}</TokenLink> <span className="zk-symbol">{symbol}</span>
            </span>
          </div>
        </td>
        <td className="zk-check-detail" data-label="Earning from">{claimKind(item)}</td>
        <td className="zk-n zk-num" data-label="Claimable" title={usdRate !== null && item.accruedZecAtoms > 0n ? usdRef(item.accruedZecAtoms, usdRate).trim() : undefined}>
          {zec(item.accruedZecAtoms)}
        </td>
        <td>
          <div className="zk-row-actions" data-testid="claim-row-actions">
            {onRow && <div className="zk-claim-inline">{trigger}</div>}
            {sendButton}
            <button type="button" className="zk-btn-sm" data-testid="claim-details-toggle" aria-expanded={isOpen} onClick={onToggle}>
              {isOpen ? 'Hide details' : 'Details'}
            </button>
          </div>
        </td>
      </tr>
      {claimPanelVisible(flow) && (
        <tr className="zk-claim-review-row" data-testid="claim-review-row">
          <td colSpan={4} className="zk-claim-review-cell">
            <ClaimPanel flow={flow} usdRate={usdRate} />
          </td>
        </tr>
      )}
      <tr className="zk-launch-extra zk-earn-extra">
        <td colSpan={4}>
          {isOpen && (
            <div className="zk-check-body">
              <p className="zk-small" style={{ margin: '0 0 6px' }}>
                <TokenLink mint={item.gate.baseMint}>{displayText(item.gate.record.record.metadata.name)}</TokenLink>
                {item.facts && (
                  <span className="zk-muted" data-testid="claim-facts">
                    {' '}· pool <AddressText value={item.facts.pool} />
                    {item.facts.position && (
                      <>
                        {' '}· position <AddressText value={item.facts.position} /> · fee-right NFT held in this wallet’s token account <AddressText value={item.facts.nftAccount ?? ''} />
                        {item.facts.transferredIn ? ' (transferred to you)' : ''}
                      </>
                    )}
                    {item.facts.claimedToDateZecAtoms !== undefined && <> · claimed so far (on-chain total for this fee right, every holder): {zec(item.facts.claimedToDateZecAtoms)}</>}
                  </span>
                )}
              </p>
              {!onRow && trigger}
            </div>
          )}
          {below}
        </td>
      </tr>
    </tbody>
  );
}

function ClaimList({
  items,
  environment,
  wallet,
  onClaimed,
  testId,
  usdRate = null,
  rowAction,
  rowBelow,
  fetchData,
}: {
  items: readonly ClaimItem[];
  environment: AppEnvironment;
  wallet: WalletController;
  onClaimed: () => void;
  testId: string;
  usdRate?: UsdRate;
  rowAction?: (item: ClaimItem) => ReactNode;
  rowBelow?: (item: ClaimItem) => ReactNode;
  fetchData?: ArweaveDataFetcher;
}) {
  const [shown, setShown] = useState(CLAIM_LIST_PAGE);
  const claimShownOnRow = useRef(new Set<string>());
  const [openKeys, setOpenKeys] = useState<ReadonlySet<string>>(new Set());
  const toggleOpen = (key: string) => setOpenKeys((prev) => { const next = new Set(prev); if (!next.delete(key)) next.add(key); return next; });
  useEffect(() => setShown(CLAIM_LIST_PAGE), [items.length]);
  if (items.length === 0) return null;
  return (
    <>
      <div className="zk-table-wrap" style={{ marginTop: 12 }}>
        <table className="zk-market-table zk-launches-table zk-earn-table" data-testid={testId} data-count={items.length}>
          <thead>
            <tr>
              <th scope="col">Token</th>
              <th scope="col">Earning from</th>
              <th scope="col" className="zk-n">Claimable</th>
              <th scope="col"><span className="zk-sr-only">Actions</span></th>
            </tr>
          </thead>
          {items.slice(0, shown).map((item) => {
            if (item.accruedZecAtoms > 0n) claimShownOnRow.current.add(item.key);
            return (
              <ClaimRow
                key={item.key}
                item={item}
                onRow={claimShownOnRow.current.has(item.key)}
                isOpen={openKeys.has(item.key)}
                onToggle={() => toggleOpen(item.key)}
                environment={environment}
                wallet={wallet}
                onClaimed={onClaimed}
                usdRate={usdRate}
                fetchData={fetchData}
                sendButton={rowAction?.(item)}
                below={rowBelow?.(item)}
              />
            );
          })}
        </table>
      </div>
      {items.length > shown && (
        <button className="zk-btn-sm" data-testid={`${testId}-more`} onClick={() => setShown((n) => n + CLAIM_LIST_PAGE)}>
          Show {Math.min(CLAIM_LIST_PAGE, items.length - shown)} more of {items.length - shown}
        </button>
      )}
    </>
  );
}

export function EarningsTab({
  environment,
  wallet,
  owner,
  rights,
  creatorLoading,
  operatorLoading,
  creatorNotes,
  operatorNotes,
  creatorItems,
  operatorItems,
  isOperator,
  transferredOut,
  onClaimed,
  usdRate = null,
  fetchData,
}: {
  environment: AppEnvironment;
  wallet: WalletController;
  owner: Address;
  rights: ReturnType<typeof useAutoRefresh<WalletFeeRights>>;
  creatorLoading: boolean;
  operatorLoading: boolean;
  creatorNotes: readonly string[];
  operatorNotes: readonly string[];
  creatorItems: readonly ClaimItem[];
  operatorItems: readonly ClaimItem[];
  isOperator: boolean;
  transferredOut: readonly TransferredOut[] | null;
  onClaimed: () => void;
  usdRate?: UsdRate;
  fetchData?: ArweaveDataFetcher;
}) {
  const transferredIn = useMemo(() => (rights.value?.rights ?? []).filter((r) => r.role === 'holder'), [rights.value]);
  const sendable = useMemo(() => {
    const seen = new Set<string>();
    return (rights.value ? transferCandidates(rights.value, owner) : []).filter((r) => !seen.has(r.position) && !!seen.add(r.position));
  }, [rights.value, owner]);
  const sendableByPosition = useMemo(() => new Map(sendable.map((r) => [r.position as string, r])), [sendable]);
  const [sendOpen, setSendOpen] = useState<string | null>(null);
  const [splitOff, setSplitOff] = useState<ReadonlySet<string>>(new Set());
  const setSplit = useCallback((position: string, yes: boolean) => setSplitOff((s) => (s.has(position) === yes ? s : new Set(yes ? [...s, position] : [...s].filter((p) => p !== position)))), []);
  const [sendEligible, setSendEligible] = useState<ReadonlySet<string>>(new Set());
  const setEligible = useCallback((position: string, ok: boolean) => setSendEligible((s) => (s.has(position) === ok ? s : new Set(ok ? [...s, position] : [...s].filter((p) => p !== position)))), []);
  const positionOf = (item: ClaimItem): string | null => (item.section === 'creator' && item.target.kind === 'damm-position' ? item.target.position : null);
  useEffect(() => void clearExpiredFeeRightTransfers(), []);
  const shownCreatorItems = useMemo(() => creatorItems.map((i) => (i.target.kind === 'damm-position' && splitOff.has(i.target.position) ? { ...i, label: splitOffLabel(i.label) } : i)), [creatorItems, splitOff]);
  const [receipts, setReceipts] = useState<readonly Readonly<{ name: string; symbol: string; destination: Address; result: TransferResult }>[]>([]);
  return (
    <section className="zk-positions-section" aria-label="Claimable fees" data-testid="positions-earnings" data-coverage={rights.value?.coverage ?? ''} data-method={rights.value?.method ?? ''}>
      <h2 style={{ fontSize: 18, margin: '0 0 8px' }}>Creator earnings</h2>
      <ClaimAllPanel section="creator" title="Claimable now" items={creatorItems} loading={creatorLoading} environment={environment} wallet={wallet} onClaimed={onClaimed} usdRate={usdRate} />
      {creatorNotes.length > 0 && (
        <p className="zk-list-note" data-testid="claim-all-creator-notes">
          {creatorNotes.join(' ')}
        </p>
      )}
      {rights.error && !rights.value && (
        <p role="alert" className="zk-alert" data-testid="positions-rights-error">
          Graduated fee rights could not be read right now: {rights.error} <button onClick={rights.refresh}>Try again</button>
        </p>
      )}
      <ClaimList
        items={shownCreatorItems}
        environment={environment}
        wallet={wallet}
        onClaimed={onClaimed}
        testId="claim-list"
        usdRate={usdRate}
        fetchData={fetchData}
        rowAction={(item) => {
          const position = positionOf(item);
          if (position === null || !sendableByPosition.has(position) || !sendEligible.has(position)) return null;
          const open = sendOpen === position;
          return (
            <button type="button" className="zk-btn-sm zk-row-send" data-testid={`transfer-${position}-open`} aria-expanded={open} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setSendOpen(open ? null : position); }}>
              {open ? 'Close' : 'Send'}
            </button>
          );
        }}
        rowBelow={(item) => {
          const position = positionOf(item);
          const right = position === null ? undefined : sendableByPosition.get(position);
          if (position === null || right === undefined) return null;
          return (
            <TransferFeeRight
              key={`${owner}:${position}`}
              right={right}
              owner={owner}
              environment={environment}
              wallet={wallet}
              onChanged={onClaimed}
              onSent={(info) => setReceipts((list) => [...list, info])}
              usdText={(atoms) => usdRef(atoms, usdRate)}
              inline={{ open: sendOpen === position, onEligible: (ok) => setEligible(position, ok), onSplitOff: (yes) => setSplit(position, yes), onClose: () => setSendOpen((p) => (p === position ? null : p)) }}
            />
          );
        }}
      />
      {receipts.length > 0 && (
        <div data-testid="positions-send-fee-right" data-count={sendable.length}>
          <ul className="zk-small" data-testid="transfer-receipts" style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {receipts.map((x) => (
              <li key={x.result.signature} data-status={x.result.status}>
                {x.name} ({x.symbol}) fee right → <CopyAddress value={x.destination} />: {x.result.status === 'success' ? 'sent and finalized' : x.result.status === 'failed' ? 'failed, nothing moved' : x.result.status === 'expired' ? 'expired, nothing moved' : 'result not confirmed yet'}. Transaction <code data-testid="transfer-receipt-signature">{x.result.signature}</code>
              </li>
            ))}
          </ul>
        </div>
      )}
      {transferredIn.length > 0 && (
        <p className="zk-list-note" data-testid="positions-transferred-in" data-count={transferredIn.length}>
          {transferredIn.length} fee {transferredIn.length === 1 ? 'right was' : 'rights were'} transferred to this wallet ({transferredIn.map((r) => displayText(r.gate.record.record.metadata.symbol)).join(', ')}). The current holder of a fee-right NFT is the one who claims its fees.
        </p>
      )}
      {transferredOut !== null && transferredOut.length > 0 && (
        <div data-testid="positions-transferred-out" data-count={transferredOut.length}>
          <h3 style={{ fontSize: 15, margin: '14px 0 6px' }}>Fee rights of your launches held elsewhere</h3>
          <ul className="zk-small" style={{ margin: 0, paddingLeft: 18 }}>
            {transferredOut.map((t) => (
              <li key={t.nftMint} data-testid="transferred-out-row" data-mint={t.listing.mint}>
                <TokenLink mint={t.listing.mint}>{displayText(t.listing.gate.record.record.metadata.name)}</TokenLink>: the creator fee right is now held by {t.holder ? <CopyAddress value={t.holder} /> : 'an account that could not be found'}. This wallet can no longer claim its post-graduation fees; bonding-curve creator fees from before graduation are unaffected.
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="zk-list-note">
        Creators earn 0.30% of each bonding-curve trade and, after graduation, about 0.32% of each trade through a permanent fee right (80% of the pool’s trading fees; zkfun holds the other 20%). A fee right is an NFT: whoever holds it claims its fees, and it can be transferred. Fee rights earn fees; the locked principal can never be withdrawn. <a href="#/docs/fees">How fees work</a>
      </p>
      {rights.value && (rights.value.coverage !== 'complete' || rights.value.unverifiedPools > 0) && (
        <p className="zk-list-note" data-testid="positions-rights-coverage">
          {rights.value.coverage !== 'complete' ? `This RPC does not list wallet token accounts, so only fee rights in your standard accounts of ${rights.value.notes.length > 0 ? 'zkfun tokens known to this browser' : 'known zkfun tokens'} are shown; a fee right in another account may be missing. ` : ''}
          {rights.value.unverifiedPools > 0 ? `${rights.value.unverifiedPools} pool(s) could not be verified right now and are not shown.` : ''}
        </p>
      )}
      {(isOperator || operatorItems.length > 0) && (
        <section data-testid="positions-operator" style={{ marginTop: 22 }}>
          <h2 style={{ fontSize: 18, margin: '0 0 4px' }}>
            Operator fee rights {(environment.testNetwork && environment.developerTools?.operatorSectionTestLabel) || '(zkfun fee authority)'}
          </h2>
          <p className="zk-small zk-muted" style={{ margin: '0 0 8px' }}>
            This wallet is zkfun’s fee-claimer authority: zkfun’s 0.70% bonding-curve share and its 20% fee positions. These are operator revenue, not creator earnings, and are claimed separately.
          </p>
          <ClaimAllPanel section="operator" title="Operator claimable now" items={operatorItems} loading={operatorLoading} environment={environment} wallet={wallet} onClaimed={onClaimed} usdRate={usdRate} />
          {operatorNotes.length > 0 && (
            <p className="zk-list-note" data-testid="claim-all-operator-notes">
              {operatorNotes.join(' ')}
            </p>
          )}
          <ClaimList items={operatorItems} environment={environment} wallet={wallet} onClaimed={onClaimed} testId="operator-claim-list" usdRate={usdRate} fetchData={fetchData} />
        </section>
      )}
      <p className="zk-small zk-muted" data-testid="positions-owner-note" style={{ marginTop: 12 }}>
        Read for <CopyAddress value={owner} /> from finalized Solana state{rights.value ? ` (fee-right NFTs found ${rights.value.method === 'owner-index' ? 'through the provider’s list of this wallet’s token accounts' : rights.value.method === 'program-scan' ? 'by a full scan of token accounts' : 'by checking this wallet’s standard token accounts'})` : ''}.
      </p>
    </section>
  );
}
