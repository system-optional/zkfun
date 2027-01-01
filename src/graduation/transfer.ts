import { checkExpired } from '../chain/expiry';
import { rentExemptLamports } from '../launch/cost';
import { AccountRole, getAddressDecoder, getAddressEncoder, getSignatureFromTransaction, isAddress, type Address, type Instruction, type Signature } from '@solana/kit';

import { WALLET_BUDGET_INSTRUCTIONS, splitWalletComputeBudget, walletComputeBudget } from '../chain/compute-budget';
import { DAMM_V2_PROGRAM, DBC_PROGRAM, SPL_TOKEN_PROGRAM } from '../chain/constants';
import type { AccountSnapshot } from '../chain/types';
import { sendLocksOf, type SendLockHandle } from '../chain/pending-sends';
import { ASSOCIATED_TOKEN_PROGRAM, COMPUTE_BUDGET_PROGRAM, SYSTEM_PROGRAM } from '../launch/constants';
import { associatedTokenAddress } from '../launch/instructions';
import { TOKEN_2022_PROGRAM, decodeDammV2PoolAccounting, decodeDammV2Position, deriveDammV2PositionAccounts, pendingDammV2PositionFees } from '../meteora';
import { isVerifiedOfficialGate, type OfficialTradeGate } from '../trade/gate';
import type { CreatorSigner } from '../wallet/wallet';
import { GRADUATION_ACTION_MAX_AGE_MS, MAX_ROUNDING_UNLOCKED_LIQUIDITY } from './constants';
import type { GraduationEnvironment } from './migrate';
import type { WalletFeeRight, WalletFeeRights } from './positions';
import {
  checkWritableSet,
  classifyGraduationFailure,
  compileVersion0,
  decodeMessage,
  fail,
  GraduationError,
  rpc,
  sendSignedOnce,
  walletSignOne,
  waitForOutcome,
  refreshBuilt,
  type BuiltTransaction,
  type GraduationFailureCode,
} from './tx';
import { maxWithdrawableForLiquidity, readGraduationStatus } from './verify';

export const TRANSFER_COMPUTE_UNITS = 100_000;
const TOKEN_2022_TRANSFER_CHECKED = 12;
const ATA_CREATE_IDEMPOTENT = 1;
const FALLBACK_NEW_ACCOUNT_BYTES = 171;
const rentFallback = rentExemptLamports;

export type TransferFailureCode =
  | 'destination-empty'
  | 'destination-invalid'
  | 'destination-same'
  | 'destination-off-curve'
  | 'destination-reserved'
  | 'destination-not-wallet'
  | 'destination-account-invalid'
  | 'not-creator-fee-right'
  | 'not-held'
  | 'account-frozen'
  | 'account-delegated'
  | 'nft-invalid'
  | 'transfer-pending'
  | 'send-lock-unavailable'
  | 'send-in-progress'
  | 'storage-unavailable'
  | 'simulation-failed'
  | 'position-has-liquidity'
  | 'insufficient-sol';

const TRANSFER_MESSAGES: Readonly<Record<TransferFailureCode, string>> = {
  'destination-empty': 'Enter the wallet address that should receive the fee right.',
  'destination-invalid': 'That is not a valid Solana address. Paste the full address (letters and numbers, 32 to 44 characters).',
  'destination-same': 'That is the wallet you are connected with, which already holds this fee right. Enter a different wallet.',
  'destination-off-curve':
    'That address is not a normal wallet address (it is a program-controlled or special account). A fee right sent there could be lost for ever, so zkfun will not send to it.',
  'destination-reserved': 'That address belongs to a program or to this fee right itself, not to a wallet. zkfun will not send to it.',
  'destination-not-wallet': 'That address is already used by an account that is not an ordinary empty wallet (it has data or belongs to a program). A fee right sent there could be lost, so zkfun will not send to it.',
  'destination-account-invalid': 'That wallet already has a token account for this fee right that is not in a usable state. Nothing was sent.',
  'not-creator-fee-right': 'This is not the creator fee right of an official graduated zkfun launch, so zkfun will not send it.',
  'not-held': 'The connected wallet no longer holds this fee right (it may have been sent already). Nothing was sent. Refresh the page to see where it is.',
  'account-frozen': 'The token account holding this fee right is frozen, so it cannot be sent. Nothing was sent.',
  'account-delegated': 'Another address is allowed to move the token in this account (a delegate is set), so zkfun will not send it. Nothing was sent.',
  'nft-invalid': 'This fee-right token does not look like a normal one-of-one NFT (its supply, decimals or token extensions are unexpected), so zkfun will not send it.',
  'transfer-pending': 'A send of this fee right from this browser may still be in progress. Check its result first; nothing new was sent.',
  'send-lock-unavailable': "This browser can't make sure that only one zkfun tab sends this fee right at a time, so nothing was sent. Update your browser and try again.",
  'send-in-progress': 'Another tab is already sending this fee right. Finish it there; nothing was sent from this tab.',
  'storage-unavailable': "zkfun couldn't safely remember this pending send in your browser, so nothing was sent. Check browser storage permissions and try again.",
  'simulation-failed': 'The transaction failed its test run, so nothing was signed or sent.',
  'position-has-liquidity': 'This position also holds liquidity you can withdraw. Withdraw it first.',
  'insufficient-sol': 'Not enough SOL in the connected wallet for the network fee and the new token-account deposit.',
};

export class TransferError extends Error {
  constructor(
    readonly code: TransferFailureCode,
    message: string = TRANSFER_MESSAGES[code],
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'TransferError';
  }
}
const refuse = (code: TransferFailureCode, details: Readonly<Record<string, unknown>> = {}) => new TransferError(code, TRANSFER_MESSAGES[code], details);

export function transferCandidates(read: Pick<WalletFeeRights, 'owner' | 'rights'>, owner: Address): readonly WalletFeeRight[] {
  if (read.owner !== owner) return [];
  return read.rights.filter((r) => r.role !== 'zkfun' && r.gate.status === 'official' && r.gate.trading === 'migrated' && isVerifiedOfficialGate(r.gate));
}

export async function isCreatorFeeRightNft(env: GraduationEnvironment, gate: OfficialTradeGate, nftMint: Address): Promise<boolean> {
  if (!isVerifiedOfficialGate(gate) || gate.trading !== 'migrated') return false;
  const status = await readGraduationStatus(env, gate);
  return status.phase === 'graduated' && status.evidence.status === 'verified' && status.evidence.positions !== null && status.evidence.positions.creator.nftMint === nftMint && status.evidence.positions.zkfun.nftMint !== nftMint;
}

const P = 2n ** 255n - 19n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const modPow = (base: bigint, exp: bigint): bigint => {
  let result = 1n;
  let b = ((base % P) + P) % P;
  for (let e = exp; e > 0n; e >>= 1n) {
    if (e & 1n) result = (result * b) % P;
    b = (b * b) % P;
  }
  return result;
};

export const isOnCurve = (address: Address): boolean => {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(getAddressEncoder().encode(address));
  } catch {
    return false;
  }
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i]! & (i === 31 ? 0x7f : 0xff));
  if (y >= P) return false;
  const y2 = (y * y) % P;
  const u = (y2 - 1n + P) % P;
  const v = (D * y2 + 1n) % P;
  const x2 = (u * modPow(v, P - 2n)) % P;
  if (x2 === 0n) return (bytes[31]! & 0x80) === 0;
  return modPow(x2, (P - 1n) / 2n) === 1n;
};

export type DestinationCheck = Readonly<{ ok: true; address: Address }> | Readonly<{ ok: false; code: TransferFailureCode; message: string }>;

const KNOWN_PROGRAMS: readonly Address[] = [SYSTEM_PROGRAM, SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ASSOCIATED_TOKEN_PROGRAM, COMPUTE_BUDGET_PROGRAM, DAMM_V2_PROGRAM, DBC_PROGRAM];

export function checkDestination(input: string, holder: Address, reserved: readonly Address[] = []): DestinationCheck {
  const text = input.trim();
  const bad = (code: TransferFailureCode): DestinationCheck => ({ ok: false, code, message: TRANSFER_MESSAGES[code] });
  if (text === '') return bad('destination-empty');
  if (!isAddress(text)) return bad('destination-invalid');
  const address = text as Address;
  if (address === holder) return bad('destination-same');
  if (KNOWN_PROGRAMS.includes(address) || reserved.includes(address)) return bad('destination-reserved');
  if (!isOnCurve(address)) return bad('destination-off-curve');
  return { ok: true, address };
}

export type HeldNft = Readonly<{ mint: Address; owner: Address; amount: bigint; frozen: boolean; delegated: boolean }>;

export function decodeHeldNft(snapshot: AccountSnapshot): HeldNft | null {
  const a = snapshot.account;
  if (a === null || a.owner !== TOKEN_2022_PROGRAM || a.data.length < 165) return null;
  if (a.data.length > 165 && a.data[165] !== 2) return null;
  const state = a.data[108];
  if (state !== 1 && state !== 2) return null;
  const view = new DataView(a.data.buffer, a.data.byteOffset, a.data.byteLength);
  const delegateTag = view.getUint32(72, true);
  return {
    mint: getAddressDecoder().decode(a.data.subarray(0, 32)),
    owner: getAddressDecoder().decode(a.data.subarray(32, 64)),
    amount: view.getBigUint64(64, true),
    frozen: state === 2,
    delegated: delegateTag !== 0 || view.getBigUint64(121, true) !== 0n,
  };
}

const HARMLESS_MINT_EXTENSIONS: ReadonlySet<number> = new Set([3, 18, 19]);

export function isPlainNftMint(snapshot: AccountSnapshot): boolean {
  const a = snapshot.account;
  if (a === null || a.owner !== TOKEN_2022_PROGRAM || a.data.length < 82) return false;
  const view = new DataView(a.data.buffer, a.data.byteOffset, a.data.byteLength);
  if (view.getBigUint64(36, true) !== 1n || a.data[44] !== 0 || a.data[45] !== 1) return false;
  if (a.data.length === 82) return true;
  if (a.data.length <= 165 || a.data[165] !== 1) return false;
  let at = 166;
  while (at < a.data.length) {
    if (at + 4 > a.data.length) return false;
    const type = view.getUint16(at, true);
    const length = view.getUint16(at + 2, true);
    if (type === 0 && length === 0) break;
    if (!HARMLESS_MINT_EXTENSIONS.has(type) || at + 4 + length > a.data.length) return false;
    at += 4 + length;
  }
  return true;
}

export function positionHoldsWithdrawableLiquidity(position: Readonly<{ unlockedLiquidity: bigint; vestedLiquidity: bigint }>, sqrtMinPrice: bigint, sqrtMaxPrice: bigint): boolean {
  if (position.vestedLiquidity !== 0n) return true;
  if (position.unlockedLiquidity > MAX_ROUNDING_UNLOCKED_LIQUIDITY) return true;
  const out = maxWithdrawableForLiquidity(position.unlockedLiquidity, sqrtMinPrice, sqrtMaxPrice);
  return out.tokenAAtoms !== 0n || out.tokenBAtoms !== 0n;
}

export async function requireNoWithdrawableLiquidity(env: GraduationEnvironment, nftMint: Address): Promise<void> {
  const { position } = deriveDammV2PositionAccounts(nftMint);
  const [positionSnapshot] = await rpc(() => env.readChain.getAccounts([position]));
  const decoded = decodeDammV2Position(positionSnapshot!);
  if (!decoded.ok || decoded.state.nftMint !== nftMint) throw fail('position-not-official');
  const [pool] = await rpc(() => env.readChain.getAccounts([decoded.state.pool]));
  if (pool!.account === null) throw fail('position-not-official');
  let accounting;
  try {
    accounting = decodeDammV2PoolAccounting(pool!.account.data);
  } catch {
    throw fail('position-not-official');
  }
  if (positionHoldsWithdrawableLiquidity(decoded.state, accounting.sqrtMinPrice, accounting.sqrtMaxPrice)) throw refuse('position-has-liquidity');
}

export type PositionCheck = (env: GraduationEnvironment, nftMint: Address) => Promise<void>;

export type TransferState = Readonly<{
  holder: Address;
  destination: Address;
  nftMint: Address;
  sourceAccount: Address;
  destinationAccount: Address;
  createsDestinationAccount: boolean;
  holderLamports: bigint;
  contextSlot: bigint;
}>;

export async function readTransferState(env: GraduationEnvironment, nftMint: Address, holder: Address, destination: Address, positionCheck: PositionCheck = requireNoWithdrawableLiquidity): Promise<TransferState> {
  await positionCheck(env, nftMint);
  const located = await rpc(() => env.graduation.getNftHolder(nftMint));
  if (located === null || located.owner !== holder) throw refuse('not-held');
  const destinationAccount = await associatedTokenAddress(destination, nftMint, TOKEN_2022_PROGRAM);
  const [source, mint, destinationWallet, destinationToken, holderWallet] = await rpc(() => env.readChain.getAccounts([located.account, nftMint, destination, destinationAccount, holder]));
  const held = decodeHeldNft(source!);
  if (held === null || held.mint !== nftMint || held.owner !== holder || held.amount !== 1n) throw refuse('not-held');
  if (held.frozen) throw refuse('account-frozen');
  if (held.delegated) throw refuse('account-delegated');
  if (!isPlainNftMint(mint!)) throw refuse('nft-invalid');
  const wallet = destinationWallet!.account;
  if (wallet !== null && (wallet.owner !== SYSTEM_PROGRAM || wallet.data.length !== 0 || wallet.executable)) throw refuse('destination-not-wallet');
  let createsDestinationAccount = true;
  if (destinationToken!.account !== null) {
    const existing = decodeHeldNft(destinationToken!);
    if (existing === null || existing.mint !== nftMint || existing.owner !== destination || existing.amount !== 0n || existing.frozen || existing.delegated) throw refuse('destination-account-invalid');
    createsDestinationAccount = false;
  }
  return { holder, destination, nftMint, sourceAccount: located.account, destinationAccount, createsDestinationAccount, holderLamports: holderWallet!.account?.lamports ?? 0n, contextSlot: source!.contextSlot };
}

export async function readPendingFees(env: GraduationEnvironment, nftMint: Address): Promise<Readonly<{ zecAtoms: bigint; baseAtoms: bigint }>> {
  const { position } = deriveDammV2PositionAccounts(nftMint);
  const [positionSnapshot] = await rpc(() => env.readChain.getAccounts([position]));
  const decoded = decodeDammV2Position(positionSnapshot!);
  if (!decoded.ok) throw fail('position-not-official');
  const [pool] = await rpc(() => env.readChain.getAccounts([decoded.state.pool]));
  if (pool!.account === null || positionSnapshot!.account === null) throw fail('position-not-official');
  const fees = pendingDammV2PositionFees(pool!.account.data, positionSnapshot!.account.data);
  return { zecAtoms: fees.feeB, baseAtoms: fees.feeA };
}

export type TransferIntent = Readonly<{
  holder: Address;
  destination: Address;
  nftMint: Address;
  sourceAccount: Address;
  destinationAccount: Address;
  computeUnits: number;
  blockhash: string;
  lastValidBlockHeight: bigint;
}>;

export function buildTransferInstructions(intent: Pick<TransferIntent, 'holder' | 'destination' | 'nftMint' | 'sourceAccount' | 'destinationAccount'>): readonly [Instruction, Instruction] {
  const create: Instruction = {
    programAddress: ASSOCIATED_TOKEN_PROGRAM,
    accounts: [
      { address: intent.holder, role: AccountRole.WRITABLE_SIGNER },
      { address: intent.destinationAccount, role: AccountRole.WRITABLE },
      { address: intent.destination, role: AccountRole.READONLY },
      { address: intent.nftMint, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM, role: AccountRole.READONLY },
      { address: TOKEN_2022_PROGRAM, role: AccountRole.READONLY },
    ],
    data: Uint8Array.of(ATA_CREATE_IDEMPOTENT),
  };
  const data = new Uint8Array(10);
  data[0] = TOKEN_2022_TRANSFER_CHECKED;
  new DataView(data.buffer).setBigUint64(1, 1n, true);
  data[9] = 0;
  const transfer: Instruction = {
    programAddress: TOKEN_2022_PROGRAM,
    accounts: [
      { address: intent.sourceAccount, role: AccountRole.WRITABLE },
      { address: intent.nftMint, role: AccountRole.READONLY },
      { address: intent.destinationAccount, role: AccountRole.WRITABLE },
      { address: intent.holder, role: AccountRole.READONLY_SIGNER },
    ],
    data,
  };
  return [create, transfer];
}

export function validateTransferMessage(messageBytes: Uint8Array, intent: TransferIntent): readonly string[] {
  const message = decodeMessage(messageBytes);
  if (message === null) return ['undecodable-message'];
  const failures: string[] = [];
  if (message.keys[0] !== intent.holder) failures.push('fee-payer');
  if (message.numSigners !== 1 || message.numReadonlySigners !== 0) failures.push('signers');
  if (message.lookups !== 0) failures.push('address-lookup-tables');
  if (message.lifetimeToken !== intent.blockhash) failures.push('blockhash');
  const { rest, failures: budget } = splitWalletComputeBudget(message.instructions, intent.computeUnits);
  failures.push(...budget);
  if (rest.length !== 2) {
    failures.push(`instruction-count:${rest.length}`);
    return failures;
  }
  const [create, transfer] = rest as [(typeof rest)[number], (typeof rest)[number]];
  const [expectedCreate, expectedTransfer] = buildTransferInstructions(intent);
  const same = (ix: (typeof rest)[number], expected: Instruction, label: string) => {
    if (ix.program !== expected.programAddress) failures.push(`${label}:program`);
    if (ix.accounts.length !== expected.accounts!.length || ix.accounts.some((a, i) => a !== expected.accounts![i]!.address)) failures.push(`${label}:accounts`);
    const data = expected.data!;
    if (ix.data.length !== data.length || ix.data.some((v, i) => v !== data[i])) failures.push(`${label}:data`);
  };
  same(create, expectedCreate, 'create-account');
  same(transfer, expectedTransfer, 'transfer');
  failures.push(...checkWritableSet(message, new Set([intent.holder, intent.destinationAccount, intent.sourceAccount])));
  return failures;
}

export type TransferPreview = Readonly<{
  gate: OfficialTradeGate;
  intent: TransferIntent;
  tx: BuiltTransaction;
  createsDestinationAccount: boolean;
  pendingZecAtoms: bigint;
  pendingBaseAtoms: bigint;
  networkFeeLamports: bigint | null;
  depositLamports: bigint;
  simulation: Readonly<{ unitsConsumed: bigint | null }>;
  summary: Readonly<{ environment: string; holder: Address; destination: Address; nftMint: Address; sourceAccount: Address; destinationAccount: Address; instructions: readonly string[] }>;
  preparedAtMs: number;
}>;

const verifiedPreviews = new WeakSet<object>();
const submittedPreviews = new WeakSet<object>();
const NOTHING_SENT_CODES: ReadonlySet<GraduationFailureCode> = new Set(['wallet-rejected', 'wallet-invalid-transaction', 'wallet-modified-transaction', 'wallet-signature-invalid']);

export type PrepareOptions = Readonly<{
  isCreatorNft?: (env: GraduationEnvironment, gate: OfficialTradeGate, nftMint: Address) => Promise<boolean>;
  readPending?: (env: GraduationEnvironment, nftMint: Address) => Promise<Readonly<{ zecAtoms: bigint; baseAtoms: bigint }>>;
  pendingStore?: PendingTransferStore | null;
  positionCheck?: PositionCheck;
}>;

const lamportsText = (n: bigint) => n.toString();

export async function prepareFeeRightTransfer(
  env: GraduationEnvironment,
  gate: OfficialTradeGate,
  nftMint: Address,
  holder: Address,
  destinationInput: string,
  options: PrepareOptions = {},
): Promise<TransferPreview> {
  if (!isVerifiedOfficialGate(gate) || gate.trading !== 'migrated') throw fail('gate-not-verified');
  const position = deriveDammV2PositionAccounts(nftMint);
  const checked = checkDestination(destinationInput, holder, [nftMint, position.position, position.positionNftAccount, gate.baseMint, gate.pool]);
  if (!checked.ok) throw new TransferError(checked.code, checked.message);
  if (!(await (options.isCreatorNft ?? isCreatorFeeRightNft)(env, gate, nftMint))) throw refuse('not-creator-fee-right');
  await requireNoPendingTransfer(env, nftMint, (options.pendingStore ?? null));
  const state = await readTransferState(env, nftMint, holder, checked.address, options.positionCheck);
  const pending = await (options.readPending ?? readPendingFees)(env, nftMint);
  const blockhash = await rpc(() => env.chain.getLatestBlockhash());
  const intent: TransferIntent = {
    holder,
    destination: state.destination,
    nftMint,
    sourceAccount: state.sourceAccount,
    destinationAccount: state.destinationAccount,
    computeUnits: TRANSFER_COMPUTE_UNITS,
    blockhash: blockhash.blockhash,
    lastValidBlockHeight: blockhash.lastValidBlockHeight,
  };
  const instructions: Instruction[] = [...walletComputeBudget(intent.computeUnits), ...buildTransferInstructions(intent)];
  let tx: BuiltTransaction;
  try {
    tx = compileVersion0(holder, blockhash, instructions);
  } catch (error) {
    throw fail('transaction-invalid', { detail: error instanceof Error ? error.message : String(error) });
  }
  const failures = validateTransferMessage(tx.messageBytes, intent);
  if (failures.length > 0) throw fail('transaction-invalid', { failures });
  const simulation = await rpc(() => env.graduation.simulateWithAccounts(tx.wireBase64, [holder, state.destinationAccount]));
  if (simulation.err !== null) {
    const code = classifyGraduationFailure(simulation.err, simulation.logs, WALLET_BUDGET_INSTRUCTIONS + 1);
    if (code === 'insufficient-sol') throw refuse('insufficient-sol');
    throw new TransferError('simulation-failed', `${TRANSFER_MESSAGES['simulation-failed']} (${code})`, { simulation: { err: simulation.err, logs: simulation.logs.slice(-12) } });
  }
  let binary = '';
  for (const b of tx.messageBytes) binary += String.fromCharCode(b);
  const networkFee = await rpc(() => env.graduation.getFeeForMessage(btoa(binary))).catch(() => null);
  const deposit = state.createsDestinationAccount ? (simulation.lamports[1] ?? rentFallback(FALLBACK_NEW_ACCOUNT_BYTES)) : 0n;
  if (state.holderLamports < deposit + (networkFee ?? 0n) + 1n) throw refuse('insufficient-sol');
  const preview: TransferPreview = Object.freeze({
    gate,
    intent,
    tx,
    createsDestinationAccount: state.createsDestinationAccount,
    pendingZecAtoms: pending.zecAtoms,
    pendingBaseAtoms: pending.baseAtoms,
    networkFeeLamports: networkFee,
    depositLamports: deposit,
    simulation: { unitsConsumed: simulation.unitsConsumed },
    summary: {
      environment: env.label,
      holder,
      destination: state.destination,
      nftMint,
      sourceAccount: state.sourceAccount,
      destinationAccount: state.destinationAccount,
      instructions: [
        'Compute budget: a unit limit and a small priority fee paid to Solana validators (not a zkfun fee)',
        `Associated Token Account (create if missing): a token account owned by the destination wallet for this fee-right NFT (${state.createsDestinationAccount ? `new; ${lamportsText(deposit)} lamports of rent deposit, paid by you, kept inside that account` : 'it already exists, nothing is created'})`,
        'Token-2022 TransferChecked: 1 fee-right NFT (0 decimals) from your token account to the destination wallet’s token account, signed by you',
      ],
    },
    preparedAtMs: (env.now ?? Date.now)(),
  });
  verifiedPreviews.add(preview);
  return preview;
}

export type PendingTransferRecord = Readonly<{ signature: Signature; lastValidBlockHeight: bigint;  blockhash?: string; destination: Address; savedAtMs: number }>;
export interface PendingTransferStore {
  get(key: string): PendingTransferRecord | null;
  set(key: string, record: PendingTransferRecord): void;
  remove(key: string): void;
}

export const FEE_RIGHT_TRANSFER_KEY_PREFIX = 'zkfun.feeRightTransfer:';
export const pendingTransferKey = (env: Readonly<{ label: string }>, nftMint: Address) => `${FEE_RIGHT_TRANSFER_KEY_PREFIX}${JSON.stringify([env.label, nftMint])}`;

export async function requireNoPendingTransfer(env: GraduationEnvironment, nftMint: Address, store: PendingTransferStore | null): Promise<void> {
  if (store === null) return;
  const key = pendingTransferKey(env, nftMint);
  const record = store.get(key);
  if (record === null) return;
  try {
    const status = await env.chain.getSignatureStatus(record.signature);
    if (status !== null && status.confirmationStatus === 'finalized') return void store.remove(key);
    if (status === null && (await checkExpired(env.chain, record.signature, record.lastValidBlockHeight, record.blockhash)).state === 'expired') return void store.remove(key);
  } catch {}
  throw refuse('transfer-pending', { signature: record.signature });
}

export type SubmittedTransfer = Readonly<{ signature: Signature; lastValidBlockHeight: bigint;  blockhash?: string; sendUncertain?: string;  walletAdded?: readonly number[] }>;

export const transferLockName = (network: string, nftMint: Address): string => `zkfun.transfer:${JSON.stringify([network, nftMint])}`;

export async function signAndSubmitTransfer(
  env: GraduationEnvironment,
  preview: TransferPreview,
  signer: Pick<CreatorSigner, 'address' | 'signTransaction'>,
  options: Readonly<{ pendingStore?: PendingTransferStore | null; positionCheck?: PositionCheck }> = {},
): Promise<SubmittedTransfer> {
  if (!verifiedPreviews.has(preview) || !isVerifiedOfficialGate(preview.gate)) throw fail('transaction-invalid', { failures: ['preview-not-prepared-by-flow'] });
  if (submittedPreviews.has(preview)) throw fail('already-submitted');
  const store = (options.pendingStore ?? null);
  if (store === null) throw refuse('storage-unavailable');
  submittedPreviews.add(preview);
  const { intent } = preview;
  let signed;
  let refreshed: Awaited<ReturnType<typeof refreshBuilt<TransferIntent>>>;
  try {
    if (signer.address !== intent.holder) throw fail('wrong-wallet');
    if ((env.now ?? Date.now)() - preview.preparedAtMs > GRADUATION_ACTION_MAX_AGE_MS) throw fail('review-expired');
    const failures = validateTransferMessage(preview.tx.messageBytes, intent);
    if (failures.length > 0) throw fail('transaction-invalid', { failures });
    await requireNoPendingTransfer(env, intent.nftMint, store);
    const state = await readTransferState(env, intent.nftMint, intent.holder, intent.destination, options.positionCheck);
    if (state.sourceAccount !== intent.sourceAccount || state.destinationAccount !== intent.destinationAccount) throw fail('state-changed');
    refreshed = await refreshBuilt(env.chain, preview.tx, intent, validateTransferMessage);
    signed = await walletSignOne(refreshed.tx, signer);
  } catch (error) {
    submittedPreviews.delete(preview);
    throw error;
  }
  const signature = getSignatureFromTransaction(signed);
  try {
    store.set(pendingTransferKey(env, intent.nftMint), { signature, lastValidBlockHeight: refreshed.intent.lastValidBlockHeight, blockhash: refreshed.intent.blockhash, destination: intent.destination, savedAtMs: (env.now ?? Date.now)() });
  } catch {
    submittedPreviews.delete(preview);
    throw refuse('storage-unavailable');
  }
  let sent;
  try {
    sent = await sendSignedOnce(env.chain, signed, (err, logs) => classifyGraduationFailure(err, logs, WALLET_BUDGET_INSTRUCTIONS + 1), refreshed.intent.lastValidBlockHeight);
  } catch (error) {
    if (error instanceof GraduationError) store.remove(pendingTransferKey(env, intent.nftMint));
    throw error;
  }
  return { signature: sent.signature, lastValidBlockHeight: refreshed.intent.lastValidBlockHeight, blockhash: refreshed.intent.blockhash, ...(sent.sendUncertain ? { sendUncertain: sent.sendUncertain } : {}), ...(sent.walletAdded ? { walletAdded: sent.walletAdded } : {}) };
}

export type TransferResult =
  | Readonly<{ status: 'success'; signature: Signature; slot: bigint; newHolderVerified: boolean }>
  | Readonly<{ status: 'failed'; signature: Signature; code: GraduationFailureCode }>
  | Readonly<{ status: 'expired'; signature: Signature }>
  | Readonly<{ status: 'unknown'; signature: Signature; message: string }>;

export async function confirmTransfer(
  env: GraduationEnvironment,
  preview: TransferPreview,
  submitted: SubmittedTransfer,
  options: Readonly<{ timeoutMs?: number; pollMs?: number; pendingStore?: PendingTransferStore | null }> = {},
): Promise<TransferResult> {
  const store = (options.pendingStore ?? null);
  const outcome = await waitForOutcome(env.chain, submitted.signature, submitted.lastValidBlockHeight, { ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}), ...(options.pollMs !== undefined ? { pollMs: options.pollMs } : {}), now: env.now, signedBlockhash: submitted.blockhash, expected: { feePayer: preview.intent.holder, blockhash: submitted.blockhash ?? preview.intent.blockhash } });
  if (outcome.status === 'unknown') return { status: 'unknown', signature: submitted.signature, message: outcome.message };
  store?.remove(pendingTransferKey(env, preview.intent.nftMint));
  if (outcome.status === 'expired') return { status: 'expired', signature: submitted.signature };
  if (outcome.status === 'failed') return { status: 'failed', signature: submitted.signature, code: classifyGraduationFailure(outcome.err, outcome.logs, WALLET_BUDGET_INSTRUCTIONS + 1, submitted.walletAdded) };
  if (outcome.tx.feePayer !== preview.intent.holder || outcome.tx.recentBlockhash !== (submitted.blockhash ?? preview.intent.blockhash)) return { status: 'unknown', signature: submitted.signature, message: 'The finalized transaction does not match the submitted send.' };
  let newHolderVerified = false;
  try {
    const now = await env.graduation.getNftHolder(preview.intent.nftMint);
    newHolderVerified = now !== null && now.owner === preview.intent.destination;
  } catch {}
  return { status: 'success', signature: submitted.signature, slot: outcome.tx.slot, newHolderVerified };
}

export async function transferOnceLocked(
  env: GraduationEnvironment,
  preview: TransferPreview,
  signer: Pick<CreatorSigner, 'address' | 'signTransaction'>,
  options: Readonly<{ onSubmitted?: (submitted: SubmittedTransfer) => void; timeoutMs?: number; pollMs?: number; pendingStore?: PendingTransferStore | null; positionCheck?: PositionCheck }> = {},
): Promise<Readonly<{ submitted: SubmittedTransfer; result: TransferResult }>> {
  let handle: SendLockHandle | null;
  try {
    handle = await sendLocksOf(env).tryAcquire(transferLockName(env.label, preview.intent.nftMint));
  } catch {
    throw refuse('send-lock-unavailable');
  }
  if (handle === null) throw refuse('send-in-progress');
  try {
    const submitted = await signAndSubmitTransfer(env, preview, signer, { pendingStore: options.pendingStore ?? null, ...(options.positionCheck ? { positionCheck: options.positionCheck } : {}) });
    options.onSubmitted?.(submitted);
    const result = await confirmTransfer(env, preview, submitted, options);
    return { submitted, result };
  } finally {
    handle.release();
  }
}

export const nothingWasSent = (error: unknown): boolean => error instanceof TransferError || (error instanceof GraduationError && NOTHING_SENT_CODES.has(error.code));
