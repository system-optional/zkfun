import type { Address } from '@solana/kit';

import { DBC_PROGRAM, WRAPPED_ZEC_MINT } from '../chain/constants';
import { addressBytes, type ProgramAccountsChain } from '../chain/program-accounts';
import type { AccountSnapshot } from '../chain/types';
import { decodeDbcVirtualPool, deriveDbcPoolAddressOnly, type DbcVirtualPoolState } from '../meteora';
import type { ApprovedConfigRegistry } from '../policy/selector';

export const DBC_VIRTUAL_POOL_SIZE = 424;
export const DBC_POOL_CONFIG_OFFSET = 72;

export type PoolCandidate = Readonly<{
  baseMint: Address;
  pool: Address;
  config: Address;
  thresholdAtoms: bigint;
  creator: Address;
  activationPoint: bigint;
  state: DbcVirtualPoolState;
  snapshot: AccountSnapshot;
  addressChecked: boolean;
}>;

export type DiscoveryOptions = Readonly<{
  checkAddresses?: boolean;
  maxSweepAgeSeconds?: number;
  minContextSlot?: bigint;
}>;

export type ChainDiscovery = Readonly<{
  candidates: readonly PoolCandidate[];
  rejected: readonly Readonly<{ address: Address; reason: string }>[];
  duplicateMints: readonly Address[];
  configsQueried: number;
  endpoint: string;
  contextSlot: bigint;
  contextBlockTime: bigint;
  configSnapshots?: readonly AccountSnapshot[];
  pendingMints?: readonly Address[];
  unresolved?: number;
}>;

export function candidateFromSnapshot(snapshot: AccountSnapshot, entry: Readonly<{ configAddress: Address | null; thresholdAtoms: bigint }>, checkAddresses: boolean): Readonly<{ ok: true; candidate: PoolCandidate } | { ok: false; reason: string }> {
  const config = entry.configAddress!;
  const decoded = decodeDbcVirtualPool(snapshot);
  if (!decoded.ok) return { ok: false, reason: decoded.failure };
  const state = decoded.state;
  if (state.config !== config) return { ok: false, reason: 'config-mismatch' };
  if (checkAddresses && !poolAddressMatches(config, state.baseMint, snapshot.address)) return { ok: false, reason: 'pool-address-not-derived' };
  return { ok: true, candidate: { baseMint: state.baseMint, pool: snapshot.address, config, thresholdAtoms: entry.thresholdAtoms, creator: state.creator, activationPoint: state.activationPoint, state, snapshot, addressChecked: checkAddresses } };
}

export async function discoverZkfunPools(chain: ProgramAccountsChain, registry: ApprovedConfigRegistry, options: DiscoveryOptions = {}): Promise<ChainDiscovery> {
  const checkAddresses = options.checkAddresses ?? true;
  const configs = registry.filter((e) => e.configAddress !== null);
  const candidates: PoolCandidate[] = [];
  const rejected: { address: Address; reason: string }[] = [];
  const seenMints = new Map<Address, number>();
  const oneBlockTime = chain.getBlockTime !== undefined;
  let endpoint = '';
  let contextSlot = 0n;
  let contextBlockTime = 0n;
  const answers: { entry: (typeof configs)[number]; result: Awaited<ReturnType<ProgramAccountsChain['getProgramAccounts']>> }[] = [];
  for (const entry of configs) {
    const config = entry.configAddress!;
    const result = await chain.getProgramAccounts(DBC_PROGRAM, [{ dataSize: DBC_VIRTUAL_POOL_SIZE }, { memcmp: { offset: DBC_POOL_CONFIG_OFFSET, bytes: addressBytes(config) } }], oneBlockTime || options.minContextSlot !== undefined ? { ...(oneBlockTime ? { blockTime: false } : {}), ...(options.minContextSlot !== undefined ? { minContextSlot: options.minContextSlot } : {}) } : undefined);
    endpoint = result.endpoint;
    if (contextSlot === 0n || result.contextSlot < contextSlot) {
      contextSlot = result.contextSlot;
      contextBlockTime = result.contextBlockTime;
    }
    answers.push({ entry, result });
  }
  if (oneBlockTime && configs.length > 0) {
    const checked = await chain.getBlockTime!(contextSlot, options.maxSweepAgeSeconds === undefined ? undefined : { maxAgeSeconds: options.maxSweepAgeSeconds, anchorSlots: 100 });
    contextBlockTime = checked.blockTime;
    endpoint = endpoint || checked.endpoint;
  }
  for (const { entry, result } of answers) {
    for (let ai = 0; ai < result.accounts.length; ai++) {
      const account = result.accounts[ai]!;
      if (ai > 0 && ai % 1_000 === 0) await yieldToEventLoop();
      const snapshot: AccountSnapshot = {
        address: account.address,
        contextSlot: result.contextSlot,
        contextBlockTime: oneBlockTime ? contextBlockTime : result.contextBlockTime,
        account: { owner: account.owner, lamports: account.lamports, executable: account.executable, data: account.data },
      };
      const built = candidateFromSnapshot(snapshot, entry, checkAddresses);
      if (!built.ok) {
        rejected.push({ address: account.address, reason: built.reason });
        continue;
      }
      seenMints.set(built.candidate.baseMint, (seenMints.get(built.candidate.baseMint) ?? 0) + 1);
      candidates.push(built.candidate);
    }
  }
  candidates.sort((a, b) => (a.activationPoint === b.activationPoint ? (a.baseMint < b.baseMint ? -1 : 1) : a.activationPoint > b.activationPoint ? -1 : 1));
  return {
    candidates,
    rejected,
    duplicateMints: [...seenMints].filter(([, n]) => n > 1).map(([m]) => m),
    configsQueried: configs.length,
    endpoint,
    contextSlot,
    contextBlockTime,
  };
}

export function poolAddressMatches(config: Address, baseMint: Address, pool: Address): boolean {
  return deriveDbcPoolAddressOnly(config, baseMint, WRAPPED_ZEC_MINT) === pool;
}

export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
