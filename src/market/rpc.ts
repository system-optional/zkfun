import {
  createSolanaRpcFromTransport,
  getBase64Encoder,
  isAddress,
  type Address,
  type RpcTransport,
  type Signature,
} from '@solana/kit';
import { isSignatureText } from '../chain/signature';

import { parseTransaction, type ChainTransaction } from '../chain/launch-rpc';
import { defaultTransportFor } from '../chain/rpc-backoff';
import { AllRpcProvidersFailed, DEFAULT_RPC_TIMEOUT_MS, RpcFailure, parseUserRpcUrl, type RpcEndpoint } from '../chain/rpc';
import { createProviderPool, type RpcJob, type RpcRoutes } from '../chain/rpc-routing';
import type { RawAccount } from '../chain/types';
import type { ConfirmationLevel, MarketSignature } from './trades';

export const MAX_SIGNATURES_PER_PAGE = 1000;
export const MAX_SIGNATURE_STATUSES = 256;

export type MarketSignatureStatus = Readonly<{ confirmationStatus: ConfirmationLevel | null; err: unknown }>;

function confirmationLevel(value: unknown, label: string): ConfirmationLevel | null {
  if (value === undefined || value === null) return null;
  if (value === 'processed' || value === 'confirmed' || value === 'finalized') return value;
  throw new RpcFailure('malformed', label, 'confirmation status');
}

export interface MarketChain {
  getSignatures(address: Address, options: Readonly<{ before?: Signature; until?: Signature; limit: number }>): Promise<readonly MarketSignature[]>;
  getTransaction(signature: Signature, options?: Readonly<{ finalized?: boolean }>): Promise<ChainTransaction | null>;
  getSignatureStatuses(signatures: readonly Signature[]): Promise<readonly (MarketSignatureStatus | null)[]>;
  getAccount(address: Address): Promise<Readonly<{ contextSlot: bigint; account: RawAccount | null }>>;
  getTokenLargestAccounts(mint: Address): Promise<readonly Readonly<{ address: Address; amount: bigint }>[]>;
}

export type MarketChainConfig = Readonly<{
  endpoints: readonly RpcEndpoint[];
  userRpcUrl?: string;
  transportFor?: (url: string) => RpcTransport;
  timeoutMs?: number;
  routes?: RpcRoutes;
}>;

type Rpc = ReturnType<typeof createSolanaRpcFromTransport>;

const MARKET_METHOD_JOBS: Readonly<Record<string, RpcJob>> = {
  getSignaturesForAddress: 'history',
  getTransaction: 'history',
  getSignatureStatuses: 'history',
  getMultipleAccounts: 'reads',
  getTokenLargestAccounts: 'reads',
};

export function createMarketChain(config: MarketChainConfig): MarketChain {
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

  async function read<T>(name: string, fn: (rpc: Rpc, label: string) => Promise<T>): Promise<T> {
    const failures: RpcFailure[] = [];
    for (const { label, rpc } of providers(MARKET_METHOD_JOBS[name] ?? 'reads')) {
      try {
        return await fn(rpc, label);
      } catch (error) {
        failures.push(error instanceof RpcFailure ? error : new RpcFailure('unavailable', label, `${name}: ${describe(error)}`, error));
      }
    }
    throw new AllRpcProvidersFailed(failures);
  }

  return {
    getSignatures: (address, options) =>
      read('getSignaturesForAddress', async (rpc, label) => {
        if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > MAX_SIGNATURES_PER_PAGE) throw new RangeError('limit must be 1-1000');
        const r: unknown = await rpc
          .getSignaturesForAddress(address, {
            commitment: 'confirmed',
            limit: options.limit,
            ...(options.before ? { before: options.before } : {}),
            ...(options.until ? { until: options.until } : {}),
          })
          .send({ abortSignal: signal() });
        if (!Array.isArray(r) || r.length > options.limit) throw new RpcFailure('malformed', label, 'signatures for address');
        let previous: bigint | null = null;
        return r.map((entry: unknown) => {
          const e = entry as { signature?: unknown; slot?: unknown; err?: unknown; blockTime?: unknown; transactionIndex?: unknown; confirmationStatus?: unknown };
          if (typeof e?.signature !== 'string' || !isSignatureText(e.signature)) throw new RpcFailure('malformed', label, 'signature info');
          const slot = big(e.slot, label);
          if (previous !== null && slot > previous) throw new RpcFailure('malformed', label, 'signatures are not newest first');
          previous = slot;
          const index = e.transactionIndex;
          return {
            signature: e.signature,
            slot,
            err: e.err ?? null,
            blockTime: e.blockTime === null || e.blockTime === undefined ? null : big(e.blockTime, label),
            transactionIndex: index === undefined || index === null ? null : Number(big(index, label)),
            confirmationStatus: confirmationLevel(e.confirmationStatus, label),
          };
        });
      }),

    getSignatureStatuses: (signatures) =>
      read('getSignatureStatuses', async (rpc, label) => {
        if (signatures.length > MAX_SIGNATURE_STATUSES) throw new RangeError(`at most ${MAX_SIGNATURE_STATUSES} signatures per status read`);
        if (signatures.length === 0) return [];
        const r = (await rpc.getSignatureStatuses([...signatures], { searchTransactionHistory: true }).send({ abortSignal: signal() })) as unknown as { value?: unknown };
        if (!Array.isArray(r?.value) || r.value.length !== signatures.length) throw new RpcFailure('malformed', label, 'signature statuses');
        return r.value.map((entry: unknown) => {
          if (entry === null) return null;
          const e = entry as { confirmationStatus?: unknown; err?: unknown };
          if (typeof e !== 'object') throw new RpcFailure('malformed', label, 'signature status');
          return { confirmationStatus: confirmationLevel(e.confirmationStatus, label), err: e.err ?? null };
        });
      }),

    getTransaction: (signature, options = {}) =>
      read('getTransaction', async (rpc, label) => {
        const r: unknown = await rpc
          .getTransaction(signature, { commitment: options.finalized === true ? 'finalized' : 'confirmed', encoding: 'json', maxSupportedTransactionVersion: 1 })
          .send({ abortSignal: signal() });
        return r === null ? null : parseTransaction(signature, r, label);
      }),

    getAccount: (address) =>
      read('getMultipleAccounts', async (rpc, label) => {
        const r = (await rpc.getMultipleAccounts([address], { commitment: 'confirmed', encoding: 'base64' }).send({ abortSignal: signal() })) as unknown as {
          context?: { slot?: unknown };
          value?: unknown;
        };
        if (!Array.isArray(r?.value) || r.value.length !== 1) throw new RpcFailure('malformed', label, 'account response');
        return { contextSlot: big(r.context?.slot, label), account: parseRawAccount(r.value[0], label) };
      }),

    getTokenLargestAccounts: (mint) =>
      read('getTokenLargestAccounts', async (rpc, label) => {
        const r = (await rpc.getTokenLargestAccounts(mint, { commitment: 'finalized' }).send({ abortSignal: signal() })) as unknown as { value?: unknown };
        if (!Array.isArray(r?.value) || r.value.length > 20) throw new RpcFailure('malformed', label, 'largest token accounts');
        return r.value.map((entry: unknown) => {
          const e = entry as { address?: unknown; amount?: unknown };
          if (typeof e?.address !== 'string' || !isAddress(e.address) || typeof e.amount !== 'string' || !/^\d+$/.test(e.amount)) {
            throw new RpcFailure('malformed', label, 'largest token account entry');
          }
          return { address: e.address, amount: BigInt(e.amount) };
        });
      }),
  };
}

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function parseRawAccount(value: unknown, label: string): RawAccount | null {
  if (value === null) return null;
  const v = value as { owner?: unknown; lamports?: unknown; executable?: unknown; data?: unknown };
  if (typeof v?.owner !== 'string' || !isAddress(v.owner)) throw new RpcFailure('malformed', label, 'account owner');
  if (typeof v.executable !== 'boolean') throw new RpcFailure('malformed', label, 'account executable');
  const data = v.data;
  if (!Array.isArray(data) || data.length !== 2 || data[1] !== 'base64' || typeof data[0] !== 'string' || !BASE64.test(data[0])) {
    throw new RpcFailure('malformed', label, 'account data is not base64');
  }
  return { owner: v.owner, lamports: big(v.lamports, label), executable: v.executable, data: new Uint8Array(getBase64Encoder().encode(data[0])) };
}

function big(value: unknown, label: string): bigint {
  if (typeof value === 'bigint' && value >= 0n) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  throw new RpcFailure('malformed', label, `expected a non-negative integer, got ${String(value)}`);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
