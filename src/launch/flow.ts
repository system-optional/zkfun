import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getAddressDecoder,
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

import { digest, type SignedDataItem } from '../arweave/ans104';
import { STORAGE_TOPUP_COMPUTE_UNITS, walletComputeBudget } from '../chain/compute-budget';
import { TurboError, MAX_STORAGE_TOPUP_LAMPORTS, TURBO_RECIPIENT_UNVERIFIED_MESSAGE, isTrustedTurboDeposit, type StorageQuote, type TurboClient } from '../arweave/turbo';
import { bytesEqual } from '../chain/bytes';
import { checkExpired, followUntilExpired } from '../chain/expiry';
import { fetchFreshBlockhash, refreshBareTransaction } from '../chain/fresh-blockhash';
import { classifySendError, describeSendError, rejectedSendMessage } from '../chain/send-errors';
import { WALLET_CHECK_FAILED_MESSAGE, checkWalletReturn, walletCheckFailedIn } from '../chain/wallet-returned';
import type { ChainTransaction, LaunchChain, SimulationResult } from '../chain/launch-rpc';
import type { ReadOnlyChain } from '../chain/rpc';
import {
  PENDING_SEND_UNSAVED_MESSAGE,
  checkPendingSend,
  findPendingSend,
  hasSystemTransfer,
  pendingSendsOf,
  persistPendingSend,
  requirePendingSendsWritable,
  SendInProgressError,
  SendLockUnavailableError,
  withSendLock,
  type PendingSend,
  type PendingSendStore,
  type SendIntent,
  type SendLocks,
} from '../chain/pending-sends';
import { OracleReadError, oracleReaderFor, RETRY_MESSAGE, type OracleReader } from './orca-updates';
import { formatZecAtoms, type Rational } from '../policy/selector';
import type { OracleSelection, OrcaPoolUpdate } from '../oracle/orca';
import type { CreatorSigner } from '../wallet/wallet';
import { systemTransferInstruction } from './instructions';
import type { HistoricalAccountSource } from './historical-accounts';
import type { LaunchDraftStore } from './launch-draft-store';
import type { VerifiedPolicy } from './policy';
import { verifyOfficialLaunch, type RecognitionResult } from './recognize';
import { serializeLaunchRecordEnvelope, type LaunchRecordEnvelope } from './record';

export type LaunchEnvironment = Readonly<{
  label: string;
  readChain: ReadOnlyChain;
  chain: LaunchChain;
  policy: VerifiedPolicy | null;
  turbo: TurboClient;
  historicalAccounts?: readonly HistoricalAccountSource[];
  pendingSends?: PendingSendStore;
  sendLocks?: SendLocks;
  drafts?: LaunchDraftStore;
  oracleReader?: OracleReader;
}>;

export class LaunchError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'LaunchError';
  }
}

export function requirePendingStorage(env: LaunchEnvironment): void {
  try {
    requirePendingSendsWritable(pendingSendsOf(env));
  } catch {
    throw new LaunchError('pending-state-unsaved', PENDING_SEND_UNSAVED_MESSAGE);
  }
}

export function savePendingOrRefuse(env: LaunchEnvironment, record: PendingSend): void {
  try {
    persistPendingSend(pendingSendsOf(env), record);
  } catch {
    throw new LaunchError('pending-state-unsaved', PENDING_SEND_UNSAVED_MESSAGE, { signature: record.signature });
  }
}

export async function withLaunchSendLock<T>(env: LaunchEnvironment, intent: SendIntent, fn: () => Promise<T>): Promise<T> {
  try {
    return await withSendLock(env, intent, fn);
  } catch (error) {
    if (error instanceof SendInProgressError) throw new LaunchError('send-in-progress', error.message);
    if (error instanceof SendLockUnavailableError) throw new LaunchError('send-lock-unavailable', error.message);
    throw error;
  }
}

export const BLOCKHASH_EXPIRED_MESSAGE = 'That took longer than Solana allows (about 30 seconds). Nothing was sent. Please review and approve again.';

const storageIntent = (env: LaunchEnvironment, payer: Address): SendIntent => ({ kind: 'storage-payment', network: env.label, wallet: payer });
export const launchIntent = (env: LaunchEnvironment, creator: Address): SendIntent => ({ kind: 'launch', network: env.label, wallet: creator });

export function requirePolicy(env: LaunchEnvironment): VerifiedPolicy {
  if (env.policy === null) {
    throw new LaunchError('policy-unavailable', 'Official launches are not available: the zkfun policy manifest and approved configs are not published for this network.');
  }
  return env.policy;
}

export function simulationFailure(what: string, simulation: SimulationResult): LaunchError {
  const tail = simulation.logs.slice(-6).join(' | ');
  return new LaunchError('simulation-failed', `${what} failed simulation: ${JSON.stringify(simulation.err)}${tail ? ` (${tail})` : ''}`, { simulation });
}

export const TOP_UP_UNCERTAIN_MESSAGE = 'May have been sent. Checking the network before retrying: the earlier storage payment has no final result yet, so no second payment is made until it does.';
export const TOP_UP_PREVIOUS_MESSAGE = 'A previous storage payment may already have been sent. Checking it before another payment is allowed. No second payment is made until it has a final result; use Check again.';

export type PendingStoragePaymentCheck = Readonly<{ status: 'none' }> | Readonly<{ status: 'landed' | 'unknown'; signature: Signature }> | Readonly<{ status: 'busy' }>;

export async function checkPendingStoragePayment(env: LaunchEnvironment, payer: Address): Promise<PendingStoragePaymentCheck> {
  return withLaunchSendLock(env, storageIntent(env, payer), () => reconcileStoragePayment(env, payer)).catch((error: unknown) => {
    if (error instanceof LaunchError && error.code === 'send-in-progress') return { status: 'busy' } as const;
    throw error;
  });
}

async function reconcileStoragePayment(env: LaunchEnvironment, payer: Address): Promise<Exclude<PendingStoragePaymentCheck, { status: 'busy' }>> {
  const store = pendingSendsOf(env);
  for (;;) {
    const earlier = findPendingSend(store, { kind: 'storage-payment', network: env.label, wallet: payer });
    if (earlier === null) return { status: 'none' };
    if (!isTrustedTurboDeposit(env.turbo, earlier.recipient!) || earlier.lamports! > MAX_STORAGE_TOPUP_LAMPORTS) {
      store.remove(earlier.signature);
      continue;
    }
    const check = await checkPendingSend(env.chain, earlier, (tx) => hasSystemTransfer(tx, payer, earlier.recipient!, earlier.lamports!));
    if (check.state === 'unknown') return { status: 'unknown', signature: earlier.signature };
    if (check.state === 'landed') {
      await env.turbo.submitFundTransaction(earlier.signature);
      store.remove(earlier.signature);
      return { status: 'landed', signature: earlier.signature };
    }
    store.remove(earlier.signature);
  }
}

export async function topUpStorage(env: LaunchEnvironment, quote: StorageQuote, signer: CreatorSigner): Promise<Signature> {
  requirePolicy(env);
  return withLaunchSendLock(env, storageIntent(env, quote.payer), () => topUpStorageLocked(env, quote, signer));
}

async function topUpStorageLocked(env: LaunchEnvironment, quote: StorageQuote, signer: CreatorSigner): Promise<Signature> {
  const earlier = await reconcileStoragePayment(env, quote.payer);
  if (earlier.status === 'landed') return earlier.signature;
  if (earlier.status === 'unknown') throw new LaunchError('top-up-uncertain', TOP_UP_PREVIOUS_MESSAGE, { signature: earlier.signature });
  if (quote.topUpLamports <= 0n) throw new LaunchError('no-top-up-needed', 'The creator already has enough Turbo credit.');
  if ((await env.turbo.wincBalance(quote.payer)) >= quote.totalWinc) throw new LaunchError('no-top-up-needed', 'The creator already has enough Turbo credit.');
  if (quote.topUpLamports > MAX_STORAGE_TOPUP_LAMPORTS) throw new LaunchError('storage-price-too-high', 'The storage top-up is far above what this upload can cost; nothing was signed.');
  if (signer.address !== quote.payer) throw new LaunchError('wrong-wallet', 'The connected wallet is not the storage payer.');
  if (!isTrustedTurboDeposit(env.turbo, quote.turboSolanaAddress)) throw new LaunchError('turbo-recipient-unverified', TURBO_RECIPIENT_UNVERIFIED_MESSAGE, { recipient: quote.turboSolanaAddress });
  requirePendingStorage(env);
  const blockhash = await env.chain.getLatestBlockhash();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(signer.address, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash.blockhash as Blockhash, lastValidBlockHeight: blockhash.lastValidBlockHeight }, m),
    (m) => appendTransactionMessageInstructions([...walletComputeBudget(STORAGE_TOPUP_COMPUTE_UNITS), systemTransferInstruction(signer.address, quote.turboSolanaAddress, quote.topUpLamports)], m),
  );
  const reviewedTransaction = compileTransaction(message) as Transaction;
  const simulation = await env.chain.simulateTransaction(getBase64EncodedWireTransaction(reviewedTransaction));
  if (simulation.err !== null) throw simulationFailure('The storage payment', simulation);
  const fresh = await fetchFreshBlockhash(env.chain, (message) => new LaunchError('blockhash-expired', message));
  const transaction = refreshBareTransaction(reviewedTransaction, fresh);
  const signed = await walletSign(signer, transaction);
  const signature = getSignatureFromTransaction(signed);
  const store = pendingSendsOf(env);
  savePendingOrRefuse(env, {
    kind: 'storage-payment',
    network: env.label,
    wallet: quote.payer,
    signature,
    lastValidBlockHeight: fresh.lastValidBlockHeight,
    blockhash: fresh.blockhash,
    createdAt: Date.now(),
    recipient: quote.turboSolanaAddress,
    lamports: quote.topUpLamports,
  });
  let sent: Signature | null = null;
  try {
    sent = await env.chain.sendTransaction(getBase64EncodedWireTransaction(signed));
  } catch (error) {
    const text = describeSendError(error);
    const kind = classifySendError(error);
    if (kind === 'rejected') {
      store.remove(signature);
      throw new LaunchError('send-rejected', rejectedSendMessage(error), { detail: text.slice(0, 600) });
    }
    if (kind === 'blockhash-not-found' && (await followUntilExpired(env.chain, signature, fresh.lastValidBlockHeight, fresh.blockhash)) === 'expired') {
      store.remove(signature);
      throw new LaunchError('blockhash-expired', BLOCKHASH_EXPIRED_MESSAGE, { detail: text.slice(0, 300) });
    }
  }
  if (sent !== null && sent !== signature) throw new LaunchError('rpc-signature-mismatch', 'The RPC reported a different transaction signature. zkfun will keep checking the one you signed.', { signature });
  try {
    await waitForFinalized(env, signature, fresh.lastValidBlockHeight, { blockhash: fresh.blockhash });
  } catch (error) {
    if (error instanceof LaunchError && (error.code === 'transaction-expired' || error.code === 'transaction-failed')) {
      store.remove(signature);
      throw error;
    }
    throw new LaunchError('top-up-uncertain', TOP_UP_UNCERTAIN_MESSAGE, { signature });
  }
  await env.turbo.submitFundTransaction(signature);
  store.remove(signature);
  return signature;
}

export const STORE_WAIT_MS = 120_000;

export async function storeItem(turbo: TurboClient, item: SignedDataItem, options: Readonly<{ waitMs?: number; pollMs?: number }> = {}): Promise<void> {
  const held = () => withinMs(turbo.isStored?.(item.id).catch(() => false) ?? Promise.resolve(false), STORE_READ_MS);
  if ((await held()) === true) return;
  const deadline = Date.now() + (options.waitMs ?? STORE_WAIT_MS);
  for (;;) {
    try {
      await turbo.upload(item);
      break;
    } catch (error) {
      const refused = error instanceof TurboError && error.status < 500 && error.status !== 429;
      if (refused || Date.now() + (options.pollMs ?? 1500) >= deadline) throw error;
      await sleep(Math.max(options.pollMs ?? 1500, 1));
      if ((await held()) === true) return;
    }
  }
  for (;;) {
    if ((await held()) === true) return;
    const bytes = await withinMs(turbo.fetchData(item.id, (b) => bytesEqual(b, item.data)).catch(() => null), STORE_READ_MS);
    if (bytes !== null) {
      if (!bytesEqual(bytes, item.data)) throw new LaunchError('arweave-bytes-mismatch', `Gateway bytes for ${item.id} differ from the signed upload.`);
      return;
    }
    if (Date.now() >= deadline) throw new LaunchError('arweave-unavailable', 'The storage service has not confirmed the files yet. Wait a minute, then press “Retry from the failed step”. Nothing is paid twice.', { id: item.id });
    await sleep(options.pollMs ?? 1500);
  }
}

const STORE_READ_MS = 6_000;
const withinMs = <T>(promise: Promise<T>, ms: number): Promise<T | null> => Promise.race([promise, sleep(ms).then(() => null)]);

export const ORCA_PRICE_SOURCE_TEXT = 'ZEC price from the Orca ZEC/USDC pool (last trade, read from Solana)';

export type LaunchOracle = Readonly<{
  contextSlot: bigint;
  contextBlockTime: bigint;
  selection: OracleSelection;
  update: OrcaPoolUpdate;
  updateBlockTime: bigint;
  usdPerZec: string | null;
}>;

export async function readLaunchOracle(env: LaunchEnvironment): Promise<LaunchOracle> {
  let read: Awaited<ReturnType<OracleReader['read']>>;
  try {
    read = await (env.oracleReader ?? oracleReaderFor(env.chain)).read();
  } catch (error) {
    if (error instanceof OracleReadError) throw new LaunchError('oracle-unavailable', error.message, { code: error.code });
    throw error;
  }
  const { selection } = read;
  return {
    contextSlot: read.contextSlot,
    contextBlockTime: read.contextBlockTime,
    selection,
    update: read.update,
    updateBlockTime: read.updateBlockTime,
    usdPerZec: selection.status === 'fallback' ? null : formatUsd(selection.usdPerZec),
  };
}

export function formatUsd(price: Rational): string {
  const cents = (price.num * 100n + price.den / 2n) / price.den;
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
}

export const MAX_ORACLE_TO_BLOCKHASH_SLOTS = 72n;

export async function walletSign(signer: CreatorSigner, transaction: Transaction): Promise<Transaction> {
  const returned = await signer.signTransaction(new Uint8Array(getTransactionEncoder().encode(transaction)));
  const check = await checkWalletReturn(returned, new Uint8Array(transaction.messageBytes), signer.address);
  if (check.ok) return check.transaction;
  const text = check.code === 'wallet-invalid-transaction' ? 'The wallet returned an unreadable transaction.' : 'The wallet signature is missing or invalid.';
  throw new LaunchError(check.code, check.message ?? text, check.details);
}

export const LAUNCH_PREVIOUS_UNCERTAIN_MESSAGE = 'A previous launch from this wallet may already have been sent. Checking it before another launch is allowed. Nothing new was signed; use Check again.';

export type PendingLaunchCheck =
  | Readonly<{ status: 'none' }>
  | Readonly<{ status: 'landed'; signature: Signature; mint: Address }>
  | Readonly<{ status: 'unknown'; signature: Signature }>
  | Readonly<{ status: 'busy' }>;

export async function checkPendingLaunch(env: LaunchEnvironment, creator: Address): Promise<PendingLaunchCheck> {
  return withLaunchSendLock(env, launchIntent(env, creator), () => reconcileLaunch(env, creator)).catch((error: unknown) => {
    if (error instanceof LaunchError && error.code === 'send-in-progress') return { status: 'busy' } as const;
    throw error;
  });
}

export async function reconcileLaunch(env: LaunchEnvironment, creator: Address): Promise<Exclude<PendingLaunchCheck, { status: 'busy' }>> {
  const store = pendingSendsOf(env);
  for (;;) {
    const earlier = findPendingSend(store, { kind: 'launch', network: env.label, wallet: creator });
    if (earlier === null) return { status: 'none' };
    const mint = earlier.target!;
    const check = await checkPendingSend(env.chain, earlier, (tx) => tx.signers.includes(creator) && tx.signers.includes(mint));
    if (check.state === 'unknown') return { status: 'unknown', signature: earlier.signature };
    store.remove(earlier.signature);
    if (check.state === 'landed') return { status: 'landed', signature: earlier.signature, mint };
  }
}

export async function refuseWhilePreviousLaunchPending(env: LaunchEnvironment, creator: Address): Promise<void> {
  const earlier = await reconcileLaunch(env, creator);
  if (earlier.status === 'unknown') throw new LaunchError('launch-uncertain', LAUNCH_PREVIOUS_UNCERTAIN_MESSAGE, { signature: earlier.signature });
  if (earlier.status === 'landed') {
    throw new LaunchError('previous-launch-landed', `Your previous launch from this wallet already landed: token ${earlier.mint}. Nothing new was signed. Open that token, or prepare again only if you really want a second token.`, {
      signature: earlier.signature,
      mint: earlier.mint,
    });
  }
}

export async function waitForFinalized(
  env: LaunchEnvironment,
  signature: Signature,
  lastValidBlockHeight: bigint,
  options: Readonly<{
    blockhash?: string | undefined;
    timeoutMs?: number;
    pollMs?: number;
    tolerateReadErrors?: boolean;
  }> = {},
): Promise<ChainTransaction> {
  const deadline = Date.now() + (options.timeoutMs ?? 180_000);
  const resolved = () => pendingSendsOf(env).remove(signature);
  const step = async (): Promise<ChainTransaction | null> => {
    const status = await env.chain.getSignatureStatus(signature);
    if (status?.err && status.confirmationStatus === 'finalized') {
      const logs = (await env.chain.getTransaction(signature).catch(() => null))?.logMessages ?? [];
      resolved();
      if (walletCheckFailedIn(logs.join('\n'))) throw new LaunchError('wallet-check-failed', WALLET_CHECK_FAILED_MESSAGE, { err: status.err });
      throw new LaunchError('transaction-failed', 'The transaction failed on chain.', { err: status.err });
    }
    if (status?.confirmationStatus === 'finalized') {
      const tx = await env.chain.getTransaction(signature);
      if (tx !== null) {
        if (pendingSendsOf(env).list().find((r) => r.signature === signature)?.kind !== 'storage-payment') resolved();
        return tx;
      }
    }
    if (status === null && (await checkExpired(env.chain, signature, lastValidBlockHeight, options.blockhash)).state === 'expired') {
      resolved();
      throw new LaunchError('transaction-expired', 'The transaction expired without landing.');
    }
    return null;
  };
  for (;;) {
    try {
      const tx = await step();
      if (tx !== null) return tx;
    } catch (error) {
      if (!options.tolerateReadErrors || error instanceof LaunchError) throw error;
    }
    if (Date.now() > deadline) throw new LaunchError('finalization-timeout', 'Timed out waiting for finalization.');
    await sleep(options.pollMs ?? 2000);
  }
}

export async function recognizeLaunch(env: LaunchEnvironment, envelope: LaunchRecordEnvelope, options: Readonly<{ justStored?: readonly SignedDataItem[]; nextFeedTouchHint?: Signature }> = {}): Promise<RecognitionResult> {
  const policy = requirePolicy(env);
  const known = new Map((options.justStored ?? []).map((item) => [item.id, item.data]));
  return verifyOfficialLaunch(
    envelope,
    { policy, chain: env.chain, readChain: env.readChain, fetchArweave: async (id, accept) => known.get(id) ?? env.turbo.fetchData(id, accept), historicalAccounts: env.historicalAccounts },
    options.nextFeedTouchHint ? { nextFeedTouchHint: options.nextFeedTouchHint } : {},
  );
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export { getAddressDecoder, serializeLaunchRecordEnvelope };
