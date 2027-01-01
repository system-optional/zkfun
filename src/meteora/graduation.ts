import { BN, BorshAccountsCoder, BorshInstructionCoder, type Idl } from '@coral-xyz/anchor';
import { CpAmm, CpAmmIdl, getUnClaimLpFee } from '@meteora-ag/cp-amm-sdk';
import {
  CreatorService,
  DynamicBondingCurveIdl,
  MigrationService,
  PartnerService,
  deriveDammV2EventAuthority,
  deriveDammV2MigrationMetadataAddress,
  deriveDammV2PoolAddress,
  deriveDammV2PoolAuthority,
  deriveDammV2TokenVaultAddress,
  deriveDbcPoolAuthority,
  derivePositionAddress,
  derivePositionNftAccount,
} from '@meteora-ag/dynamic-bonding-curve-sdk';
import { AccountRole, type Address, type Instruction } from '@solana/kit';
import { Connection, PublicKey, type TransactionInstruction } from '@solana/web3.js';
import { Buffer } from 'buffer';

import { bytesEqual } from '../chain/bytes';
import { DAMM_V2_PROGRAM, DBC_PROGRAM, SPL_TOKEN_PROGRAM } from '../chain/constants';
import type { AccountSnapshot } from '../chain/types';
import { ACCOUNT_LAYOUTS, type Decoded } from './accounts';
import { toAddress, toPublicKey } from './convert';

const OFFLINE_CONNECTION = new Connection('http://offline.invalid');
const U64_MAX = 2n ** 64n - 1n;
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' as Address;
export const SYSTEM_PROGRAM_ADDRESS = '11111111111111111111111111111111' as Address;
export const DAMM_V2_POOL_AUTHORITY: Address = toAddress(deriveDammV2PoolAuthority());

type IdlInstruction = { name: string; discriminator: number[]; accounts: { name: string }[] };
type IdlAccount = { name: string; discriminator: number[] };
const dbcIdl = DynamicBondingCurveIdl as unknown as { instructions: IdlInstruction[] };
const dammIdl = CpAmmIdl as unknown as { instructions: IdlInstruction[]; accounts: IdlAccount[]; errors?: { code: number; name: string }[] };
const idlInstruction = (idl: { instructions: IdlInstruction[] }, name: string) => {
  const ix = idl.instructions.find((i) => i.name === name);
  if (!ix) throw new Error(`IDL has no ${name}`);
  return { discriminator: Uint8Array.from(ix.discriminator), accounts: ix.accounts.map((a) => a.name) };
};
const MIGRATE = idlInstruction(dbcIdl, 'migration_damm_v2');
const CLAIM_CREATOR = idlInstruction(dbcIdl, 'claim_creator_trading_fee');
const CLAIM_PARTNER = idlInstruction(dbcIdl, 'claim_trading_fee');
const CLAIM_POSITION = idlInstruction(dammIdl, 'claim_position_fee');

const dammCoder = new BorshAccountsCoder(CpAmmIdl as unknown as Idl);
const cpAmm = new CpAmm(OFFLINE_CONNECTION);
type SdkDammProgram = {
  coder: { accounts: { decode(name: string, data: Buffer): unknown } };
  methods: { claimPositionFee(): { accountsPartial(a: object): { instruction(): Promise<TransactionInstruction> } } };
};
const sdkProgram = () => (cpAmm as unknown as { _program: SdkDammProgram })._program;
const POSITION_DISCRIMINATOR = Uint8Array.from(dammIdl.accounts.find((a) => a.name === 'Position')!.discriminator);
export const DAMM_V2_POSITION_SIZE = 408;

const bn = (value: bigint) => new BN(value.toString());
const big = (value: { toString(): string }) => BigInt(value.toString());
const u256le = (bytes: readonly number[] | Uint8Array) => {
  let v = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(bytes[i]!);
  return v;
};

function toKitInstruction(ix: TransactionInstruction): Instruction {
  return {
    programAddress: toAddress(ix.programId),
    accounts: ix.keys.map((key) => ({
      address: toAddress(key.pubkey),
      role: key.isSigner ? (key.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : key.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
    })),
    data: Uint8Array.from(ix.data),
  };
}

function decodeNamed(expected: { discriminator: Uint8Array; accounts: string[] }, program: Address, wantProgram: Address, accounts: readonly Address[], data: Uint8Array, dataLength: number) {
  if (program !== wantProgram || data.length !== dataLength || !bytesEqual(data.subarray(0, 8), expected.discriminator)) return null;
  if (accounts.length < expected.accounts.length) return null;
  const named: Record<string, Address> = {};
  expected.accounts.forEach((name, i) => (named[name] = accounts[i]!));
  return { accounts: named as Readonly<Record<string, Address>>, remainingAccounts: accounts.slice(expected.accounts.length) };
}

type SdkSnapshot = Awaited<ReturnType<MigrationService['getPoolWithConfig']>>;

function decodeDbcSnapshot(service: MigrationService | CreatorService | PartnerService, poolData: Uint8Array, configData: Uint8Array): SdkSnapshot {
  const pool = ACCOUNT_LAYOUTS.dbcVirtualPool;
  const config = ACCOUNT_LAYOUTS.dbcPoolConfig;
  if (poolData.length !== pool.size || !bytesEqual(poolData.subarray(0, 8), Uint8Array.from(pool.discriminator))) throw new Error('not a DBC VirtualPool');
  if (configData.length !== config.size || !bytesEqual(configData.subarray(0, 8), Uint8Array.from(config.discriminator))) throw new Error('not a DBC PoolConfig');
  const coder = service.program.coder.accounts;
  return {
    virtualPool: coder.decode('virtualPool', Buffer.from(poolData)),
    poolConfigState: coder.decode('poolConfig', Buffer.from(configData)),
  } as SdkSnapshot;
}

type ClaimTokenAccounts = Readonly<{ baseMint: Address; quoteMint: Address; baseAccount: Address; quoteAccount: Address }>;

function snapshotService<T extends typeof CreatorService | typeof PartnerService>(Base: T, snapshot: SdkSnapshot, tokens: ClaimTokenAccounts): InstanceType<T> {
  const Service = class extends (Base as typeof CreatorService) {
    protected override async getPoolWithConfig() {
      return snapshot;
    }
    protected override async prepareTokenAccounts(_owner: PublicKey, _payer: PublicKey, tokenAMint: PublicKey, tokenBMint: PublicKey) {
      if (toAddress(tokenAMint) !== tokens.baseMint || toAddress(tokenBMint) !== tokens.quoteMint) throw new Error('SDK requested token accounts for unexpected mints');
      return { ataTokenA: toPublicKey(tokens.baseAccount), ataTokenB: toPublicKey(tokens.quoteAccount), instructions: [] };
    }
  };
  return new Service(OFFLINE_CONNECTION, 'finalized') as InstanceType<T>;
}

const migrationService = new MigrationService(OFFLINE_CONNECTION, 'finalized');

export type DammV2MigrationAddresses = Readonly<{
  dammPool: Address;
  tokenAVault: Address;
  tokenBVault: Address;
  dammPoolAuthority: Address;
  dammEventAuthority: Address;
  migrationMetadata: Address;
  firstPosition: Address;
  firstPositionNftAccount: Address;
  secondPosition: Address;
  secondPositionNftAccount: Address;
}>;

export function deriveDammV2PositionAccounts(nftMint: Address): Readonly<{ position: Address; positionNftAccount: Address }> {
  const mint = toPublicKey(nftMint);
  return { position: toAddress(derivePositionAddress(mint)), positionNftAccount: toAddress(derivePositionNftAccount(mint)) };
}

export function deriveDammV2MigrationAddresses(
  params: Readonly<{ dbcPool: Address; dammConfig: Address; baseMint: Address; quoteMint: Address; firstPositionNftMint: Address; secondPositionNftMint: Address }>,
): DammV2MigrationAddresses {
  const dammPool = deriveDammV2PoolAddress(toPublicKey(params.dammConfig), toPublicKey(params.baseMint), toPublicKey(params.quoteMint));
  const first = deriveDammV2PositionAccounts(params.firstPositionNftMint);
  const second = deriveDammV2PositionAccounts(params.secondPositionNftMint);
  return {
    dammPool: toAddress(dammPool),
    tokenAVault: toAddress(deriveDammV2TokenVaultAddress(dammPool, toPublicKey(params.baseMint))),
    tokenBVault: toAddress(deriveDammV2TokenVaultAddress(dammPool, toPublicKey(params.quoteMint))),
    dammPoolAuthority: toAddress(deriveDammV2PoolAuthority()),
    dammEventAuthority: toAddress(deriveDammV2EventAuthority()),
    migrationMetadata: toAddress(deriveDammV2MigrationMetadataAddress(toPublicKey(params.dbcPool))),
    firstPosition: first.position,
    firstPositionNftAccount: first.positionNftAccount,
    secondPosition: second.position,
    secondPositionNftAccount: second.positionNftAccount,
  };
}

export const DBC_MIGRATION_METADATA_PLACEHOLDER: Address = DBC_PROGRAM;

export async function buildDbcMigrateDammV2Instruction(
  params: Readonly<{
    dbcPool: Address;
    poolData: Uint8Array;
    configData: Uint8Array;
    dbcConfig: Address;
    dammConfig: Address;
    payer: Address;
    firstPositionNftMint: Address;
    secondPositionNftMint: Address;
  }>,
): Promise<Instruction> {
  const { virtualPool, poolConfigState } = decodeDbcSnapshot(migrationService, params.poolData, params.configData);
  const state = virtualPool.poolState;
  if (toAddress(state.config) !== params.dbcConfig) throw new Error('pool snapshot does not belong to this DBC config');
  const baseMint = toAddress(state.baseMint);
  const quoteMint = toAddress(poolConfigState.quoteMint);
  if (poolConfigState.tokenType !== 0 || poolConfigState.quoteTokenFlag !== 0) throw new Error('only classic SPL base and quote tokens are supported');
  const a = deriveDammV2MigrationAddresses({ ...params, baseMint, quoteMint });
  const pk = toPublicKey;
  const ix = await migrationService.program.methods
    .migrationDammV2()
    .accountsStrict({
      virtualPool: pk(params.dbcPool),
      migrationMetadata: pk(DBC_MIGRATION_METADATA_PLACEHOLDER),
      config: pk(params.dbcConfig),
      poolAuthority: deriveDbcPoolAuthority(),
      pool: pk(a.dammPool),
      firstPositionNftMint: pk(params.firstPositionNftMint),
      firstPosition: pk(a.firstPosition),
      firstPositionNftAccount: pk(a.firstPositionNftAccount),
      secondPositionNftMint: pk(params.secondPositionNftMint),
      secondPosition: pk(a.secondPosition),
      secondPositionNftAccount: pk(a.secondPositionNftAccount),
      dammPoolAuthority: pk(a.dammPoolAuthority),
      ammProgram: pk(DAMM_V2_PROGRAM),
      baseMint: state.baseMint,
      quoteMint: poolConfigState.quoteMint,
      tokenAVault: pk(a.tokenAVault),
      tokenBVault: pk(a.tokenBVault),
      baseVault: state.baseVault,
      quoteVault: state.quoteVault,
      payer: pk(params.payer),
      tokenBaseProgram: pk(SPL_TOKEN_PROGRAM),
      tokenQuoteProgram: pk(SPL_TOKEN_PROGRAM),
      token2022Program: pk(TOKEN_2022_PROGRAM),
      systemProgram: pk(SYSTEM_PROGRAM_ADDRESS),
      dammEventAuthority: pk(a.dammEventAuthority),
    })
    .remainingAccounts([{ isSigner: false, isWritable: false, pubkey: pk(params.dammConfig) }])
    .instruction();
  return toKitInstruction(ix);
}

export type DecodedDbcMigrateDammV2 = Readonly<{ accounts: Readonly<Record<string, Address>>; remainingAccounts: readonly Address[] }>;

export function decodeDbcMigrateDammV2Instruction(programAddress: Address, accounts: readonly Address[], data: Uint8Array): DecodedDbcMigrateDammV2 | null {
  return decodeNamed(MIGRATE, programAddress, DBC_PROGRAM, accounts, data, 8);
}

export const DBC_MIGRATE_DAMM_V2_ACCOUNTS: readonly string[] = MIGRATE.accounts;

export type DbcGraduationFacts = Readonly<{
  creator: Address;
  quoteReserve: bigint;
  baseReserve: bigint;
  finishCurveTimestamp: bigint;
  protocolLiquidityMigrationFeeBps: number;
  protocolMigrationBaseFeeAmount: bigint;
  protocolMigrationQuoteFeeAmount: bigint;
  isPartnerWithdrawSurplus: boolean;
  isCreatorWithdrawSurplus: boolean;
  isProtocolWithdrawSurplus: boolean;
  isWithdrawLeftover: boolean;
  migrationFeeWithdrawStatus: number;
}>;

export function decodeDbcGraduationFacts(poolData: Uint8Array, configData: Uint8Array): DbcGraduationFacts {
  const s = decodeDbcSnapshot(migrationService, poolData, configData).virtualPool.poolState as unknown as Record<string, unknown>;
  const field = (name: string) => {
    const v = s[name];
    if (v === undefined || v === null) throw new Error(`VirtualPool has no ${name}`);
    return v;
  };
  const flag = (name: string) => Number(field(name)) === 1;
  return {
    creator: toAddress(field('creator') as PublicKey),
    quoteReserve: big(field('quoteReserve') as BN),
    baseReserve: big(field('baseReserve') as BN),
    finishCurveTimestamp: big(field('finishCurveTimestamp') as BN),
    protocolLiquidityMigrationFeeBps: Number(field('protocolLiquidityMigrationFeeBps')),
    protocolMigrationBaseFeeAmount: big(field('protocolMigrationBaseFeeAmount') as BN),
    protocolMigrationQuoteFeeAmount: big(field('protocolMigrationQuoteFeeAmount') as BN),
    isPartnerWithdrawSurplus: flag('isPartnerWithdrawSurplus'),
    isCreatorWithdrawSurplus: flag('isCreatorWithdrawSurplus'),
    isProtocolWithdrawSurplus: flag('isProtocolWithdrawSurplus'),
    isWithdrawLeftover: flag('isWithdrawLeftover'),
    migrationFeeWithdrawStatus: Number(field('migrationFeeWithdrawStatus')),
  };
}

export type DammV2PositionState = Readonly<{
  pool: Address;
  nftMint: Address;
  feeAPerTokenCheckpoint: bigint;
  feeBPerTokenCheckpoint: bigint;
  feeAPending: bigint;
  feeBPending: bigint;
  unlockedLiquidity: bigint;
  vestedLiquidity: bigint;
  permanentLockedLiquidity: bigint;
  totalClaimedAFee: bigint;
  totalClaimedBFee: bigint;
  innerVestingConfigured: boolean;
  delegatePermission: number;
}>;

export function decodeDammV2Position(snapshot: AccountSnapshot): Decoded<DammV2PositionState> {
  const base = { address: snapshot.address, contextSlot: snapshot.contextSlot };
  const account = snapshot.account;
  if (account === null) return { ...base, ok: false, failure: 'account-missing' };
  if (account.owner !== DAMM_V2_PROGRAM) return { ...base, ok: false, failure: 'wrong-owner' };
  if (account.data.length !== DAMM_V2_POSITION_SIZE) return { ...base, ok: false, failure: 'wrong-size' };
  if (!bytesEqual(account.data.subarray(0, 8), POSITION_DISCRIMINATOR)) return { ...base, ok: false, failure: 'wrong-discriminator' };
  try {
    const d = dammCoder.decode('Position', Buffer.from(account.data)) as Record<string, unknown>;
    const metrics = d.metrics as Record<string, { toString(): string }>;
    const inner = d.inner_vesting as Record<string, { toString(): string }> | undefined;
    const key = (v: unknown) => toAddress(v as PublicKey);
    const state: DammV2PositionState = {
      pool: key(d.pool),
      nftMint: key(d.nft_mint),
      feeAPerTokenCheckpoint: u256le(d.fee_a_per_token_checkpoint as number[]),
      feeBPerTokenCheckpoint: u256le(d.fee_b_per_token_checkpoint as number[]),
      feeAPending: big(d.fee_a_pending as BN),
      feeBPending: big(d.fee_b_pending as BN),
      unlockedLiquidity: big(d.unlocked_liquidity as BN),
      vestedLiquidity: big(d.vested_liquidity as BN),
      permanentLockedLiquidity: big(d.permanent_locked_liquidity as BN),
      totalClaimedAFee: big(metrics.total_claimed_a_fee!),
      totalClaimedBFee: big(metrics.total_claimed_b_fee!),
      innerVestingConfigured: inner === undefined || ['cliff_point', 'period_frequency', 'cliff_unlock_liquidity', 'liquidity_per_period', 'total_released_liquidity', 'number_of_period'].some((f) => inner[f] === undefined || big(inner[f]!) !== 0n),
      delegatePermission: Number(d.delegate_permission),
    };
    const view = new DataView(account.data.buffer, account.data.byteOffset, account.data.byteLength);
    const permanent = view.getBigUint64(184, true) | (view.getBigUint64(192, true) << 64n);
    if (toAddress(new PublicKey(account.data.subarray(8, 40))) !== state.pool || toAddress(new PublicKey(account.data.subarray(40, 72))) !== state.nftMint || permanent !== state.permanentLockedLiquidity) {
      throw new Error('position offset mismatch');
    }
    return { ...base, ok: true, state };
  } catch {
    return { ...base, ok: false, failure: 'malformed' };
  }
}

export type DammV2PoolAccounting = Readonly<{
  liquidity: bigint;
  permanentLockLiquidity: bigint;
  tokenAAmount: bigint;
  tokenBAmount: bigint;
  sqrtPrice: bigint;
  sqrtMinPrice: bigint;
  sqrtMaxPrice: bigint;
  protocolAFee: bigint;
  protocolBFee: bigint;
  feeAPerLiquidity: bigint;
  feeBPerLiquidity: bigint;
  creator: Address;
  poolStatus: number;
  activationType: number;
  activationPoint: bigint;
  totalLpAFee: bigint;
  totalLpBFee: bigint;
  totalProtocolAFee: bigint;
  totalProtocolBFee: bigint;
  totalPositions: bigint;
}>;

export function decodeDammV2PoolAccounting(data: Uint8Array): DammV2PoolAccounting {
  const layout = ACCOUNT_LAYOUTS.dammV2Pool;
  if (data.length !== layout.size || !bytesEqual(data.subarray(0, 8), Uint8Array.from(layout.discriminator))) throw new Error('not a DAMM v2 Pool');
  const d = dammCoder.decode('Pool', Buffer.from(data)) as Record<string, unknown>;
  const m = d.metrics as Record<string, { toString(): string }>;
  const n = (v: unknown) => big(v as BN);
  return {
    liquidity: n(d.liquidity),
    permanentLockLiquidity: n(d.permanent_lock_liquidity),
    tokenAAmount: n(d.token_a_amount),
    tokenBAmount: n(d.token_b_amount),
    sqrtPrice: n(d.sqrt_price),
    sqrtMinPrice: n(d.sqrt_min_price),
    sqrtMaxPrice: n(d.sqrt_max_price),
    protocolAFee: n(d.protocol_a_fee),
    protocolBFee: n(d.protocol_b_fee),
    feeAPerLiquidity: u256le(d.fee_a_per_liquidity as number[]),
    feeBPerLiquidity: u256le(d.fee_b_per_liquidity as number[]),
    creator: toAddress(d.creator as PublicKey),
    poolStatus: Number(d.pool_status),
    activationType: Number(d.activation_type),
    activationPoint: n(d.activation_point),
    totalLpAFee: big(m.total_lp_a_fee!),
    totalLpBFee: big(m.total_lp_b_fee!),
    totalProtocolAFee: big(m.total_protocol_a_fee!),
    totalProtocolBFee: big(m.total_protocol_b_fee!),
    totalPositions: big(m.total_position!),
  };
}

export function pendingDammV2PositionFees(poolData: Uint8Array, positionData: Uint8Array): Readonly<{ feeA: bigint; feeB: bigint }> {
  if (decodeDammV2PoolAccounting(poolData) === null) throw new Error('not a DAMM v2 Pool');
  if (positionData.length !== DAMM_V2_POSITION_SIZE || !bytesEqual(positionData.subarray(0, 8), POSITION_DISCRIMINATOR)) throw new Error('not a DAMM v2 Position');
  const coder = sdkProgram().coder.accounts;
  const r = getUnClaimLpFee(coder.decode('pool', Buffer.from(poolData)) as never, coder.decode('position', Buffer.from(positionData)) as never);
  return { feeA: big(r.feeTokenA), feeB: big(r.feeTokenB) };
}

export function decodeToken2022Account(snapshot: AccountSnapshot): Readonly<{ mint: Address; owner: Address; amount: bigint; frozen: boolean }> | null {
  const a = snapshot.account;
  if (a === null || a.owner !== TOKEN_2022_PROGRAM || a.data.length < 165) return null;
  if (a.data.length > 165 && a.data[165] !== 2) return null;
  const state = a.data[108];
  if (state !== 1 && state !== 2) return null;
  const view = new DataView(a.data.buffer, a.data.byteOffset, a.data.byteLength);
  return { mint: toAddress(new PublicKey(a.data.subarray(0, 32))), owner: toAddress(new PublicKey(a.data.subarray(32, 64))), amount: view.getBigUint64(64, true), frozen: state === 2 };
}

export async function buildDammV2ClaimPositionFeeInstruction(
  params: Readonly<{
    owner: Address;
    pool: Address;
    position: Address;
    positionNftAccount: Address;
    tokenAAccount: Address;
    tokenBAccount: Address;
    tokenAVault: Address;
    tokenBVault: Address;
    tokenAMint: Address;
    tokenBMint: Address;
  }>,
): Promise<Instruction> {
  const pk = toPublicKey;
  const ix = await sdkProgram().methods
    .claimPositionFee()
    .accountsPartial({
      poolAuthority: pk(toAddress(deriveDammV2PoolAuthority())),
      signer: pk(params.owner),
      pool: pk(params.pool),
      position: pk(params.position),
      positionNftAccount: pk(params.positionNftAccount),
      tokenAAccount: pk(params.tokenAAccount),
      tokenBAccount: pk(params.tokenBAccount),
      tokenAVault: pk(params.tokenAVault),
      tokenBVault: pk(params.tokenBVault),
      tokenAMint: pk(params.tokenAMint),
      tokenBMint: pk(params.tokenBMint),
      tokenAProgram: pk(SPL_TOKEN_PROGRAM),
      tokenBProgram: pk(SPL_TOKEN_PROGRAM),
    })
    .instruction();
  return toKitInstruction(ix);
}

export type DecodedNamedInstruction = Readonly<{ accounts: Readonly<Record<string, Address>>; remainingAccounts: readonly Address[] }>;

export function decodeDammV2ClaimPositionFeeInstruction(programAddress: Address, accounts: readonly Address[], data: Uint8Array): DecodedNamedInstruction | null {
  return decodeNamed(CLAIM_POSITION, programAddress, DAMM_V2_PROGRAM, accounts, data, 8);
}

type DbcClaimParams = Readonly<{
  pool: Address;
  poolData: Uint8Array;
  configData: Uint8Array;
  claimer: Address;
  baseAccount: Address;
  quoteAccount: Address;
  maxBaseAmount: bigint;
  maxQuoteAmount: bigint;
}>;

async function dbcClaim(kind: 'creator' | 'partner', params: DbcClaimParams): Promise<Instruction> {
  for (const v of [params.maxBaseAmount, params.maxQuoteAmount]) if (v < 0n || v > U64_MAX) throw new RangeError('claim amounts must fit in u64');
  const base = kind === 'creator' ? CreatorService : PartnerService;
  const probe = new base(OFFLINE_CONNECTION, 'finalized');
  const snapshot = decodeDbcSnapshot(probe, params.poolData, params.configData);
  const tokens = { baseMint: toAddress(snapshot.virtualPool.poolState.baseMint), quoteMint: toAddress(snapshot.poolConfigState.quoteMint), baseAccount: params.baseAccount, quoteAccount: params.quoteAccount };
  if (snapshot.poolConfigState.tokenType !== 0 || snapshot.poolConfigState.quoteTokenFlag !== 0) throw new Error('only classic SPL base and quote tokens are supported');
  const common = { pool: toPublicKey(params.pool), maxBaseAmount: bn(params.maxBaseAmount), maxQuoteAmount: bn(params.maxQuoteAmount), payer: toPublicKey(params.claimer) };
  const tx =
    kind === 'creator'
      ? await snapshotService(CreatorService, snapshot, tokens).claimCreatorTradingFee({ ...common, creator: toPublicKey(params.claimer) })
      : await snapshotService(PartnerService, snapshot, tokens).claimPartnerTradingFee({ ...common, feeClaimer: toPublicKey(params.claimer) });
  if (tx.instructions.length !== 1) throw new Error(`expected one DBC claim instruction, got ${tx.instructions.length}`);
  return toKitInstruction(tx.instructions[0]!);
}

export function buildDbcClaimCreatorTradingFeeInstruction(params: DbcClaimParams): Promise<Instruction> {
  return dbcClaim('creator', params);
}

export function buildDbcClaimPartnerTradingFeeInstruction(params: DbcClaimParams): Promise<Instruction> {
  return dbcClaim('partner', params);
}

export type DecodedDbcClaimTradingFee = DecodedNamedInstruction & Readonly<{ kind: 'creator' | 'partner'; maxBaseAmount: bigint; maxQuoteAmount: bigint }>;

export function decodeDbcClaimTradingFeeInstruction(programAddress: Address, accounts: readonly Address[], data: Uint8Array): DecodedDbcClaimTradingFee | null {
  for (const [kind, layout] of [['creator', CLAIM_CREATOR], ['partner', CLAIM_PARTNER]] as const) {
    const named = decodeNamed(layout, programAddress, DBC_PROGRAM, accounts, data, 24);
    if (named === null) continue;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return { ...named, kind, maxBaseAmount: view.getBigUint64(8, true), maxQuoteAmount: view.getBigUint64(16, true) };
  }
  return null;
}

const dammInstructionCoder = new BorshInstructionCoder(CpAmmIdl as unknown as Idl);
const dammAccountNames = (name: string) => dammIdl.instructions.find((i) => i.name === name)?.accounts.map((a) => a.name) ?? [];

export type DammV2MigrationCpis = Readonly<{
  initialize: Readonly<{ pool: Address; position: Address; positionNftMint: Address; config: Address; liquidity: bigint; sqrtPrice: bigint; collectFeeMode: number; activationType: number; hasAlphaVault: boolean }> | null;
  createPositions: readonly Readonly<{ pool: Address; position: Address; positionNftMint: Address }>[];
  addLiquidity: readonly Readonly<{ pool: Address; position: Address; liquidityDelta: bigint }>[];
  permanentLocks: readonly Readonly<{ pool: Address; position: Address; liquidity: bigint }>[];
  other: readonly string[];
}>;

export function decodeDammV2MigrationCpis(instructions: readonly Readonly<{ programAddress: Address; accounts: readonly Address[]; data: Uint8Array }>[]): DammV2MigrationCpis {
  let initialize: DammV2MigrationCpis['initialize'] = null;
  const createPositions: { pool: Address; position: Address; positionNftMint: Address }[] = [];
  const addLiquidity: { pool: Address; position: Address; liquidityDelta: bigint }[] = [];
  const permanentLocks: { pool: Address; position: Address; liquidity: bigint }[] = [];
  const other: string[] = [];
  for (const ix of instructions) {
    if (ix.programAddress !== DAMM_V2_PROGRAM) continue;
    type Named = { name: string; data: Record<string, unknown> };
    const tryDecode = (): Named | null => {
      try {
        return dammInstructionCoder.decode(Buffer.from(ix.data)) as Named | null;
      } catch {
        return null;
      }
    };
    const decoded = tryDecode();
    if (decoded === null) continue;
    const names = dammAccountNames(decoded.name);
    const acc = (name: string) => {
      const i = names.indexOf(name);
      if (i < 0 || ix.accounts[i] === undefined) throw new Error(`${decoded.name} has no ${name}`);
      return ix.accounts[i]!;
    };
    const d = decoded.data;
    switch (decoded.name) {
      case 'initialize_pool_with_dynamic_config': {
        const params = d.params as Record<string, unknown>;
        initialize = {
          pool: acc('pool'),
          position: acc('position'),
          positionNftMint: acc('position_nft_mint'),
          config: acc('config'),
          liquidity: big(params.liquidity as BN),
          sqrtPrice: big(params.sqrt_price as BN),
          collectFeeMode: Number(params.collect_fee_mode),
          activationType: Number(params.activation_type),
          hasAlphaVault: params.has_alpha_vault === true,
        };
        break;
      }
      case 'create_position':
        createPositions.push({ pool: acc('pool'), position: acc('position'), positionNftMint: acc('position_nft_mint') });
        break;
      case 'add_liquidity':
        addLiquidity.push({ pool: acc('pool'), position: acc('position'), liquidityDelta: big((d.params as Record<string, unknown>).liquidity_delta as BN) });
        break;
      case 'permanent_lock_position':
        permanentLocks.push({ pool: acc('pool'), position: acc('position'), liquidity: big(d.permanent_lock_liquidity as BN) });
        break;
      default:
        other.push(decoded.name);
    }
  }
  return { initialize, createPositions, addLiquidity, permanentLocks, other };
}

export function dammV2ProgramErrorName(code: number): string | null {
  return dammIdl.errors?.find((e) => e.code === code)?.name ?? null;
}
