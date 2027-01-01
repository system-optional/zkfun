import type { Address } from '@solana/kit';

import { WRAPPED_ZEC_MINT, SPL_TOKEN_PROGRAM } from '../chain/constants';
import { decodeTokenMetadata, deriveTokenMetadataAddress, type TokenMetadataState } from '../chain/metaplex';
import { readDbcPoolInspection } from '../chain/reads';
import type { ReadOnlyChain } from '../chain/rpc';
import { decodeSplMint } from '../chain/zec-mint';
import { deriveDbcLaunchAddresses } from '../meteora';
import type { ApprovedConfigRegistry } from '../policy/selector';

export type TokenRouteState = Readonly<{
  mint: Address;
  contextSlot: bigint;
  mintAccount:
    | Readonly<{ kind: 'spl-mint'; supply: bigint; decimals: number; mintAuthority: Address | null; freezeAuthority: Address | null }>
    | Readonly<{ kind: 'missing' }>
    | Readonly<{ kind: 'not-an-spl-mint'; owner: Address }>;
  metadata: TokenMetadataState | null;
  pool:
    | Readonly<{ kind: 'no-approved-configs' }>
    | Readonly<{ kind: 'not-found' }>
    | Readonly<{
        kind: 'found';
        address: Address;
        config: Address;
        thresholdAtoms: bigint;
        inspectionOk: boolean;
        migrationProgress: string | null;
        quoteReserve: bigint | null;
        creator: Address | null;
      }>;
}>;

export async function readTokenRouteState(readChain: ReadOnlyChain, mint: Address, registry: ApprovedConfigRegistry | null): Promise<TokenRouteState> {
  const metadataAddress = await deriveTokenMetadataAddress(mint);
  const candidates = (registry ?? [])
    .filter((entry) => entry.configAddress !== null)
    .map((entry) => ({ thresholdAtoms: entry.thresholdAtoms, config: entry.configAddress!, pool: deriveDbcLaunchAddresses(entry.configAddress!, mint, WRAPPED_ZEC_MINT).pool }));
  const [mintSnapshot, metadataSnapshot, ...poolSnapshots] = await readChain.getAccounts([mint, metadataAddress, ...candidates.map((c) => c.pool)]);

  let mintAccount: TokenRouteState['mintAccount'] = { kind: 'missing' };
  const raw = mintSnapshot!.account;
  if (raw !== null) {
    try {
      if (raw.owner !== SPL_TOKEN_PROGRAM) throw new Error('owner');
      const decoded = decodeSplMint(raw.data);
      mintAccount = { kind: 'spl-mint', supply: decoded.supply, decimals: decoded.decimals, mintAuthority: decoded.mintAuthority, freezeAuthority: decoded.freezeAuthority };
    } catch {
      mintAccount = { kind: 'not-an-spl-mint', owner: raw.owner };
    }
  }

  let pool: TokenRouteState['pool'] = candidates.length === 0 ? { kind: 'no-approved-configs' } : { kind: 'not-found' };
  const index = poolSnapshots.findIndex((s) => s.account !== null);
  if (index >= 0) {
    const candidate = candidates[index]!;
    const inspection = await readDbcPoolInspection(readChain, candidate.pool, { expectedConfig: candidate.config });
    pool = {
      kind: 'found',
      address: candidate.pool,
      config: candidate.config,
      thresholdAtoms: candidate.thresholdAtoms,
      inspectionOk: inspection.ok,
      migrationProgress: inspection.ok ? inspection.pool.migrationProgress : null,
      quoteReserve: inspection.ok ? inspection.pool.quoteReserve : null,
      creator: inspection.ok ? inspection.pool.creator : null,
    };
  }
  return { mint, contextSlot: mintSnapshot!.contextSlot, mintAccount, metadata: decodeTokenMetadata(metadataSnapshot!), pool };
}
