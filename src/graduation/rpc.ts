import {
  createSolanaRpcFromTransport,
  getBase64Encoder,
  isAddress,
  type Address,
  type Base64EncodedWireTransaction,
  type RpcTransport,
} from '@solana/kit';

import { readAddress, readU64 } from '../chain/bytes';
import { defaultTransportFor } from '../chain/rpc-backoff';
import { AllRpcProvidersFailed, DEFAULT_RPC_TIMEOUT_MS, RpcFailure, parseUserRpcUrl, type RpcEndpoint } from '../chain/rpc';
import { createProviderPool, type RpcJob, type RpcRoutes } from '../chain/rpc-routing';
import { TOKEN_2022_PROGRAM, decodeToken2022Account } from '../meteora';
import { createWalletTokenReader, type WalletTokenReader } from '../positions/wallet-tokens';

export type SimulationWithAccounts = Readonly<{ err: unknown; logs: readonly string[]; unitsConsumed: bigint | null; lamports: readonly (bigint | null)[] }>;

export type Token2022Holding = Readonly<{ address: Address; mint: Address; amount: bigint }>;

export interface GraduationChain {
  simulateWithAccounts(wire: Base64EncodedWireTransaction, accounts: readonly Address[]): Promise<SimulationWithAccounts>;
  getFeeForMessage(messageBase64: string): Promise<bigint | null>;
  getToken2022AccountsByOwner(owner: Address): Promise<Readonly<{ accounts: readonly Token2022Holding[]; truncated: boolean }>>;
  walletTokens: WalletTokenReader;
  getNftHolder(nftMint: Address): Promise<Readonly<{ account: Address; owner: Address }> | null>;
}

export function createGraduationChain(
  config: Readonly<{ endpoints: readonly RpcEndpoint[]; userRpcUrl?: string; transportFor?: (url: string) => RpcTransport; timeoutMs?: number; routes?: RpcRoutes }>,
): GraduationChain {
  const endpoints: RpcEndpoint[] = [];
  if (config.userRpcUrl !== undefined) {
    const parsed = parseUserRpcUrl(config.userRpcUrl);
    if (!parsed.ok) throw new Error(parsed.error);
    endpoints.push({ label: 'User RPC', url: parsed.url });
  }
  endpoints.push(...config.endpoints);
  if (endpoints.length === 0) throw new Error('at least one RPC endpoint is required');
  const transportFor = config.transportFor ?? defaultTransportFor;
  const providers = createProviderPool(endpoints, config.routes, (url) => createSolanaRpcFromTransport(transportFor(url)));
  const timeoutMs = config.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  const signal = () => AbortSignal.timeout(timeoutMs);
  type Rpc = ReturnType<typeof createSolanaRpcFromTransport>;
  const JOBS: Readonly<Record<string, RpcJob>> = { simulateTransaction: 'simulation', getFeeForMessage: 'wallet', getTokenAccountsByOwner: 'wallet', getTokenLargestAccounts: 'reads', getMultipleAccounts: 'reads' };

  async function read<T>(name: string, fn: (rpc: Rpc, label: string) => Promise<T>): Promise<T> {
    const failures: RpcFailure[] = [];
    for (const { label, rpc } of providers(JOBS[name] ?? 'wallet')) {
      try {
        return await fn(rpc, label);
      } catch (error) {
        failures.push(error instanceof RpcFailure ? error : new RpcFailure('unavailable', label, `${name}: ${error instanceof Error ? error.message : String(error)}`, error));
      }
    }
    throw new AllRpcProvidersFailed(failures);
  }

  const big = (value: unknown, label: string): bigint => {
    if (typeof value === 'bigint' && value >= 0n) return value;
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
    throw new RpcFailure('malformed', label, `expected a non-negative integer, got ${String(value)}`);
  };

  const walletEndpoints = config.routes?.wallet && config.routes.wallet.length > 0 ? config.routes.wallet : endpoints;

  return {
    walletTokens: createWalletTokenReader({ endpoints: walletEndpoints }),

    getNftHolder: (nftMint) =>
      read('getTokenLargestAccounts', async (rpc, label) => {
        const r = (await rpc.getTokenLargestAccounts(nftMint, { commitment: 'finalized' }).send({ abortSignal: signal() })) as unknown as { value?: unknown };
        if (!Array.isArray(r?.value)) throw new RpcFailure('malformed', label, 'largest token accounts');
        const holding = (r.value as { address?: unknown; amount?: unknown }[]).find((e) => e?.amount === '1');
        if (holding === undefined) return null;
        if (typeof holding.address !== 'string' || !isAddress(holding.address)) throw new RpcFailure('malformed', label, 'largest token account address');
        const a = (await rpc.getMultipleAccounts([holding.address], { commitment: 'finalized', encoding: 'base64' }).send({ abortSignal: signal() })) as unknown as { context: { slot: unknown }; value: ({ owner: unknown; data: unknown; lamports: unknown; executable: unknown } | null)[] };
        const raw = a?.value?.[0];
        if (raw === null || raw === undefined) return null;
        const data = raw.data;
        if (!Array.isArray(data) || data[1] !== 'base64' || typeof data[0] !== 'string' || typeof raw.owner !== 'string') throw new RpcFailure('malformed', label, 'holder account');
        const account = holding.address as Address;
        const decoded = decodeToken2022Account({ address: account, contextSlot: 0n, contextBlockTime: 0n, account: { owner: raw.owner as Address, lamports: 0n, executable: false, data: new Uint8Array(getBase64Encoder().encode(data[0])) } });
        if (decoded === null || decoded.mint !== nftMint || decoded.amount !== 1n) return null;
        return { account, owner: decoded.owner };
      }),

    async simulateWithAccounts(wire, accounts) {
      const { rpc, label } = providers('simulation')[0]!;
      const r = (await rpc
        .simulateTransaction(wire, {
          encoding: 'base64',
          sigVerify: false,
          replaceRecentBlockhash: false,
          commitment: 'confirmed',
          accounts: { addresses: [...accounts], encoding: 'base64' },
        })
        .send({ abortSignal: signal() })) as unknown as { value: { err: unknown; logs: unknown; unitsConsumed: unknown; accounts: unknown } };
      const v = r?.value;
      if (!v || !(v.logs === null || Array.isArray(v.logs)) || !(v.accounts === null || v.accounts === undefined || Array.isArray(v.accounts))) {
        throw new RpcFailure('malformed', label, 'simulation');
      }
      const list = (v.accounts as ({ lamports?: unknown } | null)[] | null | undefined) ?? [];
      if (v.err === null && list.length !== accounts.length) throw new RpcFailure('malformed', label, 'simulation accounts');
      return {
        err: v.err ?? null,
        logs: ((v.logs as unknown[] | null) ?? []).map(String),
        unitsConsumed: v.unitsConsumed === undefined || v.unitsConsumed === null ? null : big(v.unitsConsumed, label),
        lamports: list.map((a) => (a === null ? null : big(a.lamports, label))),
      };
    },

    getFeeForMessage: (messageBase64) =>
      read('getFeeForMessage', async (rpc, label) => {
        const r = (await rpc.getFeeForMessage(messageBase64 as never, { commitment: 'confirmed' }).send({ abortSignal: signal() })) as unknown as { value: unknown };
        return r?.value === null || r?.value === undefined ? null : big(r.value, label);
      }),

    getToken2022AccountsByOwner: (owner) =>
      read('getTokenAccountsByOwner', async (rpc, label) => {
        if (!isAddress(owner)) throw new Error('invalid wallet address');
        const r = (await rpc
          .getTokenAccountsByOwner(owner, { programId: TOKEN_2022_PROGRAM }, { commitment: 'finalized', encoding: 'base64' })
          .send({ abortSignal: signal() })) as unknown as { value: { pubkey: unknown; account: { owner: unknown; data: unknown } }[] };
        if (!Array.isArray(r?.value)) throw new RpcFailure('malformed', label, 'token-2022 accounts');
        const out: Token2022Holding[] = [];
        for (const entry of r.value) {
          const data = entry.account?.data;
          if (typeof entry.pubkey !== 'string' || !isAddress(entry.pubkey) || entry.account?.owner !== TOKEN_2022_PROGRAM) throw new RpcFailure('malformed', label, 'token-2022 account');
          if (!Array.isArray(data) || data[1] !== 'base64' || typeof data[0] !== 'string') throw new RpcFailure('malformed', label, 'token-2022 data');
          const bytes = new Uint8Array(getBase64Encoder().encode(data[0]));
          if (bytes.length < 165 || readAddress(bytes, 32) !== owner) throw new RpcFailure('malformed', label, 'token-2022 account layout');
          const amount = readU64(bytes, 64);
          if (amount > 0n) out.push({ address: entry.pubkey, mint: readAddress(bytes, 0), amount });
        }
        out.sort((a, b) => (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));
        return { accounts: out, truncated: false };
      }),
  };
}
