import {
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
  SOLANA_ERROR__TRANSACTION_ERROR__ALREADY_PROCESSED,
  SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND,
  SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_FEE,
  SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_RENT,
  isSolanaError,
} from '@solana/kit';

import { WALLET_CHECK_FAILED_MESSAGE, walletCheckFailedIn } from './wallet-returned';

export type SendErrorKind = 'blockhash-not-found' | 'rejected' | 'maybe-sent';

const json = (value: unknown): string => {
  try {
    return JSON.stringify(value ?? null, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)) ?? 'null';
  } catch {
    return '';
  }
};

function chainOf(error: unknown): unknown[] {
  const out: unknown[] = [];
  let current: unknown = error;
  for (let i = 0; i < 6 && current !== undefined && current !== null; i++) {
    out.push(current);
    current = (current as { cause?: unknown }).cause;
  }
  return out;
}

export function describeSendError(error: unknown): string {
  return chainOf(error)
    .map((e) => `${e instanceof Error ? e.message : String(e)} ${json((e as { context?: unknown } | null)?.context ?? null)}`)
    .join(' ');
}

export function classifySendError(error: unknown): SendErrorKind {
  const links = chainOf(error);
  if (links.some((e) => isSolanaError(e, SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND))) return 'blockhash-not-found';
  if (links.some((e) => isSolanaError(e, SOLANA_ERROR__TRANSACTION_ERROR__ALREADY_PROCESSED))) return 'maybe-sent';
  if (links.some((e) => isSolanaError(e, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE))) return 'rejected';
  if (links.some((e) => isSolanaError(e))) return 'maybe-sent';
  const text = describeSendError(error);
  if (/BlockhashNotFound|Blockhash not found/i.test(text)) return 'blockhash-not-found';
  if (/already (been )?processed|AlreadyProcessed/i.test(text)) return 'maybe-sent';
  if (/simulat|preflight|custom program error|insufficient/i.test(text)) return 'rejected';
  return 'maybe-sent';
}

export function rejectedSendMessage(error: unknown): string {
  if (walletCheckFailedIn(describeSendError(error))) return `${WALLET_CHECK_FAILED_MESSAGE} Nothing was sent and nothing was paid.`;
  const short =
    chainOf(error).some((e) => isSolanaError(e, SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_FEE) || isSolanaError(e, SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_RENT)) ||
    /insufficient (funds|lamports)/i.test(describeSendError(error));
  return short
    ? 'The wallet does not have enough SOL or wrapped ZEC for this. Nothing was sent and nothing was paid.'
    : 'Solana refused the transaction before it was sent. Nothing was sent and nothing was paid. Please try again.';
}
