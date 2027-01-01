import { getBase64Encoder, isAddress, type Address } from '@solana/kit';

import { readAddress, readU64 } from '../chain/bytes';
import { SPL_TOKEN_PROGRAM } from '../chain/constants';
import { DEFAULT_RPC_TIMEOUT_MS, RpcFailure, parseUserRpcUrl, type RpcEndpoint } from '../chain/rpc';
import { createWalletTokenReader, type KnownTokenCandidate, type WalletTokenMethod } from '../positions/wallet-tokens';

export type TokenHolding = Readonly<{ mint: Address; amount: bigint; accounts: readonly Address[]; frozen: boolean }>;

export type HoldingsResult = Readonly<{
  owner: Address;
  holdings: readonly TokenHolding[];
  zeroBalanceAccounts: number;
  truncated: boolean;
  method?: WalletTokenMethod;
  coverage?: 'complete' | 'known-accounts';
  notes?: readonly string[];
}>;

export interface HoldingsReader {
  getHoldings(owner: Address, candidates?: () => Promise<readonly KnownTokenCandidate[]>): Promise<HoldingsResult>;
}

export function parseTokenAccountsByOwner(response: unknown, owner: Address, label: string): Omit<HoldingsResult, 'owner'> {
  const malformed = (detail: string) => new RpcFailure('malformed', label, `token accounts by owner: ${detail}`);
  const value = (response as { value?: unknown } | null)?.value;
  if (!Array.isArray(value)) throw malformed('value is not an array');
  const byMint = new Map<Address, { amount: bigint; accounts: Address[]; frozen: boolean }>();
  let zero = 0;
  for (const entry of value as { pubkey?: unknown; account?: { owner?: unknown; data?: unknown } }[]) {
    const data = entry?.account?.data;
    if (typeof entry?.pubkey !== 'string' || !isAddress(entry.pubkey)) throw malformed('pubkey');
    if (entry.account?.owner !== SPL_TOKEN_PROGRAM) throw malformed('account owner is not the SPL Token program');
    if (!Array.isArray(data) || data.length !== 2 || data[1] !== 'base64' || typeof data[0] !== 'string') throw malformed('data encoding');
    const bytes = new Uint8Array(getBase64Encoder().encode(data[0]));
    if (bytes.length !== 165) throw malformed('token account size');
    if (readAddress(bytes, 32) !== owner) throw malformed('token account owner mismatch');
    const state = bytes[108];
    if (state !== 1 && state !== 2) continue;
    const amount = readU64(bytes, 64);
    if (amount === 0n) {
      zero++;
      continue;
    }
    const mint = readAddress(bytes, 0);
    const current = byMint.get(mint) ?? { amount: 0n, accounts: [], frozen: false };
    current.amount += amount;
    current.accounts.push(entry.pubkey);
    current.frozen ||= state === 2;
    byMint.set(mint, current);
  }
  const holdings = [...byMint.entries()]
    .map(([mint, h]) => ({ mint, amount: h.amount, accounts: h.accounts.sort(), frozen: h.frozen }))
    .sort((a, b) => (a.amount === b.amount ? (a.mint < b.mint ? -1 : 1) : a.amount > b.amount ? -1 : 1));
  return {
    holdings,
    zeroBalanceAccounts: zero,
    truncated: false,
  };
}

export function createHoldingsReader(
  config: Readonly<{ endpoints: readonly RpcEndpoint[]; userRpcUrl?: string; timeoutMs?: number }>,
): HoldingsReader {
  const endpoints: RpcEndpoint[] = [];
  if (config.userRpcUrl !== undefined) {
    const parsed = parseUserRpcUrl(config.userRpcUrl);
    if (!parsed.ok) throw new Error(parsed.error);
    endpoints.push({ label: 'User RPC', url: parsed.url });
  }
  endpoints.push(...config.endpoints);
  if (endpoints.length === 0) throw new Error('at least one RPC endpoint is required');
  const timeoutMs = config.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  const reader = createWalletTokenReader({ endpoints, timeoutMs });
  return {
    async getHoldings(owner, candidates) {
      if (!isAddress(owner)) throw new Error('invalid wallet address');
      const read = await reader.read(owner, SPL_TOKEN_PROGRAM, candidates);
      const byMint = new Map<Address, { amount: bigint; accounts: Address[]; frozen: boolean }>();
      for (const a of read.accounts) {
        const current = byMint.get(a.mint) ?? { amount: 0n, accounts: [], frozen: false };
        current.amount += a.amount;
        current.accounts.push(a.address);
        current.frozen ||= a.frozen;
        byMint.set(a.mint, current);
      }
      const holdings = [...byMint.entries()]
        .map(([mint, h]) => ({ mint, amount: h.amount, accounts: h.accounts.sort(), frozen: h.frozen }))
        .sort((a, b) => (a.amount === b.amount ? (a.mint < b.mint ? -1 : 1) : a.amount > b.amount ? -1 : 1));
      return { owner, holdings, zeroBalanceAccounts: read.zeroBalanceAccounts, truncated: false, method: read.method, coverage: read.coverage, notes: read.notes };
    },
  };
}
