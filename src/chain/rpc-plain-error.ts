import { SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, SOLANA_ERROR__RPC__TRANSPORT_HTTP_HEADER_FORBIDDEN, isSolanaError } from '@solana/kit';

export const USER_RPC_LABEL_TEXT = 'User RPC';

export function httpStatusOf(error: unknown): number | null {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth++) {
    if (isSolanaError(current, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR)) {
      const status = (current.context as { statusCode?: unknown }).statusCode;
      return typeof status === 'number' ? status : null;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

export function retryAfterMsOf(error: unknown): number | null {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth++) {
    if (isSolanaError(current, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR)) {
      const headers = (current.context as { headers?: { get?: (name: string) => string | null } }).headers;
      const seconds = Number(headers?.get?.('retry-after') ?? Number.NaN);
      return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, 60) * 1000  : null;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

export function plainHttpMessage(label: string, error: unknown): string | null {
  const status = httpStatusOf(error);
  if (status === null) return null;
  const own = label === USER_RPC_LABEL_TEXT;
  const who = own ? `Your RPC provider (${label})` : `The RPC provider ${label}`;
  if (status === 429) {
    return `${who} refused: too many requests right now (its rate limit). Wait a minute and try again${own ? ', or let zkfun fall back to its default connections in RPC settings' : ''}.`;
  }
  if (status === 401 || status === 403) {
    return `${who} refused the request (it did not accept the key or the address)${own ? '. Check your key in RPC settings' : ''}.`;
  }
  return `${who} is unavailable right now (its server answered with an error). Try again in a moment${own ? ', or use zkfun’s default connections in RPC settings' : ''}.`;
}

export function scrubKitWording(text: string): string {
  return text
    .replace(/;?\s*Decode this error by running[\s\S]*$/i, '')
    .replace(/`?npx @solana\/errors[^`\n]*`?/gi, '')
    .replace(/Solana error #-?\d+/gi, 'the provider did not give a usable answer');
}
