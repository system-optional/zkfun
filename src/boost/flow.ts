import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
  type Signature,
  type Transaction,
} from '@solana/kit';

import { checkExpired, followUntilExpired } from '../chain/expiry';
import { fetchFreshBlockhash, refreshBareTransaction } from '../chain/fresh-blockhash';
import { classifySendError, describeSendError, rejectedSendMessage } from '../chain/send-errors';
import { checkWalletReturn, walletAdditionIndexes, withoutWalletAdditions, type WalletReturnCode } from '../chain/wallet-returned';
import { priorityFeeLamports, walletComputeBudget } from '../chain/compute-budget';
import type { ChainTransaction, LaunchChain } from '../chain/launch-rpc';
import {
  PENDING_SEND_UNSAVED_MESSAGE,
  SendInProgressError,
  SendLockUnavailableError,
  checkPendingSend,
  findPendingSend,
  hasSystemTransfer,
  pendingSendsOf,
  persistPendingSend,
  requirePendingSendsWritable,
  withSendLock,
  type PendingSend,
  type PendingSendStore,
  type SendIntent,
  type SendLocks,
} from '../chain/pending-sends';
import { isVerifiedOfficialGate, type OfficialTradeGate } from '../trade/gate';
import type { CreatorSigner } from '../wallet/wallet';
import { boostAvailable, tierById, type BoostConfig, type PricedBoostTier } from './config';
import { scanBoostPayments } from './discovery';
import { activeBoosts, boostPaymentInstructions, boostWindows, newBoostNonce, verifyBoostPayment, type ActiveBoost, type BoostMemo, type BoostPayment } from './payment';

export const BOOST_COMPUTE_UNITS = 80_000;
const SIGNATURE_FEE_LAMPORTS = 5_000n;

export type BoostEnvironment = Readonly<{
  label: string;
  chain: LaunchChain;
  boost: BoostConfig | null | undefined;
  pendingSends?: PendingSendStore;
  sendLocks?: SendLocks;
  now?: () => number;
}>;

export type BoostErrorCode =
  | 'boost-unavailable'
  | 'not-official'
  | 'unknown-tier'
  | 'boost-changed'
  | 'boost-pending'
  | 'boost-uncertain'
  | 'simulation-failed'
  | 'wallet-invalid-transaction'
  | 'wallet-modified-transaction'
  | 'wallet-signature-invalid'
  | 'wrong-wallet'
  | 'rpc-signature-mismatch'
  | 'transaction-failed'
  | 'transaction-expired'
  | 'blockhash-expired'
  | 'send-rejected'
  | 'not-a-boost'
  | 'pending-state-unsaved'
  | 'send-in-progress'
  | 'send-lock-unavailable';

export class BoostError extends Error {
  constructor(
    readonly code: BoostErrorCode,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'BoostError';
  }
}

const WALLET_RETURN_MESSAGES: Readonly<Record<WalletReturnCode, string>> = {
  'wallet-invalid-transaction': 'The wallet returned an unreadable transaction. Nothing was sent.',
  'wallet-modified-transaction': 'The wallet changed the transaction. It was not sent.',
  'wallet-signature-invalid': 'The wallet signature is missing or invalid. Nothing was sent.',
};

export const BOOST_BLOCKHASH_EXPIRED_MESSAGE = 'That took longer than Solana allows (about 30 seconds). Nothing was sent and nothing was paid. Please review and approve again.';
export const BOOST_FAILED_MESSAGE = 'The boost payment failed on Solana, so there is no boost. Only the network fee was paid.';
export const BOOST_WALLET_CHECK_FAILED_MESSAGE =
  'A safety check that your wallet added stopped the boost payment, so there is no boost. Only the network fee was paid. Please review and try again.';
export const BOOST_UNAVAILABLE_MESSAGE = 'Boosting is not available on this network yet.';
export const BOOST_ANY_WALLET_MESSAGE =
  'Any wallet can pay for a boost. Paying buys only the labelled placement: it does not make you the creator and gives no token authority, fee rights, ownership or control.';
export const BOOST_CHANGED_MESSAGE =
  'A boost payment from this wallet for this token was just completed (perhaps in another tab). Nothing was paid now. Review again if you want to add more time.';
export const BOOST_UNCERTAIN_MESSAGE =
  'May have been sent. An earlier boost payment for this token has no final result yet, so nothing new is paid until it does. Use Check again.';
export const BOOST_ORGANIC_NOTE = 'Boosting does not affect organic rankings. Boosted tokens appear only in the separate, labelled Boosted section.';

const intentOf = (env: BoostEnvironment, payer: Address, mint: Address): SendIntent => ({ kind: 'boost', network: env.label, wallet: payer, target: mint });
const nowSeconds = (env: BoostEnvironment) => Math.floor((env.now?.() ?? Date.now()) / 1000);

function requireConfig(env: BoostEnvironment): BoostConfig & Readonly<{ recipient: Address }> {
  if (!boostAvailable(env.boost)) throw new BoostError('boost-unavailable', BOOST_UNAVAILABLE_MESSAGE);
  return env.boost;
}

export async function currentBoost(env: BoostEnvironment, gate: Pick<OfficialTradeGate, 'baseMint'>): Promise<ActiveBoost | null> {
  return (await boostState(env, gate.baseMint)).active;
}

async function boostState(env: BoostEnvironment, mint: Address): Promise<{ active: ActiveBoost | null; scheduledUntil: number | null; payments: readonly BoostPayment[]; now: number; complete: boolean }> {
  const config = requireConfig(env);
  const now = nowSeconds(env);
  const scan = await scanBoostPayments(env.chain, config, now);
  const payments = scan.payments.filter((p) => p.mint === mint);
  const buffer = config.activationBufferSeconds;
  const scheduled = boostWindows(payments, (m) => m === mint, buffer).get(mint)?.find((w) => w.until > now) ?? null;
  return { active: activeBoosts(payments, (m) => m === mint, now, buffer)[0] ?? null, scheduledUntil: scheduled?.until ?? null, payments, now, complete: scan.complete };
}

export type BoostPreview = Readonly<{
  mint: Address;
  payer: Address;
  recipient: Address;
  tier: PricedBoostTier;
  memo: BoostMemo;
  transaction: Transaction;
  activeUntil: number | null;
  historyComplete: boolean;
  activationBufferSeconds: number;
  knownPayerSignatures: readonly Signature[];
  lastValidBlockHeight: bigint;
  networkFeeLamports: bigint;
  gateTrading: OfficialTradeGate['trading'];
}>;

export async function prepareBoost(env: BoostEnvironment, params: Readonly<{ gate: OfficialTradeGate; tierId: string; signer: CreatorSigner }>): Promise<BoostPreview> {
  const config = requireConfig(env);
  const { gate, signer } = params;
  if (!isVerifiedOfficialGate(gate)) throw new BoostError('not-official', 'Only verified zkfun tokens can be boosted.');
  const found = tierById(config, params.tierId);
  if (found === null || !found.offered || found.lamports === null) throw new BoostError('unknown-tier', 'This boost option is not offered.');
  const tier = found as PricedBoostTier;
  const state = await boostState(env, gate.baseMint);
  if (findPendingSend(pendingSendsOf(env), { kind: 'boost', network: env.label, wallet: signer.address, target: gate.baseMint }) !== null) {
    throw new BoostError('boost-pending', 'An earlier boost payment for this token is still being checked. Use Check again before paying again.');
  }
  const memo: BoostMemo = { mint: gate.baseMint, tierId: tier.id, nonce: newBoostNonce() };
  const blockhash = await env.chain.getLatestBlockhash();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(signer.address, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash.blockhash as Blockhash, lastValidBlockHeight: blockhash.lastValidBlockHeight }, m),
    (m) => appendTransactionMessageInstructions([...walletComputeBudget(BOOST_COMPUTE_UNITS), ...boostPaymentInstructions(signer.address, config.recipient, tier, memo)], m),
  );
  const transaction = compileTransaction(message) as Transaction;
  const simulation = await env.chain.simulateTransaction(getBase64EncodedWireTransaction(transaction));
  if (simulation.err !== null) {
    const err = JSON.stringify(simulation.err, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
    throw new BoostError('simulation-failed', `The boost payment failed simulation: ${err}${simulation.logs.length ? ` (${simulation.logs.slice(-3).join(' | ')})` : ''}. Check that the wallet has enough SOL.`, { simulation });
  }
  return {
    mint: gate.baseMint,
    payer: signer.address,
    recipient: config.recipient,
    tier,
    memo,
    transaction,
    lastValidBlockHeight: blockhash.lastValidBlockHeight,
    activeUntil: state.scheduledUntil,
    historyComplete: state.complete,
    activationBufferSeconds: config.activationBufferSeconds,
    knownPayerSignatures: state.payments.filter((p) => p.payer === signer.address).map((p) => p.signature),
    networkFeeLamports: SIGNATURE_FEE_LAMPORTS + priorityFeeLamports(BOOST_COMPUTE_UNITS),
    gateTrading: gate.trading,
  };
}

const recordMatches = (record: PendingSend, config: BoostConfig) => (tx: ChainTransaction) => {
  if (!hasSystemTransfer(tx, record.wallet, record.recipient!, record.lamports!)) return false;
  const check = verifyBoostPayment(tx.blockTime !== null && tx.blockTime > 0n ? tx : { ...tx, blockTime: 1n }, config);
  return check.ok && check.payment.mint === record.target && check.payment.payer === record.wallet;
};

export type PendingBoostCheck =
  | Readonly<{ status: 'none' }>
  | Readonly<{ status: 'landed'; payment: BoostPayment }>
  | Readonly<{ status: 'unknown'; signature: Signature }>
  | Readonly<{ status: 'busy' }>;

export async function checkPendingBoost(env: BoostEnvironment, payer: Address, mint: Address): Promise<PendingBoostCheck> {
  const config = requireConfig(env);
  try {
    return await lockedBoost(env, payer, mint, () => reconcile(env, config, payer, mint));
  } catch (error) {
    if (error instanceof BoostError && error.code === 'send-in-progress') return { status: 'busy' };
    throw error;
  }
}

async function reconcile(env: BoostEnvironment, config: BoostConfig, payer: Address, mint: Address): Promise<Exclude<PendingBoostCheck, { status: 'busy' }>> {
  const store = pendingSendsOf(env);
  for (;;) {
    const earlier = findPendingSend(store, { kind: 'boost', network: env.label, wallet: payer, target: mint });
    if (earlier === null) return { status: 'none' };
    if (earlier.recipient !== config.recipient) {
      store.remove(earlier.signature);
      continue;
    }
    const check = await checkPendingSend(env.chain, earlier, recordMatches(earlier, config));
    if (check.state === 'unknown') return { status: 'unknown', signature: earlier.signature };
    if (check.state === 'landed') {
      const verified = verifyBoostPayment(check.tx, config);
      if (!verified.ok && verified.reason === 'no-block-time') return { status: 'unknown', signature: earlier.signature };
      store.remove(earlier.signature);
      if (verified.ok) return { status: 'landed', payment: verified.payment };
      continue;
    }
    store.remove(earlier.signature);
  }
}

async function lockedBoost<T>(env: BoostEnvironment, payer: Address, mint: Address, fn: () => Promise<T>): Promise<T> {
  try {
    return await withSendLock(env, intentOf(env, payer, mint), fn);
  } catch (error) {
    if (error instanceof SendInProgressError) throw new BoostError('send-in-progress', error.message);
    if (error instanceof SendLockUnavailableError) throw new BoostError('send-lock-unavailable', error.message);
    throw error;
  }
}

export async function sendBoost(env: BoostEnvironment, preview: BoostPreview, signer: CreatorSigner, options: Readonly<{ timeoutMs?: number; pollMs?: number }> = {}): Promise<BoostPayment> {
  const config = requireConfig(env);
  if (signer.address !== preview.payer) throw new BoostError('wrong-wallet', 'The connected wallet is not the wallet this boost was prepared for.');
  const tier = tierById(config, preview.tier.id);
  if (preview.recipient !== config.recipient || tier === null || !tier.offered || tier.lamports !== preview.tier.lamports) {
    throw new BoostError('unknown-tier', 'The boost options changed. Review the boost again.');
  }
  return lockedBoost(env, preview.payer, preview.mint, async () => {
    const earlier = await reconcile(env, config, preview.payer, preview.mint);
    if (earlier.status === 'landed') return earlier.payment;
    if (earlier.status === 'unknown') throw new BoostError('boost-uncertain', BOOST_UNCERTAIN_MESSAGE, { signature: earlier.signature });
    const state = await boostState(env, preview.mint);
    const known = new Set(preview.knownPayerSignatures);
    if (state.payments.some((p) => p.payer === preview.payer && !known.has(p.signature))) throw new BoostError('boost-changed', BOOST_CHANGED_MESSAGE);
    try {
      requirePendingSendsWritable(pendingSendsOf(env));
    } catch {
      throw new BoostError('pending-state-unsaved', PENDING_SEND_UNSAVED_MESSAGE);
    }
    const fresh = await fetchFreshBlockhash(env.chain, (message) => new BoostError('blockhash-expired', message));
    const transaction = refreshBareTransaction(preview.transaction, fresh);
    const lastValidBlockHeight = fresh.lastValidBlockHeight;
    const signedBlockhash = fresh.blockhash;
    const signed = await walletSignExact(signer, transaction);
    const signature = getSignatureFromTransaction(signed);
    const store = pendingSendsOf(env);
    try {
      persistPendingSend(store, {
        kind: 'boost',
        network: env.label,
        wallet: preview.payer,
        signature,
        lastValidBlockHeight,
        blockhash: signedBlockhash,
        createdAt: Date.now(),
        recipient: preview.recipient,
        lamports: preview.tier.lamports,
        target: preview.mint,
      });
    } catch {
      throw new BoostError('pending-state-unsaved', PENDING_SEND_UNSAVED_MESSAGE, { signature });
    }
    let sent: Signature | null = null;
    try {
      sent = await env.chain.sendTransaction(getBase64EncodedWireTransaction(signed));
    } catch (error) {
      const text = describeSendError(error);
      const kind = classifySendError(error);
      if (kind === 'rejected') {
        store.remove(signature);
        throw new BoostError('send-rejected', rejectedSendMessage(error), { signature, detail: text.slice(0, 600) });
      }
      if (kind === 'blockhash-not-found' && (await followUntilExpired(env.chain, signature, lastValidBlockHeight, signedBlockhash)) === 'expired') {
        store.remove(signature);
        throw new BoostError('blockhash-expired', BOOST_BLOCKHASH_EXPIRED_MESSAGE, { detail: text.slice(0, 300) });
      }
    }
    if (sent !== null && sent !== signature) throw new BoostError('rpc-signature-mismatch', 'The RPC reported a different transaction signature. zkfun will keep checking the one you signed.', { signature });
    const tx = await waitForFinal(env, signature, lastValidBlockHeight, signedBlockhash, walletAdditionIndexes(signed), options);
    const check = verifyBoostPayment(tx, config);
    if (!check.ok || check.payment.mint !== preview.mint || check.payment.payer !== preview.payer) {
      throw new BoostError('not-a-boost', `The finalized transaction is not a valid boost payment (${check.ok ? 'different token or payer' : check.reason}).`, { signature });
    }
    return check.payment;
  });
}

async function walletSignExact(signer: CreatorSigner, transaction: Transaction): Promise<Transaction> {
  const returned = await signer.signTransaction(new Uint8Array(getTransactionEncoder().encode(transaction)));
  const check = await checkWalletReturn(returned, new Uint8Array(transaction.messageBytes), signer.address);
  if (!check.ok) throw new BoostError(check.code, check.message ?? WALLET_RETURN_MESSAGES[check.code], check.details);
  return check.transaction;
}

async function waitForFinal(env: BoostEnvironment, signature: Signature, lastValidBlockHeight: bigint, blockhash: string | undefined, walletAdded: readonly number[], options: Readonly<{ timeoutMs?: number; pollMs?: number }>): Promise<ChainTransaction> {
  const store = pendingSendsOf(env);
  const deadline = Date.now() + (options.timeoutMs ?? 180_000);
  for (;;) {
    try {
      const status = await env.chain.getSignatureStatus(signature);
      if (status?.confirmationStatus === 'finalized') {
        const tx = await env.chain.getTransaction(signature);
        const err = status.err ?? tx?.err ?? null;
        if (err !== null) {
          store.remove(signature);
          const walletCheck = withoutWalletAdditions(err, tx?.logMessages ?? [], walletAdded).walletCheckFailed;
          throw new BoostError('transaction-failed', walletCheck ? BOOST_WALLET_CHECK_FAILED_MESSAGE : BOOST_FAILED_MESSAGE, { err, signature });
        }
        if (tx !== null) {
          if (tx.signature !== signature) throw new BoostError('boost-uncertain', BOOST_UNCERTAIN_MESSAGE, { signature });
          if (tx.blockTime !== null && tx.blockTime > 0n) {
            store.remove(signature);
            return tx;
          }
        }
      }
      if (status === null && (await checkExpired(env.chain, signature, lastValidBlockHeight, blockhash)).state === 'expired') {
        store.remove(signature);
        throw new BoostError('transaction-expired', 'The boost payment expired without landing. Nothing was paid.');
      }
    } catch (error) {
      if (error instanceof BoostError) throw error;
    }
    if (Date.now() > deadline) throw new BoostError('boost-uncertain', BOOST_UNCERTAIN_MESSAGE, { signature });
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 2000));
  }
}

