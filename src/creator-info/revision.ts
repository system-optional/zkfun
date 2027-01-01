import { isAddress, type Address } from '@solana/kit';
import { isSignatureText } from '../chain/signature';

import { digest } from '../arweave/ans104';
import { toHex } from '../chain/bytes';
import { canonicalJson, canonicalJsonBytes, parseCanonicalJson, type JsonValue } from '../launch/canonical-json';
import { signatureToBase58, verifyEd25519 } from '../launch/policy';
import { launchRecordSha256, type LaunchRecordEnvelope } from '../launch/record';
import type { CreatorSigner } from '../wallet/wallet';

export const CREATOR_INFO_REVISION_TYPE = 'zkfun-creator-info-revision';
export const CREATOR_INFO_REVISION_VERSION = 1;
export const MAX_CREATOR_INFO_REVISION_BYTES = 8_192;
export const MAX_CREATOR_INFO_SEQUENCE = 1_000;
export const CREATOR_MESSAGE_MAX_CHARS = 280;
export const CREATOR_LINK_MAX_CHARS = 200;

export const CREATOR_LINK_KINDS = ['website', 'x', 'telegram', 'discord', 'github'] as const;
export type CreatorLinkKind = (typeof CREATOR_LINK_KINDS)[number];
export type CreatorInfoField = CreatorLinkKind | 'message';
export const CREATOR_INFO_FIELDS: readonly CreatorInfoField[] = [...CREATOR_LINK_KINDS, 'message'];

export const CREATOR_LINK_HOSTS: Readonly<Record<CreatorLinkKind, readonly string[] | null>> = Object.freeze({
  website: null,
  x: ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'],
  telegram: ['t.me', 'telegram.me'],
  discord: ['discord.gg', 'discord.com', 'www.discord.com'],
  github: ['github.com', 'www.github.com'],
});

export const CREATOR_LINK_LABELS: Readonly<Record<CreatorInfoField, string>> = Object.freeze({
  website: 'Website',
  x: 'X',
  telegram: 'Telegram',
  discord: 'Discord',
  github: 'GitHub',
  message: 'Creator message',
});

export type CreatorInfo = Readonly<Record<CreatorInfoField, string | null>>;

export const EMPTY_CREATOR_INFO: CreatorInfo = Object.freeze({ website: null, x: null, telegram: null, discord: null, github: null, message: null });

export type CreatorInfoRevision = Readonly<{
  type: typeof CREATOR_INFO_REVISION_TYPE;
  version: typeof CREATOR_INFO_REVISION_VERSION;
  cluster: Readonly<{ genesisHash: string }>;
  baseMint: Address;
  creator: Address;
  launch: Readonly<{ recordSha256: string; creationSignature: string }>;
  sequence: number;
  previousRevisionSha256: string | null;
  info: CreatorInfo;
}>;

export type SignedCreatorInfoRevision = Readonly<{ revision: CreatorInfoRevision; signature: string }>;

export type CreatorInfoAnchor = Readonly<{
  genesisHash: string;
  baseMint: Address;
  creator: Address;
  launchRecordSha256: string;
  creationSignature: string;
}>;

export const IMMUTABLE_TOKEN_FIELD_NAMES: ReadonlySet<string> = new Set([
  'name', 'symbol', 'image', 'imageId', 'imageSha256', 'imageType', 'uri', 'metadata', 'metadataId', 'description', 'mint',
  'supply', 'decimals', 'pool', 'config', 'quoteMint', 'threshold', 'thresholdAtoms', 'creation', 'launchFee', 'fee', 'fees',
  'economics', 'oracle', 'policy', 'allocation', 'creatorAllocation', 'vesting', 'nonce', 'status', 'authority', 'owner',
]);

const HEX64 = /^[0-9a-f]{64}$/;
const GENESIS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const IPV4_HOST = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const FORBIDDEN_IN_LINK = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029\s]/u;
const FORBIDDEN_IN_MESSAGE = /[\p{Co}\p{Cs}\u2028\u2029]|(?![\n\u200D])[\p{Cc}\p{Cf}]/u;

export type FieldResult = Readonly<{ ok: true; value: string | null } | { ok: false; error: string }>;

export function normalizeCreatorLink(kind: CreatorLinkKind, input: string): FieldResult {
  const trimmed = input.trim();
  if (trimmed === '') return { ok: true, value: null };
  if (trimmed.length > CREATOR_LINK_MAX_CHARS) return { ok: false, error: `Link must be at most ${CREATOR_LINK_MAX_CHARS} characters` };
  if (FORBIDDEN_IN_LINK.test(trimmed)) return { ok: false, error: 'Link contains spaces, control, or invisible characters' };
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Link is not a valid URL' };
  }
  if (url.protocol !== 'https:') return { ok: false, error: 'Link must use https' };
  if (url.username !== '' || url.password !== '') return { ok: false, error: 'Link must not contain credentials' };
  if (url.port !== '') return { ok: false, error: 'Link must not specify a port' };
  const host = url.hostname;
  if (host.startsWith('[') || IPV4_HOST.test(host) || !host.includes('.') || host.endsWith('.')) {
    return { ok: false, error: 'Link must use a public host name' };
  }
  const hosts = CREATOR_LINK_HOSTS[kind];
  if (hosts !== null) {
    if (!hosts.includes(host)) return { ok: false, error: `${CREATOR_LINK_LABELS[kind]} link host must be one of ${hosts.join(', ')}` };
    if (url.pathname === '/' || url.pathname === '') return { ok: false, error: `${CREATOR_LINK_LABELS[kind]} link must point to an account, channel, invite, or repository` };
  }
  const href = url.href;
  if (href.length > CREATOR_LINK_MAX_CHARS) return { ok: false, error: `Link must be at most ${CREATOR_LINK_MAX_CHARS} characters` };
  return { ok: true, value: href };
}

export const LINK_HOST_DISPLAY_MAX = 32;

export function creatorLinkDisplayHost(href: string, max = LINK_HOST_DISPLAY_MAX): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.hostname === '') return null;
  const host = url.hostname;
  return host.length <= max ? host : `…${host.slice(host.length - (max - 1))}`;
}

export function normalizeCreatorMessage(input: string): FieldResult {
  const text = input.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (text === '') return { ok: true, value: null };
  if (FORBIDDEN_IN_MESSAGE.test(text)) return { ok: false, error: 'Message contains control or invisible characters' };
  if ([...text].length > CREATOR_MESSAGE_MAX_CHARS) return { ok: false, error: `Message must be at most ${CREATOR_MESSAGE_MAX_CHARS} characters` };
  return { ok: true, value: text };
}

export type CreatorInfoInput = Readonly<Partial<Record<CreatorInfoField, string>>>;

export function validateCreatorInfoInput(
  input: CreatorInfoInput,
): Readonly<{ ok: true; value: CreatorInfo } | { ok: false; errors: Readonly<Partial<Record<CreatorInfoField, string>>> }> {
  const errors: Partial<Record<CreatorInfoField, string>> = {};
  const value: Record<CreatorInfoField, string | null> = { ...EMPTY_CREATOR_INFO };
  for (const kind of CREATOR_LINK_KINDS) {
    const r = normalizeCreatorLink(kind, input[kind] ?? '');
    if (r.ok) value[kind] = r.value;
    else errors[kind] = r.error;
  }
  const m = normalizeCreatorMessage(input.message ?? '');
  if (m.ok) value.message = m.value;
  else errors.message = m.error;
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value };
}

export function changedCreatorInfoFields(before: CreatorInfo, after: CreatorInfo): readonly Readonly<{ field: CreatorInfoField; before: string | null; after: string | null }>[] {
  return CREATOR_INFO_FIELDS.filter((f) => before[f] !== after[f]).map((field) => ({ field, before: before[field], after: after[field] }));
}

export function creatorInfoRevisionSigningMessage(revision: CreatorInfoRevision): Uint8Array {
  return new TextEncoder().encode(`zkfun creator info revision v1\n${canonicalJson(revision as unknown as JsonValue)}`);
}

export function serializeSignedCreatorInfoRevision(signed: SignedCreatorInfoRevision): Uint8Array {
  return canonicalJsonBytes(signed as unknown as JsonValue);
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return toHex(await digest('SHA-256', bytes));
}

export async function creatorInfoRevisionSha256(signed: SignedCreatorInfoRevision): Promise<string> {
  return sha256Hex(serializeSignedCreatorInfoRevision(signed));
}

export async function verifyCreatorInfoRevisionSignature(signed: SignedCreatorInfoRevision): Promise<boolean> {
  return verifyEd25519(signed.revision.creator, signed.signature, creatorInfoRevisionSigningMessage(signed.revision));
}

export async function creatorInfoAnchorFromRecord(envelope: LaunchRecordEnvelope): Promise<CreatorInfoAnchor> {
  return {
    genesisHash: envelope.record.cluster.genesisHash,
    baseMint: envelope.record.baseMint,
    creator: envelope.record.creator,
    launchRecordSha256: await launchRecordSha256(envelope.record),
    creationSignature: envelope.creationSignature,
  };
}

export function buildCreatorInfoRevision(
  params: Readonly<{ anchor: CreatorInfoAnchor; previous: Readonly<{ sha256: string; sequence: number }> | null; info: CreatorInfo }>,
): CreatorInfoRevision {
  const sequence = (params.previous?.sequence ?? 0) + 1;
  if (sequence > MAX_CREATOR_INFO_SEQUENCE) throw new RangeError(`at most ${MAX_CREATOR_INFO_SEQUENCE} creator info revisions`);
  const revision: CreatorInfoRevision = {
    type: CREATOR_INFO_REVISION_TYPE,
    version: CREATOR_INFO_REVISION_VERSION,
    cluster: { genesisHash: params.anchor.genesisHash },
    baseMint: params.anchor.baseMint,
    creator: params.anchor.creator,
    launch: { recordSha256: params.anchor.launchRecordSha256, creationSignature: params.anchor.creationSignature },
    sequence,
    previousRevisionSha256: params.previous?.sha256 ?? null,
    info: { ...params.info },
  };
  const errors = validateCreatorInfoRevisionShape(revision);
  if (errors.length > 0) throw new Error(`invalid creator info revision: ${errors.join('; ')}`);
  return revision;
}

export async function signCreatorInfoRevision(revision: CreatorInfoRevision, signer: CreatorSigner): Promise<SignedCreatorInfoRevision> {
  if (signer.address !== revision.creator) throw new Error('Only the original creator wallet can sign creator info revisions.');
  const signed = { revision, signature: signatureToBase58(await signer.signMessage(creatorInfoRevisionSigningMessage(revision))) };
  if (!(await verifyCreatorInfoRevisionSignature(signed))) throw new Error('The wallet signature on the creator info revision does not verify.');
  return signed;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unexpectedKeys(value: Record<string, unknown>, allowed: readonly string[], path: string): string[] {
  return Object.keys(value)
    .filter((k) => !allowed.includes(k))
    .map((k) => (IMMUTABLE_TOKEN_FIELD_NAMES.has(k) ? `immutable-token-field-not-allowed:${path}${k}` : `unknown-field:${path}${k}`));
}

const REVISION_KEYS = ['type', 'version', 'cluster', 'baseMint', 'creator', 'launch', 'sequence', 'previousRevisionSha256', 'info'] as const;

export function validateCreatorInfoRevisionShape(value: unknown): readonly string[] {
  if (!isPlainObject(value)) return ['revision-not-object'];
  const errors = unexpectedKeys(value, REVISION_KEYS, '');
  for (const key of REVISION_KEYS) if (!(key in value)) errors.push(`missing-field:${key}`);
  if (errors.length > 0) return errors;
  if (value.type !== CREATOR_INFO_REVISION_TYPE) errors.push('invalid:type');
  if (value.version !== CREATOR_INFO_REVISION_VERSION) errors.push('invalid:version');
  const cluster = value.cluster;
  if (!isPlainObject(cluster)) errors.push('invalid:cluster');
  else {
    errors.push(...unexpectedKeys(cluster, ['genesisHash'], 'cluster.'));
    if (typeof cluster.genesisHash !== 'string' || !GENESIS.test(cluster.genesisHash)) errors.push('invalid:cluster.genesisHash');
  }
  if (typeof value.baseMint !== 'string' || !isAddress(value.baseMint)) errors.push('invalid:baseMint');
  if (typeof value.creator !== 'string' || !isAddress(value.creator)) errors.push('invalid:creator');
  const launch = value.launch;
  if (!isPlainObject(launch)) errors.push('invalid:launch');
  else {
    errors.push(...unexpectedKeys(launch, ['recordSha256', 'creationSignature'], 'launch.'));
    if (typeof launch.recordSha256 !== 'string' || !HEX64.test(launch.recordSha256)) errors.push('invalid:launch.recordSha256');
    if (typeof launch.creationSignature !== 'string' || !isSignatureText(launch.creationSignature)) errors.push('invalid:launch.creationSignature');
  }
  const sequence = value.sequence;
  const sequenceOk = typeof sequence === 'number' && Number.isSafeInteger(sequence) && sequence >= 1 && sequence <= MAX_CREATOR_INFO_SEQUENCE;
  if (!sequenceOk) errors.push('invalid:sequence');
  const previous = value.previousRevisionSha256;
  if (previous !== null && (typeof previous !== 'string' || !HEX64.test(previous))) errors.push('invalid:previousRevisionSha256');
  else if (sequenceOk && (sequence === 1) !== (previous === null)) errors.push('invalid:sequence-previous-inconsistent');
  const info = value.info;
  if (!isPlainObject(info)) errors.push('invalid:info');
  else {
    errors.push(...unexpectedKeys(info, CREATOR_INFO_FIELDS, 'info.'));
    for (const field of CREATOR_INFO_FIELDS) {
      if (!(field in info)) {
        errors.push(`missing-field:info.${field}`);
        continue;
      }
      const v = info[field];
      if (v === null) continue;
      if (typeof v !== 'string') {
        errors.push(`invalid:info.${field}`);
        continue;
      }
      const normalized = field === 'message' ? normalizeCreatorMessage(v) : normalizeCreatorLink(field, v);
      if (!normalized.ok) errors.push(`invalid:info.${field}:${normalized.error}`);
      else if (normalized.value !== v) errors.push(`non-canonical:info.${field}`);
    }
  }
  return errors;
}

export type ParsedCreatorInfoRevision = Readonly<{ ok: true; value: SignedCreatorInfoRevision } | { ok: false; errors: readonly string[] }>;

export function parseSignedCreatorInfoRevision(bytes: Uint8Array): ParsedCreatorInfoRevision {
  if (bytes.length > MAX_CREATOR_INFO_REVISION_BYTES) return { ok: false, errors: ['revision-too-large'] };
  let parsed: JsonValue;
  try {
    parsed = parseCanonicalJson(bytes);
  } catch (error) {
    return { ok: false, errors: [`not-canonical-json:${error instanceof Error ? error.message : String(error)}`] };
  }
  if (!isPlainObject(parsed)) return { ok: false, errors: ['envelope-not-object'] };
  const errors = Object.keys(parsed)
    .filter((k) => k !== 'revision' && k !== 'signature')
    .map((k) => (IMMUTABLE_TOKEN_FIELD_NAMES.has(k) ? `immutable-token-field-not-allowed:${k}` : `unknown-field:${k}`));
  if (typeof parsed.signature !== 'string' || !isSignatureText(parsed.signature)) errors.push('invalid:signature');
  errors.push(...validateCreatorInfoRevisionShape(parsed.revision));
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: parsed as unknown as SignedCreatorInfoRevision };
}
