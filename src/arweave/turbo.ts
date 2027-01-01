import { isAddress, type Address, type Signature } from '@solana/kit';

import { ArweaveDataTooLarge, ArweaveUnavailable, readFromGateways, type ArweaveByteCheck } from '../discovery/arweave-index';
import type { SignedDataItem } from './ans104';

export type TurboEndpoints = Readonly<{ uploadUrl: string; paymentUrl: string; gatewayUrl: string; solanaDepositAddresses: readonly Address[];  readGatewayUrls?: readonly string[] }>;

export const TURBO_SOLANA_DEPOSIT_ADDRESSES: readonly Address[] = Object.freeze(['HepiT2k93CFQaSB7i3ZNXhybZKn5MeWiv3UkLsaJKk4i' as Address]);

export const PRODUCTION_TURBO_ENDPOINTS: TurboEndpoints = Object.freeze({
  uploadUrl: 'https://upload.ardrive.io',
  paymentUrl: 'https://payment.ardrive.io',
  gatewayUrl: 'https://arweave.net',
  readGatewayUrls: ['https://turbo-gateway.com', 'https://ardrive.net', 'https://arweave.net'],
  solanaDepositAddresses: TURBO_SOLANA_DEPOSIT_ADDRESSES,
});

export const MAX_GATEWAY_FETCH_BYTES = 1_048_576;

export type TurboInfo = Readonly<{ solanaAddress: Address; freeItemMaxBytes: number }>;

export interface TurboClient {
  readonly trustedDepositAddresses: readonly Address[];
  info(): Promise<TurboInfo>;
  freeBytesRemaining(owner: Address): Promise<bigint | null>;
  wincBalance(owner: Address): Promise<bigint>;
  wincForBytes(byteCount: number): Promise<bigint>;
  wincForLamports(lamports: bigint): Promise<bigint>;
  upload(item: SignedDataItem): Promise<Readonly<{ id: string }>>;
  submitFundTransaction(signature: Signature): Promise<Readonly<{ status: string }>>;
  fetchData(id: string, accept?: ArweaveByteCheck): Promise<Uint8Array | null>;
  isStored?(id: string): Promise<boolean>;
}

export class TurboError extends Error {
  constructor(
    readonly status: number,
    detail: string,
    readonly code: string = 'turbo-error',
  ) {
    super(`Turbo ${status}: ${detail}`);
    this.name = 'TurboError';
  }
}

export const isTrustedTurboDeposit = (turbo: Pick<TurboClient, 'trustedDepositAddresses'>, address: Address): boolean => turbo.trustedDepositAddresses.includes(address);

export const TURBO_RECIPIENT_UNVERIFIED_MESSAGE =
  'Turbo asked for the storage payment to go to a Solana address zkfun has not verified, so zkfun will not pay it. Nothing was signed. ' +
  'Either Turbo changed its payment address or the connection to Turbo was tampered with; a zkfun update must verify the new address first.';

export function createTurboClient(
  options: Readonly<{ endpoints: TurboEndpoints; fetchImpl?: typeof fetch; timeoutMs?: number }>,
): TurboClient {
  const doFetch = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? 30_000;
  const { uploadUrl, paymentUrl, gatewayUrl } = options.endpoints;

  const json = async (url: string, init: RequestInit = {}, allow404 = false): Promise<Record<string, unknown> | null> => {
    const response = await doFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    if (allow404 && response.status === 404) return null;
    const body = await response.text();
    if (!response.ok) throw new TurboError(response.status, body.slice(0, 200));
    try {
      const parsed = JSON.parse(body) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
      return parsed as Record<string, unknown>;
    } catch {
      throw new TurboError(response.status, 'response is not a JSON object');
    }
  };
  const integer = (value: unknown, what: string): bigint => {
    if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
    throw new TurboError(200, `invalid ${what}`);
  };

  const trustedDepositAddresses = Object.freeze([...(options.endpoints.solanaDepositAddresses ?? [])]);
  return {
    trustedDepositAddresses,
    async info() {
      const body = (await json(`${uploadUrl}/v1/info`))!;
      const solana = (body.addresses as Record<string, unknown> | undefined)?.solana;
      if (typeof solana !== 'string' || !isAddress(solana)) throw new TurboError(200, 'info has no Solana address');
      return { solanaAddress: solana, freeItemMaxBytes: Number(integer(body.freeUploadLimitBytes ?? 0, 'free upload limit')) };
    },
    async freeBytesRemaining(owner) {
      const body = await json(`${paymentUrl}/v1/account/free?address=${encodeURIComponent(owner)}`, {}, true);
      if (body === null || body.bytesRemaining === null || body.bytesRemaining === undefined) return null;
      return integer(body.bytesRemaining, 'free bytes');
    },
    async wincBalance(owner) {
      const body = await json(`${paymentUrl}/v1/account/balance/solana?address=${encodeURIComponent(owner)}`, {}, true);
      return body === null ? 0n : integer(body.winc, 'balance');
    },
    async wincForBytes(byteCount) {
      if (!Number.isSafeInteger(byteCount) || byteCount <= 0) throw new RangeError('byte count must be positive');
      return integer((await json(`${paymentUrl}/v1/price/bytes/${byteCount}`))!.winc, 'price');
    },
    async wincForLamports(lamports) {
      return integer((await json(`${paymentUrl}/v1/price/solana/${lamports}`))!.winc, 'price');
    },
    async upload(item) {
      const response = await doFetch(`${uploadUrl}/v1/tx/solana`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: new Uint8Array(item.bytes),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.text();
      if (!response.ok) throw new TurboError(response.status, text.slice(0, 200));
      let body: { id?: unknown } | null = null;
      try {
        const parsed = JSON.parse(text) as unknown;
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) body = parsed;
      } catch {
        body = null;
      }
      if (body === null && (response.status === 202 || /data item (already )?exists/i.test(text))) return { id: item.id };
      if (body === null) throw new TurboError(response.status, 'response is not a JSON object');
      if (body.id !== item.id) throw new TurboError(200, `upload id ${String(body.id)} does not match signed item ${item.id}`);
      return { id: item.id };
    },
    async isStored(id) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(id)) throw new Error('invalid Arweave id');
      const body = await json(`${uploadUrl}/v1/tx/${id}/status`, { cache: 'no-store' }, true);
      return body !== null && (body.status === 'CONFIRMED' || body.status === 'FINALIZED');
    },
    async submitFundTransaction(signature) {
      const body = (await json(`${paymentUrl}/v1/account/balance/solana`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tx_id: signature }),
      }))!;
      return { status: 'creditedTransaction' in body ? 'credited' : 'pendingTransaction' in body ? 'pending' : 'unknown' };
    },
    async fetchData(id, accept) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(id)) throw new Error('invalid Arweave id');
      const gateways = options.endpoints.readGatewayUrls && options.endpoints.readGatewayUrls.length > 0 ? options.endpoints.readGatewayUrls : [gatewayUrl];
      try {
        return await readFromGateways({ id, gateways, doFetch, maxBytes: MAX_GATEWAY_FETCH_BYTES, perAttemptMs: timeoutMs, accept, init: { cache: 'reload' } });
      } catch (error) {
        if (error instanceof ArweaveDataTooLarge) throw new Error('gateway response too large');
        if (error instanceof ArweaveUnavailable) throw new TurboError(0, `gateway read failed: ${error.failures.join('; ')}`);
        throw error;
      }
    },
  };
}

export type StorageQuoteItem = Readonly<{ id: string; bytes: number; winc: bigint; free: boolean }>;

export type StorageQuote = Readonly<{
  payer: Address;
  items: readonly StorageQuoteItem[];
  totalWinc: bigint;
  balanceWinc: bigint;
  shortfallWinc: bigint;
  topUpLamports: bigint;
  turboSolanaAddress: Address;
}>;

const LAMPORT_SAMPLE = 1_000_000_000n;

export const MAX_STORAGE_TOPUP_LAMPORTS = 50_000_000n;

export async function quoteStorage(turbo: TurboClient, payer: Address, items: readonly SignedDataItem[]): Promise<StorageQuote> {
  const info = await turbo.info();
  let freeRemaining = await turbo.freeBytesRemaining(payer);
  const quoted: StorageQuoteItem[] = [];
  for (const item of items) {
    const bytes = item.bytes.length;
    const winc = await turbo.wincForBytes(bytes);
    const coveredByAllowance = freeRemaining === null || freeRemaining >= BigInt(bytes);
    const free = info.freeItemMaxBytes > 0 && bytes <= info.freeItemMaxBytes && coveredByAllowance;
    if (free && freeRemaining !== null) freeRemaining -= BigInt(bytes);
    quoted.push({ id: item.id, bytes, winc, free });
  }
  const totalWinc = quoted.filter((q) => !q.free).reduce((sum, q) => sum + q.winc, 0n);
  const balanceWinc = await turbo.wincBalance(payer);
  const shortfallWinc = totalWinc > balanceWinc ? totalWinc - balanceWinc : 0n;
  let topUpLamports = 0n;
  if (shortfallWinc > 0n) {
    const wincPerSample = await turbo.wincForLamports(LAMPORT_SAMPLE);
    if (wincPerSample <= 0n) throw new TurboError(200, 'invalid SOL price');
    topUpLamports = (shortfallWinc * LAMPORT_SAMPLE * 11n + wincPerSample * 10n - 1n) / (wincPerSample * 10n);
    if (topUpLamports > MAX_STORAGE_TOPUP_LAMPORTS) throw new TurboError(200, `storage price is far too high (top-up above ${MAX_STORAGE_TOPUP_LAMPORTS} lamports); nothing was signed`);
    if (!isTrustedTurboDeposit(turbo, info.solanaAddress)) throw new TurboError(200, TURBO_RECIPIENT_UNVERIFIED_MESSAGE, 'turbo-recipient-unverified');
  }
  return { payer, items: quoted, totalWinc, balanceWinc, shortfallWinc, topUpLamports, turboSolanaAddress: info.solanaAddress };
}
