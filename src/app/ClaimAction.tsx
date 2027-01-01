import { scrubKitWording } from '../chain/rpc-plain-error';
import type { Address } from '@solana/kit';
import { useState, useSyncExternalStore, type ReactNode } from 'react';

import { WRAPPED_ZEC_DECIMALS } from '../chain/constants';
import { confirmClaim, prepareClaim, type ClaimPreview, type ClaimResult, type ClaimTarget, type SubmittedClaim } from '../graduation/claim';
import { claimOnceLocked } from '../graduation/claim-lock';
import { GraduationError, SEND_UNCERTAIN_TEXT, graduationFailureMessage } from '../graduation/tx';
import { displayText } from '../launch/metadata';
import { formatTokenAmount } from '../trade/amount';
import type { OfficialTradeGate } from '../trade/gate';
import type { WalletController } from '../wallet/wallet';
import { createGraduationEnvironment, type AppEnvironment } from './environment';
import { ClaimReviewBox } from './ClaimReviewBox';
import { CLAIM_TOKEN_ACCOUNT_RENT_LAMPORTS } from '../graduation/claim-batch';
import { signingLabel, successLine, transactionsText, type ClaimLine } from './claim-review-model';
import { ExplorerLink } from './MarketPanels';
import { AddressText, KeyValues } from './ui';
import type { UsdRate } from './zec-usd';
import type { UserRpc } from '../chain/rpc-routing';

const describe = (e: unknown) => scrubKitWording((e instanceof GraduationError ? (e.code === 'blockhash-expired' ? e.message : `${e.message} [${e.code}]`) : e instanceof Error ? e.message : String(e)));
const zec = (atoms: bigint) => `${formatTokenAmount(atoms, WRAPPED_ZEC_DECIMALS)} wrapped ZEC`;
const sol = (lamports: bigint) => `${formatTokenAmount(lamports, 9)} SOL`;

export type ClaimFlowOptions = Readonly<{
  gate: OfficialTradeGate;
  target: ClaimTarget;
  label: string;
  accruedZecAtoms: bigint;
  environment: AppEnvironment;
  wallet: WalletController;
  userRpc?: UserRpc;
  testId: string;
  onClaimed?: () => void;
  kind?: string;
}>;

export function useClaimFlow({ gate, target, label, accruedZecAtoms, environment, wallet, userRpc, testId, onClaimed, kind }: ClaimFlowOptions) {
  const walletState = useSyncExternalStore(wallet.subscribe, wallet.getState, wallet.getState);
  const owner: Address | null = walletState.status === 'connected' ? (walletState.connected?.accounts[0]?.address ?? null) : null;
  const [step, setStep] = useState<'idle' | 'preparing' | 'review' | 'signing' | 'done'>('idle');
  const [preview, setPreview] = useState<ClaimPreview | null>(null);
  const [result, setResult] = useState<ClaimResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Readonly<{ preview: ClaimPreview; submitted: SubmittedClaim }> | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<ClaimPreview | null>(null);
  const [walletName, setWalletName] = useState<string | null>(null);

  const follow = async (p: ClaimPreview, submitted: SubmittedClaim) => {
    const confirmed = await confirmClaim(createGraduationEnvironment(environment, userRpc), p, submitted);
    setResult(confirmed);
    setWaiting(null);
    setPending(confirmed.status === 'unknown' ? { preview: p, submitted } : null);
    setChecking(null);
    onClaimed?.();
  };
  const checkAgain = async () => {
    if (pending === null) return;
    setError(null);
    setChecking('Checking the network…');
    try {
      await follow(pending.preview, pending.submitted);
    } catch (e) {
      setError(describe(e));
      setChecking(null);
    }
  };

  const prepare = async () => {
    if (owner === null) return;
    setError(null);
    setResult(null);
    setStep('preparing');
    try {
      setPreview(await prepareClaim(createGraduationEnvironment(environment, userRpc), gate, target, owner));
      setStep('review');
    } catch (e) {
      setError(describe(e));
      setStep('idle');
    }
  };
  const sign = async () => {
    const signer = wallet.getSigner();
    if (preview === null || signer === null) return;
    setError(null);
    setWalletName(signer.walletName);
    setStep('signing');
    const sent = preview;
    try {
      const env = createGraduationEnvironment(environment, userRpc);
      const { submitted, result: confirmed } = await claimOnceLocked(env, sent, signer, {
        onSubmitted: (submitted) => {
          if (submitted.sendUncertain) setChecking(SEND_UNCERTAIN_TEXT);
          setPending({ preview: sent, submitted });
          setPreview(null);
          setWaiting(sent);
          setStep('done');
        },
      });
      setResult(confirmed);
      setWaiting(null);
      setPending(confirmed.status === 'unknown' ? { preview: sent, submitted } : null);
      setChecking(null);
      onClaimed?.();
    } catch (e) {
      setError(describe(e));
      setChecking(null);
      if (e instanceof GraduationError && e.code === 'claimed-elsewhere') {
        setPreview(null);
        setStep('idle');
        onClaimed?.();
      } else if (e instanceof GraduationError && e.code === 'blockhash-expired') {
        setPreview(null);
        setStep('idle');
      } else setStep((current) => (current === 'done' ? 'done' : 'review'));
    }
  };
  const cancel = () => {
    setPreview(null);
    setStep('idle');
  };

  return { testId, label, kind: kind ?? label, gate, accruedZecAtoms, environment, owner, step, preview, waiting, result, error, pending, checking, walletName: walletName ?? (walletState.status === 'connected' ? (walletState.connected?.walletName ?? null) : null), prepare, sign, cancel, checkAgain };
}
export type ClaimFlow = ReturnType<typeof useClaimFlow>;

export const claimPanelVisible = (f: Pick<ClaimFlow, 'preview' | 'step' | 'waiting' | 'result' | 'error' | 'pending' | 'checking'>): boolean =>
  (f.preview !== null && (f.step === 'review' || f.step === 'signing')) || f.waiting !== null || f.result !== null || f.error !== null || f.pending !== null || f.checking !== null;

export const claimLine = (f: Pick<ClaimFlow, 'gate' | 'testId'>, atoms: bigint): ClaimLine => {
  const meta = f.gate.record.record.metadata;
  return { key: f.testId, name: displayText(meta.name), symbol: displayText(meta.symbol), atoms };
};

export function ClaimTrigger({ flow, children }: { flow: ClaimFlow; children?: ReactNode }) {
  const { testId, step, owner, accruedZecAtoms, pending, checking } = flow;
  return (
    <div data-testid={testId} data-step={step} data-result={flow.result?.status ?? ''}>
      <p className="zk-small zk-claim-accrued">
        {flow.label}: <strong data-testid={`${testId}-accrued`}>{zec(accruedZecAtoms)}</strong> accrued, unclaimed
      </p>
      {owner === null ? (
        <p className="zk-small zk-muted">Connect the wallet that holds this fee right to claim.</p>
      ) : (
        step !== 'review' &&
        step !== 'signing' && (
          <button className="zk-btn-sm" data-testid={`${testId}-prepare`} disabled={step === 'preparing' || accruedZecAtoms === 0n || pending !== null || checking !== null} onClick={() => void flow.prepare()}>
            {step === 'preparing' ? 'Preparing claim…' : accruedZecAtoms === 0n ? 'Nothing to claim' : 'Review claim'}
          </button>
        )
      )}
      {children}
    </div>
  );
}

export function ClaimPanel({ flow, usdRate = null }: { flow: ClaimFlow; usdRate?: UsdRate }) {
  const { testId, preview, waiting, result, error, pending, checking, step } = flow;
  const shown = preview !== null && (step === 'review' || step === 'signing') ? preview : waiting;
  const stage: 'review' | 'wallet' | 'network' = waiting !== null && preview === null ? 'network' : step === 'signing' ? 'wallet' : 'review';
  const explorer = flow.environment.explorer ?? null;
  const done = result?.status === 'success' ? successLine(result.claimedZecAtoms, usdRate, result.signature) : null;
  return (
    <div className="zk-claim-panel" data-testid={`${testId}-panel`}>
      {shown && (
        <ClaimReviewBox
          testId={`${testId}-review`}
          stage={stage}
          lines={[claimLine(flow, shown.summary.zecAtoms)]}
          totalAtoms={shown.summary.zecAtoms}
          approximate={shown.summary.kind === 'damm-position'}
          usdRate={usdRate}
          amountTestId={`${testId}-review-amount`}
          wallet={shown.summary.claimer}
          networkCost={`${shown.networkFeeLamports === null ? 'a small network fee' : sol(shown.networkFeeLamports)}${shown.summary.createsTokenAccounts > 0 ? ` plus a ${sol(BigInt(shown.summary.createsTokenAccounts) * CLAIM_TOKEN_ACCOUNT_RENT_LAMPORTS)} token-account deposit (see Details)` : ''}`}
          transactions={transactionsText(1, false, flow.walletName)}
          details={
            <>
              <KeyValues
                items={[
                  ['What', flow.kind],
                  ['You receive', `${shown.summary.kind === 'damm-position' ? 'about ' : ''}${zec(shown.summary.zecAtoms).replace(' wrapped ZEC', ' ZEC')}${shown.summary.kind === 'damm-position' ? ' (a fee position pays everything accrued at signing, which can be a little more)' : ''}`],
                  ['Destination', <span>your wrapped ZEC account <AddressText value={shown.summary.destination} /> (owned by the claiming wallet; no other recipient is possible)</span>],
                  ['Principal', 'Unchanged. Locked liquidity stays permanently locked; only accrued fees move.'],
                  ['Network cost', `${shown.networkFeeLamports === null ? 'network fee' : sol(shown.networkFeeLamports)}${shown.summary.createsTokenAccounts > 0 ? ` plus a ${sol(BigInt(shown.summary.createsTokenAccounts) * CLAIM_TOKEN_ACCOUNT_RENT_LAMPORTS)} deposit (Solana rent) for ${shown.summary.createsTokenAccounts} new token account(s), paid in SOL and kept in that account` : ''}${shown.summary.temporaryTokenAccounts > 0 ? `. Meteora also needs an account for the launched token even though no token fees are paid: it is opened and closed again in this transaction, so its rent (about ${sol(BigInt(shown.summary.temporaryTokenAccounts) * CLAIM_TOKEN_ACCOUNT_RENT_LAMPORTS)}) comes straight back` : ''}`],
                ]}
              />
              <p className="zk-small zk-claim-steps-title">Transaction steps</p>
              <ul>
                {shown.summary.instructions.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
            </>
          }
          primary={{ label: stage === 'review' ? `Claim ${zec(shown.summary.zecAtoms).replace(' wrapped ZEC', ' ZEC')}` : signingLabel(stage, flow.walletName), testId: `${testId}-sign`, onClick: () => void flow.sign(), busy: stage !== 'review' }}
          {...(stage === 'review' ? { cancel: { testId: `${testId}-cancel`, onClick: flow.cancel, disabled: false } } : {})}
        />
      )}
      {result && (
        <p className="zk-small zk-claim-result" role="status" data-testid={`${testId}-result`} data-status={result.status}>
          {done !== null && result.status === 'success' ? (
            <>
              <strong>{done.text}</strong>{' '}
              {explorer ? <ExplorerLink explorer={explorer} path={`/tx/${done.signature}`} label={done.short} testId={`${testId}-signature`} /> : <code title={done.signature} data-testid={`${testId}-signature`}>{done.short}</code>}
              <span className="zk-muted">
                {' '}Finalized at slot {result.slot.toString()}.{result.lockedLiquidityAfter !== null ? ' Locked liquidity unchanged.' : ''}
              </span>
            </>
          ) : result.status === 'failed' ? (
            `Claim failed: ${graduationFailureMessage(result.code)}`
          ) : result.status === 'expired' ? (
            'The claim transaction expired without landing; nothing was claimed.'
          ) : result.status === 'unknown' ? (
            `${SEND_UNCERTAIN_TEXT} The final result of ${result.signature} is not confirmed yet; zkfun will not send this claim again until it is.`
          ) : null}
        </p>
      )}
      {checking && (
        <p className="zk-small" role="status" data-testid={`${testId}-checking`}>
          {checking}
        </p>
      )}
      {pending && checking === null && (
        <button className="zk-btn-sm" data-testid={`${testId}-recheck`} onClick={() => void flow.checkAgain()}>
          Check again
        </button>
      )}
      {error && (
        <p role="alert" className="zk-field-error" data-testid={`${testId}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

export function ClaimAction(props: ClaimFlowOptions & { usdRate?: UsdRate }) {
  const { usdRate = null, ...options } = props;
  const flow = useClaimFlow(options);
  return (
    <ClaimTrigger flow={flow}>
      <ClaimPanel flow={flow} usdRate={usdRate} />
    </ClaimTrigger>
  );
}
