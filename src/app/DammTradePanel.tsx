import { scrubKitWording } from '../chain/rpc-plain-error';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import type { Signature } from '@solana/kit';
import type { UserRpc } from '../chain/rpc-routing';
import { WRAPPED_ZEC_DECIMALS } from '../chain/constants';
import { BASE_TOKEN_DECIMALS } from '../launch/constants';
import {
  DammTradeError,
  confirmDammTrade,
  estimateDammTrade,
  maxBuyAtoms,
  maxSellAtoms,
  prepareDammTrade,
  readTradeBalances,
  signAndSubmitDammTrade,
  solNeededLamports,
  type DammTradePreview,
  type DammTradeResult,
  type TradeBalances,
} from '../postgrad/flow';
import type { VerifiedDammMarket } from '../postgrad/market';
import { formatTokenAmount, parseTokenAmount } from '../trade/amount';
import { BUY_PRESETS_ZEC, SELL_PERCENTS, formatSlippagePercent, impactTone, parseSlippagePercent, percentOfBalance } from '../trade/inputs';
import type { WalletController } from '../wallet/wallet';
import { createTradeEnvironment, type AppEnvironment } from './environment';
import { FEES } from './fees';
import { SLIPPAGE_PRESETS, usePref } from './prefs';
import { pendingSendsOf } from '../chain/pending-sends';
import { useSendReadiness } from './pending-sends-storage';
import { KeyValues, PendingStorageBlocked, formatBps } from './ui';

const REBUILD_CODES = new Set(['quote-stale', 'quote-expired', 'blockhash-expired']);
const PLAIN_CODES = new Set(['pending-state-unsaved', 'send-in-progress', 'send-lock-unavailable']);
const describeError = (e: unknown) => scrubKitWording((e instanceof DammTradeError ? (PLAIN_CODES.has(e.code) ? e.message : `${e.message} [${e.code}]`) : e instanceof Error ? e.message : String(e)));
const sol = (lamports: bigint) => `${formatTokenAmount(lamports, 9)} SOL`;
const formatSignedBpsValue = (bps: bigint) => `${bps > 0n ? '+' : bps < 0n ? '-' : ''}${formatBps(bps < 0n ? -bps : bps)}`;

function Units({ atoms, decimals }: { atoms: bigint; decimals: number }) {
  return (
    <>
      {formatTokenAmount(atoms, decimals)} <span className="zk-raw">({atoms.toString()} raw)</span>
    </>
  );
}

function FeeLine({ atoms, testId, split }: { atoms: bigint; testId: string; split?: Readonly<{ creatorAtoms: bigint; zkfunAtoms: bigint; meteoraAtoms: bigint; otherLpAtoms: bigint }> }) {
  return (
    <div style={{ display: 'contents' }} data-testid={testId}>
      <dt>Trading fee {FEES.postGrad.total}</dt>
      <dd>
        <Units atoms={atoms} decimals={WRAPPED_ZEC_DECIMALS} /> wrapped ZEC
        <details className="zk-small" data-testid={`${testId}-breakdown`}>
          <summary>Fee breakdown</summary>
          <span>
            Creator ~{FEES.postGrad.creator} · zkfun ~{FEES.postGrad.zkfun} · Meteora ~{FEES.postGrad.meteora} of each trade
            {split && (
              <>
                {' '}
                (this trade: creator ≈ {formatTokenAmount(split.creatorAtoms, WRAPPED_ZEC_DECIMALS)}, zkfun ≈ {formatTokenAmount(split.zkfunAtoms, WRAPPED_ZEC_DECIMALS)}, Meteora{' '}
                {formatTokenAmount(split.meteoraAtoms, WRAPPED_ZEC_DECIMALS)}
                {split.otherLpAtoms > 0n ? `, other liquidity providers ≈ ${formatTokenAmount(split.otherLpAtoms, WRAPPED_ZEC_DECIMALS)}` : ''} wrapped ZEC)
              </>
            )}
            . No other zkfun fee.
          </span>
        </details>
      </dd>
    </div>
  );
}

export function DammTradePanel({
  market,
  environment,
  wallet,
  userRpc,
  symbol,
  liveSlot,
  onTraded,
}: {
  market: VerifiedDammMarket;
  environment: AppEnvironment;
  wallet: WalletController;
  userRpc?: UserRpc;
  symbol: string;
  liveSlot: bigint | null;
  onTraded: (signature?: Signature) => void;
}) {
  const walletState = useSyncExternalStore(wallet.subscribe, wallet.getState);
  const env = useMemo(() => createTradeEnvironment(environment, userRpc), [environment, userRpc]);
  const readiness = useSendReadiness(env, pendingSendsOf(env));
  const storageOk = readiness === 'ok';
  const owner = walletState.status === 'connected' ? (walletState.connected?.accounts[0]?.address ?? null) : null;
  const [balances, setBalances] = useState<TradeBalances | null>(null);
  const [direction, setDirection] = useState<'buy' | 'sell'>('buy');
  const [amountText, setAmountText] = useState('');
  const [presetSlippage, setPresetSlippage] = usePref('tradeSlippageBps');
  const [customBps, setCustomBps] = useState<number | null>(null);
  const [customSlippage, setCustomSlippage] = useState('');
  const [acceptHighSlippage, setAcceptHighSlippage] = useState(false);
  const [pool, setPool] = useState<Readonly<{ data: Uint8Array; point: bigint }> | null>(null);
  const [preview, setPreview] = useState<DammTradePreview | null>(null);
  const [result, setResult] = useState<DammTradeResult | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const slippageBps = customBps ?? presetSlippage;
  const buying = direction === 'buy';
  const decimalsIn = buying ? WRAPPED_ZEC_DECIMALS : BASE_TOKEN_DECIMALS;

  useEffect(() => {
    setBalances(null);
    setPreview(null);
    if (!owner) return;
    readTradeBalances(env, market.baseMint, owner).then(setBalances, (e: unknown) => setError(describeError(e)));
  }, [env, market, owner]);
  useEffect(() => {
    if (!owner || preview || busy || liveSlot === null) return;
    readTradeBalances(env, market.baseMint, owner).then(
      (next) => setBalances((prev) => (prev !== null && prev.owner === next.owner && prev.contextSlot > next.contextSlot ? prev : next)),
      () => undefined,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveSlot]);

  const estimateSlot = amountText.trim() === '' ? null : liveSlot;
  useEffect(() => {
    let cancelled = false;
    env.readChain
      .getAccounts([market.pool])
      .then(([snapshot]) => {
        if (cancelled || !snapshot?.account) return;
        setPool({ data: snapshot.account.data, point: market.activationType === 1 ? snapshot.contextBlockTime : snapshot.contextSlot });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [env, market, estimateSlot]);

  const parsed = amountText.trim() === '' ? null : parseTokenAmount(amountText, decimalsIn);
  const availableAtoms = balances === null ? 0n : buying ? maxBuyAtoms(balances) : maxSellAtoms(balances);
  const estimate = useMemo(
    () => (pool && parsed?.ok ? estimateDammTrade({ poolData: pool.data, currentPoint: pool.point, direction, amountIn: parsed.atoms, slippageBps }) : null),
    [pool, parsed?.ok, parsed?.ok ? parsed.atoms : null, direction, slippageBps],
  );
  const outputMissing = balances !== null && (buying ? !balances.token.exists : !balances.zec.exists);
  const solNeed = solNeededLamports(outputMissing);
  const solShort = balances !== null && balances.sol < solNeed.totalLamports;
  const customParsed = customSlippage.trim() === '' ? null : parseSlippagePercent(customSlippage);
  const highSlippage = slippageBps > 1_000;
  const blockedByHighSlippage = highSlippage && !acceptHighSlippage;
  const signer = owner ? wallet.getSigner() : null;

  const edit = (fn: () => void) => {
    fn();
    setPreview(null);
    setResult(null);
    setError(null);
    setStatus('');
  };

  const quote = async (keepError = false) => {
    if (!owner || !parsed?.ok || blockedByHighSlippage) return;
    setBusy(true);
    if (!keepError) setError(null);
    setResult(null);
    setStatus('Preparing quote and simulating…');
    try {
      setPreview(await prepareDammTrade(env, market, { direction, amountIn: parsed.atoms, slippageBps }, owner));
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
    const s = wallet.getSigner();
    if (!s) return setError('Connect a wallet that supports transaction signing.');
    setBusy(true);
    setError(null);
    setStatus('Waiting for the wallet signature…');
    let rebuild = false;
    try {
      const submitted = await signAndSubmitDammTrade(env, preview, s);
      document.body.dataset.tradeSignature = submitted.signature;
      setStatus(submitted.sendUncertain ? `The RPC did not confirm that it received ${submitted.signature}. Checking whether it lands (do not trade again until this finishes)…` : `Submitted ${submitted.signature}. Waiting for finalization…`);
      const r = await confirmDammTrade(env, preview, submitted);
      setResult(r);
      setPreview(null);
      if (r.status !== 'unknown') setBalances(r.balancesAfter);
      setStatus(r.status === 'success' ? 'Trade finalized. Balances refreshed from Solana.' : '');
      if (r.status === 'success') {
        setAmountText('');
        setAcceptHighSlippage(false);
      }
      onTraded(r.status === 'success' ? r.signature : undefined);
    } catch (e) {
      setError(describeError(e));
      setStatus('');
      rebuild = e instanceof DammTradeError && REBUILD_CODES.has(e.code);
      if (!rebuild) setPreview(null);
    } finally {
      setBusy(false);
    }
    if (rebuild) {
      setPreview(null);
      await quote(true);
    }
  };

  const s = preview?.summary;
  const outAsset = (d: 'buy' | 'sell') => (d === 'buy' ? symbol : 'wrapped ZEC');
  return (
    <div data-testid="damm-trade" data-pool={market.pool}>
      <p className="zk-small" data-testid="damm-trade-mode" style={{ marginTop: 0 }}>
        <strong>Graduated.</strong> This token now trades in Meteora’s standard pool (DAMM v2) — same token, trading continues here. Trading fee {FEES.postGrad.total}.
      </p>
      {walletState.status !== 'connected' ? (
        <p>
          Connect a Solana wallet to trade:{' '}
          {walletState.wallets.length === 0
            ? 'no Wallet Standard wallet found.'
            : walletState.wallets.map((w) => (
                <button key={w.name} data-testid={`damm-connect-${w.name}`} onClick={() => void wallet.connect(w.name)}>
                  {w.name}
                </button>
              ))}
        </p>
      ) : (
        <p className="zk-small" style={{ overflowWrap: 'anywhere' }}>
          Wallet <code data-testid="damm-owner">{owner}</code> {signer ? '' : '(this wallet cannot sign transactions)'}
        </p>
      )}

      <div className="zk-trade-dir" role="group" aria-label="Trade direction">
        <button className="zk-side zk-side-buy" data-testid="damm-buy" aria-pressed={buying} onClick={() => edit(() => { setDirection('buy'); setAmountText(''); })}>
          Buy {symbol}
        </button>
        <button className="zk-side zk-side-sell" data-testid="damm-sell" aria-pressed={!buying} onClick={() => edit(() => { setDirection('sell'); setAmountText(''); })}>
          Sell {symbol}
        </button>
      </div>
      <div className="zk-trade-assets" data-testid="damm-assets">
        <span>
          <span className="zk-muted">{buying ? 'Pay with' : 'Sell'}</span> <strong>{buying ? 'wrapped ZEC' : symbol}</strong>
        </span>
        <span aria-hidden="true">→</span>
        <span>
          <span className="zk-muted">Receive</span> <strong>{outAsset(direction)}</strong>
        </span>
      </div>
      {balances && (
        <p className="zk-small" data-testid="damm-available" style={{ margin: '6px 0' }}>
          Available: <strong>{formatTokenAmount(availableAtoms, decimalsIn)}</strong> {buying ? 'wrapped ZEC' : symbol} <span className="zk-raw">({availableAtoms.toString()} raw)</span>
        </p>
      )}
      <div className="zk-field">
        <label htmlFor="damm-amount-input">{buying ? 'You pay (wrapped ZEC)' : `You sell (${symbol})`}</label>
        <div className="zk-row">
          <input id="damm-amount-input" data-testid="damm-amount" inputMode="decimal" placeholder="0.0" value={amountText} onChange={(e) => edit(() => setAmountText(e.target.value))} />
          <button
            data-testid="damm-max"
            disabled={availableAtoms === 0n}
            title={buying ? 'Your whole wrapped ZEC balance. SOL for the network fee is separate and never spent by MAX.' : 'Your whole token balance.'}
            onClick={() => edit(() => setAmountText(formatTokenAmount(availableAtoms, decimalsIn)))}
          >
            MAX
          </button>
        </div>
      </div>
      <div className="zk-intervals" role="group" aria-label={buying ? 'Amount shortcuts' : 'Sell part of your balance'} data-testid="damm-shortcuts">
        {buying
          ? BUY_PRESETS_ZEC.map((preset) => (
              <button key={preset.label} className="zk-btn-sm" data-testid={`damm-preset-${preset.label}`} onClick={() => edit(() => setAmountText(preset.label))}>
                {preset.label} ZEC
              </button>
            ))
          : SELL_PERCENTS.map((percent) => (
              <button key={percent} className="zk-btn-sm" data-testid={`damm-percent-${percent}`} disabled={availableAtoms === 0n} onClick={() => edit(() => setAmountText(formatTokenAmount(percentOfBalance(availableAtoms, percent), BASE_TOKEN_DECIMALS)))}>
                {percent}%
              </button>
            ))}
      </div>
      {parsed && !parsed.ok && (
        <p role="alert" data-testid="damm-amount-error">
          {parsed.error}
        </p>
      )}

      <div role="group" aria-label="Slippage protection" className="zk-small" style={{ marginTop: 8 }}>
        <span>Slippage protection: </span>
        {SLIPPAGE_PRESETS.map((bps) => (
          <button key={bps} className="zk-btn-sm" data-testid={`damm-slippage-${bps}`} aria-pressed={slippageBps === bps} onClick={() => edit(() => { setPresetSlippage(bps); setCustomBps(null); setCustomSlippage(''); setAcceptHighSlippage(false); })}>
            {bps / 100}%
          </button>
        ))}
        <span className="zk-row" style={{ marginTop: 6 }}>
          <label htmlFor="damm-slippage-custom-input">Custom</label>
          <input id="damm-slippage-custom-input" data-testid="damm-slippage-custom" inputMode="decimal" size={5} placeholder="2.5" value={customSlippage} onChange={(e) => setCustomSlippage(e.target.value)} />
          <span aria-hidden="true">%</span>
          <button className="zk-btn-sm" data-testid="damm-slippage-apply" disabled={!customParsed?.ok} onClick={() => customParsed?.ok && edit(() => { setCustomBps(customParsed.bps); setAcceptHighSlippage(false); })}>
            Use
          </button>
          <span className="zk-muted" data-testid="damm-slippage-current">
            Using {formatSlippagePercent(slippageBps)}
            {customBps === null ? ' (remembered on this device)' : ' (this page only)'}
          </span>
        </span>
        {customParsed && !customParsed.ok && (
          <p role="alert" className="zk-field-error" data-testid="damm-slippage-error" style={{ margin: '4px 0' }}>
            {customParsed.error}
          </p>
        )}
        {highSlippage && (
          <p className="zk-alert zk-alert-bad" data-testid="damm-slippage-warning" style={{ margin: '6px 0' }}>
            {formatSlippagePercent(slippageBps)} slippage means you accept receiving up to {formatSlippagePercent(slippageBps)} less than expected.{' '}
            <label>
              <input type="checkbox" data-testid="damm-slippage-confirm" checked={acceptHighSlippage} onChange={(e) => setAcceptHighSlippage(e.target.checked)} /> I understand
            </label>
          </p>
        )}
      </div>

      {estimate && parsed?.ok && !preview && (
        <div className="zk-review" data-testid="damm-estimate" data-impact-bps={estimate.impactBps.toString()}>
          <h3 style={{ margin: '0 0 8px' }}>Estimate</h3>
          <dl className="zk-kv">
            <div style={{ display: 'contents' }} data-testid="damm-estimate-out">
              <dt>Expected receive</dt>
              <dd>
                <Units atoms={estimate.outputAmount} decimals={buying ? BASE_TOKEN_DECIMALS : WRAPPED_ZEC_DECIMALS} /> {outAsset(direction)}
              </dd>
            </div>
            <div style={{ display: 'contents' }} data-testid="damm-estimate-min">
              <dt>Minimum received</dt>
              <dd>
                <Units atoms={estimate.minimumAmountOut} decimals={buying ? BASE_TOKEN_DECIMALS : WRAPPED_ZEC_DECIMALS} /> at {formatSlippagePercent(slippageBps)} slippage
              </dd>
            </div>
            <FeeLine atoms={estimate.feeAtoms} testId="damm-estimate-fee" />
            <div style={{ display: 'contents' }} data-testid="damm-estimate-impact">
              <dt>Price impact</dt>
              <dd className={impactTone(estimate.impactBps) === 'severe' ? 'zk-impact-severe' : impactTone(estimate.impactBps) === 'warn' ? 'zk-impact-warn' : undefined}>{formatSignedBpsValue(estimate.impactBps)}</dd>
            </div>
            <div style={{ display: 'contents' }} data-testid="damm-estimate-sol">
              <dt>Solana costs (SOL)</dt>
              <dd>
                network fee {sol(solNeed.networkFeeLamports)}
                {solNeed.accountDepositLamports > 0n && (
                  <span data-testid="damm-estimate-deposit">
                    {' '}
                    + one-time account deposit {sol(solNeed.accountDepositLamports)} for your new {buying ? 'token' : 'wrapped ZEC'} account (a Solana account cost, not a trading fee)
                  </span>
                )}
              </dd>
            </div>
          </dl>
          {solShort && (
            <p className="zk-alert zk-alert-bad" role="status" data-testid="damm-sol-short" style={{ margin: '8px 0 0' }}>
              This wallet has {sol(balances!.sol)}; this trade needs {sol(solNeed.totalLamports)} of SOL.
            </p>
          )}
          {impactTone(estimate.impactBps) !== 'normal' && (
            <p className="zk-alert zk-alert-bad" role="status" data-testid="damm-impact-warning" style={{ margin: '8px 0 0' }}>
              This trade moves the pool price by {formatSignedBpsValue(estimate.impactBps)}. Check the amount before you continue.
            </p>
          )}
          <p className="zk-small zk-muted" style={{ margin: '8px 0 0' }}>
            Estimated from the pool’s current state. The next step simulates the exact transaction and shows what your wallet would sign.
          </p>
        </div>
      )}
      {!estimate && parsed?.ok && pool && !preview && (
        <p className="zk-small zk-muted" data-testid="damm-estimate-unavailable">
          No estimate for this amount from the pool’s current state (it may be more than the pool can fill). Review trade checks it exactly.
        </p>
      )}

      <p className="zk-row">
        <button className="zk-btn zk-btn-primary zk-side-action" data-side={buying ? 'buy' : 'sell'} data-testid="damm-quote" disabled={busy || !owner || !parsed?.ok || blockedByHighSlippage} onClick={() => void quote()}>
          {buying ? 'Review buy' : 'Review sell'}
        </button>
        {amountText.trim() !== '' && (
          <button data-testid="damm-clear" disabled={busy} onClick={() => edit(() => setAmountText(''))}>
            Clear
          </button>
        )}
      </p>

      {s && preview && (
        <div data-testid="damm-review" className="zk-review" data-side={s.direction}>
          <div className="zk-row zk-between">
            <h3 style={{ margin: 0 }}>Review {s.direction === 'buy' ? 'BUY' : 'SELL'}</h3>
            <span className="zk-pill zk-pill-live" data-testid="damm-simulation">
              Simulation passed
            </span>
          </div>
          <dl className="zk-kv" style={{ marginTop: 10 }}>
            <div style={{ display: 'contents' }} data-testid="damm-review-input">
              <dt>{s.direction === 'buy' ? 'You pay' : 'You sell'}</dt>
              <dd>
                <Units atoms={s.input.atoms} decimals={s.input.decimals} /> {s.direction === 'buy' ? 'wrapped ZEC' : symbol}
              </dd>
            </div>
            <div style={{ display: 'contents' }} data-testid="damm-review-expected">
              <dt>Expected to receive</dt>
              <dd>
                <Units atoms={s.output.expectedAtoms} decimals={s.output.decimals} /> {outAsset(s.direction)}
              </dd>
            </div>
            <div style={{ display: 'contents' }} data-testid="damm-review-min">
              <dt>Minimum received</dt>
              <dd>
                <Units atoms={s.output.minimumAtoms} decimals={s.output.decimals} /> {outAsset(s.direction)}{' '}
                <span className="zk-small zk-muted">(slippage {formatSlippagePercent(s.slippageBps)}, enforced by the transaction: if the price moves further, nothing is traded)</span>
              </dd>
            </div>
            <FeeLine atoms={s.fee.totalAtoms} testId="damm-review-fee" split={s.fee} />
            <div style={{ display: 'contents' }} data-testid="damm-review-impact">
              <dt>Price impact</dt>
              <dd className={impactTone(s.impactBps) === 'severe' ? 'zk-impact-severe' : impactTone(s.impactBps) === 'warn' ? 'zk-impact-warn' : undefined}>{formatSignedBpsValue(s.impactBps)}</dd>
            </div>
            <div style={{ display: 'contents' }} data-testid="damm-review-sol">
              <dt>Solana costs (SOL)</dt>
              <dd>
                {sol(s.sol.totalLamports)}: network fee {sol(s.sol.networkFeeLamports)}
                {s.sol.accountDepositLamports > 0n ? ` + one-time deposit ${sol(s.sol.accountDepositLamports)} for your new ${s.direction === 'buy' ? 'token' : 'wrapped ZEC'} account (it stays in that token account; not a trading fee)` : ''}
              </dd>
            </div>
          </dl>
          <details data-testid="damm-technical" style={{ marginTop: 10 }}>
            <summary>Technical transaction details</summary>
            <KeyValues
              items={[
                ['Encoded minimum output (raw units)', <code data-testid="damm-encoded-minimum">{preview.intent.minimumAmountOut.toString()}</code>],
                ['Trader', <code>{s.trader}</code>],
                ['DAMM v2 pool (verified)', <code data-testid="damm-review-pool">{s.pool}</code>],
                ['Token mint', <code>{s.baseMint}</code>],
                ['Wrapped ZEC mint', <code>{s.quoteMint}</code>],
                ['Transaction', `${s.transactionBytes} bytes; simulation passed with ${s.simulatedComputeUnits ?? '?'} compute units; pool state slot ${s.poolContextSlot.toString()}`],
              ]}
            />
            <ol data-testid="damm-instructions" className="zk-small">
              {s.instructions.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ol>
          </details>
          {!storageOk && <PendingStorageBlocked testId="damm-storage-blocked" reason={readiness} />}
          <div className="zk-row" style={{ marginTop: 12 }}>
            <button className="zk-btn zk-btn-primary zk-side-action" data-side={s.direction} data-testid="damm-submit" disabled={busy || !signer || !storageOk} onClick={() => void submit()}>
              {s.direction === 'buy' ? 'Sign and buy' : 'Sign and sell'}
            </button>
            <button data-testid="damm-back" disabled={busy} onClick={() => leaveReview(true)}>
              Back / edit trade
            </button>
            <button data-testid="damm-cancel" disabled={busy} onClick={() => leaveReview(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {balances && (
        <details className="zk-small" data-testid="damm-balances-section" style={{ marginTop: 10 }}>
          <summary>Wallet balances</summary>
          <ul data-testid="damm-balances" className="zk-plain-list">
            <li>Wrapped ZEC: {balances.zec.exists ? <Units atoms={balances.zec.amount} decimals={WRAPPED_ZEC_DECIMALS} /> : '0 (no wrapped ZEC account)'}</li>
            <li>
              {symbol}: {balances.token.exists ? <Units atoms={balances.token.amount} decimals={BASE_TOKEN_DECIMALS} /> : '0 (no token account yet)'}
            </li>
            <li>SOL for network fees: {formatTokenAmount(balances.sol, 9)}</li>
            <li className="zk-dim">Finalized at slot {balances.contextSlot.toString()}</li>
          </ul>
        </details>
      )}

      {status && <p data-testid="damm-status">{status}</p>}
      {error && (
        <p role="alert" data-testid="damm-error">
          {error}
        </p>
      )}
      {result && (
        <p data-testid="damm-result" data-status={result.status}>
          {result.status === 'success'
            ? `Success (finalized, slot ${result.slot}): wrapped ZEC ${formatTokenAmount(result.zecDeltaAtoms, WRAPPED_ZEC_DECIMALS)}, ${symbol} ${formatTokenAmount(result.tokenDeltaAtoms, BASE_TOKEN_DECIMALS)}. Signature ${result.signature}`
            : result.status === 'failed'
              ? `Failed: ${result.message} [${result.code}] Signature ${result.signature}`
              : result.status === 'expired'
                ? `Expired without landing. Nothing was traded. Signature ${result.signature}`
                : `${result.message} Signature ${result.signature}`}
        </p>
      )}
    </div>
  );
}

