import { SOLANA_ERROR__JSON_RPC__SERVER_ERROR_BLOCK_NOT_AVAILABLE, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, isSolanaError } from '@solana/kit';

import { AllRpcProvidersFailed } from './rpc';

export function errorLinks(error: unknown): unknown[] {
  const out: unknown[] = [];
  const queue: unknown[] = [error];
  while (queue.length > 0 && out.length < 24) {
    const current = queue.shift();
    if (current === undefined || current === null || out.includes(current)) continue;
    out.push(current);
    queue.push((current as { cause?: unknown }).cause);
    if (current instanceof AllRpcProvidersFailed) queue.push(...current.failures);
  }
  return out;
}

const textOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function isBlockNotAvailableError(error: unknown): boolean {
  const links = errorLinks(error);
  if (links.some((e) => isSolanaError(e, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_BLOCK_NOT_AVAILABLE))) return true;
  if (links.some((e) => isSolanaError(e))) return false;
  return links.some((e) => /block not available/i.test(textOf(e)));
}

export function isRateLimitedError(error: unknown): boolean {
  const links = errorLinks(error);
  if (links.some((e) => isSolanaError(e, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR) && (e.context as { statusCode?: number }).statusCode === 429)) return true;
  if (links.some((e) => isSolanaError(e))) return false;
  return links.some((e) => /\b429\b|too many requests/i.test(textOf(e)));
}
