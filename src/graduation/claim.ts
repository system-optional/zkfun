import { AccountRole, type Address, type Instruction, type Signature } from '@solana/kit';

import { WALLET_BUDGET_INSTRUCTIONS, claimComputeUnits, splitWalletComputeBudget, walletComputeBudget } from '../chain/compute-budget';
import { DAMM_V2_PROGRAM, DBC_POOL_AUTHORITY, DBC_PROGRAM, SPL_TOKEN_PROGRAM, WRAPPED_ZEC_MINT } from '../chain/constants';
import { deriveOfficialDammV2PoolAddress, validateOfficialDammV2Pool } from '../chain/official';
import { decodeTokenAccount } from '../chain/token-account';
import { associatedTokenAddress } from '../launch/instructions';
import type { AccountSnapshot } from '../chain/types';
import { ASSOCIATED_TOKEN_PROGRAM } from '../launch/constants';
import {
  DAMM_V2_EVENT_AUTHORITY,
  DAMM_V2_POOL_AUTHORITY,
  DBC_EVENT_AUTHORITY,
  buildDammV2ClaimPositionFeeInstruction,
  buildDbcClaimCreatorTradingFeeInstruction,
  buildDbcClaimPartnerTradingFeeInstruction,
  decodeDammV2ClaimPositionFeeInstruction,
  decodeDammV2Position,
  decodeDbcClaimTradingFeeInstruction,
  decodeDbcPoolAccounting,
  decodeDbcPoolConfig,
  decodeDbcVirtualPool,
  decodeToken2022Account,
  deriveDammV2PositionAccounts,
  pendingDammV2PositionFees,
  TOKEN_2022_PROGRAM,
} from '../meteora';
import { isVerifiedOfficialGate, type OfficialTradeGate } from '../trade/gate';
import { createAssociatedTokenAccountIdempotentInstruction, traderTokenAccounts } from '../trade/transaction';
import type { CreatorSigner } from '../wallet/wallet';
import { GRADUATION_ACTION_MAX_AGE_MS } from './constants';
import type { GraduationEnvironment } from './migrate';
import {
  checkWritableSet,
  classifyGraduationFailure,
  compileVersion0,
  decodeMessage,
  GraduationError,
  fail,
  rpc,
  walletSignAndSendOnce,
  waitForOutcome,
  refreshBuilt,
  type BuiltTransaction,
  type GraduationFailureCode,
} from './tx';

export type ClaimTarget = Readonly<{ kind: 'damm-position'; position: Address; nftAccount?: Address }> | Readonly<{ kind: 'dbc-creator' }> | Readonly<{ kind: 'dbc-partner' }>;

export type ClaimIntent = Readonly<{
  kind: ClaimTarget['kind'];
  claimer: Address;
  baseMint: Address;
  pool: Address;
  config: Address;
  position: Address | null;
  positionNftMint: Address | null;
  positionNftAccount: Address | null;
  tokenAVault: Address;
  tokenBVault: Address;
  baseAccount: Address;
  zecAccount: Address;
  createBaseAccount: boolean;
  createZecAccount: boolean;
  closeBaseAccount?: boolean;
  expectedBaseAtoms: bigint;
  expectedZecAtoms: bigint;
  blockhash: string;
  lastValidBlockHeight: bigint;
}>;

export type ClaimPreview = Readonly<{
  gate: OfficialTradeGate;
  intent: ClaimIntent;
  tx: BuiltTransaction;
  lockedLiquidityBefore: bigint | null;
  simulation: Readonly<{ unitsConsumed: bigint | null }>;
  networkFeeLamports: bigint | null;
  summary: Readonly<{ environment: string; kind: ClaimTarget['kind']; claimer: Address; destination: Address; zecAtoms: bigint; baseAtoms: bigint; createsTokenAccounts: number; temporaryTokenAccounts: number; instructions: readonly string[] }>;
  preparedAtMs: number;
}>;

const verifiedPreviews = new WeakSet<object>();

export function closeTokenAccountInstruction(params: Readonly<{ account: Address; destination: Address; owner: Address }>): Instruction {
  return {
    programAddress: SPL_TOKEN_PROGRAM,
    accounts: [
      { address: params.account, role: AccountRole.WRITABLE },
      { address: params.destination, role: AccountRole.WRITABLE },
      { address: params.owner, role: AccountRole.READONLY_SIGNER },
    ],
    data: Uint8Array.of(SPL_TOKEN_CLOSE_ACCOUNT),
  };
}
const SPL_TOKEN_CLOSE_ACCOUNT = 9;

export function isCloseOwnTokenAccount(ix: Readonly<{ program: Address; accounts: readonly Address[]; data: Uint8Array }> | undefined, account: Address, claimer: Address): boolean {
  return ix !== undefined && ix.program === SPL_TOKEN_PROGRAM && ix.data.length === 1 && ix.data[0] === SPL_TOKEN_CLOSE_ACCOUNT && ix.accounts.length === 3 && ix.accounts[0] === account && ix.accounts[1] === claimer && ix.accounts[2] === claimer;
}

const claimInstructionIndex = (intent: Pick<ClaimIntent, 'createBaseAccount' | 'createZecAccount'>) => Number(intent.createBaseAccount) + Number(intent.createZecAccount);

function tokenAccountExists(snapshot: AccountSnapshot, mint: Address, owner: Address): boolean {
  if (snapshot.account === null) return false;
  const decoded = decodeTokenAccount(snapshot);
  if (decoded === null || decoded.mint !== mint || decoded.owner !== owner) throw fail('invalid-token-account', { account: snapshot.address });
  return true;
}

export type ClaimState = Readonly<{
  intentBase: Omit<ClaimIntent, 'blockhash' | 'lastValidBlockHeight' | 'closeBaseAccount'>;
  claim: Instruction;
  lockedLiquidity: bigint | null;
  contextSlot: bigint;
}>;

export async function findHeldNftAccount(env: GraduationEnvironment, nftMint: Address, claimer: Address, hint?: Address): Promise<Address> {
  const original = deriveDammV2PositionAccounts(nftMint).positionNftAccount;
  const associated = await associatedTokenAddress(claimer, nftMint, TOKEN_2022_PROGRAM);
  const choices = [...new Set([...(hint ? [hint] : []), original, associated])];
  const snapshots = await rpc(() => env.readChain.getAccounts(choices));
  for (const s of snapshots) {
    const holder = decodeToken2022Account(s);
    if (holder !== null && holder.mint === nftMint && holder.amount === 1n && holder.owner === claimer) return s.address;
  }
  throw fail('not-claim-authority');
}

export async function readClaimState(env: GraduationEnvironment, gate: OfficialTradeGate, target: ClaimTarget, claimer: Address): Promise<ClaimState> {
  const accounts = await traderTokenAccounts(claimer, gate.baseMint);
  if (target.kind === 'damm-position') {
    const dammPool = await deriveOfficialDammV2PoolAddress(gate.baseMint);
    const [position, pool] = await rpc(() => env.readChain.getAccounts([target.position, dammPool]));
    if (pool!.account === null) throw fail('not-graduated');
    const official = await validateOfficialDammV2Pool(pool!, { expectedBaseMint: gate.baseMint });
    if (!official.official) throw fail('position-not-official', { failures: official.failures });
    const decoded = decodeDammV2Position(position!);
    if (!decoded.ok || decoded.state.pool !== dammPool) throw fail('position-not-official', { failures: [decoded.ok ? 'position-for-other-pool' : `position-${decoded.failure}`] });
    const nftAccount = await findHeldNftAccount(env, decoded.state.nftMint, claimer, target.nftAccount);
    const [base, zec] = await rpc(() => env.readChain.getAccounts([accounts.token, accounts.zec]));
    const pending = pendingDammV2PositionFees(pool!.account.data, position!.account!.data);
    if (pending.feeA === 0n && pending.feeB === 0n) throw fail('nothing-to-claim');
    const createBaseAccount = !tokenAccountExists(base!, gate.baseMint, claimer);
    const createZecAccount = !tokenAccountExists(zec!, WRAPPED_ZEC_MINT, claimer);
    const intentBase = {
      kind: target.kind,
      claimer,
      baseMint: gate.baseMint,
      pool: dammPool,
      config: gate.config,
      position: target.position,
      positionNftMint: decoded.state.nftMint,
      positionNftAccount: nftAccount,
      tokenAVault: official.pool.tokenAVault,
      tokenBVault: official.pool.tokenBVault,
      baseAccount: accounts.token,
      zecAccount: accounts.zec,
      createBaseAccount,
      createZecAccount,
      expectedBaseAtoms: pending.feeA,
      expectedZecAtoms: pending.feeB,
    };
    const claim = await buildDammV2ClaimPositionFeeInstruction({
      owner: claimer,
      pool: dammPool,
      position: target.position,
      positionNftAccount: nftAccount,
      tokenAAccount: accounts.token,
      tokenBAccount: accounts.zec,
      tokenAVault: official.pool.tokenAVault,
      tokenBVault: official.pool.tokenBVault,
      tokenAMint: gate.baseMint,
      tokenBMint: WRAPPED_ZEC_MINT,
    });
    return { intentBase, claim, lockedLiquidity: decoded.state.permanentLockedLiquidity, contextSlot: position!.contextSlot };
  }

  const [pool, config, base, zec] = await rpc(() => env.readChain.getAccounts([gate.pool, gate.config, accounts.token, accounts.zec]));
  const decodedPool = decodeDbcVirtualPool(pool!);
  const decodedConfig = decodeDbcPoolConfig(config!);
  if (!decodedPool.ok || !decodedConfig.ok || decodedPool.state.baseMint !== gate.baseMint || decodedPool.state.config !== gate.config) throw fail('pool-not-official', { failures: ['pool-unreadable'] });
  const authority = target.kind === 'dbc-creator' ? decodedPool.state.creator : decodedConfig.state.feeClaimer;
  if (authority !== claimer) throw fail('not-claim-authority');
  const accounting = decodeDbcPoolAccounting(pool!.account!.data, config!.account!.data);
  const baseAtoms = target.kind === 'dbc-creator' ? accounting.creatorBaseFee : accounting.partnerBaseFee;
  const zecAtoms = target.kind === 'dbc-creator' ? accounting.creatorQuoteFee : accounting.partnerQuoteFee;
  if (baseAtoms === 0n && zecAtoms === 0n) throw fail('nothing-to-claim');
  const createBaseAccount = !tokenAccountExists(base!, gate.baseMint, claimer);
  const createZecAccount = !tokenAccountExists(zec!, WRAPPED_ZEC_MINT, claimer);
  const params = { pool: gate.pool, poolData: pool!.account!.data, configData: config!.account!.data, claimer, baseAccount: accounts.token, quoteAccount: accounts.zec, maxBaseAmount: baseAtoms, maxQuoteAmount: zecAtoms };
  const claim = target.kind === 'dbc-creator' ? await buildDbcClaimCreatorTradingFeeInstruction(params) : await buildDbcClaimPartnerTradingFeeInstruction(params);
  return {
    intentBase: {
      kind: target.kind,
      claimer,
      baseMint: gate.baseMint,
      pool: gate.pool,
      config: gate.config,
      position: null,
      positionNftMint: null,
      positionNftAccount: null,
      tokenAVault: gate.baseVault,
      tokenBVault: gate.quoteVault,
      baseAccount: accounts.token,
      zecAccount: accounts.zec,
      createBaseAccount,
      createZecAccount,
      expectedBaseAtoms: baseAtoms,
      expectedZecAtoms: zecAtoms,
    },
    claim,
    lockedLiquidity: null,
    contextSlot: pool!.contextSlot,
  };
}

export async function prepareClaim(env: GraduationEnvironment, gate: OfficialTradeGate, target: ClaimTarget, claimer: Address): Promise<ClaimPreview> {
  if (!isVerifiedOfficialGate(gate)) throw fail('gate-not-verified');
  const state = await readClaimState(env, gate, target, claimer);
  const blockhash = await rpc(() => env.chain.getLatestBlockhash());
  const closeBaseAccount = state.intentBase.createBaseAccount && state.intentBase.expectedBaseAtoms === 0n;
  const intent: ClaimIntent = { ...state.intentBase, closeBaseAccount, blockhash: blockhash.blockhash, lastValidBlockHeight: blockhash.lastValidBlockHeight };
  const instructions: Instruction[] = [
    ...walletComputeBudget(claimComputeUnits(1)),
    ...(intent.createBaseAccount ? [createAssociatedTokenAccountIdempotentInstruction({ payer: claimer, owner: claimer, mint: gate.baseMint, account: intent.baseAccount })] : []),
    ...(intent.createZecAccount ? [createAssociatedTokenAccountIdempotentInstruction({ payer: claimer, owner: claimer, mint: WRAPPED_ZEC_MINT, account: intent.zecAccount })] : []),
    state.claim,
    ...(closeBaseAccount ? [closeTokenAccountInstruction({ account: intent.baseAccount, destination: claimer, owner: claimer })] : []),
  ];
  let tx: BuiltTransaction;
  try {
    tx = compileVersion0(claimer, blockhash, instructions);
  } catch (error) {
    throw fail('transaction-invalid', { detail: error instanceof Error ? error.message : String(error) });
  }
  const failures = validateClaimMessage(tx.messageBytes, intent);
  if (failures.length > 0) throw fail('transaction-invalid', { failures });
  const programIndex = WALLET_BUDGET_INSTRUCTIONS + claimInstructionIndex(intent);
  const simulation = await rpc(() => env.graduation.simulateWithAccounts(tx.wireBase64, [claimer]));
  if (simulation.err !== null) {
    const code = classifyGraduationFailure(simulation.err, simulation.logs, programIndex);
    throw fail(code, { simulation: { err: simulation.err, logs: simulation.logs.slice(-12) } }, `Simulation failed: ${code}`);
  }
  let binary = '';
  for (const b of tx.messageBytes) binary += String.fromCharCode(b);
  const networkFee = await rpc(() => env.graduation.getFeeForMessage(btoa(binary))).catch(() => null);
  const label = target.kind === 'damm-position' ? 'Meteora DAMM v2 claim_position_fee' : target.kind === 'dbc-creator' ? 'Meteora DBC claim_creator_trading_fee' : 'Meteora DBC claim_trading_fee (partner)';
  const preview: ClaimPreview = Object.freeze({
    gate,
    intent,
    tx,
    lockedLiquidityBefore: state.lockedLiquidity,
    simulation: { unitsConsumed: simulation.unitsConsumed },
    networkFeeLamports: networkFee,
    summary: {
      environment: env.label,
      kind: target.kind,
      claimer,
      destination: intent.zecAccount,
      zecAtoms: intent.expectedZecAtoms,
      baseAtoms: intent.expectedBaseAtoms,
      createsTokenAccounts: Number(intent.createBaseAccount && !closeBaseAccount) + Number(intent.createZecAccount),
      temporaryTokenAccounts: Number(closeBaseAccount),
      instructions: [
        ...(intent.createBaseAccount
          ? [
              closeBaseAccount
                ? 'Associated Token Account: open a launched-token account owned by your wallet for this claim only (the program requires it even though no token fees are paid; it is closed again below and its rent comes back)'
                : 'Associated Token Account: create your token account (rent in SOL)',
            ]
          : []),
        ...(intent.createZecAccount ? ['Associated Token Account: create your wrapped ZEC account (rent in SOL)'] : []),
        `${label}: pay accrued fees only to your own token accounts; no principal liquidity moves`,
        ...(closeBaseAccount ? ['Token program CloseAccount: close the empty launched-token account opened above; its rent returns to your wallet'] : []),
      ],
    },
    preparedAtMs: (env.now ?? Date.now)(),
  });
  verifiedPreviews.add(preview);
  return preview;
}

export function validateClaimMessage(messageBytes: Uint8Array, intent: ClaimIntent): readonly string[] {
  const message = decodeMessage(messageBytes);
  if (message === null) return ['message-undecodable'];
  const failures: string[] = [];
  if (message.lookups > 0) failures.push('address-table-lookups-present');
  if (new Set(message.keys).size !== message.keys.length) failures.push('duplicate-static-account');
  if (message.numSigners !== 1 || message.numReadonlySigners !== 0 || message.keys[0] !== intent.claimer) failures.push('claimer-not-sole-signer-and-fee-payer');
  if (message.lifetimeToken !== intent.blockhash) failures.push('wrong-blockhash');
  const budget = splitWalletComputeBudget(message.instructions, claimComputeUnits(1));
  failures.push(...budget.failures);
  const instructions = budget.rest;
  const ataCount = claimInstructionIndex(intent);
  const closes = intent.closeBaseAccount === true;
  if (closes && !(intent.createBaseAccount && intent.expectedBaseAtoms === 0n)) failures.push('close-not-allowed');
  if (instructions.length !== ataCount + 1 + Number(closes)) failures.push(`unexpected-instruction-count:${instructions.length}`);
  if (closes && !isCloseOwnTokenAccount(instructions[ataCount + 1], intent.baseAccount, intent.claimer)) failures.push('close-account-instruction');
  const atas = [...(intent.createBaseAccount ? [[intent.baseAccount, intent.baseMint]] : []), ...(intent.createZecAccount ? [[intent.zecAccount, WRAPPED_ZEC_MINT]] : [])] as [Address, Address][];
  atas.forEach(([account, mint], i) => {
    const ix = instructions[i];
    const a = ix?.accounts ?? [];
    if (ix?.program !== ASSOCIATED_TOKEN_PROGRAM || ix.data.length !== 1 || ix.data[0] !== 1) failures.push(`token-account-instruction:${i}`);
    else if (a.length !== 6 || a[0] !== intent.claimer || a[1] !== account || a[2] !== intent.claimer || a[3] !== mint || a[5] !== SPL_TOKEN_PROGRAM) failures.push(`token-account-instruction-accounts:${i}`);
  });
  const claim = instructions[ataCount];
  if (claim === undefined) return [...failures, 'claim-missing'];
  const writable = new Set<Address>([intent.claimer, intent.baseAccount, intent.zecAccount]);
  const checked = claimInstructionFailures(claim, intent);
  if (!checked.decoded) return [...failures, ...checked.failures];
  failures.push(...checked.failures);
  for (const w of checked.writable) writable.add(w);
  failures.push(...checkWritableSet(message, writable));
  return [...new Set(failures)];
}

export type ClaimInstructionIntent = Pick<
  ClaimIntent,
  'kind' | 'claimer' | 'baseMint' | 'pool' | 'config' | 'position' | 'positionNftMint' | 'positionNftAccount' | 'tokenAVault' | 'tokenBVault' | 'baseAccount' | 'zecAccount' | 'expectedBaseAtoms' | 'expectedZecAtoms'
>;

export function claimInstructionFailures(
  claim: Readonly<{ program: Address; accounts: readonly Address[]; data: Uint8Array }>,
  intent: ClaimInstructionIntent,
): Readonly<{ decoded: boolean; failures: readonly string[]; writable: readonly Address[] }> {
  const failures: string[] = [];
  if (intent.kind === 'damm-position') {
    const d = decodeDammV2ClaimPositionFeeInstruction(claim.program, claim.accounts, claim.data);
    if (d === null) return { decoded: false, failures: ['damm-claim-missing'], writable: [] };
    const expected: Record<string, Address> = {
      pool_authority: DAMM_V2_POOL_AUTHORITY,
      pool: intent.pool,
      position: intent.position!,
      token_a_account: intent.baseAccount,
      token_b_account: intent.zecAccount,
      token_a_vault: intent.tokenAVault,
      token_b_vault: intent.tokenBVault,
      token_a_mint: intent.baseMint,
      token_b_mint: WRAPPED_ZEC_MINT,
      position_nft_account: intent.positionNftAccount!,
      signer: intent.claimer,
      token_a_program: SPL_TOKEN_PROGRAM,
      token_b_program: SPL_TOKEN_PROGRAM,
      event_authority: DAMM_V2_EVENT_AUTHORITY,
      program: DAMM_V2_PROGRAM,
    };
    for (const [name, address] of Object.entries(expected)) if (d.accounts[name] !== address) failures.push(`claim-account:${name}`);
    if (d.remainingAccounts.length > 0) failures.push('claim-remaining-accounts');
    const derived = intent.positionNftMint === null ? null : deriveDammV2PositionAccounts(intent.positionNftMint);
    if (derived === null || derived.position !== intent.position || intent.positionNftAccount === null) failures.push('claim-position-not-derived-from-nft-mint');
    return { decoded: true, failures, writable: [intent.position!, intent.tokenAVault, intent.tokenBVault] };
  }
  const d = decodeDbcClaimTradingFeeInstruction(claim.program, claim.accounts, claim.data);
  if (d === null || d.kind !== (intent.kind === 'dbc-creator' ? 'creator' : 'partner')) return { decoded: false, failures: ['dbc-claim-missing'], writable: [] };
  const expected: Record<string, Address> = {
    pool_authority: DBC_POOL_AUTHORITY,
    pool: intent.pool,
    token_a_account: intent.baseAccount,
    token_b_account: intent.zecAccount,
    base_vault: intent.tokenAVault,
    quote_vault: intent.tokenBVault,
    base_mint: intent.baseMint,
    quote_mint: WRAPPED_ZEC_MINT,
    [d.kind === 'creator' ? 'creator' : 'fee_claimer']: intent.claimer,
    token_base_program: SPL_TOKEN_PROGRAM,
    token_quote_program: SPL_TOKEN_PROGRAM,
    event_authority: DBC_EVENT_AUTHORITY,
    program: DBC_PROGRAM,
    ...(d.kind === 'partner' ? { config: intent.config } : {}),
  };
  for (const [name, address] of Object.entries(expected)) if (d.accounts[name] !== address) failures.push(`claim-account:${name}`);
  if (d.remainingAccounts.length > 0) failures.push('claim-remaining-accounts');
  if (d.maxBaseAmount !== intent.expectedBaseAtoms || d.maxQuoteAmount !== intent.expectedZecAtoms) failures.push('claim-amounts-mismatch');
  return { decoded: true, failures, writable: [intent.pool, intent.tokenAVault, intent.tokenBVault] };
}

export type SubmittedClaim = Readonly<{ signature: Signature; lastValidBlockHeight: bigint;  blockhash?: string; sendUncertain?: string;  walletAdded?: readonly number[] }>;

const submittedPreviews = new WeakSet<object>();
const NOTHING_SENT_CODES: ReadonlySet<GraduationFailureCode> = new Set(['wallet-rejected', 'wallet-invalid-transaction', 'wallet-modified-transaction', 'wallet-signature-invalid']);

export async function signAndSubmitClaim(env: GraduationEnvironment, preview: ClaimPreview, signer: Pick<CreatorSigner, 'address' | 'signTransaction'>): Promise<SubmittedClaim> {
  if (!verifiedPreviews.has(preview) || !isVerifiedOfficialGate(preview.gate)) throw fail('transaction-invalid', { failures: ['preview-not-prepared-by-flow'] });
  if (submittedPreviews.has(preview)) throw fail('already-submitted');
  submittedPreviews.add(preview);
  let refreshed: Awaited<ReturnType<typeof refreshBuilt<ClaimIntent>>>;
  try {
    if (signer.address !== preview.intent.claimer) throw fail('wrong-wallet');
    if ((env.now ?? Date.now)() - preview.preparedAtMs > GRADUATION_ACTION_MAX_AGE_MS) throw fail('review-expired');
    const failures = validateClaimMessage(preview.tx.messageBytes, preview.intent);
    if (failures.length > 0) throw fail('transaction-invalid', { failures });
    refreshed = await refreshBuilt(env.chain, preview.tx, preview.intent, validateClaimMessage);
  } catch (error) {
    submittedPreviews.delete(preview);
    throw error;
  }
  let sent;
  try {
    sent = await walletSignAndSendOnce(env.chain, refreshed.tx, signer, [], (err, logs) => classifyGraduationFailure(err, logs, WALLET_BUDGET_INSTRUCTIONS + claimInstructionIndex(preview.intent)), refreshed.intent.lastValidBlockHeight);
  } catch (error) {
    if (error instanceof GraduationError && NOTHING_SENT_CODES.has(error.code)) submittedPreviews.delete(preview);
    throw error;
  }
  return { signature: sent.signature, lastValidBlockHeight: refreshed.intent.lastValidBlockHeight, blockhash: refreshed.intent.blockhash, ...(sent.sendUncertain ? { sendUncertain: sent.sendUncertain } : {}), ...(sent.walletAdded ? { walletAdded: sent.walletAdded } : {}) };
}

export type ClaimResult =
  | Readonly<{ status: 'success'; signature: Signature; slot: bigint; claimedZecAtoms: bigint; claimedBaseAtoms: bigint; lockedLiquidityAfter: bigint | null }>
  | Readonly<{ status: 'failed'; signature: Signature; code: GraduationFailureCode }>
  | Readonly<{ status: 'expired'; signature: Signature }>
  | Readonly<{ status: 'unknown'; signature: Signature; message: string }>;

export async function confirmClaim(env: GraduationEnvironment, preview: ClaimPreview, submitted: SubmittedClaim, options: Readonly<{ timeoutMs?: number; pollMs?: number }> = {}): Promise<ClaimResult> {
  const outcome = await waitForOutcome(env.chain, submitted.signature, submitted.lastValidBlockHeight, { ...options, now: env.now, signedBlockhash: submitted.blockhash, expected: { feePayer: preview.intent.claimer, blockhash: submitted.blockhash ?? preview.intent.blockhash } });
  if (outcome.status === 'unknown') return { status: 'unknown', signature: submitted.signature, message: outcome.message };
  if (outcome.status === 'expired') return { status: 'expired', signature: submitted.signature };
  if (outcome.status === 'failed') return { status: 'failed', signature: submitted.signature, code: classifyGraduationFailure(outcome.err, outcome.logs, WALLET_BUDGET_INSTRUCTIONS + claimInstructionIndex(preview.intent), submitted.walletAdded) };
  const tx = outcome.tx;
  if (tx.feePayer !== preview.intent.claimer || tx.recentBlockhash !== (submitted.blockhash ?? preview.intent.blockhash)) return { status: 'unknown', signature: submitted.signature, message: 'The finalized transaction does not match the submitted claim.' };
  const delta = (account: Address) => (tx.postTokenBalances.find((b) => b.account === account)?.amount ?? 0n) - (tx.preTokenBalances.find((b) => b.account === account)?.amount ?? 0n);
  let lockedLiquidityAfter: bigint | null = null;
  if (preview.intent.position !== null) {
    const [position] = await rpc(() => env.readChain.getAccounts([preview.intent.position!]));
    const decoded = decodeDammV2Position(position!);
    lockedLiquidityAfter = decoded.ok ? decoded.state.permanentLockedLiquidity : null;
  }
  return { status: 'success', signature: submitted.signature, slot: tx.slot, claimedZecAtoms: delta(preview.intent.zecAccount), claimedBaseAtoms: delta(preview.intent.baseAccount), lockedLiquidityAfter };
}
