import {
  address,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getPublicKeyFromAddress,
  getTransactionDecoder,
  verifySignature,
  type Address,
  type SignatureBytes,
  type Transaction,
} from '@solana/kit';

import { ASSOCIATED_TOKEN_PROGRAM, COMPUTE_BUDGET_PROGRAM, MEMO_PROGRAM, SYSTEM_PROGRAM } from '../launch/constants';
import { bytesEqual } from './bytes';
import { SPL_TOKEN_PROGRAM } from './constants';

export const LIGHTHOUSE_PROGRAM = address('L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95');

export const LIGHTHOUSE_ASSERTIONS: ReadonlyMap<number, Readonly<{ name: string; accounts: number }>> = new Map([
  [2, { name: 'AssertAccountData', accounts: 1 }],
  [3, { name: 'AssertAccountDataMulti', accounts: 1 }],
  [4, { name: 'AssertAccountDelta', accounts: 2 }],
  [5, { name: 'AssertAccountInfo', accounts: 1 }],
  [6, { name: 'AssertAccountInfoMulti', accounts: 1 }],
  [7, { name: 'AssertMintAccount', accounts: 1 }],
  [8, { name: 'AssertMintAccountMulti', accounts: 1 }],
  [9, { name: 'AssertTokenAccount', accounts: 1 }],
  [10, { name: 'AssertTokenAccountMulti', accounts: 1 }],
  [11, { name: 'AssertStakeAccount', accounts: 1 }],
  [12, { name: 'AssertStakeAccountMulti', accounts: 1 }],
  [13, { name: 'AssertUpgradeableLoaderAccount', accounts: 1 }],
  [14, { name: 'AssertUpgradeableLoaderAccountMulti', accounts: 1 }],
  [15, { name: 'AssertSysvarClock', accounts: 0 }],
  [17, { name: 'AssertBubblegumTreeConfigAccount', accounts: 1 }],
]);

const LOG_LEVELS_WITHOUT_CPI: ReadonlySet<number> = new Set([0, 1, 2, 4, 5]);

export const MAX_WALLET_ASSERTIONS = 16;
const TRANSACTION_SIZE_LIMIT = 1232;
export const WALLET_CHECK_RESERVE_BYTES = 250;

type ResolvedInstruction = Readonly<{ programAddress: Address; accounts: readonly Address[]; data: Uint8Array }>;

export type WalletAddition = Readonly<{ index: number; program: Address; name: string }>;

export type WalletReturnRefusal =
  | 'unreadable-message'
  | 'version-changed'
  | 'lookup-table-added'
  | 'fee-payer-changed'
  | 'signers-changed'
  | 'blockhash-changed'
  | 'instruction-missing-or-changed'
  | 'instruction-not-recognised'
  | 'assertion-position'
  | 'too-many-assertions'
  | 'account-missing'
  | 'account-permission-changed'
  | 'account-added'
  | 'too-large';

export type WalletReturnDetails = Readonly<{
  reason: WalletReturnRefusal;
  added: readonly Readonly<{ program: string; name: string; count: number }>[];
  missing: number;
  returned: readonly string[];
}>;

export type WalletReturnCheck =
  | Readonly<{ ok: true; changed: boolean; added: readonly WalletAddition[] }>
  | Readonly<{ ok: false; reason: WalletReturnRefusal; message: string; details: WalletReturnDetails }>;

export function walletAssertionName(ix: Readonly<{ programAddress: string; accounts: readonly unknown[]; data: ArrayLike<number> }>): string | null {
  if (ix.programAddress !== LIGHTHOUSE_PROGRAM || ix.data.length < 3) return null;
  const known = LIGHTHOUSE_ASSERTIONS.get(ix.data[0]!);
  return known !== undefined && ix.accounts.length === known.accounts && LOG_LEVELS_WITHOUT_CPI.has(ix.data[1]!) ? known.name : null;
}

export function splitWalletAssertions<T extends Readonly<{ programAddress: string; accounts: readonly unknown[]; data: ArrayLike<number> }>>(
  instructions: readonly T[],
): Readonly<{ ok: true; own: readonly T[]; added: readonly WalletAddition[] }> | Readonly<{ ok: false; reason: 'instruction-not-recognised' | 'assertion-position' | 'too-many-assertions' }> {
  const own: T[] = [];
  const added: WalletAddition[] = [];
  for (const [index, ix] of instructions.entries()) {
    if (ix.programAddress !== LIGHTHOUSE_PROGRAM) {
      own.push(ix);
      continue;
    }
    const name = walletAssertionName(ix);
    if (name === null) return { ok: false, reason: 'instruction-not-recognised' };
    added.push({ index, program: LIGHTHOUSE_PROGRAM, name });
  }
  if (added.length > MAX_WALLET_ASSERTIONS) return { ok: false, reason: 'too-many-assertions' };
  const firstAction = own.findIndex((ix) => ix.programAddress !== COMPUTE_BUDGET_PROGRAM);
  const budget = firstAction < 0 ? own.length : firstAction;
  for (const [n, a] of added.entries()) {
    const before = a.index - n;
    if (before !== own.length && before !== budget) return { ok: false, reason: 'assertion-position' };
  }
  return { ok: true, own, added };
}

type ReadMessage = Readonly<{
  version: 'legacy' | 0;
  feePayer: Address;
  blockhash: string;
  lookups: number;
  keys: readonly Address[];
  signer(index: number): boolean;
  writable(index: number): boolean;
  instructions: readonly ResolvedInstruction[];
}>;

function readMessage(messageBytes: Uint8Array): ReadMessage | null {
  try {
    const m = getCompiledTransactionMessageDecoder().decode(messageBytes);
    if (m.version !== 'legacy' && m.version !== 0) return null;
    if (!bytesEqual(new Uint8Array(getCompiledTransactionMessageEncoder().encode(m)), messageBytes)) return null;
    const keys = m.staticAccounts;
    const h = m.header;
    if (keys.length === 0 || new Set(keys).size !== keys.length) return null;
    if (h.numSignerAccounts < 1 || h.numSignerAccounts + h.numReadonlyNonSignerAccounts > keys.length || h.numReadonlySignerAccounts >= h.numSignerAccounts) return null;
    const at = (i: number): Address => {
      const key = keys[i];
      if (key === undefined) throw new Error('account index out of range');
      return key;
    };
    return {
      version: m.version,
      feePayer: keys[0]!,
      blockhash: m.lifetimeToken,
      lookups: m.version === 0 ? (m.addressTableLookups?.length ?? 0) : 0,
      keys,
      signer: (i) => i < h.numSignerAccounts,
      writable: (i) => (i < h.numSignerAccounts ? i < h.numSignerAccounts - h.numReadonlySignerAccounts : i < keys.length - h.numReadonlyNonSignerAccounts),
      instructions: m.instructions.map((ix) => ({ programAddress: at(ix.programAddressIndex), accounts: (ix.accountIndices ?? []).map(at), data: new Uint8Array(ix.data ?? []) })),
    };
  } catch {
    return null;
  }
}

const sameInstruction = (a: ResolvedInstruction, b: ResolvedInstruction): boolean =>
  a.programAddress === b.programAddress && a.accounts.length === b.accounts.length && a.accounts.every((key, i) => key === b.accounts[i]) && bytesEqual(a.data, b.data);

const PROGRAM_NAMES: Readonly<Record<string, string>> = {
  [COMPUTE_BUDGET_PROGRAM]: 'Compute Budget (network fee)',
  [SYSTEM_PROGRAM]: 'System Program (SOL transfers)',
  [SPL_TOKEN_PROGRAM]: 'SPL Token',
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: 'Token-2022',
  [ASSOCIATED_TOKEN_PROGRAM]: 'Associated Token Account',
  [MEMO_PROGRAM]: 'Memo',
};

function instructionName(ix: ResolvedInstruction): string {
  if (ix.programAddress !== LIGHTHOUSE_PROGRAM) return PROGRAM_NAMES[ix.programAddress] ?? `program ${ix.programAddress}`;
  const assertion = walletAssertionName(ix);
  return assertion !== null ? `Lighthouse ${assertion}` : `Lighthouse instruction ${ix.data[0] ?? '(empty)'} (not a plain check)`;
}

function difference(ours: readonly ResolvedInstruction[], returned: readonly ResolvedInstruction[]) {
  const left = [...ours];
  const added = returned.filter((ix) => {
    const i = left.findIndex((o) => sameInstruction(o, ix));
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
  return { added, missing: left.length };
}

const CHANGED_TEXT: Readonly<Record<WalletReturnRefusal, string>> = {
  'unreadable-message': 'it came back in a form zkfun cannot read',
  'version-changed': 'a different transaction format',
  'lookup-table-added': 'an address lookup table was added',
  'fee-payer-changed': 'a different fee payer',
  'signers-changed': 'different signers',
  'blockhash-changed': 'a different time stamp (recent blockhash)',
  'instruction-missing-or-changed': 'one of the steps you reviewed is missing, changed or in another order',
  'instruction-not-recognised': 'a step zkfun does not recognise',
  'assertion-position': 'a wallet check in an unexpected place',
  'too-many-assertions': 'too many wallet checks',
  'account-missing': 'an account is missing',
  'account-permission-changed': 'an account has different permissions',
  'account-added': 'an extra account was added',
  'too-large': 'it became too large for Solana',
};

function refuse(reason: WalletReturnRefusal, ours: readonly ResolvedInstruction[], returned: readonly ResolvedInstruction[]): Extract<WalletReturnCheck, { ok: false }> {
  const diff = difference(ours, returned);
  const counted = new Map<string, { program: string; name: string; count: number }>();
  for (const ix of diff.added) {
    const name = instructionName(ix);
    const entry = counted.get(name) ?? { program: ix.programAddress, name, count: 0 };
    entry.count++;
    counted.set(name, entry);
  }
  const added = [...counted.values()];
  const listed = added.map((a) => (a.count === 1 ? a.name : `${a.count}x ${a.name}`)).join(', ');
  const message =
    reason === 'instruction-not-recognised'
      ? `Your wallet added something zkfun does not recognise (${listed}), so it changed the transaction you reviewed. Nothing was sent.`
      : `Your wallet changed the transaction: ${CHANGED_TEXT[reason]}${added.length > 0 ? ` (new or changed: ${listed})` : ''}. Nothing was sent.`;
  return { ok: false, reason, message, details: { reason, added, missing: diff.missing, returned: returned.map(instructionName) } };
}

export function checkReturnedMessage(sentMessage: Uint8Array, returnedMessage: Uint8Array): WalletReturnCheck {
  if (bytesEqual(sentMessage, returnedMessage)) return { ok: true, changed: false, added: [] };
  const ours = readMessage(sentMessage);
  if (ours === null || ours.lookups > 0 || ours.instructions.some((ix) => ix.programAddress === LIGHTHOUSE_PROGRAM)) {
    return refuse('unreadable-message', [], []);
  }
  const theirs = readMessage(returnedMessage);
  if (theirs === null) return refuse('unreadable-message', ours.instructions, []);
  const no = (reason: WalletReturnRefusal) => refuse(reason, ours.instructions, theirs.instructions);

  if (theirs.version !== ours.version) return no('version-changed');
  if (theirs.lookups > 0) return no('lookup-table-added');
  if (theirs.feePayer !== ours.feePayer) return no('fee-payer-changed');
  const signersOf = (m: ReadMessage) => m.keys.filter((_, i) => m.signer(i)).sort().join();
  if (signersOf(theirs) !== signersOf(ours)) return no('signers-changed');
  if (theirs.blockhash !== ours.blockhash) return no('blockhash-changed');

  const split = splitWalletAssertions(theirs.instructions);
  const diff = difference(ours.instructions, theirs.instructions);
  if (diff.missing > 0) return no('instruction-missing-or-changed');
  if (diff.added.some((ix) => walletAssertionName(ix) === null)) return no('instruction-not-recognised');
  if (!split.ok) return no(split.reason);
  if (split.own.length !== ours.instructions.length || !split.own.every((ix, i) => sameInstruction(ix, ours.instructions[i]!))) return no('instruction-missing-or-changed');

  const theirIndex = new Map(theirs.keys.map((key, i) => [key, i]));
  for (const [i, key] of ours.keys.entries()) {
    const j = theirIndex.get(key);
    if (j === undefined) return no('account-missing');
    if (theirs.signer(j) !== ours.signer(i) || theirs.writable(j) !== ours.writable(i)) return no('account-permission-changed');
  }
  const known = new Set(ours.keys);
  const usedByAssertions = new Set(split.added.flatMap((a) => [a.program, ...theirs.instructions[a.index]!.accounts]));
  for (const [j, key] of theirs.keys.entries()) {
    if (known.has(key)) continue;
    if (theirs.signer(j) || theirs.writable(j) || !usedByAssertions.has(key)) return no('account-added');
  }

  const signatures = theirs.keys.filter((_, i) => theirs.signer(i)).length;
  if (1 + 64 * signatures + returnedMessage.length > TRANSACTION_SIZE_LIMIT) return no('too-large');
  return { ok: true, changed: true, added: split.added };
}

export type WalletReturnCode = 'wallet-invalid-transaction' | 'wallet-modified-transaction' | 'wallet-signature-invalid';

export type VerifiedWalletReturn =
  | Readonly<{ ok: true; transaction: Transaction; changed: boolean; added: readonly WalletAddition[] }>
  | Readonly<{ ok: false; code: WalletReturnCode; message?: string; details: Readonly<Record<string, unknown>> }>;

export async function checkWalletReturn(returned: Uint8Array, sentMessage: Uint8Array, signer: Address): Promise<VerifiedWalletReturn> {
  let transaction: Transaction;
  try {
    transaction = getTransactionDecoder().decode(returned);
  } catch {
    return { ok: false, code: 'wallet-invalid-transaction', details: {} };
  }
  const message = checkReturnedMessage(sentMessage, new Uint8Array(transaction.messageBytes));
  if (!message.ok) return { ok: false, code: 'wallet-modified-transaction', message: message.message, details: message.details };
  const signature = transaction.signatures[signer];
  if (!signature || !(await verifySignature(await getPublicKeyFromAddress(signer), signature as SignatureBytes, transaction.messageBytes))) {
    return { ok: false, code: 'wallet-signature-invalid', details: {} };
  }
  if (Object.entries(transaction.signatures).some(([key, sig]) => key !== signer && sig !== null)) return { ok: false, code: 'wallet-signature-invalid', details: {} };
  return { ok: true, transaction, changed: message.changed, added: message.added };
}

export const WALLET_CHECK_FAILED_MESSAGE = 'A safety check that your wallet added stopped this transaction, so it changed nothing. Prices or balances may have moved since the review. Please review and try again.';

const ASSERTION_FAILED_LOG = new RegExp(`Program ${LIGHTHOUSE_PROGRAM} failed`);

export const walletCheckFailedIn = (text: string): boolean => ASSERTION_FAILED_LOG.test(text);

export function walletAdditionIndexes(transaction: Readonly<{ messageBytes: ArrayLike<number> }>): readonly number[] {
  const message = readMessage(Uint8Array.from(transaction.messageBytes));
  return message === null ? [] : message.instructions.flatMap((ix, i) => (ix.programAddress === LIGHTHOUSE_PROGRAM ? [i] : []));
}

export function withoutWalletAdditions(err: unknown, logs: readonly string[], added: readonly number[] = []): Readonly<{ walletCheckFailed: boolean; err: unknown }> {
  const instructionError = (err as { InstructionError?: unknown } | null | undefined)?.InstructionError;
  const raw: unknown = Array.isArray(instructionError) ? instructionError[0] : undefined;
  if (added.length > 0 && (typeof raw === 'number' || typeof raw === 'bigint')) {
    const index = Number(raw);
    if (added.includes(index)) return { walletCheckFailed: true, err };
    const own = index - added.filter((a) => a < index).length;
    return { walletCheckFailed: false, err: { ...(err as object), InstructionError: [own, ...(instructionError as unknown[]).slice(1)] } };
  }
  return { walletCheckFailed: logs.some(walletCheckFailedIn), err };
}
