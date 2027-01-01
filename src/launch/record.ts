import { isAddress, type Address } from '@solana/kit';
import { digest } from '../arweave/ans104';
import { toHex } from '../chain/bytes';
import { isSignatureText } from '../chain/signature';

import { canonicalJsonBytes, parseCanonicalJson, type JsonValue } from './canonical-json';
import { ORCA_ORACLE_SOURCE } from '../oracle/orca';
import type { OracleEvidence } from './orca-updates';

export const LAUNCH_RECORD_TYPE = 'zkfun-launch-record';
export const LAUNCH_RECORD_VERSION = 3;

export type LaunchRecord = Readonly<{
  type: typeof LAUNCH_RECORD_TYPE;
  version: typeof LAUNCH_RECORD_VERSION;
  cluster: Readonly<{ genesisHash: string }>;
  policy: Readonly<{ sha256: string; arweaveId: string | null }>;
  creator: Address;
  baseMint: Address;
  pool: Address;
  config: Address;
  quoteMint: Address;
  thresholdAtoms: string;
  metadata: Readonly<{
    name: string;
    symbol: string;
    uri: string;
    metadataId: string;
    metadataSha256: string;
    imageId: string;
    imageSha256: string;
    imageType: string;
  }>;
  oracle: OracleEvidence;
  launchFee: Readonly<{
    mint: Address;
    amountAtoms: string;
    recipient: Address;
    recipientTokenAccount: Address;
  }>;
}>;

export type LaunchRecordEnvelope = Readonly<{ creationSignature: string; record: LaunchRecord }>;

export async function launchRecordSha256(record: LaunchRecord): Promise<string> {
  const errors = validateLaunchRecordShape(record);
  if (errors.length > 0) throw new Error(`launch record is not valid: ${errors.slice(0, 3).join('; ')}`);
  return toHex(await digest('SHA-256', canonicalJsonBytes(record as unknown as JsonValue)));
}

export function serializeLaunchRecordEnvelope(envelope: LaunchRecordEnvelope): Uint8Array {
  const errors = validateLaunchRecordEnvelopeShape(envelope);
  if (errors.length > 0) throw new Error(`launch record envelope is not valid: ${errors.slice(0, 3).join('; ')}`);
  return canonicalJsonBytes(envelope as unknown as JsonValue);
}

type Check = (value: unknown) => boolean;
const U64_LIMIT = 1n << 64n;
const decimal: Check = (v) => typeof v === 'string' && /^(0|[1-9]\d{0,19})$/.test(v) && BigInt(v) < U64_LIMIT;
const u128: Check = (v) => typeof v === 'string' && /^(0|[1-9]\d{0,38})$/.test(v) && BigInt(v) < 1n << 128n;
const hex64: Check = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const arweaveId: Check = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);
const addr: Check = (v) => typeof v === 'string' && isAddress(v);
const sig: Check = (v) => typeof v === 'string' && isSignatureText(v);
const base58Hash: Check = (v) => typeof v === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);
const text = (max: number): Check => (v) => typeof v === 'string' && v.length <= max && !hasLoneSurrogate(v);
const nullable = (check: Check): Check => (v) => v === null || check(v);
const literal = (expected: unknown): Check => (v) => v === expected;
const oneOf = (...values: unknown[]): Check => (v) => values.includes(v);
type Shape = { readonly [key: string]: Check | Shape | NullableShape };
type NullableShape = { readonly nullable: Shape };

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
function hasLoneSurrogate(value: string): boolean {
  return LONE_SURROGATE.test(value);
}

const RECORD_SHAPE: Shape = {
  type: literal(LAUNCH_RECORD_TYPE),
  version: literal(LAUNCH_RECORD_VERSION),
  cluster: { genesisHash: base58Hash },
  policy: { sha256: hex64, arweaveId: nullable(arweaveId) },
  creator: addr,
  baseMint: addr,
  pool: addr,
  config: addr,
  quoteMint: addr,
  thresholdAtoms: decimal,
  metadata: {
    name: text(64),
    symbol: text(32),
    uri: text(200),
    metadataId: arweaveId,
    metadataSha256: hex64,
    imageId: arweaveId,
    imageSha256: hex64,
    imageType: oneOf('image/webp', 'image/jpeg', 'image/png'),
  },
  oracle: {
    source: literal(ORCA_ORACLE_SOURCE),
    pool: addr,
    contextSlot: decimal,
    contextBlockTime: decimal,
    update: { signature: sig, slot: decimal, preSqrtPrice: u128, postSqrtPrice: u128 },
    selection: {
      status: oneOf('healthy', 'stale-grace', 'fallback'),
      reason: nullable(text(64)),
      thresholdAtoms: decimal,
      ageSeconds: nullable(decimal),
    },
  },
  launchFee: {
    mint: addr,
    amountAtoms: decimal,
    recipient: addr,
    recipientTokenAccount: addr,
  },
};

const ENVELOPE_SHAPE: Shape = { creationSignature: sig, record: RECORD_SHAPE };

const hasOwn = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);

function matches(value: unknown, shape: Shape, path: string, errors: string[]): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    errors.push(`${path || 'record'} must be an object`);
    return;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) if (!hasOwn(shape, key)) errors.push(`${path}${key} is not allowed`);
  for (const [key, rule] of Object.entries(shape)) {
    const child = hasOwn(record, key) ? record[key] : undefined;
    if (!hasOwn(record, key)) errors.push(`${path}${key} is required`);
    else if (typeof rule === 'function') {
      if (!rule(child)) errors.push(`${path}${key} is invalid`);
    } else if ('nullable' in rule) {
      if (child !== null) matches(child, (rule as NullableShape).nullable, `${path}${key}.`, errors);
    } else matches(child, rule as Shape, `${path}${key}.`, errors);
  }
}

export function validateLaunchRecordShape(value: unknown): readonly string[] {
  const errors: string[] = [];
  matches(value, RECORD_SHAPE, '', errors);
  return errors;
}

export function validateLaunchRecordEnvelopeShape(value: unknown): readonly string[] {
  const errors: string[] = [];
  matches(value, ENVELOPE_SHAPE, '', errors);
  return errors;
}

export const MAX_LAUNCH_RECORD_BYTES = 16_384;

function wellFormedStrings(value: JsonValue): boolean {
  if (typeof value === 'string') return !hasLoneSurrogate(value);
  if (Array.isArray(value)) return value.every((v) => wellFormedStrings(v as JsonValue));
  if (typeof value === 'object' && value !== null) return Object.entries(value).every(([k, v]) => !hasLoneSurrogate(k) && wellFormedStrings(v));
  return true;
}

export function parseLaunchRecordEnvelope(bytes: Uint8Array): Readonly<{ ok: true; value: LaunchRecordEnvelope } | { ok: false; errors: readonly string[] }> {
  if (!(bytes instanceof Uint8Array)) return { ok: false, errors: ['bytes expected'] };
  if (bytes.length > MAX_LAUNCH_RECORD_BYTES) return { ok: false, errors: ['record too large'] };
  let parsed: JsonValue;
  try {
    parsed = parseCanonicalJson(bytes);
  } catch (error) {
    return { ok: false, errors: [error instanceof Error ? error.message : String(error)] };
  }
  if (!wellFormedStrings(parsed)) return { ok: false, errors: ['text is not well-formed unicode'] };
  const errors = validateLaunchRecordEnvelopeShape(parsed);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: parsed as unknown as LaunchRecordEnvelope };
}
