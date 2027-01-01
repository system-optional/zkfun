import { scrubKitWording } from '../chain/rpc-plain-error';
import type { Address, Signature } from '@solana/kit';
import { oracleStatusWords } from './PolicyInfo';
import { isFreshLocalLaunch } from '../launch/one-button';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { WRAPPED_ZEC_DECIMALS } from '../chain/constants';
import { BASE_TOKEN_DECIMALS } from '../launch/constants';
import { formatZecAtoms } from '../policy/selector';
import { formatTokenAmount, parseTokenAmount } from '../trade/amount';
import { NO_VALID_RECORD_SENTENCE, DEFAULT_SLIPPAGE_BPS, SLIPPAGE_PRESETS_BPS } from '../trade/constants';
import { TradeError, confirmTrade, estimateTrade, prepareTrade, readTradeBalances, signAndSubmitTrade, type TradeBalances, type TradePreview, type TradeResult } from '../trade/flow';
import { resolveTradeGate, type DbcTradingState, type TradeGate } from '../trade/gate';
import { BUY_PRESETS_ZEC, SELL_PERCENTS, formatSlippagePercent, impactBpsFromSqrt, impactTone, parseSlippagePercent, percentOfBalance } from '../trade/inputs';
import type { WalletController } from '../wallet/wallet';
import { createTradeEnvironment, type AppEnvironment } from './environment';
import { pendingSendsOf } from '../chain/pending-sends';
import { useSendReadiness } from './pending-sends-storage';
import { KeyValues, PendingStorageBlocked, formatBps, shortAddress } from './ui';
import { ExplorerLink } from './MarketPanels';
import type { UserRpc } from '../chain/rpc-routing';
import type { DammMarketResolution } from '../postgrad/market';
import { DammTradePanel } from './DammTradePanel';

export type TradeLifecycle = 'checking' | 'bonding' | 'graduation-pending' | 'migrated-verifying' | 'migrated-unavailable' | 'migrated-invalid' | 'graduated-trading';

export function tradeLifecycle(trading: DbcTradingState | null, resolution: DammMarketResolution | null | undefined): TradeLifecycle {
  if (trading === null) return 'checking';
  if (trading === 'active') return 'bonding';
  if (trading === 'curve-complete') return 'graduation-pending';
  if (resolution?.status === 'verified') return 'graduated-trading';
  if (resolution?.status === 'unavailable') return 'migrated-unavailable';
  if (resolution?.status === 'invalid') return 'migrated-invalid';
  return 'migrated-verifying';
}

export const GATE_RETRY_DELAYS_MS: readonly number[] = [5_000, 10_000, 20_000, 30_000];
export const FRESH_LAUNCH_RETRIES = 10;
export function gateRetryDelayMs(attempt: number): number {
  return GATE_RETRY_DELAYS_MS[Math.min(Math.max(0, attempt), GATE_RETRY_DELAYS_MS.length - 1)]!;
}

const REBUILD_CODES = new Set(['quote-stale', 'quote-expired', 'blockhash-expired']);
const PLAIN_CODES = new Set(['pending-state-unsaved', 'send-in-progress', 'send-lock-unavailable']);
const describeError = (e: unknown) => scrubKitWording((e instanceof TradeError ? (PLAIN_CODES.has(e.code) ? e.message : `${e.message} [${e.code}]`) : e instanceof Error ? e.message : String(e)));

function Units({ atoms, decimals }: { atoms: bigint; decimals: number }) {
  return (
    <>
      {formatTokenAmount(atoms, decimals)} <span className="zk-raw">({atoms.toString()} raw)</span>
    </>
  );
}

export function groupedAmount(atoms: bigint, decimals: number): string {
  const [whole, fraction] = formatTokenAmount(atoms, decimals).split('.');
  const grouped = (whole ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction === undefined ? grouped : `${grouped}.${fraction}`;
}

function SignatureLink({ signature, environment }: { signature: string; environment: AppEnvironment }) {
  const label = `Transaction ${shortAddress(signature)}`;
  return environment.explorer ? <ExplorerLink explorer={environment.explorer} path={`/tx/${signature}`} label={label} /> : <code title={signature}>{label}</code>;
}

export function compactAmount(atoms: bigint, decimals: number): string {
  const trim = (x: string) => (x.includes('.') ? x.replace(/0+$/, '').replace(/\.$/, '') : x);
  const scaled = (unitExp: number, places: number) => {
    const q = atoms / 10n ** BigInt(decimals + unitExp - places);
    const text = q.toString().padStart(places + 1, '0');
    return trim(places === 0 ? text : `${text.slice(0, -places)}.${text.slice(-places)}`);
  };
  const whole = atoms / 10n ** BigInt(decimals);
  if (atoms <= 0n) return '0';
  if (whole >= 1_000_000_000n) return `${scaled(9, 2)}B`;
  if (whole >= 1_000_000n) return `${scaled(6, 2)}M`;
  if (whole >= 10_000n) return `${scaled(3, 1)}K`;
  const full = formatTokenAmount(atoms, decimals);
  if (whole >= 1n) {
    const [w, f = ''] = full.split('.');
    return trim(`${w}.${f.slice(0, 4)}`);
  }
  const m = /^0\.(0*)(\d{1,4})/.exec(full);
  return m ? trim(`0.${m[1]}${m[2]}`) : full;
}

export function formatSignedBpsValue(bps: bigint): string {
  return `${bps > 0n ? '+' : bps < 0n ? '-' : ''}${formatBps(bps < 0n ? -bps : bps)}`;
}

type UnavailableReason = Extract<TradeGate, { status: 'unavailable' }>['reason'];
const UNAVAILABLE_SUMMARY: Readonly<Record<UnavailableReason, string>> = {
  'policy-unavailable': 'no zkfun policy is published for this network yet',
  'record-source-unavailable': 'no launch-record source is configured',
  'record-source-failed': 'the launch-record source could not be read',
  'record-not-indexed-yet': 'this token was just launched and its launch record is not listed by the Arweave index yet',
  'rpc-unavailable': 'the Solana RPC providers could not be reached',
  'rpc-wrong-cluster': 'the RPC provider serves a different Solana cluster',
  'evidence-unavailable': 'required launch evidence cannot be read right now',
  'record-lookup-incomplete': 'not every stored launch record could be checked right now',
};

export function TradePanel({
  mint,
  environment,
  wallet,
  userRpc,
  symbol,
  onGateChange,
  liveState,
  postGrad,
  onOwnTrade,
}: {
  mint: Address;
  environment: AppEnvironment;
  wallet: WalletController;
  userRpc?: UserRpc;
  symbol: string | null;
  onGateChange?: (gate: TradeGate | null, error: string | null) => void;
  liveState?: Readonly<{ contextSlot: bigint; quoteReserveAtoms: bigint; trading: DbcTradingState }> | null;
  postGrad?: Readonly<{ resolution: DammMarketResolution | null; liveSlot: bigint | null; onTraded: (signature?: Signature) => void }>;
  onOwnTrade?: (signature: Signature) => void;
}) {
  const onGateRef = useRef(onGateChange);
  onGateRef.current = onGateChange;
  const walletState = useSyncExternalStore(wallet.subscribe, wallet.getState);
  const env = useMemo(() => createTradeEnvironment(environment, userRpc), [environment, userRpc]);
  const readiness = useSendReadiness(env, pendingSendsOf(env));
  const storageOk = readiness === 'ok';
  const [gate, setGate] = useState<TradeGate | null>(null);
  const [gateError, setGateError] = useState<string | null>(null);
  const [balances, setBalances] = useState<TradeBalances | null>(null);
  const [direction, setDirection] = useState<'buy' | 'sell'>('buy');
  const latest = useRef({ direction: 'buy' as 'buy' | 'sell', amountText: '', slippageBps: DEFAULT_SLIPPAGE_BPS });
  const [amountText, setAmountText] = useState('');
  const [slippageBps, setSlippageBps] = useState(DEFAULT_SLIPPAGE_BPS);
  const [customSlippage, setCustomSlippage] = useState('');
  const [acceptHighSlippage, setAcceptHighSlippage] = useState(false);
  const [poolState, setPoolState] = useState<Readonly<{ pool: Uint8Array; config: Uint8Array; blockTime: bigint }> | null>(null);
  const [preview, setPreview] = useState<TradePreview | null>(null);
  const [result, setResult] = useState<TradeResult | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState<'wallet' | 'network'>('wallet');
  const owner = walletState.status === 'connected' ? (walletState.connected?.accounts[0]?.address ?? null) : null;
  const official = gate?.status === 'official' ? gate : null;
  const tokenLabel = symbol ? `${symbol} (creator-provided symbol)` : 'token';
  const sym = symbol ?? 'token';

  const loadGate = useCallback(async () => {
    document.body.dataset.tradeGate = 'loading';
    try {
      const next = await resolveTradeGate(env, mint);
      setGate(next);
      onGateRef.current?.(next, null);
      document.body.dataset.tradeGate = next.status === 'official' ? `official-${next.trading}` : next.status;
    } catch (e) {
      setGateError(describeError(e));
      onGateRef.current?.(null, describeError(e));
      document.body.dataset.tradeGate = 'error';
    }
  }, [env, mint]);

  useEffect(() => {
    setGate(null);
    setGateError(null);
    onGateRef.current?.(null, null);
    setPreview(null);
    setResult(null);
    void loadGate();
  }, [loadGate]);

  const [retryAttempt, setRetryAttempt] = useState(0);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const freshNoPool = gate?.status === 'no-pool' && isFreshLocalLaunch(mint);
  const retryable = gateError !== null || gate?.status === 'unavailable' || (freshNoPool && retryAttempt < FRESH_LAUNCH_RETRIES);
  useEffect(() => {
    if (!retryable) {
      setRetryAttempt(0);
      setRetryAt(null);
      return;
    }
    const delay = gateRetryDelayMs(retryAttempt);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const arm = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return setRetryAt(null);
      setRetryAt(Date.now() + delay);
      timer = setTimeout(() => {
        timer = null;
        setRetryAt(null);
        setRetryAttempt((a) => a + 1);
        void loadGate();
      }, delay);
    };
    arm();
    document.addEventListener('visibilitychange', arm);
    return () => {
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener('visibilitychange', arm);
    };
  }, [retryable, retryAttempt, loadGate]);
  const retryNow = () => {
    setRetryAt(null);
    setRetryAttempt((a) => a + 1);
    void loadGate();
  };

  useEffect(() => {
    setBalances(null);
    setPreview(null);
    if (!official || !owner) return;
    readTradeBalances(env, official.baseMint, owner).then(setBalances, (e: unknown) => setError(describeError(e)));
  }, [env, official, owner]);

  const estimateSlot = amountText.trim() === "" ? null : (liveState?.contextSlot ?? null);
  useEffect(() => {
    if (!official) return setPoolState(null);
    let cancelled = false;
    env.readChain
      .getAccounts([official.pool, official.config])
      .then(([pool, config]) => {
        if (cancelled || !pool?.account || !config?.account) return;
        setPoolState({ pool: pool.account.data, config: config.account.data, blockTime: pool.contextBlockTime });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [env, official, estimateSlot]);

  useEffect(() => {
    if (!liveState || !official) return;
    if (liveState.trading !== official.trading) {
      void loadGate();
      return;
    }
    if (!owner || preview || busy) return;
    readTradeBalances(env, official.baseMint, owner).then(
      (next) => setBalances((prev) => (prev !== null && prev.owner === next.owner && prev.contextSlot > next.contextSlot ? prev : next)),
      () => undefined,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveState?.contextSlot]);

  latest.current = { direction, amountText, slippageBps };
  const decimalsIn = direction === 'buy' ? WRAPPED_ZEC_DECIMALS : BASE_TOKEN_DECIMALS;
  const parsed = amountText.trim() === '' ? null : parseTokenAmount(amountText, decimalsIn);
  const buying = direction === 'buy';
  const availableAtoms = buying ? (balances?.zec.exists ? balances.zec.amount : 0n) : balances?.token.exists ? balances.token.amount : 0n;
  const edit = (fn: () => void) => {
    fn();
    setPreview(null);
    setResult(null);
    setError(null);
    setStatus('');
  };

  const estimate = useMemo(() => {
    if (!official || !poolState || !parsed?.ok) return null;
    return estimateTrade({
      poolData: poolState.pool,
      configData: poolState.config,
      currentPoint: poolState.blockTime,
      direction,
      amountIn: parsed.atoms,
      slippageBps,
      quoteReserveAtoms: liveState?.quoteReserveAtoms ?? official.quoteReserve,
      thresholdAtoms: official.thresholdAtoms,
    });
  }, [official, poolState, parsed, direction, slippageBps, liveState?.quoteReserveAtoms]);

  const customParsed = customSlippage.trim() === '' ? null : parseSlippagePercent(customSlippage);
  const highSlippage = slippageBps > 1_000;
  const blockedByHighSlippage = highSlippage && !acceptHighSlippage;

  const applyCustomSlippage = () => {
    if (!customParsed?.ok) return;
    edit(() => {
      setSlippageBps(customParsed.bps);
      setAcceptHighSlippage(false);
    });
  };

  const quote = async (keepError = false) => {
    if (!official || !owner || !parsed?.ok || blockedByHighSlippage) return;
    setBusy(true);
    if (!keepError) setError(null);
    setResult(null);
    setStatus('Preparing quote and simulating…');
    const asked = { direction, amountText, slippageBps };
    try {
      const prepared = await prepareTrade(env, official, { direction, amountIn: parsed.atoms, slippageBps }, owner);
      const now = latest.current;
      if (now.direction !== asked.direction || now.amountText !== asked.amountText || now.slippageBps !== asked.slippageBps) {
        setPreview(null);
        setStatus('The trade changed while it was being checked. Review it again.');
        return;
      }
      setPreview(prepared);
      setStatus('Review the trade, then sign.');
    } catch (e) {
      setPreview(null);
      setError(describeError(e));
      setStatus('');
    } finally {
      setBusy(false);
    }
  };

  const leaveReview = (keepAmount: boolean) => {
    setPreview(null);
    setResult(null);
    setError(null);
    setStatus(keepAmount ? 'Trade not signed. Edit the amount and review again.' : 'Trade cancelled. Nothing was signed or sent.');
    if (!keepAmount) setAmountText('');
  };

  const submit = async () => {
    if (!preview) return;
    const signer = wallet.getSigner();
    if (!signer) {
      setError('Connect a wallet that supports transaction signing.');
      return;
    }
    setBusy(true);
    setError(null);
    setWaiting('wallet');
    setStatus('');
    let rebuild = false;
    try {
      const submitted = await signAndSubmitTrade(env, preview, signer);
      document.body.dataset.tradeSignature = submitted.signature;
      setWaiting('network');
      setStatus(submitted.sendUncertain ? `Solana did not confirm that it received the trade. Checking whether it lands (do not trade again until this finishes)…` : 'Sent. Waiting for Solana to finalize it…');
      const r = await confirmTrade(env, preview, submitted);
      setResult(r);
      setPreview(null);
      if (r.status !== 'unknown') setBalances(r.balancesAfter);
      setStatus('');
      if (r.status === 'success') {
        setAmountText('');
        setAcceptHighSlippage(false);
        onOwnTrade?.(r.signature);
        void loadGate();
      }
    } catch (e) {
      setError(describeError(e));
      setStatus('');
      rebuild = e instanceof TradeError && REBUILD_CODES.has(e.code);
      if (!rebuild) setPreview(null);
    } finally {
      setBusy(false);
    }
    if (rebuild) {
      setPreview(null);
      await quote(true);
    }
  };

  const signer = owner ? wallet.getSigner() : null;
  const currentTrading = official ? (liveState && liveState.trading !== 'active' ? liveState.trading : official.trading) : null;
  const tradable = currentTrading === 'active';
  const lifecycle = tradeLifecycle(currentTrading, postGrad?.resolution);
  const dammMarket = postGrad?.resolution?.status === 'verified' ? postGrad.resolution.market : null;
  useEffect(() => {
    if (official && !tradable && !busy) setPreview(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tradable]);
  const s = preview?.summary;
  const inAsset = s?.direction === 'buy' ? 'ZEC' : sym;
  const outAsset = s?.direction === 'buy' ? sym : 'ZEC';
  const progressAfter = s ? (s.curve.thresholdAtoms === 0n ? 0n : (s.curve.afterQuoteReserveAtoms * 10_000n) / s.curve.thresholdAtoms) : 0n;
  const reviewImpact = s ? impactBpsFromSqrt(preview!.quote.currentSqrtPrice, preview!.quote.nextSqrtPrice) : 0n;

  return (
    <section aria-labelledby="trade-heading" data-testid="trade-panel" data-lifecycle={lifecycle}>
      <h2 id="trade-heading">Trade</h2>
      <p data-testid="trade-gate" className={gate?.status === 'official' && !gateError ? 'zk-small zk-muted' : undefined}>
        {gateError
          ? `Official verification could not complete: ${gateError}`
          : gate === null
            ? 'Verifying official zkfun launch…'
            : gate.status === 'official'
              ? lifecycle === 'graduated-trading'
                ? 'Graduated · Meteora pool verified · launch checks passed in this browser.'
                : lifecycle === 'bonding'
                  ? 'Launch checks passed in this browser.'
                  : 'Launch checks passed in this browser.'
              : gate.status === 'non-official'
                ? 'NOT A zkfun LAUNCH: this token failed zkfun’s launch checks. zkfun does not offer trading for it.'
                : gate.status === 'no-pool' && freshNoPool
                  ? 'Your launch is final on Solana; the data providers are catching up. Checking again…'
                  : gate.status === 'no-pool'
                  ? 'NOT A zkfun LAUNCH: no pool exists under an approved zkfun config for this mint.'
                  : gate.treatAsNotOfficial === true
                    ? `${NO_VALID_RECORD_SENTENCE} zkfun offers no trading. (The check is repeated later; this is not a final verdict.)`
                  : gate.reason === 'record-source-failed'
                    ? `Official verification could not complete: ${gate.detail}`
                    : `UNAVAILABLE: ${UNAVAILABLE_SUMMARY[gate.reason]}, so official status cannot be checked and zkfun offers no trading. This is not a NON-OFFICIAL result.`}
      </p>
      {official && (
        <details className="zk-small zk-trade-fold" data-testid="trade-gate-details">
          <summary>Verification details</summary>
          {lifecycle === 'bonding' && (
            <p data-testid="trade-curve" className="zk-small">
              {`Bonding curve active: ${formatZecAtoms(liveState?.quoteReserveAtoms ?? official.quoteReserve)} of ${formatZecAtoms(official.thresholdAtoms)} ZEC in the curve reserve.`}
            </p>
          )}
          <p>
            Pool <code>{official.pool}</code> · approved {formatZecAtoms(official.thresholdAtoms)} ZEC config · launch oracle status {oracleStatusWords(official.oracleStatus)}.{' '}
            <a href="#/verify">What is checked</a>
          </p>
        </details>
      )}
      {gate?.status === 'non-official' && (
        <details className="zk-small">
          <summary>Why it is not official</summary>
          <ul>
            {gate.failures.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </details>
      )}
      {gate?.status === 'unavailable' && (
        <details className="zk-small" data-testid="trade-gate-unavailable-detail">
          <summary>Details</summary>
          <p>{gate.detail}</p>
        </details>
      )}
      {(gateError !== null || (gate !== null && gate.status !== 'official')) && (
        <p className="zk-small" data-testid="trade-recheck-row" data-retrying={retryable ? 'true' : 'false'}>
          <button className="zk-btn-sm" data-testid="trade-recheck" disabled={busy} onClick={retryNow}>
            {retryable ? 'Retry now' : 'Check again'}
          </button>{' '}
          <span className="zk-muted" data-testid="trade-retry-note">
            {retryable
              ? `Nothing is remembered. zkfun checks again automatically ${retryAt !== null ? `within ${gateRetryDelayMs(retryAttempt) / 1000} s` : 'when this tab is visible again'}, then at most every 30 s while it stays unavailable. Retry now is optional.`
              : 'If this token launched moments ago, its launch record may still be on its way to the sources this page reads. Check again in a minute.'}
          </span>
        </p>
      )}
      {official && lifecycle !== 'graduated-trading' && lifecycle !== 'bonding' && (
        <p data-testid="trade-curve" className="zk-small zk-alert" role="status">
          {lifecycle === 'graduation-pending'
              ? 'Graduating: the bonding curve is full, so bonding-curve trading is closed. The token is moving to Meteora’s standard pool; trading resumes here automatically once the new pool is verified.'
              : lifecycle === 'migrated-verifying'
                ? 'Graduated: the token moved to Meteora’s standard pool. zkfun is checking the new pool; trading opens here as soon as it is verified.'
                : lifecycle === 'migrated-unavailable'
                  ? `Graduated: the graduation details cannot be read right now (${postGrad?.resolution?.status === 'unavailable' ? postGrad.resolution.detail : 'provider unavailable'}). Trading here stays off until it verifies; this is not a verdict about the token.`
                  : `Graduated, but the graduation did not verify (${postGrad?.resolution?.status === 'invalid' ? postGrad.resolution.detail : 'unknown'}). zkfun offers no trading for this pool.`}
        </p>
      )}
      {official && dammMarket && postGrad && (
        <DammTradePanel market={dammMarket} environment={environment} wallet={wallet} userRpc={userRpc} symbol={sym} liveSlot={postGrad.liveSlot} onTraded={postGrad.onTraded} />
      )}

      {official && tradable && (
        <>
          {walletState.status !== 'connected' ? (
            <p>
              Connect a Solana wallet to trade:{' '}
              {walletState.wallets.length === 0
                ? 'no Wallet Standard wallet found.'
                : walletState.wallets.map((w) => (
                    <button key={w.name} data-testid={`trade-connect-${w.name}`} onClick={() => void wallet.connect(w.name)}>
                      {w.name}
                    </button>
                  ))}
            </p>
          ) : (
            <details className="zk-small zk-trade-wallet" data-testid="trade-balances-section">
              <summary data-testid="trade-wallet-line">
                <span className="zk-trade-wallet-addr" title={owner ?? undefined}>{owner ? shortAddress(owner) : ''}</span>
                {balances && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span>{compactAmount(balances.zec.exists ? balances.zec.amount : 0n, WRAPPED_ZEC_DECIMALS)} ZEC</span>
                    <span aria-hidden="true"> · </span>
                    <span>{compactAmount(balances.token.exists ? balances.token.amount : 0n, BASE_TOKEN_DECIMALS)} {sym}</span>
                  </>
                )}
                {signer ? '' : ' (this wallet cannot sign transactions)'}
              </summary>
              <p className="zk-trade-wallet-full">
                Wallet <code data-testid="trade-owner">{owner}</code>
              </p>
              {balances && (
                <ul data-testid="trade-balances" className="zk-plain-list">
                  <li>Wrapped ZEC: {balances.zec.exists ? <Units atoms={balances.zec.amount} decimals={WRAPPED_ZEC_DECIMALS} /> : '0 (no wrapped ZEC account)'}</li>
                  <li>
                    {tokenLabel}: {balances.token.exists ? <Units atoms={balances.token.amount} decimals={BASE_TOKEN_DECIMALS} /> : '0 (no token account yet)'}
                  </li>
                  <li>SOL for network fees: {formatTokenAmount(balances.sol, 9)}</li>
                  <li className="zk-dim">Confirmed final on Solana</li>
                </ul>
              )}
            </details>
          )}

          <div hidden={preview !== null} data-testid="trade-form">
          <div className="zk-trade-dir" role="group" aria-label="Trade direction">
            <button className="zk-side zk-side-buy" data-testid="trade-buy" disabled={busy} aria-pressed={buying} onClick={() => edit(() => { setDirection('buy'); setAmountText(''); })}>
              Buy {sym}
            </button>
            <button className="zk-side zk-side-sell" data-testid="trade-sell" disabled={busy} aria-pressed={!buying} onClick={() => edit(() => { setDirection('sell'); setAmountText(''); })}>
              Sell {sym}
            </button>
          </div>

          <div className="zk-field zk-trade-amount">
            <div className="zk-trade-label">
              <label htmlFor="trade-amount-input">{buying ? 'You pay (ZEC)' : `You sell (${sym})`}</label>
              {balances && (
                <span className="zk-small zk-muted" data-testid="trade-available">
                  Available: <strong>{compactAmount(availableAtoms, decimalsIn)}</strong> {buying ? 'ZEC' : sym}
                </span>
              )}
            </div>
            <div className="zk-row">
              <input id="trade-amount-input" data-testid="trade-amount" disabled={busy} inputMode="decimal" placeholder="0.0" value={amountText} onChange={(e) => edit(() => setAmountText(e.target.value))} />
              {!buying && (
                <button className="zk-max" data-testid="trade-max" disabled={busy || !balances?.token.exists || balances.token.amount === 0n} onClick={() => edit(() => setAmountText(formatTokenAmount(balances!.token.amount, BASE_TOKEN_DECIMALS)))}>
                  MAX
                </button>
              )}
            </div>
          </div>
          <div className="zk-intervals zk-trade-quick" role="group" aria-label={buying ? 'Amount shortcuts' : 'Sell part of your balance'} data-testid="trade-shortcuts">
            {buying
              ? BUY_PRESETS_ZEC.map((preset) => (
                  <button key={preset.label} className="zk-btn-sm" data-testid={`trade-preset-${preset.label}`} disabled={busy} onClick={() => edit(() => setAmountText(preset.label))}>
                    {preset.label} ZEC
                  </button>
                ))
              : SELL_PERCENTS.map((percent) => (
                  <button
                    key={percent}
                    className="zk-btn-sm"
                    data-testid={`trade-percent-${percent}`}
                    disabled={busy || availableAtoms === 0n}
                    onClick={() => edit(() => setAmountText(formatTokenAmount(percentOfBalance(availableAtoms, percent), BASE_TOKEN_DECIMALS)))}
                  >
                    {percent}%
                  </button>
                ))}
          </div>
          {parsed && !parsed.ok && (
            <p role="alert" className="zk-small" data-testid="trade-amount-error">
              {parsed.error}
            </p>
          )}

          <details className="zk-small zk-trade-slippage" data-testid="trade-slippage-details" role="group" aria-label="Slippage protection">
            <summary>
              Slippage protection: <strong data-testid="trade-slippage-summary">{formatSlippagePercent(slippageBps)}</strong>
            </summary>
            <div className="zk-trade-slippage-body">
              {SLIPPAGE_PRESETS_BPS.map((bps) => (
                <button key={bps} className="zk-btn-sm" data-testid={`trade-slippage-${bps}`} disabled={busy} aria-pressed={slippageBps === bps} onClick={() => edit(() => { setSlippageBps(bps); setCustomSlippage(''); setAcceptHighSlippage(false); })}>
                  {bps / 100}%
                </button>
              ))}
              <span className="zk-row">
                <label htmlFor="trade-slippage-custom-input">Custom</label>
                <input
                  id="trade-slippage-custom-input"
                  data-testid="trade-slippage-custom"
                  disabled={busy}
                  inputMode="decimal"
                  size={5}
                  placeholder="12.5"
                  value={customSlippage}
                  onChange={(e) => setCustomSlippage(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyCustomSlippage();
                  }}
                />
                <span aria-hidden="true">%</span>
                <button className="zk-btn-sm" data-testid="trade-slippage-apply" disabled={busy || !customParsed?.ok} onClick={applyCustomSlippage}>
                  Use
                </button>
                <span className="zk-muted" data-testid="trade-slippage-current">
                  Using {formatSlippagePercent(slippageBps)}
                </span>
              </span>
              {customParsed && !customParsed.ok && (
                <p role="alert" className="zk-field-error" data-testid="trade-slippage-error">
                  {customParsed.error}
                </p>
              )}
            </div>
          </details>
          {highSlippage && (
            <p className="zk-alert zk-alert-bad zk-small" data-testid="trade-slippage-warning">
              {formatSlippagePercent(slippageBps)} slippage means you accept receiving up to {formatSlippagePercent(slippageBps)} less than the expected amount. On a
              bonding curve that can be a large loss.{' '}
              <label>
                <input type="checkbox" data-testid="trade-slippage-confirm" checked={acceptHighSlippage} onChange={(e) => setAcceptHighSlippage(e.target.checked)} /> I understand
              </label>
            </p>
          )}

          {estimate && parsed?.ok && !preview && (
            <div className="zk-trade-estimate" data-testid="trade-estimate" data-impact-bps={estimate.impactBps.toString()}>
              <dl className="zk-kv">
                <div style={{ display: 'contents' }} data-testid="trade-estimate-out">
                  <dt>You get about</dt>
                  <dd>
                    <strong>{compactAmount(estimate.outputAmount, buying ? BASE_TOKEN_DECIMALS : WRAPPED_ZEC_DECIMALS)}</strong> {buying ? sym : 'ZEC'}
                  </dd>
                </div>
                <div style={{ display: 'contents' }} data-testid="trade-estimate-min">
                  <dt>At least</dt>
                  <dd>
                    {compactAmount(estimate.minimumAmountOut, buying ? BASE_TOKEN_DECIMALS : WRAPPED_ZEC_DECIMALS)} {buying ? sym : 'ZEC'} <span className="zk-muted">at {formatSlippagePercent(slippageBps)} slippage</span>
                  </dd>
                </div>
                <div style={{ display: 'contents' }} data-testid="trade-estimate-impact">
                  <dt>Price impact</dt>
                  <dd className={impactTone(estimate.impactBps) === 'severe' ? 'zk-impact-severe' : impactTone(estimate.impactBps) === 'warn' ? 'zk-impact-warn' : undefined}>
                    {formatSignedBpsValue(estimate.impactBps)}
                  </dd>
                </div>
              </dl>
              {impactTone(estimate.impactBps) !== 'normal' && (
                <p className="zk-alert zk-alert-bad zk-small" role="status" data-testid="trade-impact-warning">
                  This trade moves the curve price by {formatSignedBpsValue(estimate.impactBps)}. Check the amount before you continue.
                </p>
              )}
              <details className="zk-small zk-trade-fold" data-testid="trade-exact">
                <summary>Exact numbers</summary>
                <p data-testid="trade-estimate-fee">Fee 1.25%: {compactAmount(estimate.feeAtoms, WRAPPED_ZEC_DECIMALS)} ZEC</p>
                <p data-testid="trade-estimate-curve">
                  Curve after: {formatBps(estimate.progressBps)} ({formatZecAtoms(estimate.afterQuoteReserveAtoms)} of {formatZecAtoms(official.thresholdAtoms)} wrapped ZEC)
                </p>
                <p>
                  Expected receive: <Units atoms={estimate.outputAmount} decimals={buying ? BASE_TOKEN_DECIMALS : WRAPPED_ZEC_DECIMALS} /> · fee <Units atoms={estimate.feeAtoms} decimals={WRAPPED_ZEC_DECIMALS} /> wrapped ZEC · minimum{' '}
                  <Units atoms={estimate.minimumAmountOut} decimals={buying ? BASE_TOKEN_DECIMALS : WRAPPED_ZEC_DECIMALS} />
                </p>
                <p data-testid="trade-available-raw">Your balance: {availableAtoms.toString()} raw units</p>
                <p data-testid="trade-raw">
                  = {parsed.atoms.toString()} raw units ({decimalsIn} decimals)
                </p>
                <p className="zk-muted">Estimated from the pool's current state. The next step simulates the exact transaction.</p>
              </details>
            </div>
          )}

          <p className="zk-row zk-trade-actions zk-trade-form-actions">
            <button className="zk-btn zk-btn-primary zk-side-action" data-side={buying ? 'buy' : 'sell'} data-testid="trade-quote" disabled={busy || !owner || !parsed?.ok || blockedByHighSlippage} aria-busy={busy && preview === null && status.startsWith('Preparing') ? true : undefined} onClick={() => void quote()}>
              {busy && preview === null && status.startsWith('Preparing') ? 'Checking the trade…' : buying ? 'Review buy' : 'Review sell'}
            </button>
            {amountText.trim() !== '' && (
              <button data-testid="trade-clear" disabled={busy} onClick={() => edit(() => setAmountText(''))}>
                Clear
              </button>
            )}
            {blockedByHighSlippage && <span className="zk-small zk-muted"> Confirm the high slippage warning first.</span>}
          </p>
          </div>
        </>
      )}

      {s && preview && (
        <div data-testid="trade-review" className="zk-review zk-trade-review" data-side={s.direction}>
          <div className="zk-row zk-between">
            <h3 style={{ margin: 0 }}>Review {s.direction === 'buy' ? 'BUY' : 'SELL'}</h3>
            <span className="zk-pill zk-pill-live" data-testid="trade-simulation">
              Simulation passed
            </span>
          </div>
          <dl className="zk-kv zk-trade-review-kv">
            <div style={{ display: 'contents' }} data-testid="trade-input">
              <dt>{s.direction === 'buy' ? 'You pay' : 'You sell'}</dt>
              <dd>
                <strong>{groupedAmount(s.input.maximumAtoms, s.input.decimals)}</strong> {inAsset}
                {s.input.refundAtoms > 0n && (
                  <span className="zk-small zk-muted">
                    {' '}
                    — only {groupedAmount(s.input.expectedAtoms, s.input.decimals)} is expected to be used because this buy completes the curve; the rest stays in
                    your wallet
                  </span>
                )}
              </dd>
            </div>
            <div style={{ display: 'contents' }} data-testid="trade-expected-out">
              <dt>You receive</dt>
              <dd>
                about <strong>{groupedAmount(s.output.expectedAtoms, s.output.decimals)}</strong> {outAsset}
              </dd>
            </div>
            <div style={{ display: 'contents' }} data-testid="trade-min-out">
              <dt>Minimum received</dt>
              <dd>
                {groupedAmount(s.output.minimumAtoms, s.output.decimals)} {outAsset} <span className="zk-small zk-muted">(slippage {s.slippageBps / 100}%, enforced by the transaction)</span>
              </dd>
            </div>
            <div style={{ display: 'contents' }} data-testid="trade-fee">
              <dt>Fee 1.25%</dt>
              <dd>
                {groupedAmount(s.fee.totalAtoms, WRAPPED_ZEC_DECIMALS)} ZEC, {s.direction === 'buy' ? 'taken from what you pay' : 'taken from what you receive'}
                <details className="zk-small zk-trade-fold" data-testid="trade-fee-split">
                  <summary>Where the fee goes</summary>
                  Meteora {groupedAmount(s.fee.meteoraAtoms, WRAPPED_ZEC_DECIMALS)} + creator {groupedAmount(s.fee.creatorAtoms, WRAPPED_ZEC_DECIMALS)} + zkfun{' '}
                  {groupedAmount(s.fee.zkfunAtoms, WRAPPED_ZEC_DECIMALS)}. No other zkfun fee; no referral.
                </details>
              </dd>
            </div>
            <div style={{ display: 'contents' }} data-testid="trade-price">
              <dt>Price impact</dt>
              <dd className={impactTone(reviewImpact) === 'severe' ? 'zk-impact-severe' : impactTone(reviewImpact) === 'warn' ? 'zk-impact-warn' : undefined}>
                {formatSignedBpsValue(reviewImpact)} <span className="zk-small zk-muted">curve price change</span>
              </dd>
            </div>
          </dl>
          <details data-testid="trade-technical" className="zk-small zk-trade-fold">
            <summary>Technical transaction details</summary>
            <KeyValues
              items={[
                ['Curve progress after', <span data-testid="trade-curve-after">{formatBps(progressAfter > 10_000n ? 10_000n : progressAfter)} ({formatZecAtoms(s.curve.afterQuoteReserveAtoms)} of {formatZecAtoms(s.curve.thresholdAtoms)} wrapped ZEC){s.curve.completesCurve && ' — this trade completes the bonding curve'}</span>],
                [s.direction === 'sell' ? 'You sell (raw units)' : 'You pay (raw units)', <code>{s.input.maximumAtoms.toString()}</code>],
                ['Fee (raw units)', <code>{s.fee.totalAtoms.toString()}</code>],
                ['Expected receive (raw units)', <code>{s.output.expectedAtoms.toString()}</code>],
                ['Minimum received (raw units)', <code>{s.output.minimumAtoms.toString()}</code>],
                ['Encoded minimum output (raw units)', <code data-testid="trade-encoded-minimum">{preview.intent.minimumAmountOut.toString()}</code>],
                ['Trader', <code>{s.trader}</code>],
                ['Pool', <code>{s.pool}</code>],
                ['Token mint', <code>{s.baseMint}</code>],
                ['Wrapped ZEC mint', <code>{s.quoteMint}</code>],
                ['Curve price', `${s.price.beforeZecPerToken} → ${s.price.afterZecPerToken} wrapped ZEC per token (${s.price.changeBps} bps)`],
                ['Transaction', `${s.transactionBytes} bytes; simulation passed with ${s.simulatedComputeUnits ?? '?'} compute units; pool state slot ${s.poolContextSlot.toString()}`],
              ]}
            />
            <ol data-testid="trade-instructions" className="zk-small">
              {s.instructions.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ol>
          </details>
          {!storageOk && <PendingStorageBlocked testId="trade-storage-blocked" reason={readiness} />}
          <div className="zk-row zk-trade-actions">
            <button
              className="zk-btn zk-btn-primary zk-side-action"
              data-side={s.direction}
              data-testid="trade-submit"
              disabled={busy || !signer || !storageOk}
              aria-busy={busy ? true : undefined}
              onClick={() => void submit()}
            >
              {busy ? (waiting === 'network' ? 'Waiting for Solana…' : `Approve in ${signer?.walletName ?? 'your wallet'}…`) : s.direction === 'buy' ? 'Sign and buy' : 'Sign and sell'}
            </button>
            <button data-testid="trade-back" disabled={busy} onClick={() => leaveReview(true)}>
              Back
            </button>
            <button data-testid="trade-cancel" disabled={busy} onClick={() => leaveReview(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {status && <p data-testid="trade-status" role="status" className="zk-small">{status}</p>}
      {error && (
        <p role="alert" data-testid="trade-error">
          {error}
        </p>
      )}
      {result && (
        <p data-testid="trade-result" role="status" data-status={result.status} className="zk-trade-result">
          {result.status === 'success' ? (
            <>
              {result.zecDeltaAtoms < 0n ? 'Bought' : 'Sold'} <strong>{compactAmount(result.tokenDeltaAtoms < 0n ? -result.tokenDeltaAtoms : result.tokenDeltaAtoms, BASE_TOKEN_DECIMALS)} {sym}</strong> for{' '}
              <strong>{compactAmount(result.zecDeltaAtoms < 0n ? -result.zecDeltaAtoms : result.zecDeltaAtoms, WRAPPED_ZEC_DECIMALS)} ZEC</strong>. Final on Solana. <SignatureLink signature={result.signature} environment={environment} />
            </>
          ) : result.status === 'failed' ? (
            <>Failed: {result.message} [{result.code}] <SignatureLink signature={result.signature} environment={environment} /></>
          ) : result.status === 'expired' ? (
            <>Expired without landing. Nothing was traded. <SignatureLink signature={result.signature} environment={environment} /></>
          ) : (
            <>{result.message} <SignatureLink signature={result.signature} environment={environment} /></>
          )}
        </p>
      )}
    </section>
  );
}
