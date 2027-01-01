import { rentExemptLamports } from '../launch/cost';
import {
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  type Address,
  type Signature,
  type Transaction,
} from '@solana/kit';

import { checkExpired, followUntilExpired } from '../chain/expiry';
import { fetchFreshBlockhash, refreshTransactionBlockhash } from '../chain/fresh-blockhash';
import { classifySendError, describeSendError } from '../chain/send-errors';
import { WALLET_CHECK_FAILED_MESSAGE, checkWalletReturn, walletAdditionIndexes, walletCheckFailedIn, withoutWalletAdditions } from '../chain/wallet-returned';
import { DAMM_TRADE_COMPUTE_UNITS, WALLET_BUDGET_INSTRUCTIONS, priorityFeeLamports } from '../chain/compute-budget';
import { WRAPPED_ZEC_DECIMALS, WRAPPED_ZEC_MINT } from '../chain/constants';
import type { ChainTransaction, SimulationResult } from '../chain/launch-rpc';
import { PENDING_SEND_UNSAVED_MESSAGE, SEND_IN_PROGRESS_MESSAGE, SEND_LOCK_UNAVAILABLE_MESSAGE, SendInProgressError, SendLockUnavailableError, withSendLock } from '../chain/pending-sends';
import { AllRpcProvidersFailed, RpcFailure } from '../chain/rpc';
import { decodeTokenAccount } from '../chain/token-account';
import type { AccountSnapshot } from '../chain/types';
import { DAMM_FEE_DENOMINATOR, DAMM_PROTOCOL_FEE_PERCENT, DAMM_TRADING_FEE_NUMERATOR } from '../graduation/constants';
import { BASE_TOKEN_DECIMALS } from '../launch/constants';
import { LAMPORTS_PER_SIGNATURE } from '../launch/cost';
import { dammV2ProgramErrorName, decodeDammV2Position, quoteDammV2Swap, type DammSwapQuote, type DammTradeDirection } from '../meteora';
import { MAX_SLIPPAGE_BPS, MIN_SLIPPAGE_BPS, QUOTE_MAX_AGE_MS } from '../trade/constants';
import { forgetTradeSend, pendingTradeStorageReady, previousTradeInPool, readTradeBalances, rememberTradeSend, tokenDeltas, type TradeBalances } from '../trade/flow';
import type { TradeEnvironment } from '../trade/gate';
import { impactBpsFromSqrt } from '../trade/inputs';
import { U64_MAX } from '../trade/amount';
import { traderTokenAccounts } from '../trade/transaction';
import type { CreatorSigner } from '../wallet/wallet';
import { checkDammPoolState, isVerifiedDammMarket, type VerifiedDammMarket } from './market';
import { buildDammTradeTransaction, validateDammTradeMessage, type DammTradeIntent, type DammTradeTransaction } from './transaction';

export { readTradeBalances, type TradeBalances };

export const TOKEN_ACCOUNT_RENT_LAMPORTS = rentExemptLamports(165);
export const DAMM_TRADE_NETWORK_FEE_LAMPORTS = LAMPORTS_PER_SIGNATURE + priorityFeeLamports(DAMM_TRADE_COMPUTE_UNITS);

export type DammTradeFailureCode =
  | 'market-not-verified'
  | 'pool-not-official'
  | 'pool-not-tradable'
  | 'invalid-amount'
  | 'invalid-slippage'
  | 'wrong-wallet'
  | 'no-zec-account'
  | 'insufficient-zec'
  | 'no-token-balance'
  | 'insufficient-token'
  | 'token-account-frozen'
  | 'invalid-token-account'
  | 'insufficient-sol'
  | 'insufficient-balance'
  | 'insufficient-liquidity'
  | 'amount-too-small'
  | 'quote-failed'
  | 'quote-mismatch'
  | 'transaction-invalid'
  | 'slippage-exceeded'
  | 'quote-expired'
  | 'quote-stale'
  | 'blockhash-expired'
  | 'already-submitted'
  | 'previous-trade-landed'
  | 'previous-trade-uncertain'
  | 'pending-state-unsaved'
  | 'send-in-progress'
  | 'send-lock-unavailable'
  | 'missing-account'
  | 'invalid-pool-accounts'
  | 'program-error'
  | 'wallet-rejected'
  | 'wallet-invalid-transaction'
  | 'wallet-modified-transaction'
  | 'wallet-signature-invalid'
  | 'rpc-unavailable'
  | 'rpc-signature-mismatch'
  | 'wallet-check-failed'
  | 'transaction-failed';

const MESSAGES: Record<DammTradeFailureCode, string> = {
  'market-not-verified': 'The graduated pool has not passed zkfun’s graduation checks in this session.',
  'pool-not-official': 'The DAMM v2 pool no longer passes zkfun’s official pool checks.',
  'pool-not-tradable': 'The DAMM v2 pool is not accepting trades right now.',
  'invalid-amount': 'Enter an amount greater than zero that fits in a token amount.',
  'invalid-slippage': `Slippage must be between ${MIN_SLIPPAGE_BPS / 100}% and ${MAX_SLIPPAGE_BPS / 100}%.`,
  'wrong-wallet': 'The connected wallet is not the wallet this trade was prepared for.',
  'no-zec-account': 'This wallet has no wrapped ZEC account.',
  'insufficient-zec': 'Not enough wrapped ZEC in this wallet.',
  'no-token-balance': 'This wallet holds none of this token.',
  'insufficient-token': 'Not enough of this token in this wallet.',
  'token-account-frozen': 'A token account in this wallet is frozen.',
  'invalid-token-account': 'A token account in this wallet is not a valid token account for this trade.',
  'insufficient-sol': 'Not enough SOL for the network fee and any token-account deposit.',
  'insufficient-balance': 'The wallet balance is lower than the trade amount.',
  'insufficient-liquidity': 'The pool cannot fill this trade at any price in its range.',
  'amount-too-small': 'This amount is too small to produce any output after fees.',
  'quote-failed': 'A quote could not be computed for this trade.',
  'quote-mismatch': 'The quote failed independent arithmetic checks and was not used.',
  'transaction-invalid': 'The prepared transaction failed safety validation and was not signed.',
  'slippage-exceeded': 'The price moved beyond your slippage limit; nothing was traded.',
  'quote-expired': 'The quote is too old. Review the new quote before signing.',
  'quote-stale': 'The pool changed since this quote. Review the new quote before signing.',
  'blockhash-expired': 'That took longer than Solana allows (about 30 seconds). Nothing was sent. Please review and approve again.',
  'already-submitted': 'This reviewed trade was already sent to the wallet once. Review a new quote to trade again.',
  'previous-trade-landed': 'Your previous trade in this pool landed. Nothing new was signed. Check your balance, then review a new quote only if you still want another trade.',
  'previous-trade-uncertain': 'A previous trade in this pool may already have been sent. Checking it before another trade is allowed. Nothing new was signed; try again in a moment.',
  'pending-state-unsaved': PENDING_SEND_UNSAVED_MESSAGE,
  'send-in-progress': SEND_IN_PROGRESS_MESSAGE,
  'send-lock-unavailable': SEND_LOCK_UNAVAILABLE_MESSAGE,
  'missing-account': 'A required account does not exist.',
  'invalid-pool-accounts': 'The program rejected the pool accounts.',
  'program-error': 'The Meteora DAMM v2 program rejected the trade.',
  'wallet-rejected': 'The wallet did not sign the transaction.',
  'wallet-invalid-transaction': 'The wallet returned an unreadable transaction; nothing was submitted.',
  'wallet-modified-transaction': 'The wallet changed the transaction; nothing was submitted.',
  'wallet-signature-invalid': 'The wallet signature is missing or invalid; nothing was submitted.',
  'rpc-unavailable': 'The Solana RPC is unavailable. Try again.',
  'rpc-signature-mismatch': 'The RPC reported a different transaction signature.',
  'wallet-check-failed': WALLET_CHECK_FAILED_MESSAGE,
  'transaction-failed': 'The transaction failed.',
};

export class DammTradeError extends Error {
  constructor(
    readonly code: DammTradeFailureCode,
    message: string = MESSAGES[code],
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'DammTradeError';
  }
}

export const dammTradeFailureMessage = (code: DammTradeFailureCode) => MESSAGES[code];
const fail = (code: DammTradeFailureCode, details: Readonly<Record<string, unknown>> = {}, message?: string) => new DammTradeError(code, message ?? MESSAGES[code], details);
const errorJson = (value: unknown) => JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) ?? 'null';

async function rpc<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof DammTradeError) throw error;
    if (error instanceof AllRpcProvidersFailed || error instanceof RpcFailure || error instanceof TypeError || (error instanceof Error && error.name === 'SolanaError')) {
      throw fail('rpc-unavailable', { detail: error.message });
    }
    throw error;
  }
}

export type DammTradeRequest = Readonly<{ direction: DammTradeDirection; amountIn: bigint; slippageBps: number }>;

export type DammFeeBreakdown = Readonly<{
  totalAtoms: bigint;
  meteoraAtoms: bigint;
  lpAtoms: bigint;
  creatorAtoms: bigint;
  zkfunAtoms: bigint;
  otherLpAtoms: bigint;
}>;

export function dammTradingFee(baseAtoms: bigint): bigint {
  return (baseAtoms * DAMM_TRADING_FEE_NUMERATOR + DAMM_FEE_DENOMINATOR - 1n) / DAMM_FEE_DENOMINATOR;
}

export function checkDammQuoteArithmetic(quote: DammSwapQuote, request: DammTradeRequest): readonly string[] {
  const failures: string[] = [];
  const fee = quote.claimingFee + quote.protocolFee + quote.compoundingFee + quote.referralFee;
  if (quote.direction !== request.direction) failures.push('direction');
  if (quote.amountIn !== request.amountIn) failures.push('amount-in');
  if (quote.referralFee !== 0n) failures.push('referral-fee');
  if (quote.compoundingFee !== 0n) failures.push('compounding-fee');
  if (quote.protocolFee !== (fee * DAMM_PROTOCOL_FEE_PERCENT) / 100n) failures.push('protocol-fee-split');
  if (quote.minimumAmountOut !== (quote.outputAmount * BigInt(10_000 - request.slippageBps)) / 10_000n) failures.push('minimum-out');
  if (quote.minimumAmountOut > quote.outputAmount) failures.push('minimum-out-above-expected');
  if (quote.includedFeeInputAmount !== quote.amountIn || quote.amountLeft !== 0n) failures.push('exact-in-input');
  if (request.direction === 'buy') {
    if (fee !== dammTradingFee(quote.amountIn)) failures.push('fee-rate');
    if (quote.excludedFeeInputAmount !== quote.amountIn - fee) failures.push('fee-not-input-difference');
  } else {
    if (quote.excludedFeeInputAmount !== quote.amountIn) failures.push('sell-input');
    if (fee !== dammTradingFee(quote.outputAmount + fee)) failures.push('fee-rate');
  }
  return failures;
}

export function dammFeeBreakdown(quote: Pick<DammSwapQuote, 'claimingFee' | 'protocolFee' | 'compoundingFee' | 'referralFee'>, liquidity: Readonly<{ pool: bigint; creator: bigint; zkfun: bigint }>): DammFeeBreakdown {
  const lp = quote.claimingFee;
  const creator = liquidity.pool === 0n ? 0n : (lp * liquidity.creator) / liquidity.pool;
  const zkfun = liquidity.pool === 0n ? 0n : (lp * liquidity.zkfun) / liquidity.pool;
  return { totalAtoms: quote.claimingFee + quote.protocolFee + quote.compoundingFee + quote.referralFee, meteoraAtoms: quote.protocolFee, lpAtoms: lp, creatorAtoms: creator, zkfunAtoms: zkfun, otherLpAtoms: lp - creator - zkfun };
}

export type DammTradeEstimate = Readonly<{
  outputAmount: bigint;
  minimumAmountOut: bigint;
  feeAtoms: bigint;
  impactBps: bigint;
}>;

export function estimateDammTrade(input: Readonly<{ poolData: Uint8Array; currentPoint: bigint; direction: DammTradeDirection; amountIn: bigint; slippageBps: number }>): DammTradeEstimate | null {
  try {
    const q = quoteDammV2Swap({ ...input, tokenADecimals: BASE_TOKEN_DECIMALS, tokenBDecimals: WRAPPED_ZEC_DECIMALS });
    return { outputAmount: q.outputAmount, minimumAmountOut: q.minimumAmountOut, feeAtoms: q.claimingFee + q.protocolFee + q.compoundingFee + q.referralFee, impactBps: impactBpsFromSqrt(q.currentSqrtPrice, q.nextSqrtPrice) };
  } catch {
    return null;
  }
}

export function maxBuyAtoms(balances: TradeBalances): bigint {
  return balances.zec.exists && !balances.zec.frozen ? balances.zec.amount : 0n;
}

export function maxSellAtoms(balances: TradeBalances): bigint {
  return balances.token.exists && !balances.token.frozen ? balances.token.amount : 0n;
}

export function solNeededLamports(createOutputTokenAccount: boolean): Readonly<{ networkFeeLamports: bigint; accountDepositLamports: bigint; totalLamports: bigint }> {
  const deposit = createOutputTokenAccount ? TOKEN_ACCOUNT_RENT_LAMPORTS : 0n;
  return { networkFeeLamports: DAMM_TRADE_NETWORK_FEE_LAMPORTS, accountDepositLamports: deposit, totalLamports: DAMM_TRADE_NETWORK_FEE_LAMPORTS + deposit };
}

export type DammQuote = Readonly<{ request: DammTradeRequest; quote: DammSwapQuote; fee: DammFeeBreakdown; impactBps: bigint; poolContextSlot: bigint }>;

export async function quoteDammTrade(env: TradeEnvironment, market: VerifiedDammMarket, request: DammTradeRequest): Promise<DammQuote> {
  if (!isVerifiedDammMarket(market)) throw fail('market-not-verified');
  validateRequest(request);
  const [pool, creatorPosition, zkfunPosition] = await rpc(() => env.readChain.getAccounts([market.pool, market.feeRightPositions.creator, market.feeRightPositions.zkfun]));
  const check = await checkDammPoolState(pool!, market);
  if (!check.ok) throw fail(check.failures.some((f) => f === 'pool-disabled' || f === 'pool-not-activated') ? 'pool-not-tradable' : 'pool-not-official', { failures: check.failures });
  const quote = quoteOrFail(check.data, check.currentPoint, request);
  return {
    request,
    quote,
    fee: dammFeeBreakdown(quote, { pool: check.accounting.liquidity, creator: positionLiquidity(creatorPosition!, market.pool), zkfun: positionLiquidity(zkfunPosition!, market.pool) }),
    impactBps: impactBpsFromSqrt(quote.currentSqrtPrice, quote.nextSqrtPrice),
    poolContextSlot: pool!.contextSlot,
  };
}

function quoteOrFail(poolData: Uint8Array, currentPoint: bigint, request: DammTradeRequest): DammSwapQuote {
  let quote: DammSwapQuote;
  try {
    quote = quoteDammV2Swap({ poolData, direction: request.direction, amountIn: request.amountIn, slippageBps: request.slippageBps, currentPoint, tokenADecimals: BASE_TOKEN_DECIMALS, tokenBDecimals: WRAPPED_ZEC_DECIMALS });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/disabled/i.test(message)) throw fail('pool-not-tradable', { detail: message });
    if (/insufficient liquidity|price range|PriceRange/i.test(message)) throw fail('insufficient-liquidity', { detail: message });
    throw fail('quote-failed', { detail: message });
  }
  const quoteFailures = checkDammQuoteArithmetic(quote, request);
  if (quoteFailures.length > 0) throw fail('quote-mismatch', { failures: quoteFailures });
  if (quote.outputAmount === 0n || quote.minimumAmountOut === 0n) throw fail('amount-too-small');
  return quote;
}

export type DammTradeSummary = Readonly<{
  environment: string;
  direction: DammTradeDirection;
  trader: Address;
  baseMint: Address;
  pool: Address;
  quoteMint: Address;
  input: Readonly<{ mint: Address; decimals: number; atoms: bigint }>;
  output: Readonly<{ mint: Address; decimals: number; expectedAtoms: bigint; minimumAtoms: bigint }>;
  slippageBps: number;
  fee: DammFeeBreakdown;
  impactBps: bigint;
  sol: ReturnType<typeof solNeededLamports>;
  instructions: readonly string[];
  transactionBytes: number;
  simulatedComputeUnits: string | null;
  poolContextSlot: bigint;
}>;

export type DammPoolFingerprint = Readonly<{ contextSlot: bigint; sqrtPrice: bigint; liquidity: bigint; tokenAAmount: bigint; tokenBAmount: bigint }>;

export type DammTradePreview = Readonly<{
  market: VerifiedDammMarket;
  owner: Address;
  request: DammTradeRequest;
  quote: DammSwapQuote;
  intent: DammTradeIntent;
  tx: DammTradeTransaction;
  pool: DammPoolFingerprint;
  balancesBefore: TradeBalances;
  simulation: SimulationResult;
  summary: DammTradeSummary;
  preparedAtMs: number;
}>;

const preparedPreviews = new WeakSet<object>();
const submittedPreviews = new WeakSet<object>();

function validateRequest(request: DammTradeRequest): void {
  if (request.direction !== 'buy' && request.direction !== 'sell') throw fail('invalid-amount', { direction: request.direction });
  if (typeof request.amountIn !== 'bigint' || request.amountIn <= 0n || request.amountIn > U64_MAX) throw fail('invalid-amount');
  if (!Number.isInteger(request.slippageBps) || request.slippageBps < MIN_SLIPPAGE_BPS || request.slippageBps > MAX_SLIPPAGE_BPS) throw fail('invalid-slippage');
}

function tokenBalance(snapshot: AccountSnapshot, mint: Address, owner: Address) {
  if (snapshot.account === null) return { account: snapshot.address, exists: false, amount: 0n, frozen: false };
  const decoded = decodeTokenAccount(snapshot);
  if (decoded === null || decoded.mint !== mint || decoded.owner !== owner) throw fail('invalid-token-account', { account: snapshot.address });
  return { account: snapshot.address, exists: true, amount: decoded.amount, frozen: decoded.frozen };
}

const positionLiquidity = (snapshot: AccountSnapshot, pool: Address) => {
  const decoded = decodeDammV2Position(snapshot);
  if (!decoded.ok || decoded.state.pool !== pool) return 0n;
  return decoded.state.unlockedLiquidity + decoded.state.vestedLiquidity + decoded.state.permanentLockedLiquidity;
};

export async function prepareDammTrade(env: TradeEnvironment, market: VerifiedDammMarket, request: DammTradeRequest, owner: Address): Promise<DammTradePreview> {
  if (!isVerifiedDammMarket(market)) throw fail('market-not-verified');
  validateRequest(request);
  const accounts = await traderTokenAccounts(owner, market.baseMint);
  const [pool, wallet, zec, token, creatorPosition, zkfunPosition] = await rpc(() =>
    env.readChain.getAccounts([market.pool, owner, accounts.zec, accounts.token, market.feeRightPositions.creator, market.feeRightPositions.zkfun]),
  );
  const check = await checkDammPoolState(pool!, market);
  if (!check.ok) throw fail(check.failures.some((f) => f === 'pool-disabled' || f === 'pool-not-activated') ? 'pool-not-tradable' : 'pool-not-official', { failures: check.failures });

  const balances: TradeBalances = { owner, contextSlot: wallet!.contextSlot, sol: wallet!.account?.lamports ?? 0n, zec: tokenBalance(zec!, WRAPPED_ZEC_MINT, owner), token: tokenBalance(token!, market.baseMint, owner) };
  const buy = request.direction === 'buy';
  if (buy) {
    if (!balances.zec.exists) throw fail('no-zec-account');
    if (balances.zec.frozen || balances.token.frozen) throw fail('token-account-frozen');
    if (request.amountIn > balances.zec.amount) throw fail('insufficient-zec', { balance: balances.zec.amount, amountIn: request.amountIn });
  } else {
    if (!balances.token.exists || balances.token.amount === 0n) throw fail('no-token-balance');
    if (balances.token.frozen || balances.zec.frozen) throw fail('token-account-frozen');
    if (request.amountIn > balances.token.amount) throw fail('insufficient-token', { balance: balances.token.amount, amountIn: request.amountIn });
  }

  const quote = quoteOrFail(check.data, check.currentPoint, request);

  const createOutputTokenAccount = buy ? !balances.token.exists : !balances.zec.exists;
  const sol = solNeededLamports(createOutputTokenAccount);
  if (balances.sol < sol.totalLamports) throw fail('insufficient-sol', { solLamports: balances.sol, neededLamports: sol.totalLamports });

  const blockhash = await rpc(() => env.chain.getLatestBlockhash());
  const intent: DammTradeIntent = {
    owner,
    direction: request.direction,
    amountIn: request.amountIn,
    minimumAmountOut: quote.minimumAmountOut,
    baseMint: market.baseMint,
    pool: market.pool,
    createOutputTokenAccount,
    blockhash: blockhash.blockhash,
    lastValidBlockHeight: blockhash.lastValidBlockHeight,
  };
  let tx: DammTradeTransaction;
  try {
    tx = await buildDammTradeTransaction(intent, check.data);
  } catch (error) {
    throw fail('transaction-invalid', { detail: error instanceof Error ? error.message : String(error) });
  }
  const simulation = await rpc(() => env.chain.simulateTransaction(tx.wireBase64));
  if (simulation.err !== null) {
    const classified = classifyDammTradeFailure(simulation.err, simulation.logs, intent.createOutputTokenAccount);
    throw fail(classified, { simulation }, `Simulation failed: ${MESSAGES[classified]}`);
  }

  const fee = dammFeeBreakdown(quote, { pool: check.accounting.liquidity, creator: positionLiquidity(creatorPosition!, market.pool), zkfun: positionLiquidity(zkfunPosition!, market.pool) });
  const summary: DammTradeSummary = {
    environment: env.label,
    direction: request.direction,
    trader: owner,
    baseMint: market.baseMint,
    pool: market.pool,
    quoteMint: WRAPPED_ZEC_MINT,
    input: { mint: buy ? WRAPPED_ZEC_MINT : market.baseMint, decimals: buy ? WRAPPED_ZEC_DECIMALS : BASE_TOKEN_DECIMALS, atoms: request.amountIn },
    output: { mint: buy ? market.baseMint : WRAPPED_ZEC_MINT, decimals: buy ? BASE_TOKEN_DECIMALS : WRAPPED_ZEC_DECIMALS, expectedAtoms: quote.outputAmount, minimumAtoms: quote.minimumAmountOut },
    slippageBps: request.slippageBps,
    fee,
    impactBps: impactBpsFromSqrt(quote.currentSqrtPrice, quote.nextSqrtPrice),
    sol,
    instructions: [
      ...(intent.createOutputTokenAccount ? [`Associated Token Account: create your ${buy ? 'token' : 'wrapped ZEC'} account (idempotent; ${TOKEN_ACCOUNT_RENT_LAMPORTS} lamports deposit in SOL)`] : []),
      `Meteora DAMM v2 swap2 (ExactIn): pool ${market.pool}, pay exactly ${request.amountIn} raw ${buy ? 'wrapped ZEC' : 'token'} units, receive at least ${quote.minimumAmountOut} raw ${buy ? 'token' : 'wrapped ZEC'} units, no referral`,
    ],
    transactionBytes: tx.sizeBytes,
    simulatedComputeUnits: simulation.unitsConsumed?.toString() ?? null,
    poolContextSlot: pool!.contextSlot,
  };
  const a = check.accounting;
  const preview: DammTradePreview = Object.freeze({
    market,
    owner,
    request,
    quote,
    intent,
    tx,
    pool: { contextSlot: pool!.contextSlot, sqrtPrice: a.sqrtPrice, liquidity: a.liquidity, tokenAAmount: a.tokenAAmount, tokenBAmount: a.tokenBAmount },
    balancesBefore: balances,
    simulation,
    summary,
    preparedAtMs: (env.now ?? Date.now)(),
  });
  preparedPreviews.add(preview);
  return preview;
}

export async function verifyWalletSignedDammTrade(returned: Uint8Array, preview: DammTradePreview, expected: Readonly<{ messageBytes: Uint8Array }> = preview.tx): Promise<Transaction> {
  const check = await checkWalletReturn(returned, expected.messageBytes, preview.owner);
  if (!check.ok) throw fail(check.code, check.details, check.message);
  return check.transaction;
}

export type SubmittedDammTrade = Readonly<{ signature: Signature; lastValidBlockHeight: bigint;  blockhash?: string; sendUncertain?: string;  walletAdded?: readonly number[] }>;

export async function signAndSubmitDammTrade(env: TradeEnvironment, preview: DammTradePreview, signer: Pick<CreatorSigner, 'address' | 'signTransaction'>): Promise<SubmittedDammTrade> {
  if (!preparedPreviews.has(preview) || !isVerifiedDammMarket(preview.market)) throw fail('transaction-invalid', { failures: ['preview-not-prepared-by-flow'] });
  if (submittedPreviews.has(preview)) throw fail('already-submitted');
  submittedPreviews.add(preview);
  try {
    return await withSendLock(env, { kind: 'trade', network: env.label, wallet: preview.owner, target: preview.market.pool }, async () => {
      let refreshed: { intent: DammTradeIntent; tx: DammTradeTransaction };
      try {
        if (signer.address !== preview.owner) throw fail('wrong-wallet');
        if ((env.now ?? Date.now)() - preview.preparedAtMs > QUOTE_MAX_AGE_MS) throw fail('quote-expired');
        const previous = await previousTradeInPool(env, preview.owner, preview.market.pool);
        if (previous !== 'none') throw fail(previous === 'landed' ? 'previous-trade-landed' : 'previous-trade-uncertain');
        if (!pendingTradeStorageReady(env)) throw fail('pending-state-unsaved');

        const [pool] = await rpc(() => env.readChain.getAccounts([preview.market.pool]));
        const check = await checkDammPoolState(pool!, preview.market);
        if (!check.ok) throw fail(check.failures.some((f) => f === 'pool-disabled' || f === 'pool-not-activated') ? 'pool-not-tradable' : 'pool-not-official', { failures: check.failures });
        const a = check.accounting;
        const p = preview.pool;
        if (a.sqrtPrice !== p.sqrtPrice || a.liquidity !== p.liquidity || a.tokenAAmount !== p.tokenAAmount || a.tokenBAmount !== p.tokenBAmount) {
          throw fail('quote-stale', { quotedAtSlot: p.contextSlot, observedAtSlot: pool!.contextSlot });
        }
        const failures = await validateDammTradeMessage(preview.tx.messageBytes, preview.intent);
        if (failures.length > 0) throw fail('transaction-invalid', { failures });
        const fresh = await rpc(() => fetchFreshBlockhash(env.chain, (message) => fail('blockhash-expired', {}, message)));
        const refreshedIntent: DammTradeIntent = { ...preview.intent, blockhash: fresh.blockhash, lastValidBlockHeight: fresh.lastValidBlockHeight };
        const refreshedTx = refreshTransactionBlockhash(preview.tx, fresh);
        const refreshedFailures = await validateDammTradeMessage(refreshedTx.messageBytes, refreshedIntent);
        if (refreshedFailures.length > 0) throw fail('transaction-invalid', { failures: refreshedFailures });
        refreshed = { intent: refreshedIntent, tx: refreshedTx };
      } catch (error) {
        submittedPreviews.delete(preview);
        throw error;
      }

      let returned: Uint8Array;
      try {
        returned = await signer.signTransaction(refreshed.tx.wireBytes);
      } catch (error) {
        throw fail('wallet-rejected', { detail: error instanceof Error ? error.message : String(error) });
      }
      const signed = await verifyWalletSignedDammTrade(returned, preview, refreshed.tx);
      const signature = getSignatureFromTransaction(signed);
      const lastValidBlockHeight = refreshed.intent.lastValidBlockHeight;
      const blockhash = refreshed.intent.blockhash;
      const walletAdded = walletAdditionIndexes(signed);
      const submitted = { signature, lastValidBlockHeight, blockhash, ...(walletAdded.length > 0 ? { walletAdded } : {}) };
      try {
        rememberTradeSend(env, preview.owner, preview.market.pool, signature, lastValidBlockHeight, blockhash);
      } catch {
        throw fail('pending-state-unsaved');
      }
      let sent: Signature;
      try {
        sent = await env.chain.sendTransaction(getBase64EncodedWireTransaction(signed));
      } catch (error) {
        const text = describeSendError(error);
        const kind = classifySendError(error);
        if (kind === 'maybe-sent') return { ...submitted, sendUncertain: text.slice(0, 600) };
        if (kind === 'blockhash-not-found') {
          if ((await followUntilExpired(env.chain, signature, lastValidBlockHeight, blockhash)) !== 'expired') return { ...submitted, sendUncertain: text.slice(0, 600) };
          forgetTradeSend(env, signature);
          throw fail('blockhash-expired', { detail: text.slice(0, 600) });
        }
        forgetTradeSend(env, signature);
        throw fail(classifyDammFailureText(text), { detail: text.slice(0, 600) });
      }
      if (sent !== signature) throw fail('rpc-signature-mismatch');
      return submitted;
    });
  } catch (error) {
    if (error instanceof SendInProgressError || error instanceof SendLockUnavailableError) {
      submittedPreviews.delete(preview);
      throw fail(error.code);
    }
    throw error;
  }
}

export type DammTradeResult =
  | Readonly<{ status: 'success'; signature: Signature; slot: bigint; zecDeltaAtoms: bigint; tokenDeltaAtoms: bigint; balancesAfter: TradeBalances }>
  | Readonly<{ status: 'failed'; signature: Signature; code: DammTradeFailureCode; message: string; slot: bigint | null; balancesAfter: TradeBalances }>
  | Readonly<{ status: 'expired'; signature: Signature; balancesAfter: TradeBalances }>
  | Readonly<{ status: 'unknown'; signature: Signature; message: string }>;

export async function confirmDammTrade(env: TradeEnvironment, preview: DammTradePreview, submitted: SubmittedDammTrade, options: Readonly<{ timeoutMs?: number; pollMs?: number }> = {}): Promise<DammTradeResult> {
  const { signature } = submitted;
  const deadline = (env.now ?? Date.now)() + (options.timeoutMs ?? 180_000);
  const accounts = await traderTokenAccounts(preview.owner, preview.market.baseMint);
  const balances = (minContextSlot?: bigint) => readTradeBalances(env, preview.market.baseMint, preview.owner, minContextSlot === undefined ? {} : { minContextSlot });
  for (;;) {
    try {
      const status = await env.chain.getSignatureStatus(signature);
      if (status !== null && status.confirmationStatus === 'finalized') {
        const tx = await env.chain.getTransaction(signature);
        if (status.err !== null || (tx !== null && tx.err !== null)) {
          const final = tx ?? (await waitForTransaction(env, signature, deadline, options.pollMs));
          const code = classifyDammTradeFailure(final?.err ?? status.err, final?.logMessages ?? [], preview.intent.createOutputTokenAccount, submitted.walletAdded);
          forgetTradeSend(env, signature);
          return { status: 'failed', signature, code, message: MESSAGES[code], slot: final?.slot ?? status.slot, balancesAfter: await balances(final?.slot ?? status.slot) };
        }
        if (tx !== null) {
          if (tx.signature !== signature || tx.feePayer !== preview.owner || tx.recentBlockhash !== (submitted.blockhash ?? preview.intent.blockhash)) {
            return { status: 'unknown', signature, message: 'The finalized transaction does not match the submitted trade.' };
          }
          forgetTradeSend(env, signature);
          const deltas = tokenDeltas(tx, accounts);
          return { status: 'success', signature, slot: tx.slot, zecDeltaAtoms: deltas.zec, tokenDeltaAtoms: deltas.token, balancesAfter: await balances(tx.slot) };
        }
      }
      if (status === null && (await checkExpired(env.chain, signature, submitted.lastValidBlockHeight, submitted.blockhash)).state === 'expired') {
        forgetTradeSend(env, signature);
        return { status: 'expired', signature, balancesAfter: await balances() };
      }
    } catch (error) {
      if (!(error instanceof AllRpcProvidersFailed || error instanceof RpcFailure || error instanceof TypeError)) throw error;
    }
    if ((env.now ?? Date.now)() >= deadline) {
      return { status: 'unknown', signature, message: 'Confirmation timed out. The trade may still land; check this signature before trying again.' };
    }
    await sleep(options.pollMs ?? 2000);
  }
}

async function waitForTransaction(env: TradeEnvironment, signature: Signature, deadline: number, pollMs = 2000): Promise<ChainTransaction | null> {
  for (;;) {
    const tx = await env.chain.getTransaction(signature);
    if (tx !== null) return tx;
    if ((env.now ?? Date.now)() >= deadline) return null;
    await sleep(pollMs);
  }
}

const DAMM_ERROR_CODES: Readonly<Record<string, DammTradeFailureCode>> = {
  ExceededSlippage: 'slippage-exceeded',
  PoolDisabled: 'pool-not-tradable',
  InsufficientLiquidity: 'insufficient-liquidity',
  PriceRangeViolation: 'insufficient-liquidity',
  AmountIsZero: 'invalid-amount',
};

export function classifyDammTradeFailure(reported: unknown, logs: readonly string[], hasTokenAccountInstruction: boolean, walletAdded: readonly number[] = []): DammTradeFailureCode {
  const { err, walletCheckFailed } = withoutWalletAdditions(reported, logs, walletAdded);
  if (walletCheckFailed) return 'wallet-check-failed';
  if (err === 'BlockhashNotFound') return 'blockhash-expired';
  if (err === 'AccountNotFound' || err === 'InvalidAccountForFee' || err === 'InsufficientFundsForFee' || err === 'InsufficientFundsForRent' || (typeof err === 'object' && err !== null && 'InsufficientFundsForRent' in err)) return 'insufficient-sol';
  const instructionError = (err as { InstructionError?: unknown } | null)?.InstructionError;
  if (Array.isArray(instructionError) && instructionError.length === 2) {
    const asNumber = (v: unknown) => (typeof v === 'bigint' ? Number(v) : v);
    const [rawIndex, detail] = instructionError as [unknown, unknown];
    const index = asNumber(rawIndex);
    const swapIndex = WALLET_BUDGET_INSTRUCTIONS + (hasTokenAccountInstruction ? 1 : 0);
    const custom = asNumber((detail as { Custom?: unknown } | null)?.Custom);
    if (detail === 'InsufficientFunds') return 'insufficient-sol';
    if (typeof custom === 'number') {
      if (index === swapIndex) {
        if (custom >= 6000) return DAMM_ERROR_CODES[dammV2ProgramErrorName(custom) ?? ''] ?? 'program-error';
        if (custom === 3012) return 'missing-account';
        if (custom >= 2000 && custom < 4000) return 'invalid-pool-accounts';
        if (custom === 1 && logs.some((l) => /Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed: custom program error: 0x1\b/.test(l))) return 'insufficient-balance';
      } else if (hasTokenAccountInstruction && index === WALLET_BUDGET_INSTRUCTIONS) {
        return 'insufficient-sol';
      }
    }
  }
  return classifyDammFailureText(`${errorJson(err)} ${logs.join(' ')}`);
}

function classifyDammFailureText(text: string): DammTradeFailureCode {
  if (walletCheckFailedIn(text)) return 'wallet-check-failed';
  if (/ExceededSlippage|0x1772\b/.test(text)) return 'slippage-exceeded';
  if (/PoolDisabled|0x1773\b/.test(text)) return 'pool-not-tradable';
  if (/BlockhashNotFound|Blockhash not found/i.test(text)) return 'blockhash-expired';
  if (/insufficient lamports|InsufficientFundsForFee|InsufficientFundsForRent|AccountNotFound|InvalidAccountForFee|Attempt to debit an account but found no record/i.test(text)) return 'insufficient-sol';
  if (/InsufficientLiquidity|PriceRangeViolation/.test(text)) return 'insufficient-liquidity';
  return 'transaction-failed';
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
