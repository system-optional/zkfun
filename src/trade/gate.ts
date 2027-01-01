import type { ArweaveByteCheck } from '../discovery/arweave-index';
import type { Address, Signature } from '@solana/kit';

import { DBC_POOL_AUTHORITY, DBC_PROGRAM, SPL_TOKEN_PROGRAM, WRAPPED_ZEC_MINT } from '../chain/constants';
import type { LaunchChain } from '../chain/launch-rpc';
import { validateOfficialDbcPool } from '../chain/official';
import type { PendingSendStore, SendLocks } from '../chain/pending-sends';
import { AllRpcProvidersFailed, RpcFailure, type ReadOnlyChain } from '../chain/rpc';
import { decodeTokenAccount } from '../chain/token-account';
import type { AccountSnapshot } from '../chain/types';
import { decodeSplMint } from '../chain/zec-mint';
import { BASE_TOKEN_DECIMALS, BASE_TOKEN_SUPPLY_ATOMS, MEMO_PROGRAM } from '../launch/constants';
import { launchMemoText } from '../launch/instructions';
import type { HistoricalAccountSource } from '../launch/historical-accounts';
import type { VerifiedPolicy } from '../launch/policy';
import { verifyOfficialLaunch } from '../launch/recognize';
import { launchRecordSha256, parseLaunchRecordEnvelope, type LaunchRecordEnvelope } from '../launch/record';
import { deriveDbcLaunchAddresses, type DbcPoolConfigState, type DbcVirtualPoolState } from '../meteora';
import type { ApprovedConfigRegistry } from '../policy/selector';
import { sha256Hex } from '../creator-info/revision';
import type { VerificationCache } from '../discovery/verification-cache';
import { NO_VALID_RECORD_SENTENCE, OLD_POOL_NO_RECORD_SECONDS, RECORD_INDEXING_GRACE_SECONDS } from './constants';

export const VERIFIER_VERSION = 'gate-2026-12-15-memo-no-accounts';

export type LaunchRecordCandidates = readonly Uint8Array[] | Readonly<{ candidates: readonly Uint8Array[]; incomplete: boolean }>;

export type LaunchRecordLookup = Readonly<{
  baseMint: Address;
  creator: Address;
  expected?: Readonly<{ pool: Address; config: Address; approved?: (envelope: LaunchRecordEnvelope) => Promise<boolean> }>;
}>;

export interface LaunchRecordSource {
  readonly label: string;
  findLaunchRecords(query: LaunchRecordLookup): Promise<LaunchRecordCandidates>;
  quickCandidates?(query: Readonly<{ baseMint: Address; creator: Address }>): Promise<readonly Uint8Array[]>;
}

export type TradeEnvironment = Readonly<{
  label: string;
  readChain: ReadOnlyChain;
  chain: LaunchChain;
  policy: VerifiedPolicy | null;
  launchRecords: LaunchRecordSource | null;
  fetchArweave: (id: string, accept?: ArweaveByteCheck) => Promise<Uint8Array | null>;
  historicalAccounts?: readonly HistoricalAccountSource[];
  now?: () => number;
  verificationCache?: VerificationCache;
  pendingSends?: PendingSendStore;
  sendLocks?: SendLocks;
}>;

export type DbcTradingState = 'active' | 'curve-complete' | 'migrated';

export type OfficialTradeGate = Readonly<{
  status: 'official';
  baseMint: Address;
  pool: Address;
  config: Address;
  creator: Address;
  poolCreator: Address;
  baseVault: Address;
  quoteVault: Address;
  thresholdAtoms: bigint;
  record: LaunchRecordEnvelope;
  recordSha256: string;
  creation: Readonly<{ signature: string; slot: string; blockTime: string }>;
  oracleStatus: string;
  contextSlot: bigint;
  trading: DbcTradingState;
  quoteReserve: bigint;
}>;

export type TradeGate =
  | OfficialTradeGate
  | Readonly<{ status: 'non-official'; baseMint: Address; pool: Address | null; failures: readonly string[] }>
  | Readonly<{ status: 'no-pool'; baseMint: Address }>
  | Readonly<{
      status: 'unavailable';
      baseMint: Address;
      reason: 'policy-unavailable' | 'record-source-unavailable' | 'record-source-failed' | 'record-not-indexed-yet' | 'rpc-unavailable' | 'rpc-wrong-cluster' | 'evidence-unavailable' | 'record-lookup-incomplete';
      detail: string;
      treatAsNotOfficial?: true;
    }>;

export const EVIDENCE_UNAVAILABLE_FAILURES: ReadonlySet<string> = new Set([
  'creation-tx-not-found',
  'metadata-bytes-unavailable',
  'image-bytes-unavailable',
  'metadata-bytes-mismatch',
  'image-bytes-mismatch',
  'orca-history-incomplete',
  'orca-history-unbounded',
  'orca-history-unavailable',
  'orca-update-unavailable',
  'orca-next-bound-unavailable',
  'orca-update-block-time-unavailable',
  'oracle-context-block-time-unavailable',
  'creation-block-time-unavailable',
]);

export function memoizeTransactionReads<C extends Pick<LaunchChain, 'getTransaction'>>(chain: C): C {
  const answers = new Map<string, ReturnType<LaunchChain['getTransaction']>>();
  const view = Object.create(chain) as C;
  view.getTransaction = (signature) => {
    const known = answers.get(signature);
    if (known !== undefined) return known;
    const read = chain.getTransaction(signature);
    answers.set(signature, read);
    read.catch(() => answers.delete(signature));
    return read;
  };
  return view;
}

export function launchRecordApprovalCheck(chain: Pick<LaunchChain, 'getTransaction'>): (envelope: LaunchRecordEnvelope) => Promise<boolean> {
  const reads = memoizeTransactionReads(chain);
  return async (envelope) => {
    const signature = envelope.creationSignature;
    const found = await reads.getTransaction(signature as Signature);
    if (found === null || found.signature !== signature || found.err !== null || !found.signers.includes(envelope.record.baseMint)) return false;
    const memo = launchMemoText(await launchRecordSha256(envelope.record));
    return found.instructions.some((ix) => {
      if (ix.programAddress !== MEMO_PROGRAM || ix.accounts.length !== 0) return false;
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(ix.data) === memo;
      } catch {
        return false;
      }
    });
  };
}

const verifiedGates = new WeakSet<object>();

export function isVerifiedOfficialGate(gate: unknown): gate is OfficialTradeGate {
  return typeof gate === 'object' && gate !== null && verifiedGates.has(gate);
}

export function dbcTradingState(pool: DbcVirtualPoolState, thresholdAtoms: bigint): DbcTradingState {
  if (pool.isMigrated || pool.migrationProgress === 'created-pool') return 'migrated';
  if (pool.quoteReserve >= thresholdAtoms || pool.migrationProgress !== 'pre-bonding-curve') return 'curve-complete';
  return 'active';
}

export type OfficialPoolSnapshots = Readonly<{
  pool: AccountSnapshot;
  config: AccountSnapshot;
  quoteVault: AccountSnapshot;
  baseVault: AccountSnapshot;
  mint: AccountSnapshot;
}>;

export type OfficialPoolState =
  | Readonly<{ ok: true; pool: DbcVirtualPoolState; config: DbcPoolConfigState; thresholdAtoms: bigint; trading: DbcTradingState }>
  | Readonly<{ ok: false; failures: readonly string[] }>;

export function checkOfficialPoolState(
  snapshots: OfficialPoolSnapshots,
  expected: Readonly<{ baseMint: Address; registry: ApprovedConfigRegistry; thresholdAtoms: bigint }>,
): OfficialPoolState {
  const official = validateOfficialDbcPool(snapshots.pool, snapshots.config, snapshots.quoteVault, {
    registry: expected.registry,
    selectedThresholdAtoms: expected.thresholdAtoms,
  });
  if (!official.official) return { ok: false, failures: official.failures };
  const failures: string[] = [];
  const pool = official.pool;
  const derived = deriveDbcLaunchAddresses(snapshots.config.address, expected.baseMint, WRAPPED_ZEC_MINT);
  if (pool.baseMint !== expected.baseMint) failures.push('wrong-base-mint');
  if (snapshots.pool.address !== derived.pool) failures.push('pool-address-mismatch');
  if (pool.baseVault !== derived.baseVault || snapshots.baseVault.address !== derived.baseVault) failures.push('base-vault-mismatch');
  if (pool.quoteVault !== derived.quoteVault) failures.push('quote-vault-mismatch');
  const baseVault = decodeTokenAccount(snapshots.baseVault);
  if (baseVault === null || baseVault.mint !== expected.baseMint || baseVault.owner !== DBC_POOL_AUTHORITY) failures.push('base-vault-invalid');
  const quoteVault = decodeTokenAccount(snapshots.quoteVault);
  if (quoteVault === null || quoteVault.owner !== DBC_POOL_AUTHORITY) failures.push('quote-vault-invalid');
  const mintAccount = snapshots.mint.account;
  if (snapshots.mint.address !== expected.baseMint || mintAccount === null || mintAccount.owner !== SPL_TOKEN_PROGRAM) failures.push('mint-invalid');
  else {
    try {
      const mint = decodeSplMint(mintAccount.data);
      if (!mint.isInitialized || mint.decimals !== BASE_TOKEN_DECIMALS || mint.supply !== BASE_TOKEN_SUPPLY_ATOMS) failures.push('mint-supply-mismatch');
      if (mint.mintAuthority !== null || mint.freezeAuthority !== null) failures.push('mint-authority-present');
    } catch {
      failures.push('mint-invalid');
    }
  }
  if (failures.length > 0) return { ok: false, failures };
  return { ok: true, pool, config: official.config, thresholdAtoms: official.thresholdAtoms, trading: dbcTradingState(pool, official.thresholdAtoms) };
}

export async function resolveTradeGate(env: TradeEnvironment, baseMint: Address): Promise<TradeGate> {
  if (env.policy === null) {
    return { status: 'unavailable', baseMint, reason: 'policy-unavailable', detail: 'No zkfun policy manifest and approved configs are published for this network, so no token can be verified official.' };
  }
  const policy = env.policy;
  const chain = memoizeTransactionReads(env.chain);
  const wrongCluster = async (): Promise<TradeGate | null> => {
    const genesis = await env.chain.getGenesisHash();
    return genesis === policy.genesisHash
      ? null
      : { status: 'unavailable', baseMint, reason: 'rpc-wrong-cluster', detail: `The RPC provider serves a different Solana cluster (genesis ${genesis}), so official status cannot be checked.` };
  };
  try {
    const candidates = policy.registry
      .filter((entry) => entry.configAddress !== null)
      .map((entry) => ({ thresholdAtoms: entry.thresholdAtoms, config: entry.configAddress!, addresses: deriveDbcLaunchAddresses(entry.configAddress!, baseMint, WRAPPED_ZEC_MINT) }));
    const poolSnapshots = await env.readChain.getAccounts(candidates.map((c) => c.addresses.pool));
    const found = candidates.filter((_, i) => poolSnapshots[i]!.account !== null && poolSnapshots[i]!.account!.owner === DBC_PROGRAM);
    if (found.length === 0) return (await wrongCluster()) ?? { status: 'no-pool', baseMint };
    if (found.length > 1) return (await wrongCluster()) ?? { status: 'non-official', baseMint, pool: null, failures: ['multiple-approved-config-pools'] };
    const candidate = found[0]!;

    const [pool, config, quoteVault, baseVault, mint] = await env.readChain.getAccounts([
      candidate.addresses.pool,
      candidate.config,
      candidate.addresses.quoteVault,
      candidate.addresses.baseVault,
      baseMint,
    ]);
    const state = checkOfficialPoolState(
      { pool: pool!, config: config!, quoteVault: quoteVault!, baseVault: baseVault!, mint: mint! },
      { baseMint, registry: policy.registry, thresholdAtoms: candidate.thresholdAtoms },
    );
    if (!state.ok) return (await wrongCluster()) ?? { status: 'non-official', baseMint, pool: candidate.addresses.pool, failures: state.failures };

    const poolCreator = state.pool.creator;
    const cache = env.verificationCache;
    const cached = await cache?.launchRecord(policy.sha256, baseMint).catch(() => null) ?? null;
    if (env.launchRecords === null && cached === null) {
      return { status: 'unavailable', baseMint, reason: 'record-source-unavailable', detail: 'No launch-record source is configured, so official recognition cannot be checked.' };
    }
    const failures: string[] = [];
    const unavailableEvidence: string[] = [];
    const tried = new Set<string>();
    const tryRecords = async (candidates: readonly Uint8Array[]): Promise<OfficialTradeGate | null> => {
      for (const bytes of candidates) {
        const sha256 = await sha256Hex(bytes);
        if (tried.has(sha256)) continue;
        tried.add(sha256);
        const parsed = parseLaunchRecordEnvelope(bytes);
        if (!parsed.ok) {
          failures.push('launch-record-malformed');
          continue;
        }
        const r = parsed.value.record;
        if (r.baseMint !== baseMint || r.pool !== candidate.addresses.pool || r.config !== candidate.config) {
          failures.push('launch-record-for-other-pool');
          continue;
        }
        const creator = r.creator;
        const cachedVerdict =
          cached !== null && cached.sha256 === sha256 && cached.verifier === VERIFIER_VERSION && cached.creation !== undefined && creator === poolCreator;
        let oracleStatus: string;
        let recordSha256: string;
        let creation: OfficialTradeGate['creation'];
        if (cachedVerdict) {
          if (r.policy.sha256 !== policy.sha256 || r.cluster.genesisHash !== policy.genesisHash) {
            failures.push('launch-record:cached-record-invalid');
            continue;
          }
          oracleStatus = r.oracle.selection.status;
          recordSha256 = await launchRecordSha256(r);
          creation = { signature: parsed.value.creationSignature, slot: cached!.creation!.slot, blockTime: cached!.creation!.blockTime };
        } else {
          const recognition = await verifyOfficialLaunch(parsed.value, {
            policy,
            chain,
            readChain: env.readChain,
            fetchArweave: env.fetchArweave,
            historicalAccounts: env.historicalAccounts,
          });
          if (!recognition.official) {
            failures.push(...recognition.failures.map((f) => `launch-record:${f}`));
            if (recognition.failures.length > 0 && recognition.failures.every((f) => EVIDENCE_UNAVAILABLE_FAILURES.has(f))) unavailableEvidence.push(...recognition.failures);
            continue;
          }
          if (recognition.baseMint !== baseMint || recognition.pool !== candidate.addresses.pool || recognition.config !== candidate.config || recognition.creator !== creator) {
            failures.push('launch-record-binding-mismatch');
            continue;
          }
          oracleStatus = recognition.oracleStatus;
          recordSha256 = recognition.recordSha256;
          creation = recognition.creation;
        }
        const gate: OfficialTradeGate = Object.freeze({
          status: 'official',
          baseMint,
          pool: candidate.addresses.pool,
          config: candidate.config,
          creator,
          poolCreator,
          baseVault: candidate.addresses.baseVault,
          quoteVault: candidate.addresses.quoteVault,
          thresholdAtoms: state.thresholdAtoms,
          record: parsed.value,
          recordSha256,
          creation,
          oracleStatus,
          contextSlot: pool!.contextSlot,
          trading: state.trading,
          quoteReserve: state.pool.quoteReserve,
        });
        verifiedGates.add(gate);
        if (!cachedVerdict) await cache?.rememberLaunchRecord(policy.sha256, baseMint, { bytes: bytes.slice(), sha256, verifier: VERIFIER_VERSION, creation: { slot: creation.slot, blockTime: creation.blockTime } }).catch(() => undefined);
        return gate;
      }
      return null;
    };

    const quick = [...(cached ? [cached.bytes] : []), ...((await env.launchRecords?.quickCandidates?.({ baseMint, creator: poolCreator }).catch(() => [])) ?? [])];
    const fromQuick = await tryRecords(quick);
    if (fromQuick) return fromQuick;
    if (env.launchRecords === null) {
      return { status: 'unavailable', baseMint, reason: 'record-source-unavailable', detail: 'No launch-record source is configured, so official recognition cannot be checked.' };
    }
    let recordCandidates: LaunchRecordCandidates;
    try {
      recordCandidates = await env.launchRecords.findLaunchRecords({
        baseMint,
        creator: poolCreator,
        expected: { pool: candidate.addresses.pool, config: candidate.config, approved: launchRecordApprovalCheck(chain) },
      });
    } catch (error) {
      return {
        status: 'unavailable',
        baseMint,
        reason: 'record-source-failed',
        detail: `Launch records could not be read right now (${error instanceof Error ? error.message : String(error)}), so official status cannot be checked.`,
      };
    }
    const lookupIncomplete = !Array.isArray(recordCandidates) && (recordCandidates as { incomplete: boolean }).incomplete === true;
    const fromSearch = await tryRecords(Array.isArray(recordCandidates) ? (recordCandidates as readonly Uint8Array[]) : (recordCandidates as { candidates: readonly Uint8Array[] }).candidates);
    if (fromSearch) return fromSearch;
    const clusterProblem = await wrongCluster();
    if (clusterProblem) return clusterProblem;
    const noValidRecord = cached === null && state.config.activationType === 1 && pool!.contextBlockTime - state.pool.activationPoint >= OLD_POOL_NO_RECORD_SECONDS;
    const advice = (detail: string) => (noValidRecord ? ({ treatAsNotOfficial: true, detail: `${NO_VALID_RECORD_SENTENCE} (${detail})` } as const) : { detail });
    if (unavailableEvidence.length > 0) {
      return {
        status: 'unavailable',
        baseMint,
        reason: 'evidence-unavailable',
        ...advice(`Required launch evidence cannot be read right now (${[...new Set(unavailableEvidence)].join(', ')}), so official status cannot be proven. This can be a provider without full transaction history or an unreachable Arweave gateway.`),
      };
    }
    if (lookupIncomplete) {
      return {
        status: 'unavailable',
        baseMint,
        reason: 'record-lookup-incomplete',
        ...advice('No launch record verified, and the launch records of this token could not all be checked right now (the index listed more items than can be inspected, an item could not be read, or an item could not be attributed), so official status cannot be established.'),
      };
    }
    if (failures.length === 0) {
      const age = pool!.contextBlockTime - state.pool.activationPoint;
      if (state.config.activationType === 1 && age < RECORD_INDEXING_GRACE_SECONDS) {
        return {
          status: 'unavailable',
          baseMint,
          reason: 'record-not-indexed-yet',
          detail: `This pool was created ${age < 0n ? 0n : age} seconds ago and its launch record is not listed by the Arweave index yet, so official status cannot be checked yet.`,
        };
      }
    }
    return { status: 'non-official', baseMint, pool: candidate.addresses.pool, failures: failures.length > 0 ? [...new Set(failures)] : ['launch-record-not-found'] };
  } catch (error) {
    if (error instanceof AllRpcProvidersFailed || error instanceof RpcFailure) {
      return { status: 'unavailable', baseMint, reason: 'rpc-unavailable', detail: error.message };
    }
    throw error;
  }
}
