export type LinkInputKind = 'website' | 'x' | 'telegram' | 'discord' | 'github';

const X_HANDLE = /^@([A-Za-z0-9_]{1,15})$/;
const TELEGRAM_HANDLE = /^@([A-Za-z0-9_]{5,32})$/;
const BARE_HOST = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)+)(\/[^\s@]*)?$/;

export const WEB3_NAME_SUFFIXES: readonly string[] = ['.sns', '.sol'];

export function canonicalizeLinkInput(kind: LinkInputKind, raw: string): string {
  const input = raw.trim();
  if (input === '') return '';
  if (kind === 'x') {
    const handle = X_HANDLE.exec(input);
    if (handle) return `https://x.com/${handle[1]}`;
  }
  if (kind === 'telegram') {
    const handle = TELEGRAM_HANDLE.exec(input);
    if (handle) return `https://t.me/${handle[1]}`;
  }
  let candidate = input;
  if (BARE_HOST.test(input)) candidate = `https://${input}`;
  if (!candidate.startsWith('https://')) return input;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return input;
  }
  if (url.username !== '' || url.password !== '' || url.port !== '') return input;
  const host = url.hostname.toLowerCase();
  if (kind === 'x' && ['twitter.com', 'www.twitter.com', 'www.x.com'].includes(host)) url.hostname = 'x.com';
  if (kind === 'telegram' && host === 'telegram.me') url.hostname = 't.me';
  return url.href;
}

export function isWeb3Name(href: string): boolean {
  try {
    const host = new URL(href).hostname.toLowerCase();
    return WEB3_NAME_SUFFIXES.some((suffix) => host.endsWith(suffix));
  } catch {
    return false;
  }
}
