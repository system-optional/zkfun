import { generateKeyPair, getAddressFromPublicKey, type Address, type Signature } from '@solana/kit';

import { DAMM_V2_CUSTOMIZABLE_CONFIG, DAMM_V2_PROGRAM, DBC_POOL_AUTHORITY, DBC_PROGRAM, SPL_TOKEN_PROGRAM, WRAPPED_ZEC_MINT } from '../chain/constants';
import { deriveOfficialDammV2PoolAddress, validateOfficialDammV2Config } from '../chain/official';
import { WALLET_BUDGET_INSTRUCTIONS, splitWalletComputeBudget, walletComputeBudget } from '../chain/compute-budget';
import {
  DBC_MIGRATE_DAMM_V2_ACCOUNTS,
  DBC_MIGRATION_METADATA_PLACEHOLDER,
  TOKEN_2022_PROGRAM,
  buildDbcMigrateDammV2Instruction,
  decodeDbcMigrateDammV2Instruction,
  deriveDammV2MigrationAddresses,
} from '../meteora';
import { checkOfficialPoolState, isVerifiedOfficialGate, type OfficialTradeGate, type TradeEnvironment } from '../trade/gate';
import type { CreatorSigner } from '../wallet/wallet';
import { GRADUATION_ACTION_MAX_AGE_MS, MIGRATION_COMPUTE_UNIT_LIMIT } from './constants';
import type { GraduationChain } from './rpc';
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
import { readGraduationStatus, type GraduationStatus } from './verify';

export type GraduationEnvironment = TradeEnvironment & Readonly<{ graduation: GraduationChain }>;

const SYSTEM_PROGRAM = '11111111111111111111111111111111' as Address;

export type MigrationIntent = Readonly<{
  payer: Address;
  dbcPool: Address;
  dbcConfig: Address;
  baseMint: Address;
  baseVault: Address;
  quoteVault: Address;
  dammPool: Address;
  firstPositionNftMint: Address;
  secondPositionNftMint: Address;
  computeUnitLimit: number;
  blockhash: string;
  lastValidBlockHeight: bigint;
}>;

export type MigrationPreview = Readonly<{
  gate: OfficialTradeGate;
  intent: MigrationIntent;
  tx: BuiltTransaction;
  positionNftKeys: readonly [CryptoKeyPair, CryptoKeyPair];
  estimate: Readonly<{
    payerLamports: bigint;
    simulatedPayerLamportsAfter: bigint | null;
    simulatedCostLamports: bigint | null;
    networkFeeLamports: bigint | null;
    unitsConsumed: bigint | null;
  }>;
  summary: Readonly<{
    environment: string;
    payer: Address;
    dbcPool: Address;
    dammPool: Address;
    dammConfig: Address;
    thresholdAtoms: bigint;
    quoteReserveAtoms: bigint;
    instructions: readonly string[];
    transactionBytes: number;
  }>;
  contextSlot: bigint;
  preparedAtMs: number;
}>;

const verifiedPreviews = new WeakSet<object>();

async function readMigratableState(env: GraduationEnvironment, gate: OfficialTradeGate, payer: Address | null) {
  if (env.policy === null) throw fail('policy-unavailable');
  const dammPool = await deriveOfficialDammV2PoolAddress(gate.baseMint);
  const [pool, config, quoteVault, baseVault, mint, damm, dammConfig, payerAccount] = await rpc(() =>
    env.readChain.getAccounts([gate.pool, gate.config, gate.quoteVault, gate.baseVault, gate.baseMint, dammPool, DAMM_V2_CUSTOMIZABLE_CONFIG, ...(payer === null ? [] : [payer])]),
  );
  const state = checkOfficialPoolState(
    { pool: pool!, config: config!, quoteVault: quoteVault!, baseVault: baseVault!, mint: mint! },
    { baseMint: gate.baseMint, registry: env.policy.registry, thresholdAtoms: gate.thresholdAtoms },
  );
  if (!state.ok) throw fail('pool-not-official', { failures: state.failures });
  if (state.pool.config !== gate.config) throw fail('pool-not-official', { failures: ['gate-binding-changed'] });
  if (state.trading === 'active') throw fail('curve-not-complete', { quoteReserve: state.pool.quoteReserve, threshold: gate.thresholdAtoms });
  if (state.trading === 'migrated') throw fail('already-migrated');
  if (state.pool.migrationProgress !== 'locked-vesting') throw fail('curve-not-complete', { migrationProgress: state.pool.migrationProgress });
  if (damm!.account !== null) throw fail('damm-pool-exists', { dammPool });
  const configResult = validateOfficialDammV2Config(dammConfig!);
  if (!configResult.official) throw fail('damm-config-not-official', { failures: configResult.failures });
  return { dammPool, pool: pool!, config: config!, state, payerLamports: payerAccount?.account?.lamports ?? 0n };
}

export async function prepareMigration(env: GraduationEnvironment, gate: OfficialTradeGate, payer: Address): Promise<MigrationPreview> {
  if (!isVerifiedOfficialGate(gate)) throw fail('gate-not-verified');
  const read = await readMigratableState(env, gate, payer);
  const positionNftKeys = [await generateKeyPair(), await generateKeyPair()] as const;
  const [firstPositionNftMint, secondPositionNftMint] = await Promise.all(positionNftKeys.map((k) => getAddressFromPublicKey(k.publicKey)));
  const blockhash = await rpc(() => env.chain.getLatestBlockhash());
  const intent: MigrationIntent = {
    payer,
    dbcPool: gate.pool,
    dbcConfig: gate.config,
    baseMint: gate.baseMint,
    baseVault: gate.baseVault,
    quoteVault: gate.quoteVault,
    dammPool: read.dammPool,
    firstPositionNftMint: firstPositionNftMint!,
    secondPositionNftMint: secondPositionNftMint!,
    computeUnitLimit: MIGRATION_COMPUTE_UNIT_LIMIT,
    blockhash: blockhash.blockhash,
    lastValidBlockHeight: blockhash.lastValidBlockHeight,
  };
  let tx: BuiltTransaction;
  try {
    const migrate = await buildDbcMigrateDammV2Instruction({
      dbcPool: gate.pool,
      poolData: read.pool.account!.data,
      configData: read.config.account!.data,
      dbcConfig: gate.config,
      dammConfig: DAMM_V2_CUSTOMIZABLE_CONFIG,
      payer,
      firstPositionNftMint: intent.firstPositionNftMint,
      secondPositionNftMint: intent.secondPositionNftMint,
    });
    tx = compileVersion0(payer, blockhash, [...walletComputeBudget(MIGRATION_COMPUTE_UNIT_LIMIT), migrate]);
  } catch (error) {
    throw fail('transaction-invalid', { detail: error instanceof Error ? error.message : String(error) });
  }
  const failures = validateMigrationMessage(tx.messageBytes, intent);
  if (failures.length > 0) throw fail('transaction-invalid', { failures });

  const simulation = await rpc(() => env.graduation.simulateWithAccounts(tx.wireBase64, [payer]));
  if (simulation.err !== null) {
    const code = classifyGraduationFailure(simulation.err, simulation.logs, WALLET_BUDGET_INSTRUCTIONS);
    throw fail(code, { simulation: { err: simulation.err, logs: simulation.logs.slice(-12) } }, `Simulation failed: ${code}`);
  }
  const networkFee = await rpc(() => env.graduation.getFeeForMessage(base64(tx.messageBytes))).catch(() => null);
  const after = simulation.lamports[0] ?? null;
  const preview: MigrationPreview = Object.freeze({
    gate,
    intent,
    tx,
    positionNftKeys,
    estimate: {
      payerLamports: read.payerLamports,
      simulatedPayerLamportsAfter: after,
      simulatedCostLamports: after === null ? null : read.payerLamports - after,
      networkFeeLamports: networkFee,
      unitsConsumed: simulation.unitsConsumed,
    },
    summary: {
      environment: env.label,
      payer,
      dbcPool: gate.pool,
      dammPool: read.dammPool,
      dammConfig: DAMM_V2_CUSTOMIZABLE_CONFIG,
      thresholdAtoms: gate.thresholdAtoms,
      quoteReserveAtoms: read.state.pool.quoteReserve,
      instructions: [
        `Compute budget: request ${MIGRATION_COMPUTE_UNIT_LIMIT} compute units`,
        `Meteora DBC migration_damm_v2: pool ${gate.pool} -> DAMM v2 pool ${read.dammPool} through config ${DAMM_V2_CUSTOMIZABLE_CONFIG}; creates two permanently locked positions for the creator (80%) and zkfun (20%); the caller receives nothing`,
      ],
      transactionBytes: tx.sizeBytes,
    },
    contextSlot: read.pool.contextSlot,
    preparedAtMs: (env.now ?? Date.now)(),
  });
  verifiedPreviews.add(preview);
  return preview;
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function validateMigrationMessage(messageBytes: Uint8Array, intent: MigrationIntent): readonly string[] {
  const message = decodeMessage(messageBytes);
  if (message === null) return ['message-undecodable'];
  const failures: string[] = [];
  if (message.lookups > 0) failures.push('address-table-lookups-present');
  if (new Set(message.keys).size !== message.keys.length) failures.push('duplicate-static-account');
  const signers = message.keys.slice(0, message.numSigners);
  const expectedSigners = [intent.payer, intent.firstPositionNftMint, intent.secondPositionNftMint];
  if (message.keys[0] !== intent.payer || message.numSigners !== 3 || message.numReadonlySigners !== 0 || expectedSigners.some((s) => !signers.includes(s))) {
    failures.push('signers-not-payer-and-position-nft-mints');
  }
  if (message.lifetimeToken !== intent.blockhash) failures.push('wrong-blockhash');
  if (intent.firstPositionNftMint === intent.secondPositionNftMint) failures.push('position-nft-mints-not-distinct');

  if (message.instructions.length !== 3) failures.push(`unexpected-instruction-count:${message.instructions.length}`);
  const budget = splitWalletComputeBudget(message.instructions, intent.computeUnitLimit);
  failures.push(...budget.failures);
  const [migrate] = budget.rest;

  const decoded = migrate ? decodeDbcMigrateDammV2Instruction(migrate.program, migrate.accounts, migrate.data) : null;
  if (decoded === null) return [...failures, 'dbc-migration-missing'];
  const derived = deriveDammV2MigrationAddresses({
    dbcPool: intent.dbcPool,
    dammConfig: DAMM_V2_CUSTOMIZABLE_CONFIG,
    baseMint: intent.baseMint,
    quoteMint: WRAPPED_ZEC_MINT,
    firstPositionNftMint: intent.firstPositionNftMint,
    secondPositionNftMint: intent.secondPositionNftMint,
  });
  if (derived.dammPool !== intent.dammPool) failures.push('intent-damm-pool-not-derived');
  const expected: Record<string, Address> = {
    virtual_pool: intent.dbcPool,
    migration_metadata: DBC_MIGRATION_METADATA_PLACEHOLDER,
    config: intent.dbcConfig,
    pool_authority: DBC_POOL_AUTHORITY,
    pool: derived.dammPool,
    first_position_nft_mint: intent.firstPositionNftMint,
    first_position_nft_account: derived.firstPositionNftAccount,
    first_position: derived.firstPosition,
    second_position_nft_mint: intent.secondPositionNftMint,
    second_position_nft_account: derived.secondPositionNftAccount,
    second_position: derived.secondPosition,
    damm_pool_authority: derived.dammPoolAuthority,
    amm_program: DAMM_V2_PROGRAM,
    base_mint: intent.baseMint,
    quote_mint: WRAPPED_ZEC_MINT,
    token_a_vault: derived.tokenAVault,
    token_b_vault: derived.tokenBVault,
    base_vault: intent.baseVault,
    quote_vault: intent.quoteVault,
    payer: intent.payer,
    token_base_program: SPL_TOKEN_PROGRAM,
    token_quote_program: SPL_TOKEN_PROGRAM,
    token_2022_program: TOKEN_2022_PROGRAM,
    damm_event_authority: derived.dammEventAuthority,
    system_program: SYSTEM_PROGRAM,
  };
  if (Object.keys(expected).length !== DBC_MIGRATE_DAMM_V2_ACCOUNTS.length) failures.push('migration-account-list-changed');
  for (const [name, address] of Object.entries(expected)) if (decoded.accounts[name] !== address) failures.push(`migration-account:${name}`);
  if (decoded.remainingAccounts.length !== 1 || decoded.remainingAccounts[0] !== DAMM_V2_CUSTOMIZABLE_CONFIG) failures.push('migration-damm-config');
  if (migrate!.program !== DBC_PROGRAM) failures.push('migration-program');

  const writable = new Set<Address>([
    intent.payer,
    intent.dbcPool,
    DBC_POOL_AUTHORITY,
    derived.dammPool,
    intent.firstPositionNftMint,
    derived.firstPositionNftAccount,
    derived.firstPosition,
    intent.secondPositionNftMint,
    derived.secondPositionNftAccount,
    derived.secondPosition,
    intent.baseMint,
    WRAPPED_ZEC_MINT,
    derived.tokenAVault,
    derived.tokenBVault,
    intent.baseVault,
    intent.quoteVault,
  ]);
  failures.push(...checkWritableSet(message, writable));
  return [...new Set(failures)];
}

export type SubmittedMigration = Readonly<{ signature: Signature; lastValidBlockHeight: bigint;  blockhash?: string; sendUncertain?: string;  walletAdded?: readonly number[] }>;

const submittedPreviews = new WeakSet<object>();
const NOTHING_SENT_CODES: ReadonlySet<GraduationFailureCode> = new Set(['wallet-rejected', 'wallet-invalid-transaction', 'wallet-modified-transaction', 'wallet-signature-invalid']);

export async function signAndSubmitMigration(env: GraduationEnvironment, preview: MigrationPreview, signer: Pick<CreatorSigner, 'address' | 'signTransaction'>): Promise<SubmittedMigration> {
  if (!verifiedPreviews.has(preview) || !isVerifiedOfficialGate(preview.gate)) throw fail('transaction-invalid', { failures: ['preview-not-prepared-by-flow'] });
  if (submittedPreviews.has(preview)) throw fail('already-submitted');
  submittedPreviews.add(preview);
  let refreshed: Awaited<ReturnType<typeof refreshBuilt<MigrationIntent>>>;
  try {
    if (signer.address !== preview.intent.payer) throw fail('wrong-wallet');
    if ((env.now ?? Date.now)() - preview.preparedAtMs > GRADUATION_ACTION_MAX_AGE_MS) throw fail('review-expired');
    await readMigratableState(env, preview.gate, null);
    const failures = validateMigrationMessage(preview.tx.messageBytes, preview.intent);
    if (failures.length > 0) throw fail('transaction-invalid', { failures });
    refreshed = await refreshBuilt(env.chain, preview.tx, preview.intent, validateMigrationMessage);
  } catch (error) {
    submittedPreviews.delete(preview);
    throw error;
  }
  let sent;
  try {
    sent = await walletSignAndSendOnce(env.chain, refreshed.tx, signer, preview.positionNftKeys, (err, logs) => classifyGraduationFailure(err, logs, WALLET_BUDGET_INSTRUCTIONS), refreshed.intent.lastValidBlockHeight);
  } catch (error) {
    if (error instanceof GraduationError && NOTHING_SENT_CODES.has(error.code)) submittedPreviews.delete(preview);
    throw error;
  }
  return { signature: sent.signature, lastValidBlockHeight: refreshed.intent.lastValidBlockHeight, blockhash: refreshed.intent.blockhash, ...(sent.sendUncertain ? { sendUncertain: sent.sendUncertain } : {}), ...(sent.walletAdded ? { walletAdded: sent.walletAdded } : {}) };
}

export type MigrationResult =
  | Readonly<{ status: 'success'; signature: Signature; slot: bigint; graduation: GraduationStatus }>
  | Readonly<{ status: 'already-migrated'; signature: Signature | null; graduation: GraduationStatus }>
  | Readonly<{ status: 'failed'; signature: Signature; code: GraduationFailureCode; graduation: GraduationStatus }>
  | Readonly<{ status: 'expired'; signature: Signature; graduation: GraduationStatus }>
  | Readonly<{ status: 'unknown'; signature: Signature; message: string }>;

export async function confirmMigration(env: GraduationEnvironment, preview: MigrationPreview, submitted: SubmittedMigration, options: Readonly<{ timeoutMs?: number; pollMs?: number }> = {}): Promise<MigrationResult> {
  const outcome = await waitForOutcome(env.chain, submitted.signature, submitted.lastValidBlockHeight, { ...options, now: env.now, signedBlockhash: submitted.blockhash, expected: { feePayer: preview.intent.payer, blockhash: submitted.blockhash ?? preview.intent.blockhash } });
  if (outcome.status === 'unknown') return { status: 'unknown', signature: submitted.signature, message: outcome.message };
  const graduation = await readGraduationStatus(env, preview.gate);
  if (outcome.status === 'success') return { status: 'success', signature: submitted.signature, slot: outcome.tx.slot, graduation };
  if (outcome.status === 'expired') {
    return graduation.phase === 'graduated' ? { status: 'already-migrated', signature: submitted.signature, graduation } : { status: 'expired', signature: submitted.signature, graduation };
  }
  const code = classifyGraduationFailure(outcome.err, outcome.logs, WALLET_BUDGET_INSTRUCTIONS, submitted.walletAdded);
  if (graduation.phase === 'graduated') return { status: 'already-migrated', signature: submitted.signature, graduation };
  return { status: 'failed', signature: submitted.signature, code, graduation };
}

export function migrationAvailable(status: GraduationStatus | null): boolean {
  return status?.phase === 'migration-pending' && !status.dammPoolExists && status.dammConfigOfficial && status.failures.length === 0;
}
