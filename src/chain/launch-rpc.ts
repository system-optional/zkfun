import {
  createDefaultRpcTransport,
  createSolanaRpcFromTransport,
  getBase58Encoder,
  getBase64Encoder,
  isAddress,
  type Address,
  type Base64EncodedWireTransaction,
  type RpcTransport,
  type Signature,
} from '@solana/kit';
import { isSignatureText } from './signature';

import { readAddress, readU64 } from './bytes';
import { SPL_TOKEN_PROGRAM } from './constants';
import { AllRpcProvidersFailed, DEFAULT_RPC_TIMEOUT_MS, RpcFailure, parseUserRpcUrl, type RpcEndpoint } from './rpc';
import { httpStatusOf } from './rpc-plain-error';
import { defaultTransportFor } from './rpc-backoff';
import { canVerify, createProviderPool, type RpcJob, type RpcRoutes } from './rpc-routing';

export type ChainInstruction = Readonly<{ programAddress: Address; accounts: readonly Address[]; data: Uint8Array }>;

export type TokenBalance = Readonly<{ account: Address; mint: Address; owner: Address | null; amount: bigint; decimals: number }>;

export type ChainTransaction = Readonly<{
  signature: Signature;
  slot: bigint;
  blockTime: bigint | null;
  err: unknown;
  signers: readonly Address[];
  feePayer: Address;
  recentBlockhash: string;
  accountKeys: readonly Address[];
  instructions: readonly ChainInstruction[];
  innerInstructions: readonly Readonly<{ index: number; instructions: readonly ChainInstruction[] }>[];
  preTokenBalances: readonly TokenBalance[];
  postTokenBalances: readonly TokenBalance[];
  logMessages: readonly string[];
  metaUnavailable?: boolean;
}>;

export type SignatureInfo = Readonly<{ signature: Signature; slot: bigint; err: unknown; blockTime: bigint | null; memo?: string | null }>;

export type SimulationResult = Readonly<{ err: unknown; logs: readonly string[]; unitsConsumed: bigint | null }>;

export interface LaunchChain {
  getGenesisHash(): Promise<string>;
  getLatestBlockhash(): Promise<Readonly<{ blockhash: string; lastValidBlockHeight: bigint; contextSlot: bigint }>>;
  getBlockHeight(): Promise<bigint>;
  isBlockhashValid(blockhash: string): Promise<boolean>;
  simulateTransaction(wire: Base64EncodedWireTransaction): Promise<SimulationResult>;
  sendTransaction(wire: Base64EncodedWireTransaction): Promise<Signature>;
  getSignatureStatus(signature: Signature): Promise<Readonly<{ slot: bigint; confirmationStatus: string | null; err: unknown }> | null>;
  getTransaction(signature: Signature): Promise<ChainTransaction | null>;
  getSignaturesForAddress(
    address: Address,
    options?: Readonly<{
      before?: Signature;
      until?: Signature;
      limit?: number;
      minContextSlot?: bigint;
    }>,
  ): Promise<readonly SignatureInfo[]>;
  getBlockTime(slot: bigint): Promise<bigint | null>;
  getSlot(): Promise<bigint>;
  getBlocks(start: bigint, end: bigint): Promise<readonly bigint[]>;
  getBlockTransactionsTouching(slot: bigint, address: Address): Promise<readonly Signature[] | null>;
  getTokenAccountsByOwner(owner: Address, mint: Address): Promise<readonly Readonly<{ address: Address; amount: bigint }>[]>;
}

export type LaunchChainConfig = Readonly<{
  endpoints: readonly RpcEndpoint[];
  userRpcUrl?: string;
  transportFor?: (url: string) => RpcTransport;
  timeoutMs?: number;
  routes?: RpcRoutes;
}>;

type Rpc = ReturnType<typeof createSolanaRpcFromTransport>;

const LAUNCH_METHOD_JOBS: Readonly<Record<string, RpcJob>> = {
  getGenesisHash: 'reads',
  getLatestBlockhash: 'reads',
  getBlockHeight: 'reads',
  isBlockhashValid: 'verify',
  getSlot: 'reads',
  getTransaction: 'history',
  getSignaturesForAddress: 'history',
  getBlockTime: 'history',
  getBlocks: 'history',
  getBlock: 'history',
  getSignatureStatuses: 'send',
  getTokenAccountsByOwner: 'wallet',
};

const NULL_RETRY_METHODS: ReadonlySet<string> = new Set(['getTransaction', 'getBlock', 'getBlockTime']);

export function createLaunchChain(config: LaunchChainConfig): LaunchChain {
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
  const verifyProviders = createProviderPool(config.routes !== undefined ? [...(config.routes.verify ?? [])] : endpoints.filter(canVerify), undefined, (url) => createSolanaRpcFromTransport(transportFor(url)))('verify');
  const timeoutMs = config.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  const signal = () => AbortSignal.timeout(timeoutMs);

  async function read<T>(name: string, fn: (rpc: Rpc, label: string) => Promise<T>): Promise<T> {
    const failures: RpcFailure[] = [];
    const route = LAUNCH_METHOD_JOBS[name] === 'verify' ? verifyProviders : providers(LAUNCH_METHOD_JOBS[name] ?? 'reads');
    const retryNull = NULL_RETRY_METHODS.has(name);
    let nullAnswer = false;
    let failedAfterNull = false;
    let relayAnsweredNull = false;
    const skipped = (e: (typeof route)[number]) => relayAnsweredNull && e.kind === 'relay';
    for (const [index, entry] of route.entries()) {
      const { label, rpc, kind } = entry;
      if (skipped(entry)) continue;
      try {
        const result = await fn(rpc, label);
        if (retryNull && result === null && route.slice(index + 1).some((e) => !(e.kind === 'relay' && (relayAnsweredNull || kind === 'relay')))) {
          nullAnswer = true;
          if (kind === 'relay') relayAnsweredNull = true;
          continue;
        }
        if (retryNull && result === null && failedAfterNull) break;
        return result;
      } catch (error) {
        failures.push(error instanceof RpcFailure ? error : new RpcFailure('unavailable', label, `${name}: ${describe(error)}`, error));
        if (nullAnswer) failedAfterNull = true;
      }
    }
    if (nullAnswer && !failedAfterNull) return null as T;
    throw new AllRpcProvidersFailed(failures);
  }

  const sendRpcs = new Map<string, Rpc>();
  const sendRpcFor = (url: string): Rpc => {
    let r = sendRpcs.get(url);
    if (r === undefined) sendRpcs.set(url, (r = createSolanaRpcFromTransport(config.transportFor ? config.transportFor(url) : createDefaultRpcTransport({ url }))));
    return r;
  };
  const plainHttp = (label: string) => (error: unknown): never => {
    throw httpStatusOf(error) === null ? error : new RpcFailure('unavailable', label, 'HTTP error', error);
  };

  return {
    getGenesisHash: () =>
      read('getGenesisHash', async (rpc, label) => {
        const hash: unknown = await rpc.getGenesisHash().send({ abortSignal: signal() });
        if (typeof hash !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(hash)) throw new RpcFailure('malformed', label, 'genesis hash');
        return hash;
      }),

    getLatestBlockhash: () =>
      read('getLatestBlockhash', async (rpc, label) => {
        const r = (await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send({ abortSignal: signal() })) as unknown as {
          context: { slot: unknown };
          value: { blockhash: unknown; lastValidBlockHeight: unknown };
        };
        const blockhash = r?.value?.blockhash;
        if (typeof blockhash !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(blockhash)) throw new RpcFailure('malformed', label, 'blockhash');
        return { blockhash, lastValidBlockHeight: big(r.value.lastValidBlockHeight, label), contextSlot: big(r.context?.slot, label) };
      }),

    getBlockHeight: () =>
      read('getBlockHeight', async (rpc, label) => big(await rpc.getBlockHeight({ commitment: 'confirmed' }).send({ abortSignal: signal() }), label)),

    isBlockhashValid: (blockhash) =>
      read('isBlockhashValid', async (rpc, label) => {
        if (typeof blockhash !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(blockhash)) throw new RpcFailure('malformed', label, 'blockhash to check');
        const r: unknown = await rpc.isBlockhashValid(blockhash as Parameters<Rpc['isBlockhashValid']>[0], { commitment: 'confirmed' }).send({ abortSignal: signal() });
        const value = r !== null && typeof r === 'object' ? (r as { value?: unknown }).value : undefined;
        if (typeof value !== 'boolean') throw new RpcFailure('malformed', label, 'isBlockhashValid answer');
        return value;
      }),

    async simulateTransaction(wire) {
      const { rpc, label } = providers('simulation')[0]!;
      const r = (await rpc
        .simulateTransaction(wire, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: false, commitment: 'confirmed' })
        .send({ abortSignal: signal() })
        .catch(plainHttp(label))) as unknown as { value: { err: unknown; logs: unknown; unitsConsumed: unknown } };
      if (!r?.value || !(r.value.logs === null || Array.isArray(r.value.logs))) throw new RpcFailure('malformed', label, 'simulation');
      return {
        err: r.value.err ?? null,
        logs: ((r.value.logs as unknown[] | null) ?? []).map(String),
        unitsConsumed: r.value.unitsConsumed === undefined || r.value.unitsConsumed === null ? null : big(r.value.unitsConsumed, label),
      };
    },

    async sendTransaction(wire) {
      const { label, url } = providers('send')[0]!;
      const rpc = sendRpcFor(url);
      const signature: unknown = await rpc
        .sendTransaction(wire, { encoding: 'base64', preflightCommitment: 'confirmed', skipPreflight: false })
        .send({ abortSignal: signal() })
        .catch(plainHttp(label));
      if (typeof signature !== 'string' || !isSignatureText(signature)) throw new RpcFailure('malformed', label, 'send signature');
      return signature;
    },

    getSignatureStatus: (signature) =>
      read('getSignatureStatuses', async (rpc, label) => {
        const r = (await rpc.getSignatureStatuses([signature], { searchTransactionHistory: true }).send({ abortSignal: signal() })) as unknown as {
          value: ({ slot: unknown; confirmationStatus: unknown; err: unknown } | null)[];
        };
        if (!Array.isArray(r?.value) || r.value.length !== 1) throw new RpcFailure('malformed', label, 'signature statuses');
        const s = r.value[0];
        if (s === null || s === undefined) return null;
        return { slot: big(s.slot, label), confirmationStatus: typeof s.confirmationStatus === 'string' ? s.confirmationStatus : null, err: s.err ?? null };
      }),

    getTransaction: (signature) =>
      read('getTransaction', async (rpc, label) => {
        const r: unknown = await rpc
          .getTransaction(signature, { commitment: 'finalized', encoding: 'json', maxSupportedTransactionVersion: 1 })
          .send({ abortSignal: signal() });
        return r === null ? null : parseTransaction(signature, r, label);
      }),

    getSignaturesForAddress: (address, options = {}) =>
      read('getSignaturesForAddress', async (rpc, label) => {
        const limit = options.limit ?? 1000;
        if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('limit must be 1-1000');
        const r: unknown = await rpc
          .getSignaturesForAddress(address, {
            commitment: 'finalized',
            limit,
            ...(options.before ? { before: options.before } : {}),
            ...(options.until ? { until: options.until } : {}),
            ...(options.minContextSlot !== undefined ? { minContextSlot: options.minContextSlot } : {}),
          })
          .send({ abortSignal: signal() });
        if (!Array.isArray(r) || r.length > limit) throw new RpcFailure('malformed', label, 'signatures for address');
        return r.map((entry: unknown) => {
          const e = entry as { signature?: unknown; slot?: unknown; err?: unknown; blockTime?: unknown; memo?: unknown };
          if (typeof e?.signature !== 'string' || !isSignatureText(e.signature)) throw new RpcFailure('malformed', label, 'signature info');
          return {
            signature: e.signature,
            slot: big(e.slot, label),
            err: e.err ?? null,
            blockTime: e.blockTime === null || e.blockTime === undefined ? null : big(e.blockTime, label),
            ...(e.memo === undefined ? {} : { memo: typeof e.memo === 'string' && e.memo.trim() !== '' && e.memo.length <= 2048 ? e.memo : null }),
          };
        });
      }),

    getBlockTime: (slot) =>
      read('getBlockTime', async (rpc, label) => {
        const t: unknown = await rpc.getBlockTime(slot).send({ abortSignal: signal() });
        return t === null ? null : big(t, label);
      }),

    getSlot: () => read('getSlot', async (rpc, label) => big(await rpc.getSlot({ commitment: 'finalized' }).send({ abortSignal: signal() }), label)),

    getBlocks: (start, end) =>
      read('getBlocks', async (rpc, label) => {
        if (end < start || end - start > 500_000n) throw new RangeError('getBlocks range must be 0-500,000 slots');
        const r: unknown = await rpc.getBlocks(start, end, { commitment: 'finalized' }).send({ abortSignal: signal() });
        if (!Array.isArray(r)) throw new RpcFailure('malformed', label, 'blocks');
        return r.map((slot: unknown) => big(slot, label));
      }),

    getBlockTransactionsTouching: (slot, address) =>
      read('getBlock', async (rpc, label) => {
        const r = (await rpc
          .getBlock(slot, { commitment: 'finalized', encoding: 'json', transactionDetails: 'accounts', rewards: false, maxSupportedTransactionVersion: 1 })
          .send({ abortSignal: signal() })) as unknown as { transactions?: unknown } | null;
        if (r === null) return null;
        if (!Array.isArray(r.transactions)) throw new RpcFailure('malformed', label, `block ${slot}`);
        const touching: Signature[] = [];
        for (const entry of r.transactions as { transaction?: { accountKeys?: unknown; signatures?: unknown }; version?: unknown }[]) {
          if (transactionVersion(entry?.version) === null) throw new RpcFailure('malformed', label, `block ${slot}: unsupported transaction version ${describeVersion(entry?.version)}`);
          const keys = entry.transaction?.accountKeys;
          const signatures = entry.transaction?.signatures;
          if (!Array.isArray(keys) || !Array.isArray(signatures) || typeof signatures[0] !== 'string' || !isSignatureText(signatures[0])) {
            throw new RpcFailure('malformed', label, `block ${slot} transaction`);
          }
          if (keys.some((k: { pubkey?: unknown } | null) => k?.pubkey === address)) touching.push(signatures[0]);
        }
        return touching;
      }),

    getTokenAccountsByOwner: (owner, mint) =>
      read('getTokenAccountsByOwner', async (rpc, label) => {
        const r = (await rpc
          .getTokenAccountsByOwner(owner, { mint }, { commitment: 'finalized', encoding: 'base64' })
          .send({ abortSignal: signal() })) as unknown as { value: { pubkey: unknown; account: { owner: unknown; data: unknown } }[] };
        if (!Array.isArray(r?.value)) throw new RpcFailure('malformed', label, 'token accounts');
        return r.value.map((entry) => {
          const data = entry.account?.data;
          if (typeof entry.pubkey !== 'string' || !isAddress(entry.pubkey) || entry.account?.owner !== SPL_TOKEN_PROGRAM) {
            throw new RpcFailure('malformed', label, 'token account');
          }
          if (!Array.isArray(data) || data[1] !== 'base64' || typeof data[0] !== 'string') throw new RpcFailure('malformed', label, 'token data');
          const bytes = new Uint8Array(getBase64Encoder().encode(data[0]));
          if (bytes.length !== 165 || readAddress(bytes, 0) !== mint || readAddress(bytes, 32) !== owner) {
            throw new RpcFailure('malformed', label, 'token account layout');
          }
          return { address: entry.pubkey, amount: readU64(bytes, 64) };
        });
      }),
  };
}

type RawInstruction = { programIdIndex?: unknown; accounts?: unknown; data?: unknown };

export function parseTransaction(signature: Signature, raw: unknown, label: string): ChainTransaction {
  const malformed = (detail: string) => new RpcFailure('malformed', label, `transaction ${signature}: ${detail}`);
  const r = raw as {
    slot?: unknown;
    blockTime?: unknown;
    meta?: {
      err?: unknown;
      innerInstructions?: unknown;
      preTokenBalances?: unknown;
      postTokenBalances?: unknown;
      logMessages?: unknown;
      loadedAddresses?: { writable?: unknown; readonly?: unknown };
    } | null;
    transaction?: {
      signatures?: unknown;
      message?: { accountKeys?: unknown; header?: { numRequiredSignatures?: unknown }; instructions?: unknown; recentBlockhash?: unknown };
    };
  };
  const meta = r?.meta;
  const message = r?.transaction?.message;
  if (!meta || !message) throw malformed('missing meta or message');
  const version = transactionVersion((raw as { version?: unknown }).version);
  if (version === null) throw malformed(`unsupported transaction version ${describeVersion((raw as { version?: unknown }).version)}`);
  const signatures = r.transaction?.signatures;
  if (!Array.isArray(signatures) || signatures[0] !== signature) throw malformed('signature list does not start with the requested signature');

  const addresses = (value: unknown, what: string): Address[] => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || !value.every((v) => typeof v === 'string' && isAddress(v))) throw malformed(what);
    return value as Address[];
  };
  const staticKeys = addresses(message.accountKeys, 'account keys');
  if (staticKeys.length === 0) throw malformed('no account keys');
  const loaded = [...addresses(meta.loadedAddresses?.writable, 'loaded writable'), ...addresses(meta.loadedAddresses?.readonly, 'loaded readonly')];
  if (version === 'legacy' && loaded.length > 0) throw malformed('legacy transaction with loaded addresses');
  const accountKeys = [...staticKeys, ...loaded];
  const required = Number(message.header?.numRequiredSignatures);
  if (!Number.isInteger(required) || required < 1 || required > staticKeys.length) throw malformed('header');
  if (typeof message.recentBlockhash !== 'string') throw malformed('recent blockhash');

  const instruction = (ix: RawInstruction): ChainInstruction => {
    const program = accountKeys[Number(ix.programIdIndex)];
    if (program === undefined || !Array.isArray(ix.accounts) || typeof ix.data !== 'string') throw malformed('instruction');
    return {
      programAddress: program,
      accounts: ix.accounts.map((i: unknown) => {
        const key = accountKeys[Number(i)];
        if (key === undefined) throw malformed('instruction account index');
        return key;
      }),
      data: new Uint8Array(getBase58Encoder().encode(ix.data)),
    };
  };
  if (!Array.isArray(message.instructions)) throw malformed('instructions');
  const inner = meta.innerInstructions ?? [];
  if (!Array.isArray(inner)) throw malformed('inner instructions');

  const balances = (value: unknown): TokenBalance[] => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw malformed('token balances');
    return value.map((b: { accountIndex?: unknown; mint?: unknown; owner?: unknown; uiTokenAmount?: { amount?: unknown; decimals?: unknown } }) => {
      const account = accountKeys[Number(b.accountIndex)];
      const amount = b.uiTokenAmount?.amount;
      if (account === undefined || typeof b.mint !== 'string' || !isAddress(b.mint) || typeof amount !== 'string' || !/^\d+$/.test(amount)) {
        throw malformed('token balance');
      }
      return {
        account,
        mint: b.mint,
        owner: typeof b.owner === 'string' && isAddress(b.owner) ? b.owner : null,
        amount: BigInt(amount),
        decimals: Number(b.uiTokenAmount?.decimals),
      };
    });
  };

  return {
    signature,
    slot: big(r.slot, label),
    blockTime: r.blockTime === null || r.blockTime === undefined ? null : big(r.blockTime, label),
    err: meta.err ?? null,
    signers: staticKeys.slice(0, required),
    feePayer: staticKeys[0]!,
    recentBlockhash: message.recentBlockhash,
    accountKeys,
    instructions: (message.instructions as RawInstruction[]).map(instruction),
    innerInstructions: (inner as { index?: unknown; instructions?: unknown }[]).map((group) => {
      if (!Array.isArray(group.instructions)) throw malformed('inner instruction group');
      return { index: Number(group.index), instructions: (group.instructions as RawInstruction[]).map(instruction) };
    }),
    preTokenBalances: balances(meta.preTokenBalances),
    postTokenBalances: balances(meta.postTokenBalances),
    logMessages: Array.isArray(meta.logMessages) ? meta.logMessages.map(String) : [],
    ...(meta.logMessages == null || meta.innerInstructions == null ? { metaUnavailable: true } : {}),
  };
}

export const MAX_SUPPORTED_TRANSACTION_VERSION = 1;

export function transactionVersion(value: unknown): 'legacy' | 0 | 1 | null {
  if (value === undefined || value === 'legacy') return 'legacy';
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_SUPPORTED_TRANSACTION_VERSION) return value as 0 | 1;
  if (typeof value === 'bigint' && value >= 0n && value <= BigInt(MAX_SUPPORTED_TRANSACTION_VERSION)) return Number(value) as 0 | 1;
  return null;
}

function describeVersion(value: unknown): string {
  try {
    return typeof value === 'string' ? JSON.stringify(value.slice(0, 32)) : String(JSON.stringify(value) ?? value).slice(0, 32);
  } catch {
    return typeof value;
  }
}

function big(value: unknown, label: string): bigint {
  if (typeof value === 'bigint' && value >= 0n) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  throw new RpcFailure('malformed', label, `expected a non-negative integer, got ${String(value)}`);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
