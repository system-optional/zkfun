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
import { WALLET_BUDGET_INSTRUCTIONS } from '../chain/compute-budget';
import { WRAPPED_ZEC_DECIMALS, WRAPPED_ZEC_MINT } from '../chain/constants';
import type { ChainTransaction, SimulationResult } from '../chain/launch-rpc';
import { AllRpcProvidersFailed, RpcFailure } from '../chain/rpc';
import {
  PENDING_SEND_UNSAVED_MESSAGE,
  SEND_IN_PROGRESS_MESSAGE,
  SEND_LOCK_UNAVAILABLE_MESSAGE,
  SendInProgressError,
  SendLockUnavailableError,
  checkPendingSend,
  findPendingSend,
  pendingSendsOf,
  persistPendingSend,
  requirePendingSendsWritable,
  withSendLock,
} from '../chain/pending-sends';
import { decodeTokenAccount } from '../chain/token-account';
import type { AccountSnapshot } from '../chain/types';
import { BASE_TOKEN_DECIMALS } from '../launch/constants';
import {
  DBC_SWAP_MODE_EXACT_IN,
  DBC_SWAP_MODE_PARTIAL_FILL,
  dbcProgramErrorName,
  decodeDbcPoolAccounting,
  decodeDbcVirtualPool,
  quoteDbcSwap,
  type DbcSwapQuote,
  type DbcTradeDirection,
} from '../meteora';
import type { CreatorSigner } from '../wallet/wallet';
import { U64_MAX, formatTokenAmount } from './amount';
import {
  DBC_CREATOR_FEE_PERCENT,
  DBC_PROTOCOL_FEE_PERCENT,
  DBC_TRADING_FEE_BPS,
  MAX_SLIPPAGE_BPS,
  MIN_SLIPPAGE_BPS,
  QUOTE_MAX_AGE_MS,
} from './constants';
import { impactBpsFromSqrt } from './inputs';
import { checkOfficialPoolState, dbcTradingState, isVerifiedOfficialGate, type OfficialTradeGate, type TradeEnvironment } from './gate';
import { buildTradeTransaction, traderTokenAccounts, validateTradeMessage, type TradeIntent, type TradeTransaction } from './transaction';

export type TradeFailureCode =
  | 'gate-not-verified'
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
  | 'missing-account'
  | 'invalid-pool-accounts'
  | 'program-error'
  | 'wallet-rejected'
  | 'wallet-invalid-transaction'
  | 'wallet-modified-transaction'
  | 'wallet-signature-invalid'
  | 'rpc-unavailable'
  | 'rpc-signature-mismatch'
  | 'already-submitted'
  | 'previous-trade-landed'
  | 'previous-trade-uncertain'
  | 'pending-state-unsaved'
  | 'send-in-progress'
  | 'send-lock-unavailable'
  | 'wallet-check-failed'
  | 'transaction-failed';

const MESSAGES: Record<TradeFailureCode, string> = {
  'gate-not-verified': 'This token has not passed the official zkfun verification in this session.',
  'pool-not-official': 'The pool no longer passes the official zkfun checks.',
  'pool-not-tradable': 'This bonding curve is complete or migrated; DBC trading is closed.',
  'invalid-amount': 'Enter an amount greater than zero that fits in a token amount.',
  'invalid-slippage': `Slippage must be between ${MIN_SLIPPAGE_BPS / 100}% and ${MAX_SLIPPAGE_BPS / 100}%.`,
  'wrong-wallet': 'The connected wallet is not the wallet this trade was prepared for.',
  'no-zec-account': 'This wallet has no wrapped ZEC account.',
  'insufficient-zec': 'Not enough wrapped ZEC in this wallet.',
  'no-token-balance': 'This wallet holds none of this token.',
  'insufficient-token': 'Not enough of this token in this wallet.',
  'token-account-frozen': 'A token account in this wallet is frozen.',
  'invalid-token-account': 'A token account in this wallet is not a valid token account for this trade.',
  'insufficient-sol': 'Not enough SOL for the network fee and token-account rent.',
  'insufficient-balance': 'The wallet balance is lower than the trade amount.',
  'insufficient-liquidity': 'The bonding curve cannot fill this trade.',
  'amount-too-small': 'This amount is too small to produce any output after fees.',
  'quote-failed': 'A quote could not be computed for this trade.',
  'quote-mismatch': 'The quote failed independent arithmetic checks and was not used.',
  'transaction-invalid': 'The prepared transaction failed safety validation and was not signed.',
  'slippage-exceeded': 'The price moved beyond your slippage limit; nothing was traded.',
  'quote-expired': 'The quote is too old. Review the new quote before signing.',
  'quote-stale': 'The pool changed since this quote. Review the new quote before signing.',
  'blockhash-expired': 'That took longer than Solana allows (about 30 seconds). Nothing was sent. Please review and approve again.',
  'missing-account': 'A required account does not exist.',
  'invalid-pool-accounts': 'The program rejected the pool accounts.',
  'program-error': 'The Meteora program rejected the trade.',
  'wallet-rejected': 'The wallet did not sign the transaction.',
  'wallet-invalid-transaction': 'The wallet returned an unreadable transaction; nothing was submitted.',
  'wallet-modified-transaction': 'The wallet changed the transaction; nothing was submitted.',
  'wallet-signature-invalid': 'The wallet signature is missing or invalid; nothing was submitted.',
  'rpc-unavailable': 'The Solana RPC is unavailable. Try again.',
  'rpc-signature-mismatch': 'The RPC reported a different transaction signature.',
  'already-submitted': 'This reviewed trade was already sent to the wallet once. Review a new quote to trade again.',
  'previous-trade-landed': 'Your previous trade in this pool landed. Nothing new was signed. Check your balance, then review a new quote only if you still want another trade.',
  'previous-trade-uncertain': 'A previous trade in this pool may already have been sent. Checking it before another trade is allowed. Nothing new was signed; try again in a moment.',
  'pending-state-unsaved': PENDING_SEND_UNSAVED_MESSAGE,
  'send-in-progress': SEND_IN_PROGRESS_MESSAGE,
  'send-lock-unavailable': SEND_LOCK_UNAVAILABLE_MESSAGE,
  'wallet-check-failed': WALLET_CHECK_FAILED_MESSAGE,
  'transaction-failed': 'The transaction failed.',
};

export class TradeError extends Error {
  constructor(
    readonly code: TradeFailureCode,
    message: string = MESSAGES[code],
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'TradeError';
  }
}

function errorJson(value: unknown): string {
  return JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) ?? 'null';
}

const fail = (code: TradeFailureCode, details: Readonly<Record<string, unknown>> = {}, message?: string) => new TradeError(code, message ?? MESSAGES[code], details);

async function rpc<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof TradeError) throw error;
    if (error instanceof AllRpcProvidersFailed || error instanceof RpcFailure || error instanceof TypeError || (error instanceof Error && error.name === 'SolanaError')) {
      throw fail('rpc-unavailable', { detail: error.message });
    }
    throw error;
  }
}

export type TokenBalance = Readonly<{ account: Address; exists: boolean; amount: bigint; frozen: boolean }>;
export type TradeBalances = Readonly<{ owner: Address; contextSlot: bigint; sol: bigint; zec: TokenBalance; token: TokenBalance }>;

function tokenBalance(snapshot: AccountSnapshot, mint: Address, owner: Address): TokenBalance {
  if (snapshot.account === null) return { account: snapshot.address, exists: false, amount: 0n, frozen: false };
  const decoded = decodeTokenAccount(snapshot);
  if (decoded === null || decoded.mint !== mint || decoded.owner !== owner) throw fail('invalid-token-account', { account: snapshot.address });
  return { account: snapshot.address, exists: true, amount: decoded.amount, frozen: decoded.frozen };
}

function balancesFrom(owner: Address, baseMint: Address, wallet: AccountSnapshot, zec: AccountSnapshot, token: AccountSnapshot): TradeBalances {
  return { owner, contextSlot: wallet.contextSlot, sol: wallet.account?.lamports ?? 0n, zec: tokenBalance(zec, WRAPPED_ZEC_MINT, owner), token: tokenBalance(token, baseMint, owner) };
}

export async function readTradeBalances(
  env: TradeEnvironment,
  baseMint: Address,
  owner: Address,
  options: Readonly<{ minContextSlot?: bigint; attempts?: number; pollMs?: number }> = {},
): Promise<TradeBalances> {
  const accounts = await traderTokenAccounts(owner, baseMint);
  for (let attempt = 0; ; attempt++) {
    const [wallet, zec, token] = await rpc(() => env.readChain.getAccounts([owner, accounts.zec, accounts.token]));
    if (options.minContextSlot === undefined || wallet!.contextSlot >= options.minContextSlot || attempt + 1 >= (options.attempts ?? 30)) {
      return balancesFrom(owner, baseMint, wallet!, zec!, token!);
    }
    await sleep(options.pollMs ?? 1000);
  }
}

export type TradeRequest = Readonly<{ direction: DbcTradeDirection; amountIn: bigint; slippageBps: number }>;

export type FeeBreakdown = Readonly<{ totalAtoms: bigint; meteoraAtoms: bigint; creatorAtoms: bigint; zkfunAtoms: bigint; referralAtoms: bigint }>;

export type TradeSummary = Readonly<{
  environment: string;
  direction: DbcTradeDirection;
  trader: Address;
  baseMint: Address;
  pool: Address;
  config: Address;
  quoteMint: Address;
  input: Readonly<{ mint: Address; decimals: number; maximumAtoms: bigint; expectedAtoms: bigint; refundAtoms: bigint }>;
  output: Readonly<{ mint: Address; decimals: number; expectedAtoms: bigint; minimumAtoms: bigint }>;
  slippageBps: number;
  fee: FeeBreakdown;
  price: Readonly<{ beforeZecPerToken: string; afterZecPerToken: string; changeBps: string }>;
  curve: Readonly<{ quoteReserveAtoms: bigint; afterQuoteReserveAtoms: bigint; thresholdAtoms: bigint; completesCurve: boolean }>;
  instructions: readonly string[];
  transactionBytes: number;
  simulatedComputeUnits: string | null;
  poolContextSlot: bigint;
}>;

export type PoolFingerprint = Readonly<{ contextSlot: bigint; sqrtPrice: bigint; baseReserve: bigint; quoteReserve: bigint }>;

export type TradePreview = Readonly<{
  gate: OfficialTradeGate;
  owner: Address;
  request: TradeRequest;
  quote: DbcSwapQuote;
  intent: TradeIntent;
  tx: TradeTransaction;
  pool: PoolFingerprint;
  balancesBefore: TradeBalances;
  simulation: SimulationResult;
  summary: TradeSummary;
  preparedAtMs: number;
}>;

const verifiedPreviews = new WeakSet<object>();
const submittedPreviews = new WeakSet<object>();
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

export function feeBreakdown(quote: Pick<DbcSwapQuote, 'tradingFee' | 'protocolFee' | 'referralFee'>): FeeBreakdown {
  const creatorAtoms = (quote.tradingFee * DBC_CREATOR_FEE_PERCENT) / 100n;
  return {
    totalAtoms: quote.tradingFee + quote.protocolFee + quote.referralFee,
    meteoraAtoms: quote.protocolFee,
    creatorAtoms,
    zkfunAtoms: quote.tradingFee - creatorAtoms,
    referralAtoms: quote.referralFee,
  };
}

export type TradeEstimate = Readonly<{
  outputAmount: bigint;
  minimumAmountOut: bigint;
  feeAtoms: bigint;
  impactBps: bigint;
  afterQuoteReserveAtoms: bigint;
  progressBps: bigint;
}>;

export function estimateTrade(
  input: Readonly<{
    poolData: Uint8Array;
    configData: Uint8Array;
    currentPoint: bigint;
    direction: DbcTradeDirection;
    amountIn: bigint;
    slippageBps: number;
    quoteReserveAtoms: bigint;
    thresholdAtoms: bigint;
  }>,
): TradeEstimate | null {
  let quote: DbcSwapQuote;
  try {
    quote = quoteDbcSwap({
      poolData: input.poolData,
      configData: input.configData,
      direction: input.direction,
      amountIn: input.amountIn,
      slippageBps: input.slippageBps,
      currentPoint: input.currentPoint,
    });
  } catch {
    return null;
  }
  const fee = feeBreakdown(quote);
  const after = input.direction === 'buy' ? input.quoteReserveAtoms + quote.excludedFeeInputAmount : input.quoteReserveAtoms - (quote.outputAmount + fee.totalAtoms);
  const afterQuoteReserveAtoms = after < 0n ? 0n : after;
  const progress = input.thresholdAtoms === 0n ? 0n : (afterQuoteReserveAtoms * 10_000n) / input.thresholdAtoms;
  return {
    outputAmount: quote.outputAmount,
    minimumAmountOut: quote.minimumAmountOut,
    feeAtoms: fee.totalAtoms,
    impactBps: impactBpsFromSqrt(quote.currentSqrtPrice, quote.nextSqrtPrice),
    afterQuoteReserveAtoms,
    progressBps: progress > 10_000n ? 10_000n : progress,
  };
}

export function checkQuoteArithmetic(quote: DbcSwapQuote, request: TradeRequest): readonly string[] {
  const failures: string[] = [];
  const fee = quote.tradingFee + quote.protocolFee + quote.referralFee;
  if (quote.direction !== request.direction) failures.push('direction');
  if (quote.amountIn !== request.amountIn) failures.push('amount-in');
  if (quote.referralFee !== 0n) failures.push('referral-fee');
  if (quote.protocolFee !== (fee * DBC_PROTOCOL_FEE_PERCENT) / 100n) failures.push('protocol-fee-split');
  if (quote.minimumAmountOut !== (quote.outputAmount * BigInt(10_000 - request.slippageBps)) / 10_000n) failures.push('minimum-out');
  if (quote.minimumAmountOut > quote.outputAmount) failures.push('minimum-out-above-expected');
  if (request.direction === 'buy') {
    if (quote.swapMode !== DBC_SWAP_MODE_PARTIAL_FILL) failures.push('swap-mode');
    const spent = quote.includedFeeInputAmount;
    if (spent <= 0n || spent > quote.amountIn) failures.push('input-exceeds-maximum');
    if (spent - quote.excludedFeeInputAmount !== fee) failures.push('fee-not-input-difference');
    const exactRate = fee === ceilDiv(spent * DBC_TRADING_FEE_BPS, 10_000n);
    const partialRate = spent < quote.amountIn && spent === ceilDiv(quote.excludedFeeInputAmount * 10_000n, 10_000n - DBC_TRADING_FEE_BPS);
    if (!exactRate && !partialRate) failures.push('fee-rate');
  } else {
    if (quote.swapMode !== DBC_SWAP_MODE_EXACT_IN) failures.push('swap-mode');
    if (quote.includedFeeInputAmount !== quote.amountIn || quote.excludedFeeInputAmount !== quote.amountIn || quote.amountLeft !== 0n) failures.push('sell-input');
    if (fee !== ceilDiv((quote.outputAmount + fee) * DBC_TRADING_FEE_BPS, 10_000n)) failures.push('fee-rate');
  }
  return failures;
}

export function zecPerTokenFromSqrtPrice(sqrtPrice: bigint): string {
  const scale = 12;
  const value = (sqrtPrice * sqrtPrice * 10n ** BigInt(BASE_TOKEN_DECIMALS + scale)) / (2n ** 128n * 10n ** BigInt(WRAPPED_ZEC_DECIMALS));
  return formatTokenAmount(value, scale);
}

export function priceChangeBps(current: bigint, next: bigint): string {
  if (current === 0n) return '0';
  const before = current * current;
  const after = next * next;
  const diff = after >= before ? after - before : before - after;
  return formatTokenAmount((diff * 1_000_000n) / before, 2);
}

function validateRequest(request: TradeRequest): void {
  if (request.direction !== 'buy' && request.direction !== 'sell') throw fail('invalid-amount', { direction: request.direction });
  if (typeof request.amountIn !== 'bigint' || request.amountIn <= 0n || request.amountIn > U64_MAX) throw fail('invalid-amount');
  if (!Number.isInteger(request.slippageBps) || request.slippageBps < MIN_SLIPPAGE_BPS || request.slippageBps > MAX_SLIPPAGE_BPS) throw fail('invalid-slippage');
}

export async function prepareTrade(env: TradeEnvironment, gate: OfficialTradeGate, request: TradeRequest, owner: Address): Promise<TradePreview> {
  if (!isVerifiedOfficialGate(gate)) throw fail('gate-not-verified');
  if (env.policy === null) throw fail('pool-not-official');
  validateRequest(request);
  const accounts = await traderTokenAccounts(owner, gate.baseMint);
  const [pool, config, quoteVault, baseVault, mint, wallet, zec, token] = await rpc(() =>
    env.readChain.getAccounts([gate.pool, gate.config, gate.quoteVault, gate.baseVault, gate.baseMint, owner, accounts.zec, accounts.token]),
  );
  const state = checkOfficialPoolState(
    { pool: pool!, config: config!, quoteVault: quoteVault!, baseVault: baseVault!, mint: mint! },
    { baseMint: gate.baseMint, registry: env.policy.registry, thresholdAtoms: gate.thresholdAtoms },
  );
  if (!state.ok) throw fail('pool-not-official', { failures: state.failures });
  if (state.pool.config !== gate.config || state.pool.creator !== gate.poolCreator) throw fail('pool-not-official', { failures: ['gate-binding-changed'] });
  if (state.trading !== 'active') throw fail('pool-not-tradable', { trading: state.trading });

  const balances = balancesFrom(owner, gate.baseMint, wallet!, zec!, token!);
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

  const poolData = pool!.account!.data;
  const configData = config!.account!.data;
  let quote: DbcSwapQuote;
  try {
    quote = quoteDbcSwap({ poolData, configData, direction: request.direction, amountIn: request.amountIn, slippageBps: request.slippageBps, currentPoint: pool!.contextBlockTime });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/completed/i.test(message)) throw fail('pool-not-tradable', { detail: message });
    if (/insufficient liquidity/i.test(message)) throw fail('insufficient-liquidity', { detail: message });
    throw fail('quote-failed', { detail: message });
  }
  const quoteFailures = checkQuoteArithmetic(quote, request);
  if (quoteFailures.length > 0) throw fail('quote-mismatch', { failures: quoteFailures });
  if (quote.outputAmount === 0n || quote.minimumAmountOut === 0n) throw fail('amount-too-small');

  const blockhash = await rpc(() => env.chain.getLatestBlockhash());
  const intent: TradeIntent = {
    owner,
    direction: request.direction,
    amountIn: request.amountIn,
    minimumAmountOut: quote.minimumAmountOut,
    baseMint: gate.baseMint,
    pool: gate.pool,
    config: gate.config,
    createOutputTokenAccount: buy ? !balances.token.exists : !balances.zec.exists,
    blockhash: blockhash.blockhash,
    lastValidBlockHeight: blockhash.lastValidBlockHeight,
  };
  let tx: TradeTransaction;
  try {
    tx = await buildTradeTransaction(intent, { poolData, configData });
  } catch (error) {
    throw fail('transaction-invalid', { detail: error instanceof Error ? error.message : String(error) });
  }
  const simulation = await rpc(() => env.chain.simulateTransaction(tx.wireBase64));
  if (simulation.err !== null) {
    const classified = classifyTradeFailure(simulation.err, simulation.logs, intent.createOutputTokenAccount);
    throw fail(classified, { simulation }, `Simulation failed: ${MESSAGES[classified]}`);
  }

  const accounting = decodeDbcPoolAccounting(poolData, configData);
  const fee = feeBreakdown(quote);
  const afterQuoteReserve = buy ? accounting.quoteReserve + quote.excludedFeeInputAmount : accounting.quoteReserve - (quote.outputAmount + fee.totalAtoms);
  const baseDecimals = BASE_TOKEN_DECIMALS;
  const summary: TradeSummary = {
    environment: env.label,
    direction: request.direction,
    trader: owner,
    baseMint: gate.baseMint,
    pool: gate.pool,
    config: gate.config,
    quoteMint: WRAPPED_ZEC_MINT,
    input: {
      mint: buy ? WRAPPED_ZEC_MINT : gate.baseMint,
      decimals: buy ? WRAPPED_ZEC_DECIMALS : baseDecimals,
      maximumAtoms: request.amountIn,
      expectedAtoms: quote.includedFeeInputAmount,
      refundAtoms: request.amountIn - quote.includedFeeInputAmount,
    },
    output: {
      mint: buy ? gate.baseMint : WRAPPED_ZEC_MINT,
      decimals: buy ? baseDecimals : WRAPPED_ZEC_DECIMALS,
      expectedAtoms: quote.outputAmount,
      minimumAtoms: quote.minimumAmountOut,
    },
    slippageBps: request.slippageBps,
    fee,
    price: {
      beforeZecPerToken: zecPerTokenFromSqrtPrice(quote.currentSqrtPrice),
      afterZecPerToken: zecPerTokenFromSqrtPrice(quote.nextSqrtPrice),
      changeBps: priceChangeBps(quote.currentSqrtPrice, quote.nextSqrtPrice),
    },
    curve: { quoteReserveAtoms: accounting.quoteReserve, afterQuoteReserveAtoms: afterQuoteReserve, thresholdAtoms: gate.thresholdAtoms, completesCurve: afterQuoteReserve >= gate.thresholdAtoms },
    instructions: [
      ...(intent.createOutputTokenAccount ? [`Associated Token Account: create your ${buy ? 'token' : 'wrapped ZEC'} account (idempotent, rent paid in SOL)`] : []),
      `Meteora DBC swap2 (${buy ? 'PartialFill' : 'ExactIn'}): pool ${gate.pool}, pay at most ${request.amountIn} raw ${buy ? 'wrapped ZEC' : 'token'} units, receive at least ${quote.minimumAmountOut} raw ${buy ? 'token' : 'wrapped ZEC'} units, no referral`,
    ],
    transactionBytes: tx.sizeBytes,
    simulatedComputeUnits: simulation.unitsConsumed?.toString() ?? null,
    poolContextSlot: pool!.contextSlot,
  };
  const preview: TradePreview = Object.freeze({
    gate,
    owner,
    request,
    quote,
    intent,
    tx,
    pool: { contextSlot: pool!.contextSlot, sqrtPrice: accounting.sqrtPrice, baseReserve: accounting.baseReserve, quoteReserve: accounting.quoteReserve },
    balancesBefore: balances,
    simulation,
    summary,
    preparedAtMs: (env.now ?? Date.now)(),
  });
  verifiedPreviews.add(preview);
  return preview;
}

export async function verifyWalletSignedTrade(returned: Uint8Array, preview: TradePreview, expected: Readonly<{ messageBytes: Uint8Array }> = preview.tx): Promise<Transaction> {
  const check = await checkWalletReturn(returned, expected.messageBytes, preview.owner);
  if (!check.ok) throw fail(check.code, check.details, check.message);
  return check.transaction;
}

export type SubmittedTrade = Readonly<{ signature: Signature; lastValidBlockHeight: bigint;  blockhash?: string; sendUncertain?: string;  walletAdded?: readonly number[] }>;

export async function previousTradeInPool(env: TradeEnvironment, owner: Address, pool: Address): Promise<'none' | 'landed' | 'unknown'> {
  const store = pendingSendsOf(env);
  for (;;) {
    const earlier = findPendingSend(store, { kind: 'trade', network: env.label, wallet: owner, target: pool });
    if (earlier === null) return 'none';
    const check = await checkPendingSend(env.chain, earlier, (tx) => tx.accountKeys.includes(pool));
    if (check.state === 'unknown') return 'unknown';
    store.remove(earlier.signature);
    if (check.state === 'landed') return 'landed';
  }
}

export function rememberTradeSend(env: TradeEnvironment, owner: Address, pool: Address, signature: Signature, lastValidBlockHeight: bigint, blockhash?: string): void {
  persistPendingSend(pendingSendsOf(env), { kind: 'trade', network: env.label, wallet: owner, signature, lastValidBlockHeight, ...(blockhash !== undefined ? { blockhash } : {}), createdAt: Date.now(), target: pool });
}

export function pendingTradeStorageReady(env: TradeEnvironment): boolean {
  try {
    requirePendingSendsWritable(pendingSendsOf(env));
    return true;
  } catch {
    return false;
  }
}

export const forgetTradeSend = (env: TradeEnvironment, signature: Signature): void => pendingSendsOf(env).remove(signature);

export async function signAndSubmitTrade(env: TradeEnvironment, preview: TradePreview, signer: Pick<CreatorSigner, 'address' | 'signTransaction'>): Promise<SubmittedTrade> {
  if (!verifiedPreviews.has(preview) || !isVerifiedOfficialGate(preview.gate)) throw fail('transaction-invalid', { failures: ['preview-not-prepared-by-flow'] });
  if (submittedPreviews.has(preview)) throw fail('already-submitted');
  submittedPreviews.add(preview);
  try {
    return await withSendLock(env, { kind: 'trade', network: env.label, wallet: preview.owner, target: preview.gate.pool }, async () => {
      let refreshed: { intent: TradeIntent; tx: TradeTransaction };
      try {
        if (signer.address !== preview.owner) throw fail('wrong-wallet');
        if ((env.now ?? Date.now)() - preview.preparedAtMs > QUOTE_MAX_AGE_MS) throw fail('quote-expired');
        const previous = await previousTradeInPool(env, preview.owner, preview.gate.pool);
        if (previous !== 'none') throw fail(previous === 'landed' ? 'previous-trade-landed' : 'previous-trade-uncertain');
        if (!pendingTradeStorageReady(env)) throw fail('pending-state-unsaved');

        const [pool, config] = await rpc(() => env.readChain.getAccounts([preview.gate.pool, preview.gate.config]));
        const decodedPool = decodeDbcVirtualPool(pool!);
        if (!decodedPool.ok || config!.account === null) throw fail('pool-not-official', { failures: ['pool-unreadable'] });
        if (dbcTradingState(decodedPool.state, preview.gate.thresholdAtoms) !== 'active') throw fail('pool-not-tradable');
        const now = decodeDbcPoolAccounting(pool!.account!.data, config!.account.data);
        if (now.sqrtPrice !== preview.pool.sqrtPrice || now.baseReserve !== preview.pool.baseReserve || now.quoteReserve !== preview.pool.quoteReserve) {
          throw fail('quote-stale', { quotedAtSlot: preview.pool.contextSlot, observedAtSlot: pool!.contextSlot });
        }
        const failures = await validateTradeMessage(preview.tx.messageBytes, preview.intent);
        if (failures.length > 0) throw fail('transaction-invalid', { failures });
        const fresh = await rpc(() => fetchFreshBlockhash(env.chain, (message) => fail('blockhash-expired', {}, message)));
        const refreshedIntent: TradeIntent = { ...preview.intent, blockhash: fresh.blockhash, lastValidBlockHeight: fresh.lastValidBlockHeight };
        const refreshedTx = refreshTransactionBlockhash(preview.tx, fresh);
        const refreshedFailures = await validateTradeMessage(refreshedTx.messageBytes, refreshedIntent);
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
      const signed = await verifyWalletSignedTrade(returned, preview, refreshed.tx);
      const signature = getSignatureFromTransaction(signed);
      const lastValidBlockHeight = refreshed.intent.lastValidBlockHeight;
      const blockhash = refreshed.intent.blockhash;
      const walletAdded = walletAdditionIndexes(signed);
      const submitted = { signature, lastValidBlockHeight, blockhash, ...(walletAdded.length > 0 ? { walletAdded } : {}) };
      try {
        rememberTradeSend(env, preview.owner, preview.gate.pool, signature, lastValidBlockHeight, blockhash);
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
        throw fail(classifyFailureText(text), { detail: text.slice(0, 600) });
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

export type TradeResult =
  | Readonly<{
      status: 'success';
      signature: Signature;
      slot: bigint;
      zecDeltaAtoms: bigint;
      tokenDeltaAtoms: bigint;
      solFeeLamports: bigint | null;
      balancesAfter: TradeBalances;
    }>
  | Readonly<{ status: 'failed'; signature: Signature; code: TradeFailureCode; message: string; slot: bigint | null; balancesAfter: TradeBalances }>
  | Readonly<{ status: 'expired'; signature: Signature; balancesAfter: TradeBalances }>
  | Readonly<{ status: 'unknown'; signature: Signature; message: string }>;

export function tokenDeltas(tx: ChainTransaction, accounts: Readonly<{ zec: Address; token: Address }>): Readonly<{ zec: bigint; token: bigint }> {
  const amount = (list: ChainTransaction['preTokenBalances'], account: Address) => list.find((b) => b.account === account)?.amount ?? 0n;
  return {
    zec: amount(tx.postTokenBalances, accounts.zec) - amount(tx.preTokenBalances, accounts.zec),
    token: amount(tx.postTokenBalances, accounts.token) - amount(tx.preTokenBalances, accounts.token),
  };
}

export async function confirmTrade(
  env: TradeEnvironment,
  preview: TradePreview,
  submitted: SubmittedTrade,
  options: Readonly<{ timeoutMs?: number; pollMs?: number }> = {},
): Promise<TradeResult> {
  const { signature } = submitted;
  const deadline = (env.now ?? Date.now)() + (options.timeoutMs ?? 180_000);
  const accounts = await traderTokenAccounts(preview.owner, preview.gate.baseMint);
  for (;;) {
    try {
      const status = await env.chain.getSignatureStatus(signature);
      if (status !== null && status.confirmationStatus === 'finalized') {
        const tx = await env.chain.getTransaction(signature);
        if (status.err !== null || (tx !== null && tx.err !== null)) {
          const final = tx ?? (await waitForTransaction(env, signature, deadline, options.pollMs));
          const code = classifyTradeFailure(final?.err ?? status.err, final?.logMessages ?? [], preview.intent.createOutputTokenAccount, submitted.walletAdded);
          forgetTradeSend(env, signature);
          const balancesAfter = await readTradeBalances(env, preview.gate.baseMint, preview.owner, { minContextSlot: final?.slot ?? status.slot });
          return { status: 'failed', signature, code, message: MESSAGES[code], slot: final?.slot ?? status.slot, balancesAfter };
        }
        if (tx !== null) {
          if (tx.signature !== signature || tx.feePayer !== preview.owner || tx.recentBlockhash !== (submitted.blockhash ?? preview.intent.blockhash)) {
            return { status: 'unknown', signature, message: 'The finalized transaction does not match the submitted trade.' };
          }
          forgetTradeSend(env, signature);
          const deltas = tokenDeltas(tx, accounts);
          const balancesAfter = await readTradeBalances(env, preview.gate.baseMint, preview.owner, { minContextSlot: tx.slot });
          return { status: 'success', signature, slot: tx.slot, zecDeltaAtoms: deltas.zec, tokenDeltaAtoms: deltas.token, solFeeLamports: null, balancesAfter };
        }
      }
      if (status === null && (await checkExpired(env.chain, signature, submitted.lastValidBlockHeight, submitted.blockhash)).state === 'expired') {
        forgetTradeSend(env, signature);
        return { status: 'expired', signature, balancesAfter: await readTradeBalances(env, preview.gate.baseMint, preview.owner) };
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

const DBC_ERROR_CODES: Readonly<Record<string, TradeFailureCode>> = {
  ExceededSlippage: 'slippage-exceeded',
  PoolIsCompleted: 'pool-not-tradable',
  InsufficientLiquidity: 'insufficient-liquidity',
  NotEnoughLiquidity: 'insufficient-liquidity',
  AmountLeftIsNotZero: 'insufficient-liquidity',
  NextSqrtPriceIsSmallerThanStartSqrtPrice: 'insufficient-liquidity',
  AmountIsZero: 'invalid-amount',
};

export function classifyTradeFailure(reported: unknown, logs: readonly string[], hasTokenAccountInstruction: boolean, walletAdded: readonly number[] = []): TradeFailureCode {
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
        if (custom >= 6000) return DBC_ERROR_CODES[dbcProgramErrorName(custom) ?? ''] ?? 'program-error';
        if (custom === 3012) return 'missing-account';
        if (custom >= 2000 && custom < 4000) return 'invalid-pool-accounts';
        if (custom === 1 && logs.some((l) => /Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed: custom program error: 0x1\b/.test(l))) return 'insufficient-balance';
      } else if (hasTokenAccountInstruction && index === WALLET_BUDGET_INSTRUCTIONS) {
        return 'insufficient-sol';
      }
    }
  }
  return classifyFailureText(`${errorJson(err)} ${logs.join(' ')}`);
}

function classifyFailureText(text: string): TradeFailureCode {
  if (walletCheckFailedIn(text)) return 'wallet-check-failed';
  if (/ExceededSlippage|0x1772\b/.test(text)) return 'slippage-exceeded';
  if (/PoolIsCompleted|0x177d\b/.test(text)) return 'pool-not-tradable';
  if (/BlockhashNotFound|Blockhash not found/i.test(text)) return 'blockhash-expired';
  if (/insufficient lamports|InsufficientFundsForFee|InsufficientFundsForRent|AccountNotFound|InvalidAccountForFee|Attempt to debit an account but found no record/i.test(text)) return 'insufficient-sol';
  if (/InsufficientLiquidity/.test(text)) return 'insufficient-liquidity';
  return 'transaction-failed';
}

export function tradeFailureMessage(code: TradeFailureCode): string {
  return MESSAGES[code];
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
