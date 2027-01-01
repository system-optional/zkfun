import { ARWEAVE_URI_PREFIX } from './constants';
import { canonicalJsonBytes, type JsonValue } from './canonical-json';

export const NAME_MAX_BYTES = 32;
export const SYMBOL_MAX_BYTES = 10;
export const URI_MAX_BYTES = 200;
export const DESCRIPTION_MAX_CHARS = 500;
export const MESSAGE_MAX_CHARS = 280;
export const LINK_MAX_CHARS = 200;
export const METADATA_MAX_BYTES = 8_192;

export const MAX_IMAGE_BYTES = 102_400;
export const MAX_IMAGE_INPUT_BYTES = 10 * 1024 * 1024;
export const ALLOWED_IMAGE_INPUT_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const ALLOWED_IMAGE_OUTPUT_TYPES = ['image/webp', 'image/jpeg', 'image/png'] as const;
export type ImageMime = (typeof ALLOWED_IMAGE_OUTPUT_TYPES)[number];

export type LaunchFormInput = Readonly<{
  name: string;
  symbol: string;
  description?: string;
  message?: string;
  website?: string;
  x?: string;
  telegram?: string;
}>;

export type ValidatedLaunchForm = Readonly<{
  name: string;
  symbol: string;
  description: string | null;
  message: string | null;
  links: Readonly<{ website: string | null; x: string | null; telegram: string | null }>;
}>;

export type FormField = keyof LaunchFormInput;
export type FormValidation =
  | Readonly<{ ok: true; value: ValidatedLaunchForm }>
  | Readonly<{ ok: false; errors: Readonly<Partial<Record<FormField, string>>> }>;

const utf8 = new TextEncoder();
const byteLength = (s: string) => utf8.encode(s).length;
const FORBIDDEN_SINGLE_LINE = /[\p{Cc}\p{Co}\p{Cs}\u2028\u2029]|(?!\u200D)\p{Cf}/u;
const FORBIDDEN_MULTI_LINE = /[\p{Co}\p{Cs}\u2028\u2029]|(?![\n\u200D])[\p{Cc}\p{Cf}]/u;

export function displayText(value: string): string {
  return value.replace(/[\p{Cc}\p{Co}\p{Cs}\u2028\u2029]|(?!\u200D)\p{Cf}/gu, '\uFFFD');
}

export function displayMultilineText(value: string): string {
  return value.replace(/[\p{Co}\p{Cs}\u2028\u2029]|(?![\n\u200D])[\p{Cc}\p{Cf}]/gu, '\uFFFD');
}

export function validateLaunchForm(input: LaunchFormInput): FormValidation {
  const errors: Partial<Record<FormField, string>> = {};

  const name = normalizeLine(input.name);
  if (name.length === 0) errors.name = 'Name is required';
  else if (FORBIDDEN_SINGLE_LINE.test(name)) errors.name = 'Name contains control or invisible characters';
  else if (byteLength(name) > NAME_MAX_BYTES) errors.name = `Name must be at most ${NAME_MAX_BYTES} bytes`;

  const symbol = normalizeLine(input.symbol);
  if (symbol.length === 0) errors.symbol = 'Symbol is required';
  else if (/\s/u.test(symbol) || FORBIDDEN_SINGLE_LINE.test(symbol)) errors.symbol = 'Symbol must not contain spaces or control characters';
  else if (byteLength(symbol) > SYMBOL_MAX_BYTES) errors.symbol = `Symbol must be at most ${SYMBOL_MAX_BYTES} bytes`;

  const description = optionalText(input.description, DESCRIPTION_MAX_CHARS, 'Description', (e) => (errors.description = e));
  const message = optionalText(input.message, MESSAGE_MAX_CHARS, 'Message', (e) => (errors.message = e));
  const website = optionalLink(input.website, null, (e) => (errors.website = e));
  const x = optionalLink(input.x, ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'], (e) => (errors.x = e));
  const telegram = optionalLink(input.telegram, ['t.me', 'telegram.me'], (e) => (errors.telegram = e));

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { name, symbol, description, message, links: { website, x, telegram } } };
}

function normalizeLine(value: string): string {
  return value.normalize('NFC').trim();
}

function optionalText(value: string | undefined, maxChars: number, label: string, fail: (e: string) => void): string | null {
  if (value === undefined) return null;
  const text = value.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (text.length === 0) return null;
  if (FORBIDDEN_MULTI_LINE.test(text)) fail(`${label} contains control or invisible characters`);
  else if ([...text].length > maxChars) fail(`${label} must be at most ${maxChars} characters`);
  return text;
}

function optionalLink(value: string | undefined, hosts: readonly string[] | null, fail: (e: string) => void): string | null {
  const trimmed = value?.trim() ?? '';
  if (trimmed.length === 0) return null;
  if (trimmed.length > LINK_MAX_CHARS) {
    fail(`Link must be at most ${LINK_MAX_CHARS} characters`);
    return null;
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    fail('Link is not a valid URL');
    return null;
  }
  if (url.protocol !== 'https:') fail('Link must use https');
  else if (url.username || url.password) fail('Link must not contain credentials');
  else if (hosts !== null && !hosts.includes(url.hostname)) fail(`Link host must be one of ${hosts.join(', ')}`);
  else if (hosts === null && !url.hostname.includes('.')) fail('Link must use a public host name');
  else if (url.toString().length > LINK_MAX_CHARS) fail(`Link must be at most ${LINK_MAX_CHARS} characters`);
  else return url.toString();
  return null;
}

export function validateImageBytes(bytes: Uint8Array, mime: string): Readonly<{ ok: true; mime: ImageMime } | { ok: false; error: string }> {
  if (!(ALLOWED_IMAGE_OUTPUT_TYPES as readonly string[]).includes(mime)) return { ok: false, error: `image type ${mime} is not allowed` };
  if (bytes.length === 0) return { ok: false, error: 'image is empty' };
  if (bytes.length > MAX_IMAGE_BYTES) return { ok: false, error: `image is ${bytes.length} bytes; the maximum is ${MAX_IMAGE_BYTES}` };
  const detected = sniffImage(bytes);
  if (detected !== mime) return { ok: false, error: `image bytes are ${detected ?? 'not a supported image'}, not ${mime}` };
  return { ok: true, mime: detected };
}

export function sniffImage(bytes: Uint8Array): ImageMime | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return null;
}

export function arweaveUri(id: string): string {
  if (!/^[A-Za-z0-9_-]{43}$/.test(id)) throw new Error(`invalid Arweave id ${id}`);
  return `${ARWEAVE_URI_PREFIX}${id}`;
}

export function buildTokenMetadataBytes(form: ValidatedLaunchForm, image: Readonly<{ id: string; mime: ImageMime }>): Uint8Array {
  const imageUri = arweaveUri(image.id);
  const extensions: Record<string, JsonValue> = {};
  if (form.message !== null) extensions.message = form.message;
  if (form.links.website !== null) extensions.website = form.links.website;
  if (form.links.x !== null) extensions.x = form.links.x;
  if (form.links.telegram !== null) extensions.telegram = form.links.telegram;
  const doc: Record<string, JsonValue> = {
    name: form.name,
    symbol: form.symbol,
    image: imageUri,
    properties: { category: 'image', files: [{ type: image.mime, uri: imageUri }] },
  };
  if (form.description !== null) doc.description = form.description;
  if (Object.keys(extensions).length > 0) doc.extensions = extensions;
  const bytes = canonicalJsonBytes(doc);
  if (bytes.length > METADATA_MAX_BYTES) throw new Error(`metadata is ${bytes.length} bytes; the maximum is ${METADATA_MAX_BYTES}`);
  return bytes;
}
