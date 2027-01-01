import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction,
  getTransactionEncoder,
  getTransactionSize,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Base64EncodedWireTransaction,
  type Blockhash,
  type Instruction,
  type Signature,
  type Transaction,
} from '@solana/kit';

import { checkExpired, followUntilExpired } from '../chain/expiry';
import { fetchFreshBlockhash, refreshTransactionBlockhash, type FreshBlockhash } from '../chain/fresh-blockhash';
import { classifySendError, describeSendError } from '../chain/send-errors';
import type { ChainTransaction, LaunchChain } from '../chain/launch-rpc';
import { WALLET_CHECK_FAILED_MESSAGE, checkWalletReturn, walletAdditionIndexes, withoutWalletAdditions } from '../chain/wallet-returned';
import { AllRpcProvidersFailed, RpcFailure } from '../chain/rpc';
import { walletErrorText } from '../chain/wallet-error';
import { dammV2ProgramErrorName, dbcProgramErrorName } from '../meteora';
import type { CreatorSigner } from '../wallet/wallet';

export type GraduationFailureCode =
  | 'gate-not-verified'
  | 'policy-unavailable'
  | 'curve-not-complete'
  | 'already-migrated'
  | 'damm-config-not-official'
  | 'damm-pool-exists'
  | 'pool-not-official'
  | 'not-graduated'
  | 'not-claim-authority'
  | 'nothing-to-claim'
  | 'position-not-official'
  | 'invalid-token-account'
  | 'transaction-invalid'
  | 'insufficient-sol'
  | 'blockhash-expired'
  | 'review-expired'
  | 'state-changed'
  | 'wrong-wallet'
  | 'wallet-rejected'
  | 'wallet-disconnected'
  | 'wrong-network'
  | 'wallet-invalid-transaction'
  | 'wallet-modified-transaction'
  | 'wallet-signature-invalid'
  | 'program-error'
  | 'rpc-unavailable'
  | 'rpc-signature-mismatch'
  | 'duplicate-claim-request'
  | 'already-submitted'
  | 'result-uncertain'
  | 'claim-in-progress'
  | 'claim-lock-unavailable'
  | 'claimed-elsewhere'
  | 'wallet-check-failed'
  | 'transaction-failed';

const MESSAGES: Record<GraduationFailureCode, string> = {
  'gate-not-verified': 'This token has not passed the official zkfun verification in this session.',
  'policy-unavailable': 'No zkfun policy is published for this network.',
  'curve-not-complete': 'The bonding curve has not reached its threshold, so it cannot graduate yet.',
  'already-migrated': 'This pool has already graduated. Nothing was changed; the graduated state was reloaded.',
  'damm-config-not-official': 'The approved Meteora DAMM v2 config does not match the locked graduation terms on this network.',
  'damm-pool-exists': 'A DAMM v2 pool for this token already exists at the approved address.',
  'pool-not-official': 'The pool no longer passes the official zkfun checks.',
  'not-graduated': 'This token has not graduated to Meteora DAMM v2.',
  'not-claim-authority': 'The connected wallet does not hold this fee right.',
  'nothing-to-claim': 'There are no accrued fees to claim right now.',
  'position-not-official': 'This position does not belong to the official graduated pool for this token.',
  'invalid-token-account': 'A token account in this wallet is not a valid account for this claim.',
  'transaction-invalid': 'The prepared transaction failed safety validation and was not signed.',
  'insufficient-sol': 'Not enough SOL for the network fee and account rent.',
  'blockhash-expired': 'That took longer than Solana allows (about 30 seconds). Nothing was sent. Please review and approve again.',
  'review-expired': 'The review is too old. Review it again before signing.',
  'state-changed': 'The on-chain state changed since the review. Review it again before signing.',
  'wrong-wallet': 'The connected wallet is not the wallet this transaction was prepared for.',
  'wallet-rejected': 'The wallet did not sign the transaction.',
  'wallet-disconnected': 'The wallet was disconnected; nothing more was signed or sent.',
  'wrong-network': 'The RPC serves a different Solana network than zkfun, so nothing was prepared or signed.',
  'wallet-invalid-transaction': 'The wallet returned an unreadable transaction; nothing was submitted.',
  'wallet-modified-transaction': 'The wallet changed the transaction; nothing was submitted.',
  'wallet-signature-invalid': 'The wallet signature is missing or invalid; nothing was submitted.',
  'program-error': 'The Meteora program rejected the transaction.',
  'rpc-unavailable': 'The Solana RPC is unavailable. Try again.',
  'rpc-signature-mismatch': 'The RPC reported a different transaction signature.',
  'duplicate-claim-request': 'This fee right was listed twice; it is claimed once.',
  'already-submitted': 'This reviewed transaction was already sent to your wallet once. Check its result, then review again if it did not land.',
  'result-uncertain': 'May have been sent. The final result is not confirmed yet, so nothing is sent again until the network answers.',
  'claim-in-progress': 'Another tab is already claiming this fee. Finish it there; nothing was sent from this tab.',
  'claim-lock-unavailable': "This browser can't make sure that only one zkfun tab sends a claim at a time, so nothing was sent. Update your browser and try again.",
  'claimed-elsewhere': 'This fee was claimed after your review (perhaps in another tab). Nothing was sent. Review again to see what is left.',
  'wallet-check-failed': WALLET_CHECK_FAILED_MESSAGE,
  'transaction-failed': 'The transaction failed.',
};

export class GraduationError extends Error {
  constructor(
    readonly code: GraduationFailureCode,
    message: string = MESSAGES[code],
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'GraduationError';
  }
}

export const fail = (code: GraduationFailureCode, details: Readonly<Record<string, unknown>> = {}, message?: string) => new GraduationError(code, message ?? MESSAGES[code], details);
export const graduationFailureMessage = (code: GraduationFailureCode) => MESSAGES[code];

export function errorJson(value: unknown): string {
  return JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) ?? 'null';
}

export async function rpc<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof GraduationError) throw error;
    if (error instanceof AllRpcProvidersFailed || error instanceof RpcFailure || error instanceof TypeError || (error instanceof Error && error.name === 'SolanaError')) {
      throw fail('rpc-unavailable', { detail: error.message });
    }
    throw error;
  }
}

export type BuiltTransaction = Readonly<{
  transaction: Transaction;
  instructions: readonly Instruction[];
  messageBytes: Uint8Array;
  wireBytes: Uint8Array;
  wireBase64: Base64EncodedWireTransaction;
  sizeBytes: number;
}>;

const SOLANA_TRANSACTION_SIZE_LIMIT = 1232;

export function compileVersion0(feePayer: Address, blockhash: Readonly<{ blockhash: string; lastValidBlockHeight: bigint }>, instructions: readonly Instruction[]): BuiltTransaction {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash.blockhash as Blockhash, lastValidBlockHeight: blockhash.lastValidBlockHeight }, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const transaction = compileTransaction(message) as Transaction;
  const sizeBytes = getTransactionSize(transaction);
  if (sizeBytes > SOLANA_TRANSACTION_SIZE_LIMIT) throw new Error(`transaction is ${sizeBytes} bytes (limit ${SOLANA_TRANSACTION_SIZE_LIMIT})`);
  return {
    transaction,
    instructions,
    messageBytes: new Uint8Array(transaction.messageBytes),
    wireBytes: new Uint8Array(getTransactionEncoder().encode(transaction)),
    wireBase64: getBase64EncodedWireTransaction(transaction),
    sizeBytes,
  };
}

export async function refreshBuilt<TIntent extends Readonly<{ blockhash: string; lastValidBlockHeight: bigint }>>(
  chain: LaunchChain,
  built: BuiltTransaction,
  intent: TIntent,
  validate: (messageBytes: Uint8Array, intent: TIntent) => readonly string[],
): Promise<Readonly<{ tx: BuiltTransaction; intent: TIntent; fresh: FreshBlockhash & Readonly<{ contextSlot: bigint }> }>> {
  const fresh = await rpc(() => fetchFreshBlockhash(chain, (message) => fail('blockhash-expired', {}, message)));
  const refreshedIntent: TIntent = { ...intent, blockhash: fresh.blockhash, lastValidBlockHeight: fresh.lastValidBlockHeight };
  const tx = refreshBuiltTransaction(built, fresh);
  const failures = validate(tx.messageBytes, refreshedIntent);
  if (failures.length > 0) throw fail('transaction-invalid', { failures });
  return { tx, intent: refreshedIntent, fresh };
}

export function refreshBuiltTransaction(built: BuiltTransaction, fresh: FreshBlockhash): BuiltTransaction {
  try {
    return refreshTransactionBlockhash(built, fresh);
  } catch (error) {
    throw fail('transaction-invalid', { detail: error instanceof Error ? error.message : String(error) });
  }
}

export type DecodedMessage = Readonly<{
  keys: readonly Address[];
  numSigners: number;
  numReadonlySigners: number;
  lifetimeToken: string;
  lookups: number;
  instructions: readonly Readonly<{ program: Address; accounts: readonly Address[]; data: Uint8Array }>[];
  isWritable(key: Address): boolean;
}>;

export function decodeMessage(messageBytes: Uint8Array): DecodedMessage | null {
  let m: ReturnType<ReturnType<typeof getCompiledTransactionMessageDecoder>['decode']>;
  try {
    m = getCompiledTransactionMessageDecoder().decode(messageBytes);
  } catch {
    return null;
  }
  if (m.version !== 0) return null;
  const keys = m.staticAccounts;
  const h = m.header;
  const instructions = m.instructions.map((ix) => ({ program: keys[ix.programAddressIndex], accounts: (ix.accountIndices ?? []).map((i) => keys[i]), data: new Uint8Array(ix.data ?? new Uint8Array(0)) }));
  if (instructions.some((ix) => ix.program === undefined || ix.accounts.some((a) => a === undefined))) return null;
  const writableIndex = (i: number) => (i < h.numSignerAccounts ? i < h.numSignerAccounts - h.numReadonlySignerAccounts : i < keys.length - h.numReadonlyNonSignerAccounts);
  return {
    keys,
    numSigners: h.numSignerAccounts,
    numReadonlySigners: h.numReadonlySignerAccounts,
    lifetimeToken: m.lifetimeToken,
    lookups: m.addressTableLookups?.length ?? 0,
    instructions: instructions as DecodedMessage['instructions'],
    isWritable: (key) => {
      const i = keys.indexOf(key);
      return i >= 0 && writableIndex(i);
    },
  };
}

export function checkWritableSet(message: DecodedMessage, allowed: ReadonlySet<Address>): string[] {
  const failures: string[] = [];
  for (const key of message.keys) if (message.isWritable(key) && !allowed.has(key)) failures.push(`unexpected-writable-account:${key}`);
  for (const key of allowed) if (message.keys.includes(key) && !message.isWritable(key)) failures.push(`required-writable-account-readonly:${key}`);
  return failures;
}

export async function verifyWalletReturn(returned: Uint8Array, built: BuiltTransaction, signer: Address): Promise<Transaction> {
  const check = await checkWalletReturn(returned, built.messageBytes, signer);
  if (!check.ok) throw fail(check.code, check.details, check.message);
  return check.transaction;
}

export async function walletSignAndSendOnce(
  chain: LaunchChain,
  built: BuiltTransaction,
  signer: Pick<CreatorSigner, 'address' | 'signTransaction'>,
  extraSigners: readonly CryptoKeyPair[],
  classify: (err: unknown, logs: readonly string[]) => GraduationFailureCode,
  lastValidBlockHeight?: bigint,
): Promise<SentTransaction> {
  let returned: Uint8Array;
  try {
    returned = await signer.signTransaction(built.wireBytes);
  } catch (error) {
    throw fail('wallet-rejected', { detail: walletErrorText(error) });
  }
  const walletSigned = await verifyWalletReturn(returned, built, signer.address);
  const fullySigned = extraSigners.length > 0 ? await partiallySignTransaction([...extraSigners], walletSigned) : walletSigned;
  return sendSignedOnce(chain, fullySigned, classify, lastValidBlockHeight);
}

export function isWalletRejection(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 4001 || /reject|declin|denied|cancel|closed/i.test(walletErrorText(error));
}

export async function walletSignMany(
  built: readonly BuiltTransaction[],
  signer: Pick<CreatorSigner, 'address' | 'signTransactions'>,
): Promise<Readonly<{ status: 'signed'; transactions: readonly Transaction[] }> | Readonly<{ status: 'unsupported'; detail: string }>> {
  if (signer.signTransactions === undefined) return { status: 'unsupported', detail: 'the wallet signs one transaction per request' };
  let returned: readonly Uint8Array[];
  try {
    returned = await signer.signTransactions(built.map((b) => b.wireBytes));
  } catch (error) {
    if (isWalletRejection(error)) throw fail('wallet-rejected', { detail: walletErrorText(error) });
    return { status: 'unsupported', detail: walletErrorText(error) };
  }
  if (returned.length !== built.length) return { status: 'unsupported', detail: `the wallet returned ${returned.length} of ${built.length} transactions` };
  const transactions: Transaction[] = [];
  for (let i = 0; i < built.length; i++) transactions.push(await verifyWalletReturn(returned[i]!, built[i]!, signer.address));
  return { status: 'signed', transactions };
}

export async function walletSignOne(built: BuiltTransaction, signer: Pick<CreatorSigner, 'address' | 'signTransaction'>): Promise<Transaction> {
  let returned: Uint8Array;
  try {
    returned = await signer.signTransaction(built.wireBytes);
  } catch (error) {
    throw fail('wallet-rejected', { detail: walletErrorText(error) });
  }
  return verifyWalletReturn(returned, built, signer.address);
}

export type SentTransaction = Readonly<{ signature: Signature; sendUncertain?: string;  walletAdded?: readonly number[] }>;

export const SEND_UNCERTAIN_TEXT = 'May have been sent. Checking the network before retrying.';

function signedBlockhashOf(transaction: Transaction): string | undefined {
  try {
    return getCompiledTransactionMessageDecoder().decode(transaction.messageBytes).lifetimeToken;
  } catch {
    return undefined;
  }
}

export async function sendSignedOnce(
  chain: LaunchChain,
  fullySigned: Transaction,
  classify: (err: unknown, logs: readonly string[]) => GraduationFailureCode,
  lastValidBlockHeight?: bigint,
): Promise<SentTransaction> {
  if (Object.values(fullySigned.signatures).some((s) => s === null)) throw fail('transaction-invalid', { failures: ['missing-signature'] });
  const signature = getSignatureFromTransaction(fullySigned);
  const walletAdded = walletAdditionIndexes(fullySigned);
  const followed = { signature, ...(walletAdded.length > 0 ? { walletAdded } : {}) };
  let sent: Signature;
  try {
    sent = await chain.sendTransaction(getBase64EncodedWireTransaction(fullySigned));
  } catch (error) {
    const text = describeSendError(error);
    const kind = classifySendError(error);
    if (kind === 'maybe-sent') return { ...followed, sendUncertain: text.slice(0, 600) };
    if (kind === 'blockhash-not-found') {
      if (lastValidBlockHeight === undefined || (await followUntilExpired(chain, signature, lastValidBlockHeight, signedBlockhashOf(fullySigned))) === 'expired') throw fail('blockhash-expired', { detail: text.slice(0, 600) });
      return { ...followed, sendUncertain: text.slice(0, 600) };
    }
    throw fail(classify(null, [text]), { detail: text.slice(0, 600) });
  }
  if (sent !== signature) return { ...followed, sendUncertain: `The RPC answered with a different signature (${String(sent).slice(0, 100)}); zkfun is following the transaction you signed.` };
  return followed;
}

export type FinalOutcome =
  | Readonly<{ status: 'success'; tx: ChainTransaction }>
  | Readonly<{ status: 'failed'; err: unknown; logs: readonly string[]; slot: bigint | null }>
  | Readonly<{ status: 'expired' }>
  | Readonly<{ status: 'unknown'; message: string }>;

export async function waitForOutcome(
  chain: LaunchChain,
  signature: Signature,
  lastValidBlockHeight: bigint,
  options: Readonly<{
    expected?: Readonly<{ feePayer: Address; blockhash: string }>;
    signedBlockhash?: string | undefined;
    timeoutMs?: number; pollMs?: number; now?: () => number }> = {},
): Promise<FinalOutcome> {
  const now = options.now ?? Date.now;
  const deadline = now() + (options.timeoutMs ?? 180_000);
  for (;;) {
    try {
      const status = await chain.getSignatureStatus(signature);
      if (status !== null && status.confirmationStatus === 'finalized') {
        const tx = await chain.getTransaction(signature);
        if (status.err !== null || (tx !== null && tx.err !== null)) return { status: 'failed', err: tx?.err ?? status.err, logs: tx?.logMessages ?? [], slot: tx?.slot ?? status.slot };
        if (tx !== null) {
          const expected = options.expected;
          if (tx.signature !== signature || (expected !== undefined && (tx.feePayer !== expected.feePayer || tx.recentBlockhash !== expected.blockhash))) {
            return { status: 'unknown', message: 'The finalized transaction does not match the one that was sent. Check this signature before trying again.' };
          }
          return { status: 'success', tx };
        }
      }
      if (status === null && (await checkExpired(chain, signature, lastValidBlockHeight, options.signedBlockhash)).state === 'expired') return { status: 'expired' };
    } catch (error) {
      if (!(error instanceof AllRpcProvidersFailed || error instanceof RpcFailure || error instanceof TypeError)) throw error;
    }
    if (now() >= deadline) return { status: 'unknown', message: 'Confirmation timed out. The transaction may still land; check this signature before trying again.' };
    await new Promise((r) => setTimeout(r, options.pollMs ?? 2000));
  }
}

const DBC_ERRORS: Readonly<Record<string, GraduationFailureCode>> = {
  NotPermitToDoThisAction: 'already-migrated',
  PoolIsIncompleted: 'curve-not-complete',
  InvalidMigrationOption: 'damm-config-not-official',
  InvalidConfigAccount: 'damm-config-not-official',
};

export function classifyGraduationFailure(reported: unknown, logs: readonly string[], programIndex: number, walletAdded: readonly number[] = []): GraduationFailureCode {
  const { err, walletCheckFailed } = withoutWalletAdditions(reported, logs, walletAdded);
  if (walletCheckFailed) return 'wallet-check-failed';
  if (err === 'BlockhashNotFound') return 'blockhash-expired';
  if (err === 'AccountNotFound' || err === 'InvalidAccountForFee' || err === 'InsufficientFundsForFee' || err === 'InsufficientFundsForRent' || (typeof err === 'object' && err !== null && 'InsufficientFundsForRent' in err)) return 'insufficient-sol';
  const instructionError = (err as { InstructionError?: unknown } | null)?.InstructionError;
  if (logs.some((l) => /caused by account: position_nft_account/.test(l))) return 'not-claim-authority';
  if (Array.isArray(instructionError) && instructionError.length === 2) {
    const asNumber = (v: unknown) => (typeof v === 'bigint' ? Number(v) : v);
    const [rawIndex, detail] = instructionError as [unknown, unknown];
    const custom = asNumber((detail as { Custom?: unknown } | null)?.Custom);
    if (detail === 'InsufficientFunds') return 'insufficient-sol';
    if (typeof custom === 'number' && asNumber(rawIndex) === programIndex && custom >= 6000) {
      const logged = [...logs.join('\n').matchAll(/Error Code: (\w+)/g)].at(-1)?.[1] ?? null;
      const name = logged ?? dbcProgramErrorName(custom) ?? dammV2ProgramErrorName(custom);
      if (name === 'InvalidAuthority') return 'not-claim-authority';
      return DBC_ERRORS[name ?? ''] ?? 'program-error';
    }
    if (typeof custom === 'number' && custom === 1 && logs.some((l) => /insufficient lamports/i.test(l))) return 'insufficient-sol';
  }
  const text = `${errorJson(err)} ${logs.join(' ')}`;
  if (/BlockhashNotFound|Blockhash not found/i.test(text)) return 'blockhash-expired';
  if (/insufficient lamports|InsufficientFundsForFee|InsufficientFundsForRent|AccountNotFound|InvalidAccountForFee|Attempt to debit an account but found no record/i.test(text)) return 'insufficient-sol';
  if (/NotPermitToDoThisAction|0x1786\b/.test(text)) return 'already-migrated';
  if (/PoolIsIncompleted/.test(text)) return 'curve-not-complete';
  if (/InvalidAuthority|0x17a5\b/.test(text)) return 'not-claim-authority';
  return 'transaction-failed';
}
