import type { Address } from '@solana/kit';

import { validateOfficialDammV2Pool } from '../chain/official';
import { MAX_ACCOUNTS_PER_READ } from '../chain/rpc';
import type { AccountSnapshot } from '../chain/types';
import { TOKEN_2022_PROGRAM, decodeDammV2PoolAccounting, decodeDammV2Position, decodeDbcPoolConfig, deriveDammV2PositionAccounts, pendingDammV2PositionFees } from '../meteora';
import type { KnownTokenCandidate, WalletTokenMethod } from '../positions/wallet-tokens';
import { resolveTradeGate, type OfficialTradeGate, type TradeGate } from '../trade/gate';
import type { GraduationEnvironment } from './migrate';

export type WalletFeeRight = Readonly<{
  baseMint: Address;
  gate: OfficialTradeGate;
  dammPool: Address;
  position: Address;
  nftMint: Address;
  nftAccount: Address;
  originalNftAccount: Address;
  role: 'creator' | 'zkfun' | 'holder';
  permanentLockedLiquidity: bigint;
  unlockedLiquidity: bigint;
  vestedLiquidity: bigint;
  pendingZecAtoms: bigint;
  pendingBaseAtoms: bigint;
  claimedZecAtoms: bigint;
  poolSharePpm: bigint;
  contextSlot: bigint;
}>;

export type WalletFeeRights = Readonly<{
  owner: Address;
  rights: readonly WalletFeeRight[];
  otherPositions: number;
  unverifiedPools: number;
  truncated: boolean;
  method: WalletTokenMethod;
  coverage: 'complete' | 'known-accounts';
  notes: readonly string[];
}>;

async function readAll(env: GraduationEnvironment, addresses: readonly Address[]): Promise<AccountSnapshot[]> {
  const out: AccountSnapshot[] = [];
  for (let i = 0; i < addresses.length; i += MAX_ACCOUNTS_PER_READ) out.push(...(await env.readChain.getAccounts(addresses.slice(i, i + MAX_ACCOUNTS_PER_READ))));
  return out;
}

export type ReadWalletFeeRightsOptions = Readonly<{
  candidates?: () => Promise<readonly KnownTokenCandidate[]>;
}>;

export function positionNftCandidates(nftMints: readonly Address[]): readonly KnownTokenCandidate[] {
  return nftMints.map((mint) => ({ mint, accounts: [deriveDammV2PositionAccounts(mint).positionNftAccount] }));
}

export async function readWalletFeeRights(
  env: GraduationEnvironment,
  owner: Address,
  resolveGate: (env: GraduationEnvironment, mint: Address) => Promise<TradeGate> = resolveTradeGate,
  options: ReadWalletFeeRightsOptions = {},
): Promise<WalletFeeRights> {
  const read = await env.graduation.walletTokens.read(owner, TOKEN_2022_PROGRAM, options.candidates);
  const base = { owner, otherPositions: 0, unverifiedPools: 0, truncated: false, method: read.method, coverage: read.coverage, notes: read.notes };
  const byMint = new Map<Address, (typeof read.accounts)[number]>();
  for (const h of read.accounts) {
    if (h.amount !== 1n) continue;
    const seen = byMint.get(h.mint);
    if (!seen || seen.address === deriveDammV2PositionAccounts(h.mint).positionNftAccount) byMint.set(h.mint, h);
  }
  const candidates = [...byMint.values()].map((h) => ({ holding: h, ...deriveDammV2PositionAccounts(h.mint) }));
  if (candidates.length === 0) return { ...base, rights: [] };

  const positionSnapshots = await readAll(env, candidates.map((c) => c.position));
  const positions = candidates
    .map((c, i) => ({ ...c, snapshot: positionSnapshots[i]!, decoded: decodeDammV2Position(positionSnapshots[i]!) }))
    .filter((p) => p.decoded.ok && p.decoded.state.nftMint === p.holding.mint);
  const stateOf = (p: (typeof positions)[number]) => (p.decoded as Extract<typeof p.decoded, { ok: true }>).state;
  const pools = [...new Set(positions.map((p) => stateOf(p).pool))].sort();
  const poolSnapshots = await readAll(env, pools);

  const rights: WalletFeeRight[] = [];
  let otherPositions = 0;
  let unverifiedPools = 0;
  const feeClaimers = new Map<Address, Address | null>();
  for (const snapshot of poolSnapshots) {
    const inPool = positions.filter((p) => stateOf(p).pool === snapshot.address);
    const official = await validateOfficialDammV2Pool(snapshot);
    if (!official.official) {
      otherPositions += inPool.length;
      continue;
    }
    const baseMint = official.pool.tokenAMint;
    const gate = await resolveGate(env, baseMint);
    if (gate.status !== 'official') {
      if (gate.status === 'unavailable') unverifiedPools++;
      else otherPositions += inPool.length;
      continue;
    }
    if (gate.trading !== 'migrated') {
      otherPositions += inPool.length;
      continue;
    }
    if (!feeClaimers.has(gate.config)) {
      const [config] = await env.readChain.getAccounts([gate.config]);
      const decodedConfig = decodeDbcPoolConfig(config!);
      feeClaimers.set(gate.config, decodedConfig.ok ? decodedConfig.state.feeClaimer : null);
    }
    const feeClaimer = feeClaimers.get(gate.config)!;
    const accounting = decodeDammV2PoolAccounting(snapshot.account!.data);
    for (const p of inPool) {
      const s = stateOf(p);
      const pending = pendingDammV2PositionFees(snapshot.account!.data, p.snapshot.account!.data);
      const total = s.unlockedLiquidity + s.vestedLiquidity + s.permanentLockedLiquidity;
      rights.push({
        baseMint,
        gate,
        dammPool: snapshot.address,
        position: p.position,
        nftMint: p.holding.mint,
        nftAccount: p.holding.address,
        originalNftAccount: p.positionNftAccount,
        role: owner === feeClaimer ? 'zkfun' : owner === gate.creator ? 'creator' : 'holder',
        permanentLockedLiquidity: s.permanentLockedLiquidity,
        unlockedLiquidity: s.unlockedLiquidity,
        vestedLiquidity: s.vestedLiquidity,
        pendingZecAtoms: pending.feeB,
        pendingBaseAtoms: pending.feeA,
        claimedZecAtoms: s.totalClaimedBFee,
        poolSharePpm: accounting.liquidity === 0n ? 0n : (total * 1_000_000n) / accounting.liquidity,
        contextSlot: p.snapshot.contextSlot,
      });
    }
  }
  rights.sort((a, b) => (a.baseMint === b.baseMint ? (a.position < b.position ? -1 : 1) : a.baseMint < b.baseMint ? -1 : 1));
  return { ...base, rights, otherPositions, unverifiedPools };
}

export type CreatorFeeRightLocation =
  | Readonly<{ status: 'held'; nftMint: Address; account: Address; holder: Address; transferred: boolean }>
  | Readonly<{ status: 'not-found'; nftMint: Address }>;

export async function locateFeeRight(env: GraduationEnvironment, nftMint: Address): Promise<CreatorFeeRightLocation> {
  const holder = await env.graduation.getNftHolder(nftMint);
  if (holder === null) return { status: 'not-found', nftMint };
  return { status: 'held', nftMint, account: holder.account, holder: holder.owner, transferred: holder.account !== deriveDammV2PositionAccounts(nftMint).positionNftAccount };
}
