import type { Address } from '@solana/kit';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { WRAPPED_ZEC_DECIMALS } from '../chain/constants';
import type { WalletFeeRight } from '../graduation/positions';
import {
  checkDestination,
  confirmTransfer,
  isCreatorFeeRightNft,
  prepareFeeRightTransfer,
  transferOnceLocked,
  TransferError,
  type SubmittedTransfer,
  type TransferPreview,
  type TransferResult,
} from '../graduation/transfer';
import { GraduationError, SEND_UNCERTAIN_TEXT, graduationFailureMessage } from '../graduation/tx';
import { BASE_TOKEN_DECIMALS } from '../launch/constants';
import { displayText } from '../launch/metadata';
import { formatTokenAmount } from '../trade/amount';
import type { WalletController } from '../wallet/wallet';
import { ClaimAction } from './ClaimAction';
import { createGraduationEnvironment, type AppEnvironment } from './environment';
import { createBrowserFeeRightTransferStore } from './pending-sends-storage';
import { AddressText, KeyValues, TokenLink } from './ui';

const describe = (e: unknown) => (e instanceof TransferError ? e.message : e instanceof GraduationError ? (e.code === 'blockhash-expired' ? e.message : `${e.message} [${e.code}]`) : e instanceof Error ? e.message : String(e));
const zec = (atoms: bigint) => `${formatTokenAmount(atoms, WRAPPED_ZEC_DECIMALS)} wrapped ZEC`;
const sharePercent = (ppm: bigint) => `about ${(Number(ppm) / 10_000).toFixed(2)}%`;
const sol = (lamports: bigint) => `${formatTokenAmount(lamports, 9)} SOL`;

export const SPLIT_OFF_NOTE = 'This is a separate part split off a fee right. It earns fees and you can claim them here. Only the original creator fee right can be sent from zkfun.';

type Step = 'idle' | 'form' | 'preparing' | 'review' | 'signing' | 'done';

export function TransferFeeRight({
  right,
  owner,
  environment,
  wallet,
  onChanged,
  onSent,
  usdText,
  inline,
}: {
  right: WalletFeeRight;
  owner: Address;
  environment: AppEnvironment;
  wallet: WalletController;
  onChanged: () => void;
  onSent?: (info: Readonly<{ name: string; symbol: string; destination: Address; result: TransferResult }>) => void;
  usdText?: (atoms: bigint) => string;
  inline?: Readonly<{ open: boolean; onEligible: (eligible: boolean) => void;  onSplitOff?: (splitOff: boolean) => void; onClose: () => void }>;
}) {
  const walletState = useSyncExternalStore(wallet.subscribe, wallet.getState, wallet.getState);
  const connectedAs: Address | null = walletState.status === 'connected' ? (walletState.connected?.accounts[0]?.address ?? null) : null;
  const [creatorNft, setCreatorNft] = useState<'checking' | 'yes' | 'no'>('checking');
  const [step, setStep] = useState<Step>('idle');
  const [destination, setDestination] = useState('');
  const [checkedAddress, setCheckedAddress] = useState(false);
  const [preview, setPreview] = useState<TransferPreview | null>(null);
  const [staleAfterClaim, setStaleAfterClaim] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Readonly<{ preview: TransferPreview; submitted: SubmittedTransfer }> | null>(null);
  const [result, setResult] = useState<TransferResult | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const testId = `transfer-${right.position}`;
  const symbol = displayText(right.gate.record.record.metadata.symbol);

  useEffect(() => {
    let cancelled = false;
    setCreatorNft('checking');
    isCreatorFeeRightNft(createGraduationEnvironment(environment), right.gate, right.nftMint).then(
      (yes) => !cancelled && setCreatorNft(yes ? 'yes' : 'no'),
      () => !cancelled && setCreatorNft('no'),
    );
    return () => {
      cancelled = true;
    };
  }, [right.nftMint, right.gate, environment]);

  const eligible = creatorNft === 'yes' && connectedAs === owner;
  const onEligibleRef = useRef(inline?.onEligible);
  onEligibleRef.current = inline?.onEligible;
  useEffect(() => {
    onEligibleRef.current?.(eligible);
    return () => onEligibleRef.current?.(false);
  }, [eligible]);
  const onSplitOffRef = useRef(inline?.onSplitOff);
  onSplitOffRef.current = inline?.onSplitOff;
  const splitOff = creatorNft === 'no';
  useEffect(() => {
    onSplitOffRef.current?.(splitOff);
    return () => onSplitOffRef.current?.(false);
  }, [splitOff]);
  const open = inline?.open ?? true;
  const onClose = inline?.onClose;
  useEffect(() => {
    if (inline !== undefined && open && step === 'idle') setStep('form');
  }, [inline !== undefined, open, step]);
  if (inline !== undefined && splitOff) {
    return (
      <p className="zk-small zk-muted zk-split-note" data-testid={`${testId}-split-note`}>
        {SPLIT_OFF_NOTE}
      </p>
    );
  }
  if (!eligible || !open) return null;

  const live = checkDestination(destination, owner, [right.nftMint, right.position, right.nftAccount, right.baseMint, right.dammPool]);
  const finish = (confirmed: TransferResult, p: TransferPreview, s: SubmittedTransfer) => {
    setResult(confirmed);
    setSent(confirmed.status === 'unknown' ? { preview: p, submitted: s } : null);
    setChecking(null);
    setStep('done');
    onSent?.({ name: displayText(right.gate.record.record.metadata.name), symbol, destination: p.intent.destination, result: confirmed });
    onChanged();
  };

  const prepare = async () => {
    setError(null);
    setStep('preparing');
    setCheckedAddress(false);
    setStaleAfterClaim(false);
    try {
      setPreview(await prepareFeeRightTransfer(createGraduationEnvironment(environment), right.gate, right.nftMint, owner, destination, { pendingStore: createBrowserFeeRightTransferStore() }));
      setStep('review');
    } catch (e) {
      setError(describe(e));
      setStep('form');
    }
  };

  const send = async () => {
    const signer = wallet.getSigner();
    if (preview === null || signer === null || !checkedAddress || staleAfterClaim) return;
    setError(null);
    setStep('signing');
    const reviewed = preview;
    let submittedOnce: SubmittedTransfer | null = null;
    try {
      const env = createGraduationEnvironment(environment);
      const { submitted, result: confirmed } = await transferOnceLocked(env, reviewed, signer, {
        pendingStore: createBrowserFeeRightTransferStore(),
        onSubmitted: (s) => {
          submittedOnce = s;
          setSent({ preview: reviewed, submitted: s });
          if (s.sendUncertain) setChecking(SEND_UNCERTAIN_TEXT);
        },
      });
      finish(confirmed, reviewed, submitted);
    } catch (e) {
      setError(describe(e));
      setChecking(null);
      if (submittedOnce !== null) setStep('done');
      else if (e instanceof GraduationError && e.code === 'blockhash-expired') {
        setPreview(null);
        setCheckedAddress(false);
        setStaleAfterClaim(false);
        setStep('form');
      } else setStep('review');
    }
  };

  const checkAgain = async () => {
    if (sent === null) return;
    setError(null);
    setChecking('Checking the network…');
    try {
      finish(await confirmTransfer(createGraduationEnvironment(environment), sent.preview, sent.submitted, { pendingStore: createBrowserFeeRightTransferStore() }), sent.preview, sent.submitted);
    } catch (e) {
      setError(describe(e));
      setChecking(null);
    }
  };

  const reset = () => {
    setPreview(null);
    setCheckedAddress(false);
    setStaleAfterClaim(false);
    setError(null);
    setStep('form');
  };

  const pendingNow = preview?.pendingZecAtoms ?? 0n;
  return (
    <div className="zk-transfer" data-testid={testId} data-step={step} data-result={result?.status ?? ''}>
      <p className="zk-small" style={{ margin: '0 0 6px' }}>
        <TokenLink mint={right.baseMint}>{displayText(right.gate.record.record.metadata.name)}</TokenLink> ({symbol}): you hold this launch’s post-graduation creator fee right.
      </p>
      {step === 'idle' && inline === undefined && (
        <button className="zk-btn-sm" data-testid={`${testId}-open`} onClick={() => setStep('form')}>
          Send fee right
        </button>
      )}
      {(step === 'form' || step === 'preparing') && (
        <div data-testid={`${testId}-form`}>
          <label className="zk-small" htmlFor={`${testId}-destination`} style={{ display: 'block', margin: '0 0 4px' }}>
            Destination wallet address (type or paste it; zkfun never fills this in for you)
          </label>
          <input
            id={`${testId}-destination`}
            className="zk-transfer-input"
            data-testid={`${testId}-destination`}
            type="text"
            inputMode="text"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={destination}
            disabled={step === 'preparing'}
            placeholder="Wallet address"
            onInput={(e) => setDestination((e.target as HTMLInputElement).value)}
          />
          {destination.trim() !== '' && !live.ok && (
            <p role="alert" className="zk-field-error" data-testid={`${testId}-destination-error`}>
              {live.message}
            </p>
          )}
          <p className="zk-row" style={{ marginTop: 8 }}>
            <button className="zk-btn zk-btn-primary" data-testid={`${testId}-review-button`} disabled={!live.ok || step === 'preparing'} onClick={() => void prepare()}>
              {step === 'preparing' ? 'Checking the chain…' : 'Review'}
            </button>
            <button className="zk-btn-sm" data-testid={`${testId}-cancel`} disabled={step === 'preparing'} onClick={() => { setStep('idle'); setDestination(''); setError(null); onClose?.(); }}>
              Cancel
            </button>
          </p>
        </div>
      )}
      {preview && (step === 'review' || step === 'signing') && (
        <div className="zk-review" data-testid={`${testId}-review`}>
          <p style={{ margin: '0 0 6px' }}>
            <strong>You are sending this launch’s creator fee right to another wallet.</strong>
          </p>
          <ul className="zk-small" style={{ margin: '0 0 8px', paddingLeft: 18 }}>
            <li data-testid={`${testId}-what-moves`}>
              <strong>What moves:</strong> the right to claim this token’s post-graduation creator fees: the fees of this position (80% of the migrated liquidity; {sharePercent(right.poolSharePpm)} of the pool now), all future fees, and the fees accrued but not yet claimed right now:{' '}
              <strong data-testid={`${testId}-pending`}>{zec(preview.pendingZecAtoms)}</strong>
              {usdText && preview.pendingZecAtoms > 0n ? usdText(preview.pendingZecAtoms) : ''}
              {preview.pendingBaseAtoms > 0n ? ` and ${formatTokenAmount(preview.pendingBaseAtoms, BASE_TOKEN_DECIMALS)} ${symbol}` : ''}. After the send, only the new holder can claim them; you can no longer claim.
            </li>
            <li data-testid={`${testId}-what-stays`}>
              <strong>What does not move:</strong> the locked liquidity stays permanently locked and nobody can withdraw it. zkfun’s own 20% fee position is not affected.{right.role === 'creator' ? ' Your bonding-curve creator fees from before graduation stay with you.' : ''}
            </li>
            <li data-testid={`${testId}-irreversible`}>
              <strong>It cannot be undone by zkfun.</strong> Only the new holder can send it on or back. If the address is wrong or not under your control, the fee right and its future fees are gone.
            </li>
          </ul>
          <KeyValues
            testId={`${testId}-facts`}
            items={[
              ['Destination wallet', <AddressText value={preview.intent.destination} full testId={`${testId}-review-destination`} />],
              ['Moves from', <span>your token account <AddressText value={preview.intent.sourceAccount} /></span>],
              ['Network cost', <span data-testid={`${testId}-cost`}>{preview.networkFeeLamports === null ? 'network fee (not available now)' : `${sol(preview.networkFeeLamports)} network and priority fee`}{preview.createsDestinationAccount ? ` plus a ${sol(preview.depositLamports)} deposit that you pay to open the destination’s token account (the destination wallet has none for this fee right yet; the deposit stays in that account)` : '. The destination already has its token account, so no deposit is needed'}.</span>],
            ]}
          />
          {pendingNow > 0n && (
            <div className="zk-alert zk-small" data-testid={`${testId}-claim-first-note`} style={{ margin: '8px 0' }}>
              <strong>Recommended: claim first.</strong> There are {zec(pendingNow)} unclaimed fees. They will go to the new holder if you send now. Claim them to your own wallet first, then review again.
              <ClaimAction
                gate={right.gate}
                target={{ kind: 'damm-position', position: right.position, nftAccount: right.nftAccount }}
                label="Accrued"
                accruedZecAtoms={pendingNow}
                environment={environment}
                wallet={wallet}
                testId={`${testId}-claim-first`}
                onClaimed={() => {
                  setStaleAfterClaim(true);
                  onChanged();
                }}
              />
            </div>
          )}
          {staleAfterClaim && (
            <p className="zk-small" role="status" data-testid={`${testId}-stale`}>
              Fees changed after your claim. Review again before sending.
            </p>
          )}
          <details className="zk-small">
            <summary>Technical transaction details</summary>
            <ul>
              {preview.summary.instructions.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          </details>
          <label className="zk-small" style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '8px 0' }}>
            <input type="checkbox" data-testid={`${testId}-confirm`} checked={checkedAddress} disabled={step === 'signing'} onChange={(e) => setCheckedAddress((e.target as HTMLInputElement).checked)} /> I checked the address
          </label>
          <p className="zk-row" style={{ marginTop: 8 }}>
            <button className="zk-btn zk-btn-primary" data-testid={`${testId}-send`} disabled={!checkedAddress || step === 'signing' || staleAfterClaim || sent !== null} onClick={() => void send()}>
              {step === 'signing' ? 'Waiting for finalization…' : 'Send fee right'}
            </button>
            <button className="zk-btn-sm" data-testid={`${testId}-back`} disabled={step === 'signing'} onClick={reset}>
              {staleAfterClaim ? 'Review again' : 'Change address'}
            </button>
            <button className="zk-btn-sm" data-testid={`${testId}-cancel-review`} disabled={step === 'signing'} onClick={() => { reset(); setStep('idle'); setDestination(''); onClose?.(); }}>
              Cancel
            </button>
          </p>
        </div>
      )}
      {result && (
        <p className="zk-small" role="status" data-testid={`${testId}-result`}>
          {result.status === 'success'
            ? `Sent (finalized, slot ${result.slot.toString()}). Transaction ${result.signature}. ${result.newHolderVerified ? 'The destination now holds the fee right. ' : ''}It disappears from this wallet’s list when the page refreshes and is shown under “Fee rights of your launches held elsewhere”.`
            : result.status === 'failed'
              ? `The send failed: ${graduationFailureMessage(result.code)} Nothing moved. Transaction ${result.signature}.`
              : result.status === 'expired'
                ? `The transaction expired without landing; the fee right did not move. Transaction ${result.signature}.`
                : `${SEND_UNCERTAIN_TEXT} The final result of ${result.signature} is not confirmed yet; zkfun will not send this fee right again until it is.`}
        </p>
      )}
      {checking && (
        <p className="zk-small" role="status" data-testid={`${testId}-checking`}>
          {checking}
        </p>
      )}
      {sent && checking === null && (
        <button className="zk-btn-sm" data-testid={`${testId}-recheck`} onClick={() => void checkAgain()}>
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
