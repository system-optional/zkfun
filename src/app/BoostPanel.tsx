import { scrubKitWording } from '../chain/rpc-plain-error';
import type { Address } from '@solana/kit';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { boostAvailable, formatDuration, formatSol, offeredTiers, BOOST_PLACEMENT_TEXT } from '../boost/config';
import { BOOST_ANY_WALLET_MESSAGE, BOOST_ORGANIC_NOTE, BoostError, checkPendingBoost, prepareBoost, sendBoost, type BoostPreview } from '../boost/flow';
import { activeBoosts, pendingBoost, type BoostPayment } from '../boost/payment';
import { pendingSendsOf } from '../chain/pending-sends';
import type { UserRpc } from '../chain/rpc-routing';
import type { OfficialTradeGate } from '../trade/gate';
import type { WalletController } from '../wallet/wallet';
import { feedEndCheck, remainingText, useBoostFeed } from './boosts';
import { createBoostEnvironment, type AppEnvironment } from './environment';
import { ExplorerLink } from './MarketPanels';
import { useSendReadiness } from './pending-sends-storage';
import { useNowSeconds } from './refresh';
import { routeQuery, tokenHref } from './route';
import { AddressText, KeyValues, PendingStorageBlocked } from './ui';

const PLAIN = new Set(['pending-state-unsaved', 'send-in-progress', 'send-lock-unavailable', 'boost-uncertain', 'boost-changed', 'boost-pending', 'blockhash-expired', 'send-rejected']);
const describe = (e: unknown) => scrubKitWording((e instanceof BoostError ? (PLAIN.has(e.code) ? e.message : `${e.message} [${e.code}]`) : e instanceof Error ? e.message : String(e)));
const at = (unix: number, seconds = false) => new Date(unix * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: seconds ? 'medium' : 'short' });

export const TOKEN_BOOST_SECTION_ID = 'token-boost';
const OPEN_EVENT = 'zkfun:open-boost';

export function BoostShortcut({ environment }: { environment: AppEnvironment | null }) {
  if (environment === null || !boostAvailable(environment.boost)) return null;
  return (
    <button
      type="button"
      className="zk-btn zk-btn-primary zk-boost-shortcut"
      data-testid="token-boost-shortcut"
      onClick={() => {
        window.dispatchEvent(new Event(OPEN_EVENT));
        document.getElementById(TOKEN_BOOST_SECTION_ID)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }}
    >
      Boost
    </button>
  );
}

export function BoostLaunchLink({ environment, mint }: { environment: AppEnvironment; mint: Address }) {
  if (!boostAvailable(environment.boost)) return null;
  return (
    <a href={`${tokenHref(mint)}?section=boost`} data-testid="launches-boost">
      Boost
    </a>
  );
}

export function BoostPanel({ gate, environment, wallet, userRpc }: { gate: OfficialTradeGate; environment: AppEnvironment; wallet: WalletController; userRpc?: UserRpc }) {
  const available = boostAvailable(environment.boost);
  const env = useMemo(() => createBoostEnvironment(environment, userRpc), [environment, userRpc]);
  const walletState = useSyncExternalStore(wallet.subscribe, wallet.getState);
  const connected = walletState.status === 'connected' ? (walletState.connected?.accounts[0]?.address ?? null) : null;
  const feed = useBoostFeed(environment);
  const [own, setOwn] = useState<readonly BoostPayment[]>([]);
  const now = useNowSeconds();
  const buffer = environment.boost?.activationBufferSeconds ?? 0;
  const readAt = feed.readAt;
  const active = useMemo(
    () => (available ? (activeBoosts([...feed.payments, ...own], (m) => m === gate.baseMint, now, buffer, feedEndCheck({ readAt }))[0] ?? null) : null),
    [available, feed.payments, own, gate.baseMint, now, buffer, readAt],
  );
  const pending = useMemo(
    () => (available && active === null ? pendingBoost([...feed.payments, ...own], gate.baseMint, now, buffer) : null),
    [available, active, feed.payments, own, gate.baseMint, now, buffer],
  );
  const scheduledUntil = active?.until ?? pending?.until ?? null;
  const detailsRef = useRef<HTMLDetailsElement | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!available) return;
    const open = () => {
      if (detailsRef.current) detailsRef.current.open = true;
    };
    window.addEventListener(OPEN_EVENT, open);
    if (routeQuery(location.hash).get('section') === 'boost') {
      open();
      requestAnimationFrame(() => sectionRef.current?.scrollIntoView({ block: 'start' }));
    }
    return () => window.removeEventListener(OPEN_EVENT, open);
  }, [available]);
  if (!available) return null;
  return (
    <section ref={sectionRef} id={TOKEN_BOOST_SECTION_ID} className="zk-section zk-boost-panel" aria-label="Boost" data-testid="token-boost" data-active={active ? 'true' : 'false'}>
      {pending && (
        <p className="zk-small" data-testid="token-boost-activating" data-since={pending.since} data-until={pending.until}>
          <span className="zk-boosted-tag">Boosted</span> Payment confirmed. The boost starts showing at {at(pending.since, true)} (in {remainingText(pending.since, now).replace(' left', '')}) and runs until{' '}
          {at(pending.until, true)}. The short activation period lets every browser find the payment, so it does not use up the paid time.
        </p>
      )}
      {active && (
        <p className="zk-small" data-testid="token-boost-status" data-until={active.until}>
          <span className="zk-boosted-tag">Boosted</span> Paid placement until {at(active.until)} ({remainingText(active.until, now)}). Does not affect organic rankings.{' '}
          <a href="#/docs/boosting">How boosting works</a>
        </p>
      )}
      {feed.state === 'scanned' && !feed.complete && (
        <p className="zk-small zk-muted" data-testid="token-boost-incomplete">
          Boost payment history is still being read: this token's boost may run later than shown.
        </p>
      )}
      <details className="zk-collapse" data-testid="boost-buy" ref={detailsRef}>
        <summary>{scheduledUntil !== null ? 'Boost this token: add more time' : 'Boost this token'}</summary>
        <div className="zk-collapse-body">
          {connected === null ? (
            <p className="zk-small" data-testid="boost-connect">
              Connect a wallet to boost this token. {BOOST_ANY_WALLET_MESSAGE}
            </p>
          ) : (
            <BuyBoost
              key={connected}
              gate={gate}
              environment={environment}
              env={env}
              wallet={wallet}
              payer={connected}
              activeUntil={scheduledUntil}
              now={now}
              onPaid={(payment) => {
                setOwn((list) => [...list, payment]);
                feed.refresh();
              }}
              openPanel={() => {
                if (detailsRef.current) detailsRef.current.open = true;
              }}
            />
          )}
        </div>
      </details>
    </section>
  );
}

function BuyBoost({
  gate,
  environment,
  env,
  wallet,
  payer,
  activeUntil,
  now,
  onPaid,
  openPanel,
}: {
  gate: OfficialTradeGate;
  environment: AppEnvironment;
  env: ReturnType<typeof createBoostEnvironment>;
  wallet: WalletController;
  payer: Address;
  activeUntil: number | null;
  now: number;
  onPaid: (payment: BoostPayment) => void;
  openPanel: () => void;
}) {
  const config = environment.boost!;
  const offered = offeredTiers(config);
  const [tierId, setTierId] = useState(offered[0]?.id ?? '');
  const [preview, setPreview] = useState<BoostPreview | null>(null);
  const [busy, setBusy] = useState('');
  const [phase, setPhase] = useState<'idle' | 'wallet' | 'network'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<BoostPayment | null>(null);
  const [uncertain, setUncertain] = useState<string | null>(null);
  const readiness = useSendReadiness(env, pendingSendsOf(env));
  const sendOk = readiness === 'ok';

  const check = async () => {
    const r = await checkPendingBoost(env, payer, gate.baseMint);
    if (r.status === 'unknown') {
      setUncertain(r.signature);
      openPanel();
    } else if (r.status === 'busy') setUncertain('another tab');
    else {
      setUncertain(null);
      if (r.status === 'landed') {
        setDone(r.payment);
        onPaid(r.payment);
        openPanel();
      }
    }
  };
  useEffect(() => {
    void check().catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gate.baseMint, payer]);
  useEffect(() => {
    if (done !== null && activeUntil === null && now >= done.end + (config.activationBufferSeconds ?? 0)) setDone(null);
  }, [done, activeUntil, now]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(describe(e));
      if (e instanceof BoostError && e.code === 'boost-uncertain') setUncertain(String(e.details.signature ?? ''));
      if (e instanceof BoostError && (e.code === 'boost-changed' || e.code === 'blockhash-expired')) setPreview(null);
    } finally {
      setBusy('');
      setPhase('idle');
    }
  };
  const signer = () => {
    const s = wallet.getSigner();
    if (s === null) throw new Error('The connected wallet cannot sign transactions for zkfun.');
    return s;
  };
  const trackedSigner = () => {
    const s = signer();
    return {
      ...s,
      signTransaction: async (tx: Uint8Array) => {
        setPhase('wallet');
        const out = await s.signTransaction(tx);
        setPhase('network');
        return out;
      },
    };
  };
  const walletName = wallet.getSigner()?.walletName ?? 'your wallet';

  return (
    <div data-testid="boost-creator">
      <p className="zk-small" data-testid="boost-organic-note">
        {BOOST_ORGANIC_NOTE} A boost is paid placement, clearly labelled “Boosted”. It is not targeted at anyone and zkfun keeps no profile.
      </p>
      <p className="zk-small zk-muted" data-testid="boost-any-wallet">
        {BOOST_ANY_WALLET_MESSAGE}
      </p>
      {config.testNote && (
        <p className="zk-small zk-muted" data-testid="boost-test-note">
          {config.testNote}
        </p>
      )}
      {!sendOk && <PendingStorageBlocked testId="boost-storage-blocked" reason={readiness} />}
      {uncertain !== null && (
        <div role="alert" className="zk-alert" data-testid="boost-uncertain">
          {uncertain === 'another tab'
            ? 'Another tab is sending or checking a boost payment from this wallet for this token. Finish it there.'
            : 'May have been sent. An earlier boost payment for this token has no final result yet, so nothing new is paid until it does.'}{' '}
          <button className="zk-btn-sm" data-testid="boost-check-again" disabled={busy !== ''} onClick={() => void run('Checking the earlier payment…', check)}>
            Check again
          </button>
        </div>
      )}
      {done && (
        <p className="zk-alert zk-alert-ok" role="status" data-testid="boost-done" data-until={activeUntil ?? done.end}>
          Payment confirmed ({done.tier.label}).{' '}
          {activeUntil !== null ? `This token is boosted until ${at(activeUntil)}.` : 'This boost has ended.'}{' '}
          {environment.explorer ? <ExplorerLink explorer={environment.explorer} path={`/tx/${done.signature}`} label="Payment on explorer" /> : <code title={done.signature}>{done.signature.slice(0, 12)}…</code>}
        </p>
      )}
      {activeUntil !== null && (
        <p className="zk-small" data-testid="boost-already-active">
          Already boosted until {at(activeUntil)}. Another boost adds its time to the end of the current one; the token keeps one Boosted card.
        </p>
      )}
      <fieldset className="zk-boost-tiers" data-testid="boost-tiers" disabled={busy !== '' || uncertain !== null}>
        <legend className="zk-small zk-muted">Choose a boost</legend>
        {offered.map((t) => (
          <label key={t.id} className="zk-boost-tier" data-selected={t.id === tierId} data-testid={`boost-tier-${t.id}`}>
            <input type="radio" name="boost-tier" value={t.id} checked={t.id === tierId} onChange={() => (setTierId(t.id), setPreview(null))} />
            <strong>{formatDuration(t.durationSeconds)}</strong>
            <span className="zk-small" style={{ display: 'block' }} data-testid={`boost-tier-${t.id}-price`}>
              {formatSol(t.lamports)} · {formatDuration(t.durationSeconds)}
            </span>
          </label>
        ))}
      </fieldset>
      <button
        className="zk-btn zk-btn-primary"
        data-testid="boost-review"
        disabled={busy !== '' || uncertain !== null || tierId === '' || !sendOk}
        onClick={() =>
          void run('Checking the token and preparing the payment…', async () => {
            setDone(null);
            setPreview(await prepareBoost(env, { gate, tierId, signer: signer() }));
          })
        }
      >
        Review boost
      </button>
      {preview && (
        <div className="zk-review" data-testid="boost-preview" style={{ marginTop: 12 }}>
          <h4>Review before signing</h4>
          <KeyValues
            items={[
              ['Boost', <span data-testid="boost-preview-tier">{preview.tier.label}</span>],
              ['Price', <strong data-testid="boost-preview-price">{formatSol(preview.tier.lamports)}</strong>],
              ['Network fee', `about ${formatSol(preview.networkFeeLamports)} (paid to Solana validators, not zkfun)`],
              [
                'Duration',
                <span data-testid="boost-preview-duration">
                  {formatDuration(preview.tier.durationSeconds)},{' '}
                  {preview.activeUntil !== null
                    ? `added to the end of the current boost (now until ${at(preview.activeUntil)}); if that end comes within ${formatDuration(preview.activationBufferSeconds)} of your payment landing, your time starts ${formatDuration(preview.activationBufferSeconds)} after it lands instead, so finding the payment does not use up your time`
                    : `starting ${formatDuration(preview.activationBufferSeconds)} after your payment lands on Solana (activation period, so finding the payment does not use up your time)`}
                  {!preview.historyComplete && ' The payment history was not fully read when this was prepared, so the current end may be later than shown; your full time is added either way.'}
                </span>,
              ],
              ['Where it appears', <span data-testid="boost-preview-surfaces">{BOOST_PLACEMENT_TEXT}</span>],
              ['Paid to', <AddressText full value={preview.recipient} testId="boost-preview-recipient" />],
              ['From (your wallet)', <AddressText full value={preview.payer} />],
              ['Token', <AddressText full value={preview.mint} />],
            ]}
          />
          <p className="zk-small zk-muted">
            Organic rankings (Trending, New, Graduating, Graduated, market cap) are not changed by this payment. Paying gives you no control over the token. The payment is
            public on Solana. After it is finalized the boost usually appears here shortly; other open tabs and devices may take up to about two minutes to show it.
          </p>
          <button
            className="zk-btn zk-btn-primary"
            data-testid="boost-sign"
            disabled={busy !== '' || !sendOk}
            aria-busy={busy !== '' && phase !== 'idle' ? true : undefined}
            onClick={() =>
              void run('Waiting for the wallet, then for the payment to be finalized…', async () => {
                const payment = await sendBoost(env, preview, trackedSigner());
                setDone(payment);
                setPreview(null);
                onPaid(payment);
              })
            }
          >
            {phase === 'wallet' ? `Approve in ${walletName}…` : phase === 'network' ? 'Waiting for Solana…' : busy !== '' ? 'Getting ready…' : `Sign and pay ${formatSol(preview.tier.lamports)}`}
          </button>{' '}
          <button className="zk-btn-sm" disabled={busy !== ''} onClick={() => setPreview(null)}>
            Cancel
          </button>
        </div>
      )}
      {busy && (
        <p className="zk-small" role="status" data-testid="boost-busy">
          {busy}
        </p>
      )}
      {error && (
        <p role="alert" className="zk-field-error" data-testid="boost-error">
          {error}
        </p>
      )}
      <p className="zk-small zk-muted" style={{ marginBottom: 0 }}>
        The boost ends automatically; there is nothing to cancel. Boost payments are not refundable.
      </p>
    </div>
  );
}
