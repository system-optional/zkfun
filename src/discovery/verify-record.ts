import type { Address } from '@solana/kit';

import { buildCreatorInfoChain, checkCreatorInfoCandidate, type CreatorInfoChain } from '../creator-info/chain';
import {
  MAX_CREATOR_INFO_REVISION_BYTES,
  creatorInfoAnchorFromRecord,
  parseSignedCreatorInfoRevision,
  serializeSignedCreatorInfoRevision,
  sha256Hex,
  verifyCreatorInfoRevisionSignature,
  type CreatorInfoAnchor,
} from '../creator-info/revision';
import type { VerifiedPolicy } from '../launch/policy';
import { MAX_LAUNCH_RECORD_BYTES, launchRecordSha256, parseLaunchRecordEnvelope, type LaunchRecordEnvelope } from '../launch/record';
import type { TradeGate } from '../trade/gate';
import { ArweaveBytesRejected, ArweaveDataTooLarge, type ArweaveDataFetcher } from './arweave-index';

const ARWEAVE_ID = /^[A-Za-z0-9_-]{43}$/;

export type RecordVerificationState = 'verified' | 'valid-historical-revision' | 'invalid' | 'unrelated' | 'unavailable';

export const RECORD_STATE_LABELS: Readonly<Record<RecordVerificationState, string>> = Object.freeze({
  verified: 'VERIFIED',
  'valid-historical-revision': 'VALID HISTORICAL REVISION',
  invalid: 'INVALID',
  unrelated: 'UNRELATED TO zkfun',
  unavailable: 'UNAVAILABLE',
});

export type RecordVerification = Readonly<{
  state: RecordVerificationState;
  id: string;
  sha256: string | null;
  artifact: 'launch-record' | 'creator-info-revision' | 'unknown';
  summary: string;
  reasons: readonly string[];
  mint?: Address;
  creator?: Address;
  creatorSignatureValid?: boolean;
  approvedInLaunchTransaction?: boolean;
  launchRecordSha256?: string;
  officialLaunch?: boolean;
  sequence?: number;
  previousRevisionSha256?: string | null;
  currentRevisionSha256?: string | null;
}>;

export type RecordVerifierDeps = Readonly<{
  fetchData: ArweaveDataFetcher;
  policy: VerifiedPolicy | null;
  resolveGate: (mint: Address, candidate?: Readonly<{ bytes: Uint8Array; creator: Address }>) => Promise<TradeGate>;
  discoverChain: (anchor: CreatorInfoAnchor) => Promise<CreatorInfoChain>;
  launchRecordApproved?: (envelope: LaunchRecordEnvelope) => Promise<boolean>;
}>;

type ArtifactKind = 'launch-record' | 'creator-info-revision' | 'unknown';

function claimedArtifact(bytes: Uint8Array): ArtifactKind | 'not-json' {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return 'not-json';
  }
  const object = typeof json === 'object' && json !== null ? (json as Record<string, unknown>) : {};
  const typeOf = (key: string) => (typeof object[key] === 'object' && object[key] !== null ? (object[key] as Record<string, unknown>).type : undefined);
  if (typeOf('record') === 'zkfun-launch-record') return 'launch-record';
  if (typeOf('revision') === 'zkfun-creator-info-revision') return 'creator-info-revision';
  return 'unknown';
}

async function goodGatewayAnswer(bytes: Uint8Array, approved: RecordVerifierDeps['launchRecordApproved']): Promise<boolean> {
  const kind = claimedArtifact(bytes);
  if (kind === 'launch-record') {
    const parsed = parseLaunchRecordEnvelope(bytes);
    return parsed.ok && (approved === undefined || (await approved(parsed.value)));
  }
  if (kind === 'creator-info-revision') {
    const parsed = parseSignedCreatorInfoRevision(bytes);
    return parsed.ok && (await verifyCreatorInfoRevisionSignature(parsed.value));
  }
  return false;
}

export function parseArweaveReference(input: string): Readonly<{ ok: true; id: string } | { ok: false; error: string }> {
  const text = input.trim();
  if (ARWEAVE_ID.test(text)) return { ok: true, id: text };
  const ar = text.match(/^ar:\/\/([A-Za-z0-9_-]{43})\/?$/);
  if (ar) return { ok: true, id: ar[1]! };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: 'Enter an Arweave transaction or data-item id, an ar:// URI, or a gateway URL.' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, error: 'Only https/http gateway URLs and ar:// URIs are supported.' };
  const segments = url.pathname.split('/').filter((s) => s.length > 0);
  const ids = segments.filter((s) => ARWEAVE_ID.test(s));
  if (ids.length !== 1) return { ok: false, error: 'The URL path must contain exactly one Arweave id.' };
  return { ok: true, id: ids[0]! };
}

const describeError = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function verifyArweaveRecord(deps: RecordVerifierDeps, id: string): Promise<RecordVerification> {
  if (!ARWEAVE_ID.test(id)) return { state: 'invalid', id, sha256: null, artifact: 'unknown', summary: 'Not a valid Arweave id.', reasons: ['invalid-id'] };
  let bytes: Uint8Array | null;
  try {
    bytes = await deps.fetchData(id, Math.max(MAX_LAUNCH_RECORD_BYTES, MAX_CREATOR_INFO_REVISION_BYTES), { accept: (b) => goodGatewayAnswer(b, deps.launchRecordApproved) });
  } catch (error) {
    if (error instanceof ArweaveDataTooLarge) {
      return { state: 'unrelated', id, sha256: null, artifact: 'unknown', summary: 'This item is larger than any zkfun launch record or creator info revision.', reasons: ['larger-than-zkfun-records'] };
    }
    if (error instanceof ArweaveBytesRejected && error.consensus !== null) bytes = error.consensus;
    else return { state: 'unavailable', id, sha256: null, artifact: 'unknown', summary: `The item could not be read from the Arweave gateways: ${describeError(error)}`, reasons: ['gateway-unavailable'] };
  }
  if (bytes === null) return { state: 'unavailable', id, sha256: null, artifact: 'unknown', summary: 'The item was not found on the Arweave gateway (it may not be available yet).', reasons: ['not-found'] };
  const sha256 = await sha256Hex(bytes);

  const kind = claimedArtifact(bytes);
  if (kind === 'not-json') {
    return { state: 'unrelated', id, sha256, artifact: 'unknown', summary: 'This item is not a zkfun launch record or creator info revision.', reasons: ['not-json'] };
  }
  if (kind === 'launch-record') return verifyLaunchRecordItem(deps, id, sha256, bytes);
  if (kind === 'creator-info-revision') return verifyRevisionItem(deps, id, sha256, bytes);
  return { state: 'unrelated', id, sha256, artifact: 'unknown', summary: 'This item is not a zkfun launch record or creator info revision.', reasons: ['not-a-zkfun-record'] };
}

async function verifyLaunchRecordItem(deps: RecordVerifierDeps, id: string, sha256: string, bytes: Uint8Array): Promise<RecordVerification> {
  const base = { id, sha256, artifact: 'launch-record' as const };
  const parsed = parseLaunchRecordEnvelope(bytes);
  if (!parsed.ok) return { ...base, state: 'invalid', summary: 'The launch record does not match the zkfun schema.', reasons: parsed.errors.slice(0, 8) };
  const record = parsed.value.record;
  const recordSha256 = await launchRecordSha256(record);
  const facts = { mint: record.baseMint, creator: record.creator, launchRecordSha256: recordSha256 };
  if (deps.policy === null) return { ...base, ...facts, state: 'unavailable', summary: 'No zkfun policy manifest is published for this network, so no launch can be verified official.', reasons: ['policy-unavailable'] };
  if (record.policy.sha256 !== deps.policy.sha256) {
    return { ...base, ...facts, officialLaunch: false, state: 'invalid', summary: 'The record names a different policy manifest than the one pinned by this app.', reasons: ['record-for-other-policy'] };
  }
  let gate: TradeGate;
  try {
    gate = await deps.resolveGate(record.baseMint, { bytes, creator: record.creator });
  } catch (error) {
    return { ...base, ...facts, state: 'unavailable', summary: `Official verification could not complete: ${describeError(error)}`, reasons: ['verification-unavailable'] };
  }
  if (gate.status === 'official' && gate.recordSha256 === recordSha256 && gate.record.creationSignature === parsed.value.creationSignature) {
    return {
      ...base,
      ...facts,
      approvedInLaunchTransaction: true,
      officialLaunch: true,
      state: 'verified',
      summary: 'Official zkfun launch record: approved by the creator in the launch transaction, and verified against Solana and Arweave for this mint.',
      reasons: [],
    };
  }
  if (gate.status === 'unavailable') return { ...base, ...facts, state: 'unavailable', summary: gate.detail, reasons: [gate.reason] };
  const reasons = gate.status === 'non-official' ? gate.failures : gate.status === 'no-pool' ? ['no-pool-under-approved-config'] : ['record-not-selected'];
  return { ...base, ...facts, officialLaunch: false, state: 'invalid', summary: 'This record does not establish an official zkfun launch: it is not the one approved in the launch transaction of this token.', reasons };
}

async function verifyRevisionItem(deps: RecordVerifierDeps, id: string, sha256: string, bytes: Uint8Array, reread = false): Promise<RecordVerification> {
  const base = { id, sha256, artifact: 'creator-info-revision' as const };
  const parsed = parseSignedCreatorInfoRevision(bytes);
  if (!parsed.ok) return { ...base, state: 'invalid', summary: 'The creator info revision does not match the zkfun schema.', reasons: parsed.errors.slice(0, 8) };
  const r = parsed.value.revision;
  const facts = { mint: r.baseMint, creator: r.creator, launchRecordSha256: r.launch.recordSha256, sequence: r.sequence, previousRevisionSha256: r.previousRevisionSha256 };
  if (!(await verifyCreatorInfoRevisionSignature(parsed.value))) {
    return { ...base, ...facts, creatorSignatureValid: false, state: 'invalid', summary: 'The signature on this creator info revision is not valid.', reasons: ['creator-signature-invalid'] };
  }
  if (deps.policy === null) return { ...base, ...facts, creatorSignatureValid: true, state: 'unavailable', summary: 'No zkfun policy manifest is published for this network, so no launch can be verified official.', reasons: ['policy-unavailable'] };
  let gate: TradeGate;
  let chain: CreatorInfoChain;
  let anchor: CreatorInfoAnchor;
  try {
    gate = await deps.resolveGate(r.baseMint);
    if (gate.status === 'unavailable') return { ...base, ...facts, creatorSignatureValid: true, state: 'unavailable', summary: gate.detail, reasons: [gate.reason] };
    if (gate.status !== 'official') {
      return { ...base, ...facts, creatorSignatureValid: true, officialLaunch: false, state: 'invalid', summary: 'This revision is for a token that is not a verified official zkfun launch.', reasons: ['token-not-official'] };
    }
    anchor = await creatorInfoAnchorFromRecord(gate.record);
    const check = await checkCreatorInfoCandidate(anchor, bytes);
    if (!check.ok) return { ...base, ...facts, creatorSignatureValid: true, officialLaunch: true, state: 'invalid', summary: 'The revision is not bound to this official launch and its original creator.', reasons: check.reasons };
    chain = await deps.discoverChain(anchor);
  } catch (error) {
    return { ...base, ...facts, creatorSignatureValid: true, state: 'unavailable', summary: `Verification could not complete: ${describeError(error)}`, reasons: ['verification-unavailable'] };
  }
  const listedAs = [...chain.history, ...chain.conflicts].find((v) => v.ids.includes(id) && v.sha256 !== sha256);
  if (listedAs !== undefined) {
    const listedBytes = serializeSignedCreatorInfoRevision(listedAs.signed);
    if (!reread && (await sha256Hex(listedBytes)) === listedAs.sha256) return verifyRevisionItem(deps, id, listedAs.sha256, listedBytes, true);
    return { ...base, ...facts, creatorSignatureValid: true, officialLaunch: true, state: 'unavailable', summary: 'Arweave gateways disagree about the contents of this item, so it cannot be checked right now. Try again later.', reasons: ['gateways-disagree'] };
  }
  const candidates = [...chain.history, ...chain.conflicts].map((v) => ({ id: v.ids[0] ?? null, bytes: serializeSignedCreatorInfoRevision(v.signed) }));
  const rebuilt = await buildCreatorInfoChain(anchor, [...candidates, { id, bytes }], { truncated: chain.truncated, unfetched: chain.unfetched });
  const position = rebuilt.history.findIndex((h) => h.sha256 === sha256);
  const withChain = { ...base, ...facts, creatorSignatureValid: true, officialLaunch: true, currentRevisionSha256: rebuilt.current?.sha256 ?? null };
  if (position >= 0 && rebuilt.status === 'linear' && position === rebuilt.history.length - 1) {
    return { ...withChain, state: 'verified', summary: `Current creator info revision ${r.sequence} of this official launch, signed by its original creator.`, reasons: [] };
  }
  if (position >= 0 && position < rebuilt.history.length - 1) {
    return { ...withChain, state: 'valid-historical-revision', summary: `Authentic earlier revision ${r.sequence}; a later revision of this launch's creator info exists.`, reasons: [] };
  }
  if (position >= 0 || rebuilt.conflicts.every((c) => c.sha256 !== sha256)) {
    if (rebuilt.status === 'incomplete' || (position >= 0 && rebuilt.status === 'ambiguous')) {
      return { ...withChain, state: 'unavailable', summary: 'The revision is authentic, but whether it is current cannot be established from the available candidates.', reasons: [rebuilt.status] };
    }
  }
  if (rebuilt.conflicts.some((c) => c.sha256 === sha256)) {
    return { ...withChain, state: 'invalid', summary: 'This revision conflicts with another revision on the same previous revision; forked creator info is not trusted.', reasons: ['conflicting-revision'] };
  }
  const rejection = rebuilt.rejected.find((x) => x.sha256 === sha256);
  return { ...withChain, state: 'invalid', summary: 'This revision is not on the verified creator info chain.', reasons: rejection?.reasons ?? ['not-on-chain'] };
}
