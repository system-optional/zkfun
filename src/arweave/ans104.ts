import { getAddressDecoder, getPublicKeyFromAddress, verifySignature, type SignatureBytes } from '@solana/kit';

import { bytesEqual, toHex } from '../chain/bytes';

export const SOLANA_HEX_SIGNATURE_TYPE = 4;
const SIGNATURE_LENGTH = 64;
const OWNER_LENGTH = 32;
export const MAX_TAGS = 128;
export const MAX_TAG_NAME_BYTES = 1024;
export const MAX_TAG_VALUE_BYTES = 3072;

export type DataItemTag = Readonly<{ name: string; value: string }>;

export type MessageSigner = Readonly<{ publicKey: Uint8Array; signMessage(message: Uint8Array): Promise<Uint8Array> }>;

export type SignedDataItem = Readonly<{
  id: string;
  bytes: Uint8Array;
  owner: Uint8Array;
  signature: Uint8Array;
  tags: readonly DataItemTag[];
  data: Uint8Array;
}>;

const utf8 = new TextEncoder();

export async function digest(algorithm: 'SHA-256' | 'SHA-384', data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest(algorithm, new Uint8Array(data)));
}

export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export type DeepHashChunk = Uint8Array | readonly DeepHashChunk[];

export async function deepHash(chunk: DeepHashChunk): Promise<Uint8Array> {
  if (chunk instanceof Uint8Array) {
    const tag = utf8.encode(`blob${chunk.byteLength}`);
    return digest('SHA-384', concatBytes(await digest('SHA-384', tag), await digest('SHA-384', chunk)));
  }
  let acc = await digest('SHA-384', utf8.encode(`list${chunk.length}`));
  for (const child of chunk) acc = await digest('SHA-384', concatBytes(acc, await deepHash(child)));
  return acc;
}

export function serializeTags(tags: readonly DataItemTag[]): Uint8Array {
  if (tags.length === 0) return new Uint8Array(0);
  if (tags.length > MAX_TAGS) throw new Error(`at most ${MAX_TAGS} tags`);
  const out: number[] = [];
  const writeLong = (n: number) => {
    let m = n * 2;
    do {
      let byte = m & 0x7f;
      m = Math.floor(m / 128);
      if (m > 0) byte |= 0x80;
      out.push(byte);
    } while (m > 0);
  };
  const writeString = (s: string, max: number) => {
    const bytes = utf8.encode(s);
    if (bytes.length === 0 || bytes.length > max) throw new Error(`tag field must be 1-${max} bytes`);
    writeLong(bytes.length);
    out.push(...bytes);
  };
  writeLong(tags.length);
  for (const tag of tags) {
    writeString(tag.name, MAX_TAG_NAME_BYTES);
    writeString(tag.value, MAX_TAG_VALUE_BYTES);
  }
  writeLong(0);
  return Uint8Array.from(out);
}

export function deserializeTags(bytes: Uint8Array, expectedCount: number): DataItemTag[] {
  if (bytes.length === 0) {
    if (expectedCount !== 0) throw new Error('tag count mismatch');
    return [];
  }
  let pos = 0;
  const readLong = () => {
    let result = 0;
    let shift = 1;
    for (;;) {
      if (pos >= bytes.length) throw new Error('truncated tags');
      const b = bytes[pos++]!;
      result += (b & 0x7f) * shift;
      if ((b & 0x80) === 0) break;
      shift *= 128;
      if (shift > 2 ** 35) throw new Error('tag varint too long');
    }
    if (result % 2 !== 0) throw new Error('negative avro length');
    return result / 2;
  };
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const readString = () => {
    const n = readLong();
    if (pos + n > bytes.length) throw new Error('truncated tag string');
    const s = decoder.decode(bytes.subarray(pos, pos + n));
    pos += n;
    return s;
  };
  const tags: DataItemTag[] = [];
  let count = readLong();
  while (count > 0) {
    for (let i = 0; i < count; i++) tags.push({ name: readString(), value: readString() });
    count = readLong();
  }
  if (pos !== bytes.length) throw new Error('trailing tag bytes');
  if (tags.length !== expectedCount) throw new Error('tag count mismatch');
  return tags;
}

async function signingMessage(owner: Uint8Array, rawTags: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const hash = await deepHash([
    utf8.encode('dataitem'),
    utf8.encode('1'),
    utf8.encode(String(SOLANA_HEX_SIGNATURE_TYPE)),
    owner,
    new Uint8Array(0),
    new Uint8Array(0),
    rawTags,
    data,
  ]);
  return utf8.encode(toHex(hash));
}

function assemble(signature: Uint8Array, owner: Uint8Array, rawTags: Uint8Array, tagCount: number, data: Uint8Array): Uint8Array {
  const header = new Uint8Array(2 + SIGNATURE_LENGTH + OWNER_LENGTH + 1 + 1 + 16);
  const view = new DataView(header.buffer);
  view.setUint16(0, SOLANA_HEX_SIGNATURE_TYPE, true);
  header.set(signature, 2);
  header.set(owner, 2 + SIGNATURE_LENGTH);
  view.setBigUint64(2 + SIGNATURE_LENGTH + OWNER_LENGTH + 2, BigInt(tagCount), true);
  view.setBigUint64(2 + SIGNATURE_LENGTH + OWNER_LENGTH + 10, BigInt(rawTags.length), true);
  return concatBytes(header, rawTags, data);
}

export async function dataItemId(signature: Uint8Array): Promise<string> {
  return base64Url(await digest('SHA-256', signature));
}

export async function createSignedDataItem(
  params: Readonly<{ data: Uint8Array; tags: readonly DataItemTag[]; signer: MessageSigner }>,
): Promise<SignedDataItem> {
  const { data, tags, signer } = params;
  if (signer.publicKey.length !== OWNER_LENGTH) throw new Error('signer public key must be 32 bytes');
  const rawTags = serializeTags(tags);
  const message = await signingMessage(signer.publicKey, rawTags, data);
  const signature = await signer.signMessage(message);
  if (signature.length !== SIGNATURE_LENGTH) throw new Error('wallet returned a signature of the wrong length');
  const bytes = assemble(signature, signer.publicKey, rawTags, tags.length, data);
  const verified = await verifyDataItem(bytes);
  if (!verified.ok) throw new Error(`wallet signature does not verify: ${verified.error}`);
  return { id: verified.id, bytes, owner: signer.publicKey.slice(), signature: signature.slice(), tags, data };
}

export type ParsedDataItem = Readonly<{
  signatureType: number;
  signature: Uint8Array;
  owner: Uint8Array;
  target: Uint8Array | null;
  anchor: Uint8Array | null;
  tags: readonly DataItemTag[];
  rawTags: Uint8Array;
  data: Uint8Array;
}>;

export function parseDataItem(bytes: Uint8Array): ParsedDataItem {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const need = (n: number) => {
    if (bytes.length < n) throw new Error('truncated data item');
  };
  need(2 + SIGNATURE_LENGTH + OWNER_LENGTH + 2 + 16);
  const signatureType = view.getUint16(0, true);
  if (signatureType !== SOLANA_HEX_SIGNATURE_TYPE) throw new Error(`unsupported signature type ${signatureType}`);
  const signature = bytes.slice(2, 2 + SIGNATURE_LENGTH);
  const owner = bytes.slice(2 + SIGNATURE_LENGTH, 2 + SIGNATURE_LENGTH + OWNER_LENGTH);
  let pos = 2 + SIGNATURE_LENGTH + OWNER_LENGTH;
  const optional32 = () => {
    const flag = bytes[pos++];
    if (flag === 0) return null;
    if (flag !== 1) throw new Error('invalid presence byte');
    need(pos + 32);
    const value = bytes.slice(pos, pos + 32);
    pos += 32;
    return value;
  };
  const target = optional32();
  const anchor = optional32();
  need(pos + 16);
  const tagCount = view.getBigUint64(pos, true);
  const tagBytes = view.getBigUint64(pos + 8, true);
  pos += 16;
  if (tagCount > BigInt(MAX_TAGS) || tagBytes > BigInt(bytes.length - pos)) throw new Error('invalid tag header');
  const rawTags = bytes.slice(pos, pos + Number(tagBytes));
  pos += Number(tagBytes);
  const tags = deserializeTags(rawTags, Number(tagCount));
  return { signatureType, signature, owner, target, anchor, tags, rawTags, data: bytes.slice(pos) };
}

export async function verifyDataItem(bytes: Uint8Array): Promise<Readonly<{ ok: true; id: string; item: ParsedDataItem } | { ok: false; error: string }>> {
  let item: ParsedDataItem;
  try {
    item = parseDataItem(bytes);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  if (item.target !== null || item.anchor !== null) return { ok: false, error: 'target/anchor not supported' };
  const expected = assemble(item.signature, item.owner, item.rawTags, item.tags.length, item.data);
  if (!bytesEqual(expected, bytes)) return { ok: false, error: 'non-canonical data item encoding' };
  const message = await signingMessage(item.owner, item.rawTags, item.data);
  const key = await getPublicKeyFromAddress(getAddressDecoder().decode(item.owner));
  if (!(await verifySignature(key, item.signature as SignatureBytes, message))) return { ok: false, error: 'signature does not verify' };
  return { ok: true, id: await dataItemId(item.signature), item };
}
