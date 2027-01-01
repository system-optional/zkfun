import type { Address } from '@solana/kit';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { WRAPPED_ZEC_DECIMALS } from '../chain/constants';
import { BASE_TOKEN_DECIMALS } from '../launch/constants';
import { confirmMigration, migrationAvailable, prepareMigration, signAndSubmitMigration, type MigrationPreview, type MigrationResult, type SubmittedMigration } from '../graduation/migrate';
import { lockStatement } from '../graduation/lock-statement';
import { findHeldNftAccount } from '../graduation/claim';
import { GraduationError, SEND_UNCERTAIN_TEXT } from '../graduation/tx';
import { readGraduationStatus, type GraduationEvidence, type GraduationStatus } from '../graduation/verify';
import { formatZecAtoms } from '../policy/selector';
import { formatTokenAmount } from '../trade/amount';
import type { DbcTradingState, OfficialTradeGate } from '../trade/gate';
import type { WalletController } from '../wallet/wallet';
import { isVerifiedDammMarket, type VerifiedDammMarket } from '../postgrad/market';
import { ClaimAction } from './ClaimAction';
import { createGraduationEnvironment, createTradeEnvironment, type AppEnvironment } from './environment';
import { ExplorerLink } from './MarketPanels';
import { formatAgo, useAutoRefresh, useNowSeconds, type AutoRefreshState } from './refresh';
import { FEES } from './fees';
import { AddressText, Badge, Collapsible, JumpLink, KeyValues, Metric, formatUtc, useAsync } from './ui';
import type { UserRpc } from '../chain/rpc-routing';
import { routingKey } from '../chain/rpc-routing';

export const GRADUATION_TICK_MS = 5_000;
export const GRADUATION_PENDING_POLL_MS = 5_000;
export const GRADUATION_RETRY_DELAYS_MS: readonly number[] = [5_000, 10_000, 20_000, 30_000];
export const GRADUATED_FEE_POLL_MS = 60_000;
const json = (value: unknown) => JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2);
const describe = (e: unknown) => (e instanceof GraduationError ? (e.code === 'blockhash-expired' ? e.message : `${e.message} [${e.code}]`) : e instanceof Error ? e.message : String(e));
const zec = (atoms: bigint) => `${formatTokenAmount(atoms, WRAPPED_ZEC_DECIMALS)} wrapped ZEC`;
const sol = (lamports: bigint) => `${formatTokenAmount(lamports, 9)} SOL`;

export function nextGraduationReadAt(
  last: Readonly<{ status: GraduationStatus | null; readAt: number; failures: number }>,
  watchFees: boolean,
): number | null {
  if (last.failures > 0) return last.readAt + GRADUATION_RETRY_DELAYS_MS[Math.min(last.failures - 1, GRADUATION_RETRY_DELAYS_MS.length - 1)]!;
  const status = last.status;
  if (status === null) return last.readAt;
  if (status.phase === 'migration-pending') return last.readAt + GRADUATION_PENDING_POLL_MS;
  if (status.phase === 'graduated' && status.evidence.status !== 'verified') return last.readAt + GRADUATION_RETRY_DELAYS_MS.at(-1)!;
  if (status.phase === 'graduated' && watchFees) return last.readAt + GRADUATED_FEE_POLL_MS;
  return null;
}

export function useGraduation(
  gate: OfficialTradeGate | null,
  environment: AppEnvironment,
  userRpc: UserRpc | undefined,
  trading: DbcTradingState | null,
  activity = 0,
  watchFees = false,
): AutoRefreshState<GraduationStatus> & { nonce: () => void } {
  const env = useMemo(() => createTradeEnvironment(environment, userRpc), [environment, userRpc]);
  const key = gate === null ? null : `${gate.baseMint}:${routingKey(userRpc)}`;
  const last = useRef<{ key: string | null; status: GraduationStatus | null; readAt: number; failures: number; error: string | null; force: boolean }>({
    key: null,
    status: null,
    readAt: 0,
    failures: 0,
    error: null,
    force: true,
  });
  const watchRef = useRef(watchFees);
  watchRef.current = watchFees;
  const state = useAutoRefresh<GraduationStatus>(
    key,
    async () => {
      const l = last.current;
      if (l.key !== key) Object.assign(l, { key, status: null, readAt: 0, failures: 0, error: null, force: true });
      const due = nextGraduationReadAt(l, watchRef.current);
      if (!l.force && (due === null || Date.now() < due)) {
        if (l.error !== null) throw new Error(l.error);
        return l.status!;
      }
      l.force = false;
      l.readAt = Date.now();
      try {
        const status = await readGraduationStatus(env, gate!);
        if (status.phase === 'unavailable') throw new Error(status.detail);
        Object.assign(l, { status, failures: 0, error: null });
        return status;
      } catch (error) {
        l.failures++;
        l.error = error instanceof Error ? error.message : String(error);
        throw error;
      }
    },
    GRADUATION_TICK_MS,
  );
  const { refresh } = state;
  const reload = useCallback(() => {
    last.current.force = true;
    refresh();
  }, [refresh]);
  const previousTrading = useRef(trading);
  useEffect(() => {
    if (previousTrading.current !== null && trading !== null && previousTrading.current !== trading) reload();
    previousTrading.current = trading;
  }, [trading, reload]);
  useEffect(() => {
    if (activity > 0) reload();
  }, [activity, reload]);
  return { ...state, nonce: reload };
}

export function graduationHeadline(status: GraduationStatus | null): Readonly<{ text: string; kind: 'official' | 'unavailable' | 'invalid' | 'neutral' }> | null {
  if (status === null) return null;
  if (status.phase === 'migration-pending') return { text: 'Graduating — moving to the main pool', kind: 'neutral' };
  if (status.phase !== 'graduated') return null;
  return status.evidence.status === 'verified'
    ? { text: 'GRADUATED', kind: 'official' }
    : status.evidence.status === 'unavailable'
      ? { text: 'Graduated — graduation checks unavailable right now', kind: 'unavailable' }
      : { text: 'Graduated — graduation checks failed', kind: 'invalid' };
}

function useOwner(wallet: WalletController): Address | null {
  const state = useSyncExternalStore(wallet.subscribe, wallet.getState);
  return state.status === 'connected' ? (state.connected?.accounts[0]?.address ?? null) : null;
}

export function GraduatedEconomicsStrip({ status }: { status: GraduationStatus | null }) {
  if (status?.phase !== 'graduated') return null;
  const f = FEES.postGrad;
  return (
    <section className="zk-econ-strip" data-testid="graduated-economics" aria-label="Graduated market">
      <p className="zk-econ-head">
        <b>Graduated</b> · Meteora DAMM v2
      </p>
      <p data-testid="graduated-economics-fee">
        <b>{f.total}</b> trading fee:{' '}
        <span data-testid="graduated-economics-shares">
          <span>Creator ~{f.creator}</span> · <span>zkfun ~{f.zkfun}</span> · <span>Meteora ~{f.meteora}</span>
        </span>
      </p>
      <p className="zk-small zk-muted" data-testid="graduated-economics-note">
        Liquidity permanently locked ·{' '}
        <JumpLink to={['post-grad-trading-heading', 'graduation-card-heading']} testId="graduated-economics-details">
          Pool details
        </JumpLink>
      </p>
    </section>
  );
}

export function GraduationStatusCard({
  gate,
  graduation,
  environment,
  wallet,
  userRpc,
}: {
  gate: OfficialTradeGate;
  graduation: ReturnType<typeof useGraduation>;
  environment: AppEnvironment;
  wallet: WalletController;
  userRpc?: UserRpc;
}) {
  const status = graduation.value;
  const owner = useOwner(wallet);
  const positionsNow = status?.phase === 'graduated' ? status.evidence.positions : null;
  const elsewhereKey =
    owner === null || positionsNow === null ? null : `${owner}:${[positionsNow.creator, positionsNow.zkfun].map((p) => `${p.position}=${p.currentHolder ?? ''}`).join(',')}:${routingKey(userRpc)}`;
  const heldElsewhere = useAsync(elsewhereKey, async () => {
    const env = createGraduationEnvironment(environment, userRpc);
    const out = new Map<Address, Address>();
    for (const p of [positionsNow!.creator, positionsNow!.zkfun]) {
      if (p.currentHolder === owner) continue;
      const account = await findHeldNftAccount(env, p.nftMint, owner!).catch(() => null);
      if (account !== null) out.set(p.position, account);
    }
    return out;
  });
  const [migrationActive, setMigrationActive] = useState(false);
  if (status === null && !graduation.error) return null;
  const headline = graduationHeadline(status);
  const phase = status?.phase ?? 'unavailable';
  const dbc = status !== null && status.phase !== 'unavailable' ? status.dbc : null;
  const holders = status?.phase === 'graduated' && status.evidence.positions !== null ? [status.evidence.positions.creator.currentHolder, status.evidence.positions.zkfun.currentHolder] : [];
  const showFees = dbc !== null && owner !== null && (owner === dbc.poolCreator || owner === dbc.feeClaimer || holders.includes(owner) || (heldElsewhere.value?.size ?? 0) > 0);
  if (phase === 'bonding' && !showFees && !graduation.error) return null;
  return (
    <section className="zk-card" aria-labelledby="graduation-card-heading" data-testid="graduation-card" data-phase={phase} data-evidence={status?.phase === 'graduated' ? status.evidence.status : ''}>
      <h2 id="graduation-card-heading">{phase === 'bonding' ? 'Fee rights' : 'Graduation'}</h2>
      {graduation.error && (
        <p className="zk-alert" role="status" data-testid="graduation-unavailable">
          Graduation state UNAVAILABLE right now ({graduation.error}). This is not a verdict about the token; the last good state stays shown.{' '}
          <button className="zk-btn-sm" data-testid="graduation-recheck" onClick={graduation.nonce}>
            Check again
          </button>
        </p>
      )}
      {headline && (
        <p data-testid="graduation-headline">
          <Badge kind={headline.kind}>{headline.text}</Badge>
        </p>
      )}
      {status?.phase === 'migration-pending' && (
        <>
          <p className="zk-small" style={{ marginTop: 0 }}>
            The curve reached its {formatZecAtoms(status.dbc.thresholdAtoms)} ZEC threshold{status.dbc.finishCurveTimestamp !== null ? ` at ${formatUtc(status.dbc.finishCurveTimestamp)}` : ''}. Bonding is
            finished and no more bonding-curve trades can happen. The pool is now moving to Meteora’s standard pool (DAMM v2).
          </p>
          <ul className="zk-small" data-testid="migration-explainer">
            <li>Migration is normally completed automatically by independent migration keepers (Meteora runs them on mainnet). Nobody needs to click anything.</li>
            <li>The creator does not need to be online, watch this page, pay, or sign. Traders do not wait for the creator.</li>
            <li>zkfun is watching public chain state and switches this page to GRADUATED by itself when the migration lands.</li>
            <li>
              No zkfun graduation fee. Meteora takes 0.20% of the migrated liquidity as its migration fee. Migrated liquidity is permanently locked. Trades in the new pool pay {FEES.postGrad.total}:
              creator ~{FEES.postGrad.creator}, zkfun ~{FEES.postGrad.zkfun}, Meteora ~{FEES.postGrad.meteora}.
            </li>
          </ul>
          <MigrationWatch finishedAt={status.dbc.finishCurveTimestamp} updatedAt={graduation.updatedAt} />
        </>
      )}
      {status !== null && status.phase !== 'unavailable' && (status.phase === 'migration-pending' || migrationActive) && (
        <details className="zk-collapse" data-testid="migration-fallback" open={migrationActive || undefined}>
          <summary>Migration taking longer than expected?</summary>
          <div className="zk-collapse-body">
            <ul className="zk-small" data-testid="migration-fallback-explainer">
              <li>Migration is normally automatic. If it is delayed, anyone can complete it: it is permissionless, and the caller does not have to be the creator.</li>
              <li>The caller pays the normal Solana network fee and account rent in SOL, and receives nothing: no tokens, no migrated liquidity, no creator fee right, no zkfun fee right.</li>
              <li>Completing it changes none of the economics above.</li>
            </ul>
            <MigrationAction gate={gate} status={status} environment={environment} wallet={wallet} userRpc={userRpc} onChanged={graduation.nonce} onActive={setMigrationActive} />
          </div>
        </details>
      )}
      {status?.phase === 'graduated' && (
        <p className="zk-small" style={{ marginTop: 0 }} data-testid="graduation-summary">
          Graduated to Meteora’s standard pool (DAMM v2). Fee {FEES.postGrad.total} per trade (creator ~{FEES.postGrad.creator}). Migrated liquidity permanently locked.{' '}
          <JumpLink to="graduation-heading">Details</JumpLink>
        </p>
      )}
      {showFees && status !== null && <FeeRights gate={gate} status={status} owner={owner!} heldElsewhere={heldElsewhere.value ?? new Map()} environment={environment} wallet={wallet} userRpc={userRpc} onClaimed={graduation.nonce} />}
    </section>
  );
}

function MigrationWatch({ finishedAt, updatedAt }: { finishedAt: bigint | null; updatedAt: number | null }) {
  const now = useNowSeconds();
  const pendingFor = finishedAt === null ? null : now - Number(finishedAt);
  return (
    <p className="zk-small zk-muted" data-testid="migration-watch" role="status">
      <span className="zk-dot zk-dot-busy" aria-hidden="true" /> Watching for the migration: checked {formatAgo(updatedAt, now)}; zkfun re-checks at least every{' '}
      {GRADUATION_PENDING_POLL_MS / 1000} s and immediately when the pool changes.
      {pendingFor !== null && pendingFor >= 0 ? ` Waiting ${pendingFor < 120 ? `${pendingFor} s` : `${Math.floor(pendingFor / 60)} min`} since the curve completed.` : ''}
    </p>
  );
}

export function FeeAccrualExplainer() {
  return (
    <details className="zk-small" data-testid="fee-accrual-explainer">
      <summary>How fees reach a wallet</summary>
      <ul>
        <li>Bonding-curve trading fees accrue inside the pool’s on-chain state. Meteora does not send them to a wallet after each trade.</li>
        <li>The wallet entitled to them (the creator, or zkfun’s fee authority) moves them out with a claim; the claim can only pay that wallet’s own wrapped ZEC account.</li>
        <li>After graduation, the permanent trading-fee rights accrue their 80% / 20% shares of trading fees the same way and are claimed the same way.</li>
        <li>Claiming never gives any authority over locked principal: locked liquidity stays permanently locked.</li>
      </ul>
    </details>
  );
}

export const METEORA_DAMM_V2_POOL_URL = 'https://app.meteora.ag/dammv2/';

export function meteoraPoolUrl(market: unknown): string | null {
  return isVerifiedDammMarket(market) ? `${METEORA_DAMM_V2_POOL_URL}${market.pool}` : null;
}

export function PostGraduationTrading({ status, environment, market }: { status: GraduationStatus | null; environment: AppEnvironment; market: VerifiedDammMarket | null }) {
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  const meteoraUrl = meteoraPoolUrl(market);
  if (status?.phase !== 'graduated' || status.evidence.status !== 'verified' || market === null || meteoraUrl === null || market.pool !== status.dammPool) return null;
  const pool = market.pool;
  const TestTrading = environment.testNetwork ? (environment.developerTools?.PostGradTestTrading ?? null) : null;
  const explorer = environment.explorer ?? null;
  const copy = () => {
    try {
      navigator.clipboard.writeText(pool).then(
        () => setCopied('copied'),
        () => setCopied('failed'),
      );
    } catch {
      setCopied('failed');
    }
  };
  const copyButton = (
    <button className="zk-btn-sm" data-testid="post-grad-copy" onClick={copy}>
      {copied === 'copied' ? 'Pool address copied' : copied === 'failed' ? 'Copy failed: select the address above' : 'Copy pool address'}
    </button>
  );
  return (
    <section className="zk-card" aria-labelledby="post-grad-trading-heading" data-testid="post-grad-trading" data-pool={pool}>
      <h2 id="post-grad-trading-heading">DAMM v2 pool</h2>
      <p className="zk-small" style={{ marginTop: 0 }}>
        Trading continues here on zkfun, in the trade card. This is the token’s verified official Meteora pool (DAMM v2, fee {FEES.postGrad.total}).
      </p>
      <p className="zk-small" style={{ overflowWrap: 'anywhere' }}>
        Pool <AddressText value={pool} full testId="post-grad-pool" />
      </p>
      {TestTrading === null ? (
        <p className="zk-row zk-pool-actions">
          <a className="zk-btn-sm" href={meteoraUrl} target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer" data-testid="post-grad-meteora" title="Opens Meteora’s page for this verified pool in a new tab">
            View on Meteora ↗
          </a>
          {copyButton}
          {explorer && <ExplorerLink explorer={explorer} path={`/account/${pool}`} label={`View pool on ${explorer.name}`} testId="post-grad-explorer" />}
        </p>
      ) : (
        <TestTrading pool={pool} copyButton={copyButton} />
      )}
      <p className="zk-small zk-muted" style={{ marginBottom: 0 }}>
        Optional: Meteora’s pool page (or any app that supports Meteora’s standard pools) can also trade this pool directly. Listings on other sites are not assumed.
      </p>
    </section>
  );
}

function MigrationAction({
  gate,
  status,
  environment,
  wallet,
  userRpc,
  onChanged,
  onActive,
}: {
  gate: OfficialTradeGate;
  status: GraduationStatus;
  environment: AppEnvironment;
  wallet: WalletController;
  userRpc?: UserRpc;
  onChanged: () => void;
  onActive: (active: boolean) => void;
}) {
  const owner = useOwner(wallet);
  const walletState = useSyncExternalStore(wallet.subscribe, wallet.getState);
  const [step, setStep] = useState<'idle' | 'preparing' | 'review' | 'signing'>('idle');
  const [preview, setPreview] = useState<MigrationPreview | null>(null);
  const [result, setResult] = useState<MigrationResult | null>(null);
  const [error, setError] = useState<{ text: string; code: string | null } | null>(null);
  const [pending, setPending] = useState<Readonly<{ preview: MigrationPreview; submitted: SubmittedMigration }> | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const available = migrationAvailable(status);
  const active = preview !== null || result !== null || error !== null || step !== 'idle' || pending !== null;
  const follow = async (p: MigrationPreview, submitted: SubmittedMigration) => {
    const confirmed = await confirmMigration(createGraduationEnvironment(environment, userRpc), p, submitted);
    setResult(confirmed);
    setPending(confirmed.status === 'unknown' ? { preview: p, submitted } : null);
    setChecking(null);
    onChanged();
  };
  const checkAgain = async () => {
    if (pending === null) return;
    setError(null);
    setChecking('Checking the network…');
    try {
      await follow(pending.preview, pending.submitted);
    } catch (e) {
      setError({ text: describe(e), code: e instanceof GraduationError ? e.code : null });
      setChecking(null);
    }
  };
  useEffect(() => onActive(active), [active, onActive]);

  const prepare = async () => {
    if (owner === null) return;
    setError(null);
    setResult(null);
    setStep('preparing');
    try {
      setPreview(await prepareMigration(createGraduationEnvironment(environment, userRpc), gate, owner));
      setStep('review');
    } catch (e) {
      setError({ text: describe(e), code: e instanceof GraduationError ? e.code : null });
      setStep('idle');
      if (e instanceof GraduationError && e.code === 'already-migrated') onChanged();
    }
  };
  const sign = async () => {
    const signer = wallet.getSigner();
    if (preview === null || signer === null) return;
    setError(null);
    setStep('signing');
    try {
      const env = createGraduationEnvironment(environment, userRpc);
      const submitted = await signAndSubmitMigration(env, preview, signer);
      if (submitted.sendUncertain) setChecking(SEND_UNCERTAIN_TEXT);
      const sent = preview;
      setPending({ preview: sent, submitted });
      setPreview(null);
      setStep('idle');
      await follow(sent, submitted);
    } catch (e) {
      setError({ text: describe(e), code: e instanceof GraduationError ? e.code : null });
      setChecking(null);
      setPreview(null);
      setStep('idle');
      if (e instanceof GraduationError && e.code === 'already-migrated') onChanged();
    }
  };

  return (
    <div data-testid="migration-action" data-available={available ? 'true' : 'false'} data-step={step}>
      {owner === null ? (
        <p className="zk-small">
          To complete it manually, connect a wallet:{' '}
          {walletState.wallets.length === 0
            ? 'no Wallet Standard wallet found.'
            : walletState.wallets.map((w) => (
                <button key={w.name} className="zk-btn-sm" data-testid={`migration-connect-${w.name}`} onClick={() => void wallet.connect(w.name)}>
                  {w.name}
                </button>
              ))}
        </p>
      ) : (
        step !== 'review' &&
        step !== 'signing' && (
          <button className="zk-btn zk-btn-primary" data-testid="migration-start" disabled={!available || step === 'preparing' || pending !== null || checking !== null} onClick={() => void prepare()}>
            {step === 'preparing' ? 'Preparing migration…' : 'Complete migration manually'}
          </button>
        )
      )}
      {preview && (step === 'review' || step === 'signing') && (
        <div className="zk-review" data-testid="migration-review">
          {status.phase !== 'migration-pending' && (
            <p className="zk-alert zk-small" data-testid="migration-review-stale">
              This token graduated while you were reviewing. Signing will be refused before your wallet is asked, and nothing will be sent. You can cancel.
            </p>
          )}
          <KeyValues
            items={[
              ['Pays (you)', <AddressText value={preview.summary.payer} />],
              ['Creates', <span>Meteora DAMM v2 pool <AddressText value={preview.summary.dammPool} /> through approved config <AddressText value={preview.summary.dammConfig} /></span>],
              ['Liquidity', 'Migrated liquidity is permanently locked in two positions: 80% creator fee rights, 20% zkfun fee rights. Meteora’s integer rounding can leave at most one raw liquidity unit, worth less than one token atom, outside the lock.'],
              ['You receive', <strong>Nothing. Completing the migration gives the caller no liquidity, position, or fee right.</strong>],
              [
                'Your SOL cost',
                <span data-testid="migration-cost">
                  {preview.estimate.simulatedCostLamports !== null ? `${sol(preview.estimate.simulatedCostLamports)} in the simulation (network fee plus rent for the new pool accounts)` : 'network fee plus account rent (the simulation did not report the exact amount)'}
                </span>,
              ],
            ]}
          />
          <details className="zk-small">
            <summary>Technical transaction details</summary>
            <ul>
              {preview.summary.instructions.map((i) => (
                <li key={i}>{i}</li>
              ))}
              <li>
                {preview.summary.transactionBytes} bytes; simulated compute units {preview.estimate.unitsConsumed?.toString() ?? 'unknown'}; DBC pool {preview.summary.dbcPool}; curve reserve{' '}
                {preview.summary.quoteReserveAtoms.toString()} raw of threshold {preview.summary.thresholdAtoms.toString()} raw
              </li>
            </ul>
          </details>
          <p className="zk-row" style={{ marginTop: 8 }}>
            <button className="zk-btn zk-btn-primary" data-testid="migration-sign" disabled={step === 'signing'} onClick={() => void sign()}>
              {step === 'signing' ? 'Waiting for finalization…' : 'Sign and complete migration'}
            </button>
            <button className="zk-btn-sm" data-testid="migration-cancel" disabled={step === 'signing'} onClick={() => { setPreview(null); setStep('idle'); }}>
              Cancel
            </button>
          </p>
        </div>
      )}
      {result && (
        <p className="zk-small" role="status" data-testid="migration-result" data-status={result.status}>
          {result.status === 'success'
            ? 'Migration finalized. The token graduated to Meteora’s standard pool (DAMM v2).'
            : result.status === 'already-migrated'
              ? 'Someone else completed the migration first. This token is already graduated; your transaction changed nothing (at most its network fee was charged).'
              : result.status === 'failed'
                ? `Migration failed: ${result.code}. Nothing changed.`
                : result.status === 'expired'
                  ? 'The migration transaction expired without landing. Nothing changed.'
                  : `${SEND_UNCERTAIN_TEXT} The final result of ${result.signature} is not confirmed yet; zkfun will not send another migration until it is.`}
        </p>
      )}
      {checking && (
        <p className="zk-small" role="status" data-testid="migration-checking">
          {checking}
        </p>
      )}
      {pending && checking === null && (
        <button className="zk-btn-sm" data-testid="migration-recheck" onClick={() => void checkAgain()}>
          Check again
        </button>
      )}
      {error && (
        <p role={error.code === 'already-migrated' ? 'status' : 'alert'} className={error.code === 'already-migrated' ? 'zk-small' : 'zk-field-error'} data-testid="migration-error" data-code={error.code ?? ''}>
          {error.code === 'already-migrated' ? 'Already graduated: someone else completed the migration. Nothing was sent. The graduated state is shown above.' : error.text}
        </p>
      )}
    </div>
  );
}

function FeeRights({
  gate,
  status,
  owner,
  heldElsewhere,
  environment,
  wallet,
  userRpc,
  onClaimed,
}: {
  gate: OfficialTradeGate;
  status: GraduationStatus;
  owner: Address;
  heldElsewhere: ReadonlyMap<Address, Address>;
  environment: AppEnvironment;
  wallet: WalletController;
  userRpc?: UserRpc;
  onClaimed: () => void;
}) {
  if (status.phase === 'unavailable') return null;
  const f = status.dbc.unclaimedFees;
  const positions = status.phase === 'graduated' ? status.evidence.positions : null;
  return (
    <div data-testid="fee-rights" style={{ marginTop: 12 }}>
      <h3>Your fee rights</h3>
      <FeeAccrualExplainer />
      {owner === status.dbc.poolCreator && (
        <ClaimAction gate={gate} target={{ kind: 'dbc-creator' }} label="Creator share of bonding-curve fees (0.30%)" accruedZecAtoms={f.creatorQuoteAtoms} environment={environment} wallet={wallet} userRpc={userRpc} testId="claim-dbc-creator" onClaimed={onClaimed} />
      )}
      {owner === status.dbc.feeClaimer && (
        <ClaimAction gate={gate} target={{ kind: 'dbc-partner' }} label="zkfun share of bonding-curve fees (0.70%)" accruedZecAtoms={f.partnerQuoteAtoms} environment={environment} wallet={wallet} userRpc={userRpc} testId="claim-dbc-partner" onClaimed={onClaimed} />
      )}
      {positions &&
        ([positions.creator, positions.zkfun] as const)
          .filter((p) => p.currentHolder === owner || heldElsewhere.has(p.position))
          .map((p) => (
            <ClaimAction
              key={p.position}
              gate={gate}
              target={{ kind: 'damm-position', position: p.position, ...(heldElsewhere.has(p.position) ? { nftAccount: heldElsewhere.get(p.position)! } : {}) }}
              label={`${p.role === 'creator' ? 'Creator 80% permanent trading-fee right' : 'zkfun 20% permanent trading-fee right'}${heldElsewhere.has(p.position) ? ' — transferred to this wallet' : ''}`}
              accruedZecAtoms={p.pendingFeeBAtoms}
              environment={environment}
              wallet={wallet}
              userRpc={userRpc}
              testId={`claim-damm-${p.role}`}
              onClaimed={onClaimed}
            />
          ))}
    </div>
  );
}

export function GraduationEvidencePanel({ status, explorer }: { status: GraduationStatus | null; explorer: Readonly<{ name: string; baseUrl: string }> | null }) {
  if (status?.phase !== 'graduated') return null;
  const e = status.evidence;
  const lock = lockStatement(e.migratedLiquidity, e.lockedLiquidity);
  return (
    <section className="zk-card" aria-labelledby="graduation-heading" data-testid="graduation-panel" data-evidence={e.status}>
      <div className="zk-section-head">
        <h2 id="graduation-heading">Graduated to Meteora’s standard pool (DAMM v2)</h2>
        <EvidenceBadge evidence={e} />
      </div>
      <div className="zk-metrics">
        <Metric label="DAMM v2 pool" value={<AddressText value={status.dammPool} testId="graduation-damm-pool" />} hint="Created by Meteora’s bonding curve through the approved config" />
        <Metric label="Trading fee" value={FEES.postGrad.total} hint={`Collected in wrapped ZEC · dynamic fee off · ${FEES.postGrad.meteoraShareOfFee} of the fee to Meteora`} testId="graduation-fee" />
        <Metric label="Liquidity" value={lock.headline} tone={lock.aboveBound ? undefined : 'good'} hint={lock.qualifier} testId="graduation-lock" />
        <Metric label="Permanent trading-fee rights" value="Creator 80% · zkfun 20%" hint={`Of the fee left after Meteora: creator ~${FEES.postGrad.creator}, zkfun ~${FEES.postGrad.zkfun} of each trade. Fee rights, not withdrawable liquidity`} testId="graduation-split" />
        <Metric label="Graduation fee" value="None" hint="Meteora took 0.20% of the migrated liquidity as its migration fee" />
        <Metric label="Migrated by" value={e.migration ? <AddressText value={e.migration.payer} testId="graduation-payer" /> : 'unavailable'} hint="Permissionless caller; received nothing" />
      </div>
      {e.status !== 'verified' && (
        <p className={e.status === 'invalid' ? 'zk-alert zk-alert-bad' : 'zk-alert'} data-testid="graduation-evidence-problem">
          {e.status === 'unavailable'
            ? `Some graduation evidence cannot be read right now (${e.unavailable.join(', ')}), for example a provider without the migration transaction in its history. This is not a failed check; the launch stays OFFICIAL.`
            : `Graduation evidence failed: ${e.failures.join(', ')}. The launch record stays OFFICIAL, but this graduated state is not verified.`}
        </p>
      )}
      <p className="zk-small zk-muted" data-testid="graduation-trading-path">
        Trading now happens in Meteora’s standard pool (DAMM v2), not on the bonding curve, and continues on zkfun (the trade card on this page). Any app that supports Meteora’s standard pools can also trade the pool directly. Listings on third-party sites are not assumed.
        {explorer && (
          <>
            {' '}
            Pool account: <a href={`${explorer.baseUrl}/account/${status.dammPool}`} target="_blank" rel="noopener noreferrer">{explorer.name}</a>.
          </>
        )}
      </p>
      <Collapsible title="Graduation evidence (technical)" testId="graduation-evidence">
        <p className="zk-small zk-muted">
          Checked in this browser from public Solana state: the migration transaction for exactly this pool, the DAMM v2 instructions it executed (pool creation, positions, and
          permanent locks), the pool’s locked terms, current lock totals, and position NFT holders.
        </p>
        <KeyValues
          testId="graduation-facts"
          items={[
            ['Evidence', <span>{e.status}{e.failures.length > 0 ? ` (${e.failures.join(', ')})` : ''}{e.unavailable.length > 0 ? ` (unavailable: ${e.unavailable.join(', ')})` : ''}</span>],
            e.migration && ['Migration transaction', <code data-testid="graduation-migration-tx">{e.migration.signature}</code>],
            e.migration && ['Migrated at', `${e.migration.blockTime !== null ? formatUtc(e.migration.blockTime) : 'unknown time'}, slot ${e.migration.slot.toString()}`],
            ['Curve completed', status.dbc.finishCurveTimestamp !== null ? formatUtc(status.dbc.finishCurveTimestamp) : 'unknown'],
            ['Bonding threshold / final reserve', `${formatZecAtoms(status.dbc.thresholdAtoms)} / ${formatZecAtoms(status.dbc.quoteReserveAtoms)} wrapped ZEC (surplus ${status.dbc.surplusAtoms.toString()} raw)`],
            ['DAMM v2 config', <AddressText full value={e.dammConfig} />],
            e.migration && ['Meteora migration deduction', `${e.migration.accounting.protocolMigrationFeeBps} bps: ${zec(e.migration.accounting.protocolMigrationQuoteFeeAtoms)} and ${formatTokenAmount(e.migration.accounting.protocolMigrationBaseFeeAtoms, BASE_TOKEN_DECIMALS)} tokens`],
            e.migration && ['Deposited into DAMM v2', `${formatTokenAmount(e.migration.accounting.dammTokenAVaultAtoms, BASE_TOKEN_DECIMALS)} tokens + ${zec(e.migration.accounting.dammTokenBVaultAtoms)}`],
            e.migration && ['Leftover base tokens burned', `${formatTokenAmount(e.migration.accounting.baseBurnedAtoms, BASE_TOKEN_DECIMALS)} tokens`],
            ['Permanently locked (raw)', `${e.lockedLiquidity.toString()} of ${e.migratedLiquidity.toString()} migrated raw liquidity units`],
            ['Raw-unit lock', <span data-testid="graduation-lock-technical">{lock.technical}</span>],
            e.pool && ['Pool permanent lock now (raw)', `${e.pool.permanentLockLiquidity.toString()} of ${e.pool.liquidity.toString()} pool liquidity (others may add their own liquidity; it earns its own fees)`],
            ...(e.positions
              ? ([e.positions.creator, e.positions.zkfun] as const).map((p) => [
                  p.role === 'creator' ? 'Creator 80% position' : 'zkfun 20% position',
                  <span data-testid={`graduation-position-${p.role}`}>
                    position <code>{p.position}</code>; NFT <code>{p.nftMint}</code>; assigned to <code>{p.assignedOwner ?? 'unknown'}</code>; current holder{' '}
                    <code>{p.currentHolder ?? 'moved to another account'}</code>; share {(Number(p.sharePpm) / 10_000).toFixed(4)}%; locked at migration {p.migratedLockedLiquidity.toString()} raw; rounding
                    residue {p.migratedUnlockedLiquidity.toString()} raw, worth {p.maxWithdrawableUnlocked.tokenAAtoms.toString()} tokens and {p.maxWithdrawableUnlocked.tokenBAtoms.toString()} ZEC atoms at any price;
                    accrued fees {zec(p.pendingFeeBAtoms)}, claimed {zec(p.claimedFeeBAtoms)}
                  </span>,
                ] as const)
              : []),
          ]}
        />
        <details>
          <summary>Raw graduation evidence</summary>
          <pre data-testid="graduation-raw">{json(e)}</pre>
        </details>
      </Collapsible>
    </section>
  );
}

function EvidenceBadge({ evidence }: { evidence: GraduationEvidence }) {
  return evidence.status === 'verified' ? (
    <Badge kind="official" testId="graduation-status">
      GRADUATED
    </Badge>
  ) : evidence.status === 'unavailable' ? (
    <Badge kind="unavailable" testId="graduation-status">
      UNAVAILABLE
    </Badge>
  ) : (
    <Badge kind="invalid" testId="graduation-status">
      NOT VERIFIED
    </Badge>
  );
}
