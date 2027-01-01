import { getBase64Encoder, isAddress, type Address } from '@solana/kit';

import { readAddress, readU64 } from '../chain/bytes';
import { SPL_TOKEN_PROGRAM } from '../chain/constants';
import { addressBytes, createProgramAccountsChain, ProgramAccountsUnsupported, type ProgramAccountsChain } from '../chain/program-accounts';
import { DEFAULT_RPC_TIMEOUT_MS, MAX_ACCOUNTS_PER_READ, createReadOnlyChain, type ReadOnlyChain, type RpcEndpoint } from '../chain/rpc';
import type { AccountSnapshot } from '../chain/types';
import { associatedTokenAddress } from '../launch/instructions';
import { TOKEN_2022_PROGRAM } from '../meteora';

export type WalletTokenAccount = Readonly<{ address: Address; program: Address; mint: Address; owner: Address; amount: bigint; frozen: boolean }>;

export type WalletTokenMethod = 'owner-index' | 'program-scan' | 'known-accounts';

export type KnownTokenCandidate = Readonly<{ mint: Address; accounts?: readonly Address[] }>;

export type WalletTokenRead = Readonly<{
  owner: Address;
  program: Address;
  accounts: readonly WalletTokenAccount[];
  zeroBalanceAccounts: number;
  method: WalletTokenMethod;
  coverage: 'complete' | 'known-accounts';
  candidates: number;
  endpoint: string;
  notes: readonly string[];
}>;

export class WalletTokenReadFailed extends Error {
  constructor(
    readonly kind: 'unsupported' | 'unavailable',
    readonly notes: readonly string[],
  ) {
    super(kind === 'unsupported' ? `The RPC refuses wallet token-account reads: ${notes.join('; ')}` : `Wallet token accounts could not be read right now: ${notes.join('; ')}`);
    this.name = 'WalletTokenReadFailed';
  }
}

export interface WalletTokenReader {
  read(owner: Address, program: Address, candidates?: () => Promise<readonly KnownTokenCandidate[]>): Promise<WalletTokenRead>;
}

const UNSUPPORTED_HTTP = new Set([401, 403, 404, 405, 410, 501]);
const TRANSIENT_REFUSAL = /concurrency|capped|contention|rate limit|too many|busy|overload|try again/i;
class Refused extends Error {}
const refusedOwnerIndex = new Map<string, string>();

export function resetWalletTokenCapabilityMemory(): void {
  refusedOwnerIndex.clear();
}

export function decodeWalletTokenAccount(address: Address, program: Address, data: Uint8Array): Omit<WalletTokenAccount, 'address' | 'program'> | null {
  if (program === SPL_TOKEN_PROGRAM ? data.length !== 165 : data.length < 165 || (data.length > 165 && data[165] !== 2)) return null;
  const state = data[108];
  if (state !== 1 && state !== 2) return null;
  return { mint: readAddress(data, 0), owner: readAddress(data, 32), amount: readU64(data, 64), frozen: state === 2 };
}

export function parseOwnerIndexAnswer(result: unknown, owner: Address, program: Address): { accounts: WalletTokenAccount[]; zero: number } {
  const value = (result as { value?: unknown } | null)?.value;
  if (!Array.isArray(value)) throw new Error('malformed: value is not an array');
  const accounts: WalletTokenAccount[] = [];
  let zero = 0;
  const seen = new Set<string>();
  for (const entry of value as { pubkey?: unknown; account?: { owner?: unknown; data?: unknown } }[]) {
    const data = entry?.account?.data;
    if (typeof entry?.pubkey !== 'string' || !isAddress(entry.pubkey) || seen.has(entry.pubkey)) throw new Error('malformed: pubkey');
    seen.add(entry.pubkey);
    if (entry.account?.owner !== program) throw new Error('malformed: account is not owned by the token program');
    if (!Array.isArray(data) || data.length !== 2 || data[1] !== 'base64' || typeof data[0] !== 'string') throw new Error('malformed: data encoding');
    const bytes = new Uint8Array(getBase64Encoder().encode(data[0]));
    const decoded = decodeWalletTokenAccount(entry.pubkey, program, bytes);
    if (decoded === null) {
      if (bytes.length >= 165 && (bytes[108] === 0)) continue;
      throw new Error('malformed: token account layout');
    }
    if (decoded.owner !== owner) throw new Error('malformed: token account owner mismatch');
    if (decoded.amount === 0n) zero++;
    else accounts.push({ address: entry.pubkey, program, ...decoded });
  }
  return { accounts: sortAccounts(accounts), zero };
}

const sortAccounts = (a: WalletTokenAccount[]) => a.sort((x, y) => (x.mint === y.mint ? (x.address < y.address ? -1 : 1) : x.mint < y.mint ? -1 : 1));

type FetchImpl = (input: string, init?: RequestInit) => Promise<Response>;

export type WalletTokenReaderConfig = Readonly<{
  endpoints: readonly RpcEndpoint[];
  fetchImpl?: FetchImpl;
  timeoutMs?: number;
  programAccounts?: ProgramAccountsChain;
  readChain?: ReadOnlyChain;
}>;

export function createWalletTokenReader(config: WalletTokenReaderConfig): WalletTokenReader {
  if (config.endpoints.length === 0) throw new Error('at least one RPC endpoint is required');
  const doFetch: FetchImpl = config.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeoutMs = config.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  const programAccounts = config.programAccounts ?? createProgramAccountsChain({ endpoints: config.endpoints, fetchImpl: config.fetchImpl, timeoutMs });
  const readChain = config.readChain ?? createReadOnlyChain({ endpoints: config.endpoints });

  async function ownerIndex(endpoint: RpcEndpoint, owner: Address, program: Address): Promise<unknown> {
    let response: Response;
    try {
      response = await doFetch(endpoint.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTokenAccountsByOwner', params: [owner, { programId: program }, { commitment: 'finalized', encoding: 'base64' }] }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : String(error));
    }
    if (UNSUPPORTED_HTTP.has(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      throw new Refused(`HTTP ${response.status}`);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`HTTP ${response.status}`);
    }
    const json = (await response.json()) as { result?: unknown; error?: { code?: unknown; message?: unknown } };
    if (json.error !== undefined && json.error !== null) {
      const message = `${String(json.error.code ?? '')} ${String(json.error.message ?? '')}`.trim().slice(0, 160);
      if (json.error.code === -32005 || json.error.code === -32603 || TRANSIENT_REFUSAL.test(message)) throw new Error(message);
      throw new Refused(message);
    }
    return json.result;
  }

  return {
    async read(owner, program, candidates) {
      if (!isAddress(owner)) throw new Error('invalid wallet address');
      if (program !== SPL_TOKEN_PROGRAM && program !== TOKEN_2022_PROGRAM) throw new Error('unsupported token program');
      const notes: string[] = [];
      let outage = false;

      for (const endpoint of config.endpoints) {
        const refused = refusedOwnerIndex.get(endpoint.url);
        if (refused !== undefined) {
          notes.push(`${endpoint.label} refuses getTokenAccountsByOwner (${refused}).`);
          continue;
        }
        try {
          const { accounts, zero } = parseOwnerIndexAnswer(await ownerIndex(endpoint, owner, program), owner, program);
          return { owner, program, accounts, zeroBalanceAccounts: zero, method: 'owner-index', coverage: 'complete', candidates: 0, endpoint: endpoint.label, notes };
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          if (error instanceof Refused) {
            refusedOwnerIndex.set(endpoint.url, detail);
            notes.push(`${endpoint.label} refuses getTokenAccountsByOwner (${detail}).`);
          } else {
            outage = true;
            notes.push(`${endpoint.label} could not answer getTokenAccountsByOwner (${detail}).`);
          }
        }
      }

      try {
        const filters = [...(program === SPL_TOKEN_PROGRAM ? [{ dataSize: 165 }] : []), { memcmp: { offset: 32, bytes: addressBytes(owner) } }];
        const r = await programAccounts.getProgramAccounts(program, filters);
        const accounts: WalletTokenAccount[] = [];
        let zero = 0;
        for (const a of r.accounts) {
          const decoded = decodeWalletTokenAccount(a.address, program, a.data);
          if (decoded === null) continue;
          if (decoded.owner !== owner) throw new Error('program scan returned an account of another owner');
          if (decoded.amount === 0n) zero++;
          else accounts.push({ address: a.address, program, ...decoded });
        }
        notes.push('Read with a standard program-account scan instead.');
        return { owner, program, accounts: sortAccounts(accounts), zeroBalanceAccounts: zero, method: 'program-scan', coverage: 'complete', candidates: 0, endpoint: r.endpoint, notes };
      } catch (error) {
        if (!(error instanceof ProgramAccountsUnsupported)) outage = true;
        notes.push(error instanceof ProgramAccountsUnsupported ? 'Program-account scans are refused too.' : `Program-account scan unavailable (${error instanceof Error ? error.message.slice(0, 160) : String(error)}).`);
      }

      if (candidates === undefined) throw new WalletTokenReadFailed(outage ? 'unavailable' : 'unsupported', notes);
      const list = await candidates();
      const addressToMint = new Map<Address, Address>();
      for (const c of list) {
        addressToMint.set(await associatedTokenAddress(owner, c.mint, program), c.mint);
        for (const extra of c.accounts ?? []) addressToMint.set(extra, c.mint);
      }
      const addresses = [...addressToMint.keys()];
      const snapshots: AccountSnapshot[] = [];
      try {
        for (let i = 0; i < addresses.length; i += MAX_ACCOUNTS_PER_READ) snapshots.push(...(await readChain.getAccounts(addresses.slice(i, i + MAX_ACCOUNTS_PER_READ))));
      } catch (error) {
        notes.push(`Standard account reads failed too (${error instanceof Error ? error.message.slice(0, 160) : String(error)}).`);
        throw new WalletTokenReadFailed('unavailable', notes);
      }
      const accounts: WalletTokenAccount[] = [];
      let zero = 0;
      for (const s of snapshots) {
        if (s.account === null || s.account.owner !== program) continue;
        const decoded = decodeWalletTokenAccount(s.address, program, s.account.data);
        if (decoded === null || decoded.owner !== owner || decoded.mint !== addressToMint.get(s.address)) continue;
        if (decoded.amount === 0n) zero++;
        else accounts.push({ address: s.address, program, ...decoded });
      }
      notes.push(`Checked this wallet's standard token accounts for ${list.length} known zkfun ${list.length === 1 ? 'mint' : 'mints'}; tokens held in other, non-standard accounts are not visible through this RPC.`);
      return { owner, program, accounts: sortAccounts(accounts), zeroBalanceAccounts: zero, method: 'known-accounts', coverage: 'known-accounts', candidates: list.length, endpoint: config.endpoints[0]!.label, notes };
    },
  };
}
