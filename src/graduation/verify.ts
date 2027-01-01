import type { Address, Signature } from '@solana/kit';

import { DAMM_V2_CUSTOMIZABLE_CONFIG, DAMM_V2_PROGRAM, DBC_POOL_AUTHORITY, SPL_TOKEN_PROGRAM, WRAPPED_ZEC_MINT } from '../chain/constants';
import type { ChainTransaction, LaunchChain } from '../chain/launch-rpc';
import { deriveOfficialDammV2PoolAddress, validateOfficialDammV2Config, validateOfficialDammV2Pool } from '../chain/official';
import { AllRpcProvidersFailed, RpcFailure } from '../chain/rpc';
import type { AccountSnapshot } from '../chain/types';
import {
  TOKEN_2022_PROGRAM,
  decodeDammV2MigrationCpis,
  decodeDammV2PoolAccounting,
  decodeDammV2Position,
  decodeDbcGraduationFacts,
  decodeDbcMigrateDammV2Instruction,
  decodeDbcPoolAccounting,
  decodeDbcPoolConfig,
  decodeDbcVirtualPool,
  decodeToken2022Account,
  deriveDammV2MigrationAddresses,
  pendingDammV2PositionFees,
  type DammV2MigrationCpis,
  type DammV2PoolAccounting,
  type DbcGraduationFacts,
  type DbcMigrationProgress,
} from '../meteora';
import { dbcTradingState, isVerifiedOfficialGate, type DbcTradingState, type OfficialTradeGate, type TradeEnvironment } from '../trade/gate';
import {
  CREATOR_FEE_RIGHT_PERCENT,
  MAX_ROUNDING_UNLOCKED_LIQUIDITY,
  MIGRATION_PROTOCOL_FEE_BPS,
  MIGRATION_SEARCH_MAX_FETCHES,
  MIGRATION_SEARCH_MAX_LISTING_PAGES,
  MIGRATION_SEARCH_PAGE_SIZE,
  SPLIT_TOLERANCE_PPM,
  ZKFUN_FEE_RIGHT_PERCENT,
} from './constants';

export type DbcCompletion = Readonly<{
  contextSlot: bigint;
  contextBlockTime: bigint;
  dbcPool: Address;
  dbcConfig: Address;
  trading: DbcTradingState;
  migrationProgress: DbcMigrationProgress;
  isMigrated: boolean;
  quoteReserveAtoms: bigint;
  thresholdAtoms: bigint;
  surplusAtoms: bigint;
  progressBps: bigint;
  finishCurveTimestamp: bigint | null;
  protocolMigrationFeeBps: number;
  poolCreator: Address;
  feeClaimer: Address;
  unclaimedFees: Readonly<{ creatorQuoteAtoms: bigint; creatorBaseAtoms: bigint; partnerQuoteAtoms: bigint; partnerBaseAtoms: bigint }>;
}>;

export type FeeRightPosition = Readonly<{
  role: 'creator' | 'zkfun';
  position: Address;
  nftMint: Address;
  nftAccount: Address;
  assignedOwner: Address | null;
  currentHolder: Address | null;
  migratedLiquidity: bigint;
  migratedLockedLiquidity: bigint;
  migratedUnlockedLiquidity: bigint;
  unlockedLiquidity: bigint;
  vestedLiquidity: bigint;
  permanentLockedLiquidity: bigint;
  totalLiquidity: bigint;
  maxWithdrawableUnlocked: Readonly<{ tokenAAtoms: bigint; tokenBAtoms: bigint }>;
  pendingFeeBAtoms: bigint;
  pendingFeeAAtoms: bigint;
  claimedFeeBAtoms: bigint;
  sharePpm: bigint;
}>;

export type MigrationAccounting = Readonly<{
  thresholdAtoms: bigint;
  protocolMigrationFeeBps: number;
  protocolMigrationQuoteFeeAtoms: bigint;
  protocolMigrationBaseFeeAtoms: bigint;
  quoteForLiquidityAtoms: bigint;
  dbcQuoteVaultOutAtoms: bigint;
  dbcBaseVaultOutAtoms: bigint;
  dammTokenAVaultAtoms: bigint;
  dammTokenBVaultAtoms: bigint;
  baseBurnedAtoms: bigint;
}>;

export type MigrationFacts = Readonly<{
  signature: Signature;
  slot: bigint;
  blockTime: bigint | null;
  payer: Address;
  accounting: MigrationAccounting;
  initialSqrtPrice: bigint | null;
}>;

export type GraduationEvidenceStatus = 'verified' | 'invalid' | 'unavailable';

export type GraduationEvidence = Readonly<{
  status: GraduationEvidenceStatus;
  failures: readonly string[];
  unavailable: readonly string[];
  contextSlot: bigint;
  dammPool: Address;
  dammConfig: Address;
  pool: DammV2PoolAccounting | null;
  migration: MigrationFacts | null;
  positions: Readonly<{ creator: FeeRightPosition; zkfun: FeeRightPosition }> | null;
  migratedLiquidity: bigint;
  lockedLiquidity: bigint;
  residueLiquidity: bigint;
  exactRawUnitLock: boolean;
  otherLiquidity: bigint;
}>;

export type GraduationBinding = Readonly<Pick<OfficialTradeGate, 'baseMint' | 'pool' | 'config' | 'creator' | 'baseVault' | 'quoteVault' | 'thresholdAtoms'>>;

export type GraduationStatus =
  | Readonly<{ phase: 'bonding'; dbc: DbcCompletion; dammPool: Address }>
  | Readonly<{ phase: 'migration-pending'; dbc: DbcCompletion; dammPool: Address; dammPoolExists: boolean; dammConfigOfficial: boolean; failures: readonly string[] }>
  | Readonly<{ phase: 'graduated'; dbc: DbcCompletion; dammPool: Address; evidence: GraduationEvidence }>
  | Readonly<{ phase: 'unavailable'; reason: 'gate-not-verified' | 'rpc-unavailable' | 'state-unreadable'; detail: string }>;

const isRpcFailure = (error: unknown) => error instanceof AllRpcProvidersFailed || error instanceof RpcFailure;

const verifiedStatuses = new WeakSet<object>();

export function isChainReadGraduationStatus(status: unknown): status is GraduationStatus {
  return typeof status === 'object' && status !== null && verifiedStatuses.has(status);
}

const branded = <T extends GraduationStatus>(status: T): T => {
  verifiedStatuses.add(status);
  return status;
};

export function maxWithdrawableForLiquidity(liquidity: bigint, sqrtMinPrice: bigint, sqrtMaxPrice: bigint): Readonly<{ tokenAAtoms: bigint; tokenBAtoms: bigint }> {
  if (liquidity === 0n) return { tokenAAtoms: 0n, tokenBAtoms: 0n };
  if (sqrtMaxPrice <= sqrtMinPrice || sqrtMinPrice === 0n) return { tokenAAtoms: liquidity, tokenBAtoms: liquidity };
  const delta = sqrtMaxPrice - sqrtMinPrice;
  return { tokenAAtoms: (liquidity * delta) / (sqrtMinPrice * sqrtMaxPrice), tokenBAtoms: (liquidity * delta) >> 128n };
}

const ppm = (part: bigint, total: bigint) => (total === 0n ? 0n : (part * 1_000_000n) / total);

export async function readGraduationStatus(env: TradeEnvironment, gate: OfficialTradeGate): Promise<GraduationStatus> {
  if (!isVerifiedOfficialGate(gate)) return { phase: 'unavailable', reason: 'gate-not-verified', detail: 'The launch has not passed official verification in this session.' };
  return readGraduationStatusForBinding(env, gate);
}

export async function readGraduationStatusForBinding(env: Pick<TradeEnvironment, 'readChain' | 'chain'> & Partial<Pick<TradeEnvironment, 'verificationCache' | 'policy'>>, gate: GraduationBinding): Promise<GraduationStatus> {
  try {
    const dammPool = await deriveOfficialDammV2PoolAddress(gate.baseMint);
    const [pool, config, damm, dammConfig] = await env.readChain.getAccounts([gate.pool, gate.config, dammPool, DAMM_V2_CUSTOMIZABLE_CONFIG]);
    const decodedPool = decodeDbcVirtualPool(pool!);
    const decodedConfig = decodeDbcPoolConfig(config!);
    if (!decodedPool.ok || !decodedConfig.ok || pool!.account === null || config!.account === null) {
      return { phase: 'unavailable', reason: 'state-unreadable', detail: 'The bonding-curve pool or its config could not be decoded at this read.' };
    }
    if (decodedPool.state.baseMint !== gate.baseMint || decodedPool.state.config !== gate.config) {
      return { phase: 'unavailable', reason: 'state-unreadable', detail: 'The pool read does not match the verified launch.' };
    }
    const facts = decodeDbcGraduationFacts(pool!.account.data, config!.account.data);
    const accounting = decodeDbcPoolAccounting(pool!.account.data, config!.account.data);
    const trading = dbcTradingState(decodedPool.state, gate.thresholdAtoms);
    const progress = gate.thresholdAtoms === 0n ? 0n : (facts.quoteReserve * 10_000n) / gate.thresholdAtoms;
    const dbc: DbcCompletion = {
      contextSlot: pool!.contextSlot,
      contextBlockTime: pool!.contextBlockTime,
      dbcPool: gate.pool,
      dbcConfig: gate.config,
      trading,
      migrationProgress: decodedPool.state.migrationProgress,
      isMigrated: decodedPool.state.isMigrated,
      quoteReserveAtoms: facts.quoteReserve,
      thresholdAtoms: gate.thresholdAtoms,
      surplusAtoms: facts.quoteReserve > gate.thresholdAtoms ? facts.quoteReserve - gate.thresholdAtoms : 0n,
      progressBps: progress > 10_000n ? 10_000n : progress,
      finishCurveTimestamp: facts.finishCurveTimestamp === 0n ? null : facts.finishCurveTimestamp,
      protocolMigrationFeeBps: facts.protocolLiquidityMigrationFeeBps,
      poolCreator: facts.creator,
      feeClaimer: decodedConfig.state.feeClaimer,
      unclaimedFees: { creatorQuoteAtoms: accounting.creatorQuoteFee, creatorBaseAtoms: accounting.creatorBaseFee, partnerQuoteAtoms: accounting.partnerQuoteFee, partnerBaseAtoms: accounting.partnerBaseFee },
    };
    if (trading === 'active') return branded({ phase: 'bonding', dbc, dammPool });
    if (trading === 'curve-complete') {
      const failures: string[] = [];
      if (damm!.account !== null) failures.push('damm-pool-exists-before-migration');
      const configOfficial = validateOfficialDammV2Config(dammConfig!).official;
      if (!configOfficial) failures.push('damm-config-not-official');
      return branded({ phase: 'migration-pending', dbc, dammPool, dammPoolExists: damm!.account !== null, dammConfigOfficial: configOfficial, failures });
    }
    const cache = env.verificationCache;
    const policySha = env.policy?.sha256 ?? 'no-policy';
    const migrationCache = cache ? { get: () => cache.migrationSignature(policySha, gate.pool), remember: (signature: Signature) => cache.rememberMigration(policySha, gate.pool, signature) } : undefined;
    const evidence = await verifyGraduation(env.chain, env.readChain, gate, { dbc, facts, damm: damm!, dammConfig: dammConfig!, dammPool }, migrationCache);
    return branded({ phase: 'graduated', dbc, dammPool, evidence });
  } catch (error) {
    if (isRpcFailure(error)) return { phase: 'unavailable', reason: 'rpc-unavailable', detail: error instanceof Error ? error.message : String(error) };
    throw error;
  }
}

type MigrationSearch =
  | Readonly<{ kind: 'found'; tx: ChainTransaction; accounts: Readonly<Record<string, Address>>; remaining: readonly Address[]; via: 'hint' | 'history' }>
  | Readonly<{ kind: 'not-found'; searched: number; listed: number; reason: 'history-exhausted' | 'listing-limit' | 'fetch-limit' }>;

export type MigrationSearchAnchor = Readonly<{
  finishCurveTimestamp: bigint | null;
  hint?: Signature | null;
}>;

const migrationIn = (tx: ChainTransaction, dbcPool: Address) => {
  for (const ix of [...tx.instructions, ...tx.innerInstructions.flatMap((g) => g.instructions)]) {
    const decoded = decodeDbcMigrateDammV2Instruction(ix.programAddress, ix.accounts, ix.data);
    if (decoded !== null && decoded.accounts.virtual_pool === dbcPool) return decoded;
  }
  return null;
};

export async function findMigrationTransaction(chain: LaunchChain, dbcPool: Address, anchor: MigrationSearchAnchor = { finishCurveTimestamp: null }): Promise<MigrationSearch> {
  let fetched = 0;
  if (anchor.hint) {
    const tx = await chain.getTransaction(anchor.hint);
    fetched++;
    const decoded = tx !== null && tx.err === null ? migrationIn(tx, dbcPool) : null;
    if (tx !== null && decoded !== null) return { kind: 'found', tx, accounts: decoded.accounts, remaining: decoded.remainingAccounts, via: 'hint' };
  }
  const finish = anchor.finishCurveTimestamp;
  const candidates: Signature[] = [];
  let before: Signature | undefined;
  let listed = 0;
  let reachedAnchor = false;
  for (let page = 0; page < MIGRATION_SEARCH_MAX_LISTING_PAGES; page++) {
    const signatures = await chain.getSignaturesForAddress(dbcPool, { limit: MIGRATION_SEARCH_PAGE_SIZE, ...(before ? { before } : {}) });
    listed += signatures.length;
    for (const info of signatures) {
      if (finish !== null && info.blockTime !== null && info.blockTime < finish) {
        reachedAnchor = true;
        break;
      }
      if (info.err !== null) continue;
      candidates.push(info.signature);
    }
    if (reachedAnchor || signatures.length < MIGRATION_SEARCH_PAGE_SIZE) {
      reachedAnchor = true;
      break;
    }
    before = signatures.at(-1)!.signature;
  }
  if (!reachedAnchor) return { kind: 'not-found', searched: fetched, listed, reason: 'listing-limit' };
  for (const signature of candidates.reverse()) {
    if (fetched >= MIGRATION_SEARCH_MAX_FETCHES) return { kind: 'not-found', searched: fetched, listed, reason: 'fetch-limit' };
    const tx = await chain.getTransaction(signature);
    fetched++;
    if (tx === null || tx.err !== null) continue;
    const decoded = migrationIn(tx, dbcPool);
    if (decoded !== null) return { kind: 'found', tx, accounts: decoded.accounts, remaining: decoded.remainingAccounts, via: 'history' };
  }
  return { kind: 'not-found', searched: fetched, listed, reason: 'history-exhausted' };
}

const tokenBalance = (list: ChainTransaction['preTokenBalances'], account: Address) => list.find((b) => b.account === account);

export async function verifyGraduation(
  chain: LaunchChain,
  readChain: TradeEnvironment['readChain'],
  gate: GraduationBinding,
  input: Readonly<{ dbc: DbcCompletion; facts: DbcGraduationFacts; damm: AccountSnapshot; dammConfig: AccountSnapshot; dammPool: Address }>,
  migrationCache?: Readonly<{ get(): Promise<Signature | null>; remember(signature: Signature): Promise<void> }>,
): Promise<GraduationEvidence> {
  const failures: string[] = [];
  const unavailable: string[] = [];
  const { dbc, damm, dammPool } = input;
  const base = { contextSlot: damm.contextSlot, dammPool, dammConfig: DAMM_V2_CUSTOMIZABLE_CONFIG };
  const finish = (rest: Omit<GraduationEvidence, 'status' | 'failures' | 'unavailable' | 'contextSlot' | 'dammPool' | 'dammConfig'>): GraduationEvidence => ({
    ...base,
    ...rest,
    status: failures.length > 0 ? 'invalid' : unavailable.length > 0 ? 'unavailable' : 'verified',
    failures: [...new Set(failures)],
    unavailable: [...new Set(unavailable)],
  });
  const empty = { pool: null, migration: null, positions: null, migratedLiquidity: 0n, lockedLiquidity: 0n, residueLiquidity: 0n, exactRawUnitLock: false, otherLiquidity: 0n };

  if (!dbc.isMigrated || dbc.migrationProgress !== 'created-pool') failures.push('dbc-migration-state-inconsistent');
  if (dbc.protocolMigrationFeeBps !== MIGRATION_PROTOCOL_FEE_BPS) failures.push('unexpected-protocol-migration-fee-bps');
  const configResult = validateOfficialDammV2Config(input.dammConfig);
  if (!configResult.official) failures.push(...configResult.failures.map((f) => `damm-config:${f}`));
  if (damm.account === null) {
    failures.push('damm-pool-missing-at-approved-config');
    return finish(empty);
  }
  const poolResult = await validateOfficialDammV2Pool(damm, { expectedBaseMint: gate.baseMint });
  if (!poolResult.official) {
    failures.push(...poolResult.failures.map((f) => `damm-pool:${f}`));
    return finish(empty);
  }
  const pool = decodeDammV2PoolAccounting(damm.account.data);
  if (pool.creator !== DBC_POOL_AUTHORITY) failures.push('damm-pool-creator-not-dbc-authority');
  if (pool.poolStatus !== 0) failures.push('damm-pool-trading-disabled');

  const hint = await migrationCache?.get().catch(() => null);
  const search = await findMigrationTransaction(chain, gate.pool, { finishCurveTimestamp: dbc.finishCurveTimestamp, hint: hint ?? null });
  if (search.kind === 'not-found') {
    unavailable.push('migration-transaction');
    return finish({ ...empty, pool });
  }
  const { tx, accounts: a, remaining } = search;
  const nftMints = { first: a.first_position_nft_mint!, second: a.second_position_nft_mint! };
  const derived = deriveDammV2MigrationAddresses({ dbcPool: gate.pool, dammConfig: DAMM_V2_CUSTOMIZABLE_CONFIG, baseMint: gate.baseMint, quoteMint: WRAPPED_ZEC_MINT, firstPositionNftMint: nftMints.first, secondPositionNftMint: nftMints.second });
  const expected: Record<string, Address> = {
    virtual_pool: gate.pool,
    config: gate.config,
    pool_authority: DBC_POOL_AUTHORITY,
    pool: dammPool,
    first_position_nft_account: derived.firstPositionNftAccount,
    first_position: derived.firstPosition,
    second_position_nft_account: derived.secondPositionNftAccount,
    second_position: derived.secondPosition,
    damm_pool_authority: derived.dammPoolAuthority,
    amm_program: DAMM_V2_PROGRAM,
    base_mint: gate.baseMint,
    quote_mint: WRAPPED_ZEC_MINT,
    token_a_vault: derived.tokenAVault,
    token_b_vault: derived.tokenBVault,
    base_vault: gate.baseVault,
    quote_vault: gate.quoteVault,
    token_base_program: SPL_TOKEN_PROGRAM,
    token_quote_program: SPL_TOKEN_PROGRAM,
    token_2022_program: TOKEN_2022_PROGRAM,
    damm_event_authority: derived.dammEventAuthority,
  };
  for (const [name, address] of Object.entries(expected)) if (a[name] !== address) failures.push(`migration-binding:${name}`);
  if (dammPool !== derived.dammPool) failures.push('migration-binding:derived-pool');
  if (remaining[0] !== DAMM_V2_CUSTOMIZABLE_CONFIG) failures.push('migration-binding:damm-config');
  if (nftMints.first === nftMints.second) failures.push('migration-binding:position-nft-mints');
  if (poolResult.pool.tokenAVault !== derived.tokenAVault || poolResult.pool.tokenBVault !== derived.tokenBVault) failures.push('damm-pool-vaults-not-derived');

  const out = (account: Address) => (tokenBalance(tx.preTokenBalances, account)?.amount ?? 0n) - (tokenBalance(tx.postTokenBalances, account)?.amount ?? 0n);
  const post = (account: Address) => tokenBalance(tx.postTokenBalances, account)?.amount ?? 0n;
  const protocolQuote = (dbc.thresholdAtoms * BigInt(dbc.protocolMigrationFeeBps)) / 10_000n;
  if (input.facts.protocolMigrationQuoteFeeAmount !== protocolQuote) failures.push('migration-quote-deduction-mismatch');
  const dbcQuoteOut = out(gate.quoteVault);
  const dbcBaseOut = out(gate.baseVault);
  const dammA = post(derived.tokenAVault);
  const dammB = post(derived.tokenBVault);
  if (dammB !== dbcQuoteOut) failures.push('migration-quote-not-deposited-from-dbc-vault');
  if (dammB > dbc.thresholdAtoms - protocolQuote) failures.push('migration-quote-exceeds-post-deduction-amount');
  const accounting: MigrationAccounting = {
    thresholdAtoms: dbc.thresholdAtoms,
    protocolMigrationFeeBps: dbc.protocolMigrationFeeBps,
    protocolMigrationQuoteFeeAtoms: protocolQuote,
    protocolMigrationBaseFeeAtoms: input.facts.protocolMigrationBaseFeeAmount,
    quoteForLiquidityAtoms: dbc.thresholdAtoms - protocolQuote,
    dbcQuoteVaultOutAtoms: dbcQuoteOut,
    dbcBaseVaultOutAtoms: dbcBaseOut,
    dammTokenAVaultAtoms: dammA,
    dammTokenBVaultAtoms: dammB,
    baseBurnedAtoms: dbcBaseOut - dammA,
  };
  let migration: MigrationFacts = { signature: tx.signature, slot: tx.slot, blockTime: tx.blockTime, payer: tx.feePayer, accounting, initialSqrtPrice: null };

  let cpis: DammV2MigrationCpis;
  try {
    cpis = decodeDammV2MigrationCpis(tx.innerInstructions.flatMap((g) => g.instructions));
  } catch {
    failures.push('migration-cpis-undecodable');
    return finish({ ...empty, pool, migration });
  }
  const init = cpis.initialize;
  if (init !== null) migration = { ...migration, initialSqrtPrice: init.sqrtPrice };
  const lockedAt = (position: Address) => cpis.permanentLocks.filter((l) => l.position === position && l.pool === dammPool).reduce((sum, l) => sum + l.liquidity, 0n);
  if (init === null || init.pool !== dammPool || init.position !== derived.firstPosition || init.positionNftMint !== nftMints.first || init.config !== DAMM_V2_CUSTOMIZABLE_CONFIG) failures.push('migration-cpi:initialize');
  if (init !== null && (init.collectFeeMode !== 1 || init.hasAlphaVault)) failures.push('migration-cpi:pool-parameters');
  if (cpis.createPositions.length !== 1 || cpis.createPositions[0]!.position !== derived.secondPosition || cpis.createPositions[0]!.positionNftMint !== nftMints.second || cpis.createPositions[0]!.pool !== dammPool) failures.push('migration-cpi:second-position');
  if (cpis.addLiquidity.some((l) => l.position !== derived.secondPosition || l.pool !== dammPool)) failures.push('migration-cpi:unexpected-liquidity-target');
  if (cpis.permanentLocks.some((l) => (l.position !== derived.firstPosition && l.position !== derived.secondPosition) || l.pool !== dammPool)) failures.push('migration-cpi:unexpected-lock-target');
  if (cpis.other.length > 0) failures.push(`migration-cpi:unexpected:${[...new Set(cpis.other)].join('+')}`);
  const allocation = {
    creator: { liquidity: init?.liquidity ?? 0n, locked: lockedAt(derived.firstPosition) },
    zkfun: { liquidity: cpis.addLiquidity.reduce((sum, l) => sum + l.liquidityDelta, 0n), locked: lockedAt(derived.secondPosition) },
  };
  const migratedLiquidity = allocation.creator.liquidity + allocation.zkfun.liquidity;
  const lockedLiquidity = allocation.creator.locked + allocation.zkfun.locked;
  const residueLiquidity = migratedLiquidity - lockedLiquidity;
  if (residueLiquidity < 0n || residueLiquidity > MAX_ROUNDING_UNLOCKED_LIQUIDITY) failures.push('migration-lock:residue-above-bound');
  if (allocation.zkfun.liquidity !== allocation.zkfun.locked) failures.push('migration-lock:zkfun-unlocked');
  const within = (part: bigint, percent: bigint) => {
    const diff = part * 100n - migratedLiquidity * percent;
    return migratedLiquidity > 0n && (diff < 0n ? -diff : diff) * 1_000_000n <= migratedLiquidity * 100n * SPLIT_TOLERANCE_PPM;
  };
  if (!within(allocation.creator.liquidity, CREATOR_FEE_RIGHT_PERCENT)) failures.push('fee-right-split:creator');
  if (!within(allocation.zkfun.liquidity, ZKFUN_FEE_RIGHT_PERCENT)) failures.push('fee-right-split:zkfun');

  const snapshots = await readChain.getAccounts([derived.firstPosition, derived.secondPosition, derived.firstPositionNftAccount, derived.secondPositionNftAccount, dammPool]);
  const poolNow = snapshots[4]!;
  if (poolNow.account === null) {
    failures.push('damm-pool-missing');
    return finish({ ...empty, pool, migration });
  }
  const poolAccountingNow = decodeDammV2PoolAccounting(poolNow.account.data);
  if (poolAccountingNow.permanentLockLiquidity < lockedLiquidity) failures.push('permanent-lock-below-migration');
  const roles = [
    { role: 'creator' as const, position: snapshots[0]!, nft: snapshots[2]!, nftMint: nftMints.first, nftAccount: derived.firstPositionNftAccount, at: allocation.creator },
    { role: 'zkfun' as const, position: snapshots[1]!, nft: snapshots[3]!, nftMint: nftMints.second, nftAccount: derived.secondPositionNftAccount, at: allocation.zkfun },
  ];
  const positions = roles.map((r): FeeRightPosition | null => {
    const residue = r.at.liquidity - r.at.locked;
    if (r.at.locked === 0n || residue < 0n || residue > MAX_ROUNDING_UNLOCKED_LIQUIDITY) failures.push(`migration-lock:${r.role}`);
    const withdrawable = maxWithdrawableForLiquidity(residue < 0n ? 0n : residue, poolAccountingNow.sqrtMinPrice, poolAccountingNow.sqrtMaxPrice);
    if (withdrawable.tokenAAtoms !== 0n || withdrawable.tokenBAtoms !== 0n) failures.push(`position-${r.role}:withdrawable-principal`);
    const assignedOwner = tokenBalance(tx.postTokenBalances, r.nftAccount)?.owner ?? null;
    if ((tokenBalance(tx.postTokenBalances, r.nftAccount)?.amount ?? 0n) !== 1n) failures.push(`position-${r.role}:nft-not-assigned`);
    const roleMoved = dbc.poolCreator !== gate.creator;
    if (r.role === 'creator' && assignedOwner !== gate.creator && assignedOwner !== dbc.poolCreator && (!roleMoved || assignedOwner === null || assignedOwner === dbc.feeClaimer)) {
      failures.push('position-creator:unexpected-owner');
    }
    if (r.role === 'zkfun' && assignedOwner !== dbc.feeClaimer) failures.push('position-zkfun:unexpected-owner');
    const decoded = decodeDammV2Position(r.position);
    if (!decoded.ok || decoded.state.pool !== dammPool || decoded.state.nftMint !== r.nftMint) {
      failures.push(`position-${r.role}:${decoded.ok ? 'mismatch' : decoded.failure}`);
      return null;
    }
    const s = decoded.state;
    const nft = decodeToken2022Account(r.nft);
    const pending = pendingDammV2PositionFees(poolNow.account!.data, r.position.account!.data);
    return {
      role: r.role,
      position: r.position.address,
      nftMint: r.nftMint,
      nftAccount: r.nftAccount,
      assignedOwner,
      currentHolder: nft !== null && nft.mint === r.nftMint && nft.amount === 1n ? nft.owner : null,
      migratedLiquidity: r.at.liquidity,
      migratedLockedLiquidity: r.at.locked,
      migratedUnlockedLiquidity: residue,
      unlockedLiquidity: s.unlockedLiquidity,
      vestedLiquidity: s.vestedLiquidity,
      permanentLockedLiquidity: s.permanentLockedLiquidity,
      totalLiquidity: s.unlockedLiquidity + s.vestedLiquidity + s.permanentLockedLiquidity,
      maxWithdrawableUnlocked: withdrawable,
      pendingFeeBAtoms: pending.feeB,
      pendingFeeAAtoms: pending.feeA,
      claimedFeeBAtoms: s.totalClaimedBFee,
      sharePpm: ppm(r.at.liquidity, migratedLiquidity),
    };
  });
  const payerEntitled = migration.payer === gate.creator || migration.payer === dbc.poolCreator || migration.payer === dbc.feeClaimer;
  if (!payerEntitled && positions.some((p) => p !== null && p.assignedOwner === migration.payer)) failures.push('migration-caller:holds-position');
  const [creator, zkfun] = positions;
  if (failures.length === 0 && unavailable.length === 0) await migrationCache?.remember(tx.signature).catch(() => undefined);
  return finish({
    pool: poolAccountingNow,
    migration,
    positions: creator && zkfun ? { creator, zkfun } : null,
    migratedLiquidity,
    lockedLiquidity,
    residueLiquidity: residueLiquidity < 0n ? 0n : residueLiquidity,
    exactRawUnitLock: residueLiquidity === 0n,
    otherLiquidity: poolAccountingNow.liquidity > migratedLiquidity ? poolAccountingNow.liquidity - migratedLiquidity : 0n,
  });
}
