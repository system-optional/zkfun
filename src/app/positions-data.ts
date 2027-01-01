import type { Address } from '@solana/kit';

import { mapWithConcurrency } from '../discovery/arweave-index';
import { localLaunchMints } from '../discovery/local-launches';
import type { OfficialLaunchListing } from '../discovery/official-launches';
import { sharedVerificationCache } from '../discovery/verification-cache';
import type { GraduationEnvironment } from '../graduation/migrate';
import { locateFeeRight, positionNftCandidates } from '../graduation/positions';
import { readGraduationStatus } from '../graduation/verify';
import { decodeDbcPoolConfig } from '../meteora';
import type { KnownTokenCandidate } from '../positions/wallet-tokens';
import { resolveTradeGate, type OfficialTradeGate, type TradeGate } from '../trade/gate';
import type { AppEnvironment } from './environment';

export async function knownZkfunMints(environment: AppEnvironment, extra: readonly Address[] = []): Promise<readonly Address[]> {
  if (environment.policy === null) return [];
  const cache = environment.verificationCache ?? sharedVerificationCache();
  const cached = (await cache.knownMints?.(environment.policy.sha256).catch(() => [])) ?? [];
  return [...new Set([...cached, ...localLaunchMints(), ...extra])].sort();
}

export async function holdingCandidates(environment: AppEnvironment, extra: readonly Address[] = []): Promise<readonly KnownTokenCandidate[]> {
  return (await knownZkfunMints(environment, extra)).map((mint) => ({ mint }));
}

export async function feeRightCandidates(
  env: GraduationEnvironment,
  mints: readonly Address[],
  resolveGate: (env: GraduationEnvironment, mint: Address) => Promise<TradeGate> = resolveTradeGate,
): Promise<readonly KnownTokenCandidate[]> {
  const nftMints = await mapWithConcurrency(mints, 3, async (mint): Promise<Address[]> => {
    try {
      const gate = await resolveGate(env, mint);
      if (gate.status !== 'official' || gate.trading !== 'migrated') return [];
      const status = await readGraduationStatus(env, gate);
      return status.phase === 'graduated' && status.evidence.positions ? [status.evidence.positions.creator.nftMint, status.evidence.positions.zkfun.nftMint] : [];
    } catch {
      return [];
    }
  });
  return positionNftCandidates(nftMints.flat());
}

export type TransferredOut = Readonly<{
  listing: OfficialLaunchListing;
  nftMint: Address;
  holder: Address | null;
  holderAccount: Address | null;
}>;

export async function loadTransferredOut(env: GraduationEnvironment, owner: Address, launches: readonly OfficialLaunchListing[], held: ReadonlySet<Address>): Promise<readonly TransferredOut[]> {
  const graduated = launches.filter((l) => l.gate.trading === 'migrated' || l.market?.trading === 'migrated');
  const found = await mapWithConcurrency(graduated, 3, async (listing): Promise<TransferredOut | null> => {
    const status = await readGraduationStatus(env, listing.gate);
    if (status.phase !== 'graduated' || status.evidence.positions === null) return null;
    const right = status.evidence.positions.creator;
    if (held.has(right.position)) return null;
    const where = await locateFeeRight(env, right.nftMint);
    if (where.status === 'held' && where.holder === owner) return null;
    return { listing, nftMint: right.nftMint, holder: where.status === 'held' ? where.holder : null, holderAccount: where.status === 'held' ? where.account : null };
  });
  return found.filter((t): t is TransferredOut => t !== null);
}

export async function operatorAddresses(env: GraduationEnvironment, environment: AppEnvironment): Promise<ReadonlySet<Address>> {
  const configs = (environment.policy?.registry ?? []).flatMap((e) => (e.configAddress ? [e.configAddress] : []));
  if (configs.length === 0) return new Set();
  const snapshots = await env.readChain.getAccounts(configs);
  return new Set(snapshots.flatMap((s) => {
    const d = decodeDbcPoolConfig(s);
    return d.ok ? [d.state.feeClaimer] : [];
  }));
}

export function cachedGateResolver(cache: Map<Address, OfficialTradeGate>) {
  return async (env: GraduationEnvironment, mint: Address): Promise<TradeGate> => {
    const cached = cache.get(mint);
    if (cached) return cached;
    const gate = await resolveTradeGate(env, mint);
    if (gate.status === 'official') cache.set(mint, gate);
    return gate;
  };
}
