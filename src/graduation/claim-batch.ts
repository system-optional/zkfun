import { fetchFreshBlockhash, type FreshBlockhash } from '../chain/fresh-blockhash';
import { WALLET_CHECK_RESERVE_BYTES, withoutWalletAdditions } from '../chain/wallet-returned';
import { rentExemptLamports } from '../launch/cost';
import type { Address, Instruction, Signature } from '@solana/kit';

import { SPL_TOKEN_PROGRAM, WRAPPED_ZEC_MINT } from '../chain/constants';
import { WALLET_BUDGET_INSTRUCTIONS, claimComputeUnits, priorityFeeLamports, splitWalletComputeBudget, walletComputeBudget } from '../chain/compute-budget';
import { ASSOCIATED_TOKEN_PROGRAM } from '../launch/constants';
import { decodeDammV2Position } from '../meteora';
import { isVerifiedOfficialGate, type OfficialTradeGate } from '../trade/gate';
import { createAssociatedTokenAccountIdempotentInstruction, traderTokenAccounts } from '../trade/transaction';
import type { CreatorSigner } from '../wallet/wallet';
import { claimInstructionFailures, closeTokenAccountInstruction, isCloseOwnTokenAccount, readClaimState, type ClaimInstructionIntent, type ClaimTarget } from './claim';
import { claimLockKey, requireClaimUnchanged, withClaimLocks } from './claim-lock';
import { GRADUATION_ACTION_MAX_AGE_MS } from './constants';
import type { GraduationEnvironment } from './migrate';
import {
  GraduationError,
  checkWritableSet,
  classifyGraduationFailure,
  compileVersion0,
  decodeMessage,
  fail,
  rpc,
  sendSignedOnce,
  waitForOutcome,
  walletSignMany,
  walletSignOne,
  refreshBuilt,
  refreshBuiltTransaction,
  type BuiltTransaction,
  type GraduationFailureCode,
} from './tx';

export const CLAIM_TOKEN_ACCOUNT_RENT_LAMPORTS = rentExemptLamports(165);
export const DEFAULT_CLAIM_GROUP_SIZE = 8;
export const CLAIM_TRANSACTION_SIZE_LIMIT = 1232;

export type ClaimRequest = Readonly<{ key: string; gate: OfficialTradeGate; target: ClaimTarget }>;

const KIND_ORDER: Readonly<Record<ClaimTarget['kind'], number>> = { 'dbc-creator': 0, 'damm-position': 1, 'dbc-partner': 2 };

export function compareClaimRequests(a: ClaimRequest, b: ClaimRequest): number {
  const k = KIND_ORDER[a.target.kind] - KIND_ORDER[b.target.kind];
  if (k !== 0) return k;
  if (a.gate.baseMint !== b.gate.baseMint) return a.gate.baseMint < b.gate.baseMint ? -1 : 1;
  const pa = a.target.kind === 'damm-position' ? a.target.position : a.gate.pool;
  const pb = b.target.kind === 'damm-position' ? b.target.position : b.gate.pool;
  return pa === pb ? (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) : pa < pb ? -1 : 1;
}

export type ClaimSkip = Readonly<{ key: string; code: GraduationFailureCode; message: string }>;

type ReadyClaim = Readonly<{ key: string; gate: OfficialTradeGate; intent: ClaimInstructionIntent; instruction: Instruction; lockedLiquidity: bigint | null; createBase: boolean; createZec: boolean }>;

export type ClaimBatchIntent = Readonly<{
  claimer: Address;
  blockhash: string;
  lastValidBlockHeight: bigint;
  tokenAccountsToCreate: readonly Readonly<{ account: Address; mint: Address }>[];
  claims: readonly ClaimInstructionIntent[];
  tokenAccountsToClose?: readonly Address[];
}>;

export type PreparedClaimBatch = Readonly<{
  index: number;
  keys: readonly string[];
  intent: ClaimBatchIntent;
  tx: BuiltTransaction;
  unitsConsumed: bigint | null;
  networkFeeLamports: bigint | null;
  zecAtoms: bigint;
  baseAtoms: bigint;
  lockedBefore: ReadonlyMap<Address, bigint>;
}>;

export type ClaimBatchPlan = Readonly<{
  claimer: Address;
  batches: readonly PreparedClaimBatch[];
  skipped: readonly ClaimSkip[];
  totals: Readonly<{
    claims: number;
    transactions: number;
    zecAtoms: bigint;
    baseAtoms: bigint;
    networkFeeLamports: bigint;
    feeEstimated: boolean;
    newTokenAccounts: number;
    rentLamports: bigint;
    temporaryTokenAccounts: number;
    temporaryRentLamports: bigint;
    solBalanceLamports: bigint;
    maxClaimsPerTransaction: number;
  }>;
  preparedAtMs: number;
  claimsPerTransactionCap?: number;
}>;

const plans = new WeakSet<object>();

export function validateClaimBatchMessage(messageBytes: Uint8Array, intent: ClaimBatchIntent): readonly string[] {
  const message = decodeMessage(messageBytes);
  if (message === null) return ['message-undecodable'];
  const failures: string[] = [];
  if (message.lookups > 0) failures.push('address-table-lookups-present');
  if (new Set(message.keys).size !== message.keys.length) failures.push('duplicate-static-account');
  if (message.numSigners !== 1 || message.numReadonlySigners !== 0 || message.keys[0] !== intent.claimer) failures.push('claimer-not-sole-signer-and-fee-payer');
  if (message.lifetimeToken !== intent.blockhash) failures.push('wrong-blockhash');
  if (intent.claims.length === 0) failures.push('no-claims');
  const budget = splitWalletComputeBudget(message.instructions, claimComputeUnits(intent.claims.length));
  failures.push(...budget.failures);
  const instructions = budget.rest;
  const closes = intent.tokenAccountsToClose ?? [];
  const expectedCount = intent.tokenAccountsToCreate.length + intent.claims.length + closes.length;
  if (instructions.length !== expectedCount) failures.push(`unexpected-instruction-count:${instructions.length}`);
  const destinations = new Map<Address, Address>();
  for (const c of intent.claims) {
    if (c.claimer !== intent.claimer) failures.push('claim-for-another-claimer');
    destinations.set(c.baseAccount, c.baseMint);
    destinations.set(c.zecAccount, WRAPPED_ZEC_MINT);
  }
  const writable = new Set<Address>([intent.claimer]);
  intent.tokenAccountsToCreate.forEach(({ account, mint }, i) => {
    const ix = instructions[i];
    const a = ix?.accounts ?? [];
    if (destinations.get(account) !== mint) failures.push(`token-account-not-a-destination:${i}`);
    if (ix?.program !== ASSOCIATED_TOKEN_PROGRAM || ix.data.length !== 1 || ix.data[0] !== 1) failures.push(`token-account-instruction:${i}`);
    else if (a.length !== 6 || a[0] !== intent.claimer || a[1] !== account || a[2] !== intent.claimer || a[3] !== mint || a[4] !== '11111111111111111111111111111111' || a[5] !== SPL_TOKEN_PROGRAM) failures.push(`token-account-instruction-accounts:${i}`);
    writable.add(account);
  });
  const seenTargets = new Set<string>();
  intent.claims.forEach((c, j) => {
    const ix = instructions[intent.tokenAccountsToCreate.length + j];
    if (ix === undefined) {
      failures.push(`claim-missing:${j}`);
      return;
    }
    const target = c.kind === 'damm-position' ? `damm:${c.position}` : `${c.kind}:${c.pool}`;
    if (seenTargets.has(target)) failures.push(`duplicate-claim:${j}`);
    seenTargets.add(target);
    const checked = claimInstructionFailures(ix, c);
    failures.push(...checked.failures.map((f) => `${f}#${j}`));
    writable.add(c.baseAccount);
    writable.add(c.zecAccount);
    for (const w of checked.writable) writable.add(w);
  });
  const created = new Set(intent.tokenAccountsToCreate.map((c) => c.account));
  closes.forEach((account, k) => {
    const into = intent.claims.filter((c) => c.baseAccount === account);
    if (!created.has(account) || into.length === 0 || into.some((c) => c.expectedBaseAtoms !== 0n) || new Set(closes).size !== closes.length) failures.push(`close-not-allowed:${k}`);
    if (!isCloseOwnTokenAccount(instructions[intent.tokenAccountsToCreate.length + intent.claims.length + k], account, intent.claimer)) failures.push(`close-account-instruction:${k}`);
  });
  failures.push(...checkWritableSet(message, writable));
  return [...new Set(failures)];
}

async function refreshBatch(batch: PreparedClaimBatch, fresh: FreshBlockhash): Promise<PreparedClaimBatch> {
  const intent: ClaimBatchIntent = { ...batch.intent, blockhash: fresh.blockhash, lastValidBlockHeight: fresh.lastValidBlockHeight };
  const tx = refreshBuiltTransaction(batch.tx, fresh);
  const failures = [...validateClaimBatchMessage(tx.messageBytes, intent), ...(await destinationFailures(intent))];
  if (failures.length > 0) throw fail('transaction-invalid', { failures, batch: batch.index });
  return { ...batch, intent, tx };
}

async function destinationFailures(intent: ClaimBatchIntent): Promise<string[]> {
  const failures: string[] = [];
  for (const [j, c] of intent.claims.entries()) {
    const own = await traderTokenAccounts(intent.claimer, c.baseMint);
    if (c.baseAccount !== own.token || c.zecAccount !== own.zec) failures.push(`destination-not-claimer-account#${j}`);
  }
  return failures;
}

export function buildBatchInstructions(
  claimer: Address,
  items: readonly Pick<ReadyClaim, 'intent' | 'instruction' | 'createBase' | 'createZec'>[],
): { instructions: Instruction[]; tokenAccountsToCreate: { account: Address; mint: Address }[]; tokenAccountsToClose: Address[] } {
  const tokenAccountsToCreate: { account: Address; mint: Address }[] = [];
  const seen = new Set<Address>();
  for (const item of items) {
    if (item.createBase && !seen.has(item.intent.baseAccount)) {
      seen.add(item.intent.baseAccount);
      tokenAccountsToCreate.push({ account: item.intent.baseAccount, mint: item.intent.baseMint });
    }
  }
  for (const item of items) {
    if (item.createZec && !seen.has(item.intent.zecAccount)) {
      seen.add(item.intent.zecAccount);
      tokenAccountsToCreate.push({ account: item.intent.zecAccount, mint: WRAPPED_ZEC_MINT });
    }
  }
  const tokenAccountsToClose = tokenAccountsToCreate
    .filter(({ mint }) => mint !== WRAPPED_ZEC_MINT)
    .map(({ account }) => account)
    .filter((account) => items.every((i) => i.intent.baseAccount !== account || i.intent.expectedBaseAtoms === 0n));
  return {
    tokenAccountsToCreate,
    tokenAccountsToClose,
    instructions: [
      ...walletComputeBudget(claimComputeUnits(items.length)),
      ...tokenAccountsToCreate.map(({ account, mint }) => createAssociatedTokenAccountIdempotentInstruction({ payer: claimer, owner: claimer, mint, account })),
      ...items.map((i) => i.instruction),
      ...tokenAccountsToClose.map((account) => closeTokenAccountInstruction({ account, destination: claimer, owner: claimer })),
    ],
  };
}

function claimFailureIndex(err: unknown, creates: number, claims: number): number {
  const raw = (err as { InstructionError?: unknown[] } | null)?.InstructionError?.[0];
  const failing = typeof raw === 'number' || typeof raw === 'bigint' ? Number(raw) : -1;
  const first = WALLET_BUDGET_INSTRUCTIONS + creates;
  return failing >= first && failing < first + claims ? failing : first + claims - 1;
}

const SIZE_PROBE_BLOCKHASH = { blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 0n };

export function packClaims<T extends Pick<ReadyClaim, 'intent' | 'instruction' | 'createBase' | 'createZec'>>(claimer: Address, items: readonly T[], cap = Number.POSITIVE_INFINITY): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  const fits = (candidate: T[], reserve = 0) => {
    try {
      return compileVersion0(claimer, SIZE_PROBE_BLOCKHASH, buildBatchInstructions(claimer, candidate).instructions).sizeBytes <= CLAIM_TRANSACTION_SIZE_LIMIT - reserve;
    } catch {
      return false;
    }
  };
  for (const item of items) {
    if (current.length > 0 && current.length < cap && fits([...current, item], WALLET_CHECK_RESERVE_BYTES)) {
      current.push(item);
      continue;
    }
    if (current.length > 0) batches.push(current);
    if (!fits([item])) throw fail('transaction-invalid', { failures: ['single-claim-does-not-fit'] });
    current = [item];
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

async function readReadyClaims(env: GraduationEnvironment, requests: readonly ClaimRequest[], claimer: Address, concurrency = 4): Promise<{ ready: ReadyClaim[]; skipped: ClaimSkip[] }> {
  const seenTargets = new Set<string>();
  const duplicates: ClaimSkip[] = [];
  const ordered = [...requests].sort(compareClaimRequests).filter((r) => {
    const target = r.target.kind === 'damm-position' ? `damm:${r.target.position}` : `${r.target.kind}:${r.gate.pool}`;
    if (!seenTargets.has(target)) return seenTargets.add(target), true;
    duplicates.push({ key: r.key, code: 'duplicate-claim-request', message: new GraduationError('duplicate-claim-request').message });
    return false;
  });
  const results: (ReadyClaim | ClaimSkip)[] = new Array(ordered.length);
  let next = 0;
  const worker = async () => {
    while (next < ordered.length) {
      const i = next++;
      const r = ordered[i]!;
      try {
        if (!isVerifiedOfficialGate(r.gate)) throw fail('gate-not-verified');
        const state = await readClaimState(env, r.gate, r.target, claimer);
        const { createBaseAccount, createZecAccount, ...rest } = state.intentBase;
        results[i] = { key: r.key, gate: r.gate, intent: rest, instruction: state.claim, lockedLiquidity: state.lockedLiquidity, createBase: createBaseAccount, createZec: createZecAccount };
      } catch (error) {
        if (!(error instanceof GraduationError)) throw error;
        if (error.code === 'rpc-unavailable') throw error;
        results[i] = { key: r.key, code: error.code, message: error.message };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, ordered.length)) }, worker));
  const ready: ReadyClaim[] = [];
  const skipped: ClaimSkip[] = [...duplicates];
  for (const r of results) ('intent' in r ? ready.push(r) : skipped.push(r));
  return { ready, skipped };
}

export async function prepareClaimBatches(env: GraduationEnvironment, requests: readonly ClaimRequest[], claimer: Address, options: Readonly<{ claimsPerTransactionCap?: number }> = {}): Promise<ClaimBatchPlan> {
  if (env.policy !== null && (await rpc(() => env.chain.getGenesisHash())) !== env.policy.genesisHash) throw fail('wrong-network');
  const { ready, skipped } = await readReadyClaims(env, requests, claimer);
  const packed = packClaims(claimer, ready, options.claimsPerTransactionCap);
  const blockhash = packed.length > 0 ? await rpc(() => env.chain.getLatestBlockhash()) : { ...SIZE_PROBE_BLOCKHASH, contextSlot: 0n };
  const batches: PreparedClaimBatch[] = [];
  const rentAccounts = new Set<Address>();
  const temporaryAccounts = new Set<Address>();
  let temporaryRentLamports = 0n;
  let feeEstimated = false;
  for (const [index, items] of packed.entries()) {
    const { instructions, tokenAccountsToCreate, tokenAccountsToClose } = buildBatchInstructions(claimer, items);
    const closed = new Set(tokenAccountsToClose);
    for (const c of tokenAccountsToCreate) (closed.has(c.account) ? temporaryAccounts : rentAccounts).add(c.account);
    const momentary = BigInt(closed.size) * CLAIM_TOKEN_ACCOUNT_RENT_LAMPORTS;
    if (momentary > temporaryRentLamports) temporaryRentLamports = momentary;
    const intent: ClaimBatchIntent = { claimer, blockhash: blockhash.blockhash, lastValidBlockHeight: blockhash.lastValidBlockHeight, tokenAccountsToCreate, claims: items.map((i) => i.intent), tokenAccountsToClose };
    const tx = compileVersion0(claimer, blockhash, instructions);
    const failures = [...validateClaimBatchMessage(tx.messageBytes, intent), ...(await destinationFailures(intent))];
    if (failures.length > 0) throw fail('transaction-invalid', { failures, batch: index });
    const simulation = await rpc(() => env.graduation.simulateWithAccounts(tx.wireBase64, [claimer]));
    if (simulation.err !== null) {
      const raw = (simulation.err as { InstructionError?: unknown[] } | null)?.InstructionError?.[0];
      const failing = typeof raw === 'number' || typeof raw === 'bigint' ? Number(raw) : -1;
      const code = classifyGraduationFailure(simulation.err, simulation.logs, claimFailureIndex(simulation.err, tokenAccountsToCreate.length, items.length));
      const claimIndex = failing - tokenAccountsToCreate.length;
      throw fail(code, { batch: index, claim: claimIndex >= 0 ? items[claimIndex]?.key ?? null : null, simulation: { err: simulation.err, logs: simulation.logs.slice(-12) } }, `Simulation failed for transaction ${index + 1}: ${code}`);
    }
    let binary = '';
    for (const b of tx.messageBytes) binary += String.fromCharCode(b);
    const networkFee = await rpc(() => env.graduation.getFeeForMessage(btoa(binary))).catch(() => null);
    if (networkFee === null) feeEstimated = true;
    batches.push({
      index,
      keys: items.map((i) => i.key),
      intent,
      tx,
      unitsConsumed: simulation.unitsConsumed,
      networkFeeLamports: networkFee,
      zecAtoms: items.reduce((s, i) => s + i.intent.expectedZecAtoms, 0n),
      baseAtoms: items.reduce((s, i) => s + i.intent.expectedBaseAtoms, 0n),
      lockedBefore: new Map(items.flatMap((i) => (i.intent.position !== null && i.lockedLiquidity !== null ? [[i.intent.position, i.lockedLiquidity] as const] : []))),
    });
  }
  const [wallet] = await rpc(() => env.readChain.getAccounts([claimer]));
  const solBalance = wallet?.account?.lamports ?? 0n;
  const networkFeeLamports = batches.reduce((s, b) => s + (b.networkFeeLamports ?? 5_000n + priorityFeeLamports(claimComputeUnits(b.keys.length))), 0n);
  const rentLamports = BigInt(rentAccounts.size) * CLAIM_TOKEN_ACCOUNT_RENT_LAMPORTS;
  const neededLamports = networkFeeLamports + rentLamports + temporaryRentLamports;
  if (batches.length > 0 && solBalance < neededLamports) {
    throw fail('insufficient-sol', { neededLamports: neededLamports.toString(), balanceLamports: solBalance.toString() }, `Not enough SOL: Claim All needs about ${neededLamports} lamports for network fees and token-account rent; this wallet has ${solBalance}.`);
  }
  const plan: ClaimBatchPlan = Object.freeze({
    claimer,
    batches,
    skipped,
    totals: {
      claims: ready.length,
      transactions: batches.length,
      zecAtoms: batches.reduce((s, b) => s + b.zecAtoms, 0n),
      baseAtoms: batches.reduce((s, b) => s + b.baseAtoms, 0n),
      networkFeeLamports,
      feeEstimated,
      newTokenAccounts: rentAccounts.size,
      rentLamports,
      temporaryTokenAccounts: temporaryAccounts.size,
      temporaryRentLamports,
      solBalanceLamports: solBalance,
      maxClaimsPerTransaction: batches.reduce((m, b) => Math.max(m, b.keys.length), 0),
    },
    preparedAtMs: (env.now ?? Date.now)(),
    ...(options.claimsPerTransactionCap !== undefined ? { claimsPerTransactionCap: options.claimsPerTransactionCap } : {}),
  });
  plans.add(plan);
  return plan;
}

export type ClaimBatchOutcome = Readonly<{ transaction: number; keys: readonly string[] }> &
  (
    | Readonly<{ status: 'claimed'; signature: Signature; slot: bigint; claimedZecAtoms: bigint; claimedBaseAtoms: bigint; lockUnchanged: boolean }>
    | Readonly<{ status: 'failed'; signature: Signature | null; code: GraduationFailureCode; message: string }>
    | Readonly<{ status: 'declined' }>
    | Readonly<{ status: 'expired'; signature: Signature }>
    | Readonly<{ status: 'unknown'; signature: Signature; message: string }>
  );

export type ClaimRunProgress = Readonly<{
  transaction: number;
  of: number;
  step: 'preparing' | 'signing' | 'sending' | 'confirming' | 'done';
  signing: 'one-request' | 'per-transaction';
}>;

export type ClaimRunResult = Readonly<{
  outcomes: readonly ClaimBatchOutcome[];
  skipped: readonly ClaimSkip[];
  stopped: Readonly<{ code: GraduationFailureCode; message: string }> | null;
  claimedKeys: readonly string[];
  remainingKeys: readonly string[];
  signing: 'one-request' | 'per-transaction' | 'none';
  replan?: ClaimBatchPlan;
  changes?: readonly ClaimPlanChange[];
  replanReason?: 'wallet-checks-too-large';
}>;

export type ClaimPlanChange = Readonly<{
  kind: 'transactions' | 'deposit' | 'temporary-sol' | 'network-fee' | 'new-account';
  reviewed: bigint;
  now: bigint;
}>;

export const CLAIM_PLAN_CHANGED_MESSAGE = 'Things changed since your review. Nothing more was signed. Review the updated plan below, then sign again if you agree.';

export const claimsSplitForWalletMessage = (transactions: number): string =>
  `Your wallet adds its own safety checks, and with them a transaction became too large for Solana, so it was not sent. The remaining claims are now split into ${transactions} ${transactions === 1 ? 'transaction' : 'transactions'}: your wallet asks for up to ${transactions} ${transactions === 1 ? 'approval' : 'approvals'}. Review the updated plan below, then sign again if you agree.`;

const tooLargeForWallet = (error: GraduationError): boolean => error.code === 'wallet-modified-transaction' && error.details.reason === 'too-large';

export const CLAIM_FEE_TOLERANCE = (reviewedFeeLamports: bigint): bigint => (reviewedFeeLamports / 10n > 5_000n ? reviewedFeeLamports / 10n : 5_000n);

const createdAccounts = (plan: ClaimBatchPlan) => {
  const persistent = new Set<Address>();
  const temporary = new Set<Address>();
  for (const b of plan.batches) {
    const closed = new Set(b.intent.tokenAccountsToClose ?? []);
    for (const c of b.intent.tokenAccountsToCreate) (closed.has(c.account) ? temporary : persistent).add(c.account);
  }
  return { persistent, temporary };
};

export function claimPlanChanges(reviewed: ClaimBatchPlan, used: Readonly<{ transactions: number; networkFeeLamports: bigint }>, next: ClaimBatchPlan): ClaimPlanChange[] {
  const changes: ClaimPlanChange[] = [];
  const r = reviewed.totals;
  const n = next.totals;
  if (used.transactions + n.transactions > r.transactions) changes.push({ kind: 'transactions', reviewed: BigInt(r.transactions), now: BigInt(used.transactions + n.transactions) });
  const before = createdAccounts(reviewed);
  const after = createdAccounts(next);
  const newDeposits = [...after.persistent].filter((a) => !before.persistent.has(a));
  if (newDeposits.length > 0) changes.push({ kind: 'deposit', reviewed: r.rentLamports, now: r.rentLamports + BigInt(newDeposits.length) * CLAIM_TOKEN_ACCOUNT_RENT_LAMPORTS });
  if (n.temporaryRentLamports > r.temporaryRentLamports) changes.push({ kind: 'temporary-sol', reviewed: r.temporaryRentLamports, now: n.temporaryRentLamports });
  const fees = used.networkFeeLamports + n.networkFeeLamports;
  if (fees > r.networkFeeLamports + CLAIM_FEE_TOLERANCE(r.networkFeeLamports)) changes.push({ kind: 'network-fee', reviewed: r.networkFeeLamports, now: fees });
  const unseen = [...after.persistent, ...after.temporary].filter((a) => !before.persistent.has(a) && !before.temporary.has(a) && !newDeposits.includes(a));
  if (unseen.length > 0) changes.push({ kind: 'new-account', reviewed: 0n, now: BigInt(unseen.length) });
  return changes;
}

const batchFee = (b: PreparedClaimBatch) => b.networkFeeLamports ?? 5_000n + priorityFeeLamports(claimComputeUnits(b.keys.length));

export type ClaimRunOptions = Readonly<{
  groupSize?: number;
  onProgress?: (progress: ClaimRunProgress) => void;
  onOutcome?: (outcome: ClaimBatchOutcome) => void;
  stillConnected?: () => boolean;
  signingMode?: 'auto' | 'per-transaction';
  confirm?: Readonly<{ timeoutMs?: number; pollMs?: number }>;
}>;

export const CLAIM_UNCERTAIN_MESSAGE = 'May have been sent. zkfun could not confirm the final result yet, so it will not send this claim again until the network answers. Use "Check again".';

async function confirmBatch(env: GraduationEnvironment, batch: PreparedClaimBatch, signature: Signature, transaction: number, walletAdded: readonly number[], options: ClaimRunOptions['confirm'] = {}): Promise<ClaimBatchOutcome> {
  const outcome = await waitForOutcome(env.chain, signature, batch.intent.lastValidBlockHeight, { ...options, now: env.now, signedBlockhash: batch.intent.blockhash, expected: { feePayer: batch.intent.claimer, blockhash: batch.intent.blockhash } });
  const keys = batch.keys;
  const base = { transaction, keys };
  if (outcome.status === 'unknown') {
    const unknown: ClaimBatchOutcome = { ...base, status: 'unknown', signature, message: CLAIM_UNCERTAIN_MESSAGE };
    uncertainBatches.set(unknown, { batch, walletAdded });
    return unknown;
  }
  if (outcome.status === 'expired') return { ...base, status: 'expired', signature };
  if (outcome.status === 'failed') {
    const own = withoutWalletAdditions(outcome.err, outcome.logs, walletAdded).err;
    const code = classifyGraduationFailure(outcome.err, outcome.logs, claimFailureIndex(own, batch.intent.tokenAccountsToCreate.length, batch.intent.claims.length), walletAdded);
    return { ...base, status: 'failed', signature, code, message: new GraduationError(code).message };
  }
  const tx = outcome.tx;
  if (tx.feePayer !== batch.intent.claimer || tx.recentBlockhash !== batch.intent.blockhash) return { ...base, status: 'unknown', signature, message: 'The finalized transaction does not match the submitted claims.' };
  const delta = (account: Address) => (tx.postTokenBalances.find((b) => b.account === account)?.amount ?? 0n) - (tx.preTokenBalances.find((b) => b.account === account)?.amount ?? 0n);
  const zecAccounts = [...new Set(batch.intent.claims.map((c) => c.zecAccount))];
  const baseAccounts = [...new Set(batch.intent.claims.map((c) => c.baseAccount))];
  let lockUnchanged = true;
  const positions = [...batch.lockedBefore.keys()];
  if (positions.length > 0) {
    const after = await rpc(() => env.readChain.getAccounts(positions));
    for (const s of after) {
      const d = decodeDammV2Position(s);
      if (!d.ok || d.state.permanentLockedLiquidity !== batch.lockedBefore.get(s.address)) lockUnchanged = false;
    }
  }
  return {
    ...base,
    status: 'claimed',
    signature,
    slot: tx.slot,
    claimedZecAtoms: zecAccounts.reduce((s, a) => s + delta(a), 0n),
    claimedBaseAtoms: baseAccounts.reduce((s, a) => s + delta(a), 0n),
    lockUnchanged,
  };
}

export async function runClaimBatches(
  env: GraduationEnvironment,
  reviewed: ClaimBatchPlan,
  requests: readonly ClaimRequest[],
  signer: Pick<CreatorSigner, 'address' | 'signTransaction' | 'signTransactions'>,
  options: ClaimRunOptions = {},
): Promise<ClaimRunResult> {
  if (!plans.has(reviewed)) throw fail('transaction-invalid', { failures: ['plan-not-prepared-by-flow'] });
  if (signer.address !== reviewed.claimer) throw fail('wrong-wallet');
  const reviewedClaims = reviewed.batches.flatMap((b) => b.keys.map((key, i) => [key, b.intent.claims[i]!] as const));
  return withClaimLocks(env, reviewed.claimer, reviewedClaims.map(([, claim]) => claimLockKey(claim)), async () => {
    const byKey = new Map(requests.map((r) => [r.key, r]));
    let claimedElsewhere = false;
    let next = 0;
    const worker = async () => {
      while (!claimedElsewhere && next < reviewedClaims.length) {
        const [key, claim] = reviewedClaims[next++]!;
        const request = byKey.get(key);
        if (!request) continue;
        try {
          await requireClaimUnchanged(env, request.gate, request.target, claim);
        } catch (error) {
          if (!(error instanceof GraduationError) || error.code === 'rpc-unavailable') throw error;
          claimedElsewhere = true;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, Math.max(1, reviewedClaims.length)) }, worker));
    return runReviewedClaims(env, reviewed, requests, signer, options, claimedElsewhere);
  });
}

async function runReviewedClaims(
  env: GraduationEnvironment,
  reviewed: ClaimBatchPlan,
  requests: readonly ClaimRequest[],
  signer: Pick<CreatorSigner, 'address' | 'signTransaction' | 'signTransactions'>,
  options: ClaimRunOptions,
  claimedElsewhere: boolean,
): Promise<ClaimRunResult> {
  const groupSize = Math.max(1, options.groupSize ?? DEFAULT_CLAIM_GROUP_SIZE);
  const reviewedKeys = new Set(reviewed.batches.flatMap((b) => b.keys));
  let remaining = requests.filter((r) => reviewedKeys.has(r.key));
  const outcomes: ClaimBatchOutcome[] = [];
  const skipped: ClaimSkip[] = [];
  const claimed: string[] = [];
  let signing: ClaimRunResult['signing'] = 'none';
  let multiAllowed = options.signingMode !== 'per-transaction' && signer.signTransactions !== undefined;
  let done = 0;
  let stopped: ClaimRunResult['stopped'] = null;
  const record = (o: ClaimBatchOutcome) => {
    outcomes.push(o);
    options.onOutcome?.(o);
  };
  const stop = (code: GraduationFailureCode, message?: string) => (stopped = { code, message: message ?? new GraduationError(code).message });

  let plan: ClaimBatchPlan | null = claimedElsewhere ? null : reviewed;
  const used = { transactions: 0, networkFeeLamports: 0n };
  let replan: ClaimBatchPlan | undefined;
  let changes: ClaimPlanChange[] | undefined;
  let cap = reviewed.claimsPerTransactionCap;
  let splitForWallet = false;
  while (remaining.length > 0 && stopped === null) {
    if (plan === null || (env.now ?? Date.now)() - plan.preparedAtMs > GRADUATION_ACTION_MAX_AGE_MS / 2) {
      options.onProgress?.({ transaction: done + 1, of: done + (plan?.batches.length ?? remaining.length), step: 'preparing', signing: multiAllowed ? 'one-request' : 'per-transaction' });
      try {
        plan = await prepareClaimBatches(env, remaining, signer.address, cap === undefined ? {} : { claimsPerTransactionCap: cap });
      } catch (error) {
        if (error instanceof GraduationError) {
          stop(error.code, error.message);
          break;
        }
        throw error;
      }
      skipped.push(...plan.skipped);
      if (plan.batches.length === 0) break;
      const grew = claimPlanChanges(reviewed, used, plan);
      if (grew.length > 0) {
        replan = plan;
        changes = grew;
        stop('state-changed', splitForWallet ? claimsSplitForWalletMessage(plan.totals.transactions) : CLAIM_PLAN_CHANGED_MESSAGE);
        break;
      }
    }
    const total = done + plan.batches.length;
    const group = plan.batches.slice(0, groupSize);
    plan = null;
    if (options.stillConnected && !options.stillConnected()) {
      stop('wallet-disconnected');
      break;
    }
    const classify = (b: PreparedClaimBatch) => (err: unknown, logs: readonly string[]) => classifyGraduationFailure(err, logs, claimFailureIndex(err, b.intent.tokenAccountsToCreate.length, b.intent.claims.length));
    const sent: { batch: PreparedClaimBatch; signature: Signature; transaction: number; walletAdded: readonly number[] }[] = [];

    const splits = (error: GraduationError, failed: readonly PreparedClaimBatch[]): boolean => {
      const most = Math.max(...failed.map((b) => b.keys.length));
      if (!tooLargeForWallet(error) || most < 2) return false;
      cap = Math.ceil(most / 2);
      splitForWallet = true;
      return true;
    };
    let regroup = false;
    let signedTogether: Awaited<ReturnType<typeof walletSignMany>> | null = null;
    let groupRefreshed: PreparedClaimBatch[] = [];
    if (multiAllowed && group.length > 1) {
      options.onProgress?.({ transaction: done + 1, of: total, step: 'signing', signing: 'one-request' });
      try {
        const fresh = await rpc(() => fetchFreshBlockhash(env.chain, (message) => fail('blockhash-expired', {}, message)));
        groupRefreshed = [];
        for (const b of group) groupRefreshed.push(await refreshBatch(b, fresh));
        signedTogether = await walletSignMany(groupRefreshed.map((b) => b.tx), signer);
      } catch (error) {
        if (!(error instanceof GraduationError)) throw error;
        if (splits(error, group)) continue;
        group.forEach((b, j) => record(error.code === 'wallet-rejected' ? { transaction: done + j + 1, status: 'declined', keys: b.keys } : { transaction: done + j + 1, status: 'failed', keys: b.keys, signature: null, code: error.code, message: error.message }));
        stop(error.code, error.message);
        break;
      }
      if (signedTogether.status === 'unsupported') {
        multiAllowed = false;
        signedTogether = null;
        groupRefreshed = [];
      } else signing = 'one-request';
    }
    for (const [i, batch] of group.entries()) {
      if (stopped !== null || regroup) break;
      let active = batch;
      try {
        let signed;
        if (signedTogether !== null && signedTogether.status === 'signed') {
          signed = signedTogether.transactions[i]!;
          active = groupRefreshed[i]!;
        } else {
          if (options.stillConnected && !options.stillConnected()) {
            stop('wallet-disconnected');
            break;
          }
          options.onProgress?.({ transaction: done + i + 1, of: total, step: 'signing', signing: 'per-transaction' });
          signing = signing === 'one-request' ? 'one-request' : 'per-transaction';
          active = await refreshBatch(batch, await rpc(() => fetchFreshBlockhash(env.chain, (message) => fail('blockhash-expired', {}, message))));
          signed = await walletSignOne(active.tx, signer);
        }
        options.onProgress?.({ transaction: done + i + 1, of: total, step: 'sending', signing: signedTogether ? 'one-request' : 'per-transaction' });
        const result = await sendSignedOnce(env.chain, signed, classify(batch), active.intent.lastValidBlockHeight);
        sent.push({ batch: active, transaction: done + i + 1, signature: result.signature, walletAdded: result.walletAdded ?? [] });
        used.transactions += 1;
        used.networkFeeLamports += batchFee(batch);
      } catch (error) {
        if (!(error instanceof GraduationError)) throw error;
        if (splits(error, [batch])) {
          regroup = true;
          break;
        }
        if (error.code === 'wallet-rejected') record({ transaction: done + i + 1, status: 'declined', keys: batch.keys });
        else record({ transaction: done + i + 1, status: 'failed', keys: batch.keys, signature: null, code: error.code, message: error.message });
        stop(error.code, error.message);
      }
    }
    for (const s of sent) {
      options.onProgress?.({ transaction: s.transaction, of: total, step: 'confirming', signing: signedTogether ? 'one-request' : 'per-transaction' });
      const outcome = await confirmBatch(env, s.batch, s.signature, s.transaction, s.walletAdded, options.confirm);
      record(outcome);
      if (outcome.status === 'claimed') claimed.push(...outcome.keys);
      else if (stopped === null) stop(outcome.status === 'failed' ? outcome.code : outcome.status === 'expired' ? 'blockhash-expired' : 'result-uncertain', outcome.status === 'failed' || outcome.status === 'unknown' ? outcome.message : 'The transaction expired without landing; nothing in it was claimed.');
    }
    done += sent.length;
    const finished = new Set([...claimed, ...skipped.map((s) => s.key)]);
    remaining = remaining.filter((r) => !finished.has(r.key));
    options.onProgress?.({ transaction: done, of: done + (remaining.length > 0 ? Math.max(1, total - done) : 0), step: 'done', signing: signing === 'one-request' ? 'one-request' : 'per-transaction' });
  }
  const finished = new Set(claimed);
  return {
    outcomes,
    skipped,
    stopped,
    claimedKeys: claimed,
    remainingKeys: [...reviewedKeys].filter((k) => !finished.has(k) && !skipped.some((s) => s.key === k)),
    signing,
    ...(replan ? { replan, changes, ...(splitForWallet ? { replanReason: 'wallet-checks-too-large' as const } : {}) } : {}),
  };
}

const uncertainBatches = new WeakMap<object, Readonly<{ batch: PreparedClaimBatch; walletAdded: readonly number[] }>>();

export const runHasUncertain = (run: ClaimRunResult): boolean => run.outcomes.some((o) => o.status === 'unknown');

export async function recheckClaimRun(env: GraduationEnvironment, run: ClaimRunResult, options: ClaimRunOptions['confirm'] = {}): Promise<ClaimRunResult> {
  const outcomes: ClaimBatchOutcome[] = [];
  for (const o of run.outcomes) {
    const kept = o.status === 'unknown' ? uncertainBatches.get(o) : undefined;
    outcomes.push(kept && o.status === 'unknown' ? await confirmBatch(env, kept.batch, o.signature, o.transaction, kept.walletAdded, { timeoutMs: 15_000, ...options }) : o);
  }
  const claimedKeys = outcomes.flatMap((o) => (o.status === 'claimed' ? o.keys : []));
  const finished = new Set(claimedKeys);
  const reviewedKeys = new Set([...run.claimedKeys, ...run.remainingKeys]);
  return { ...run, outcomes, claimedKeys, remainingKeys: [...reviewedKeys].filter((k) => !finished.has(k) && !run.skipped.some((s) => s.key === k)) };
}
