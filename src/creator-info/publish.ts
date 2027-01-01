import { getAddressEncoder, type Address } from '@solana/kit';

import { concatBytes, createSignedDataItem, dataItemId, serializeTags, verifyDataItem, type SignedDataItem } from '../arweave/ans104';
import { quoteStorage, type StorageQuote, type TurboClient } from '../arweave/turbo';
import { bytesEqual } from '../chain/bytes';
import type { ArweaveDataFetcher, ArweaveIndex } from '../discovery/arweave-index';
import { arweaveUri } from '../launch/metadata';
import { signatureToBase58 } from '../launch/policy';
import type { CreatorSigner } from '../wallet/wallet';
import { buildCreatorInfoChain, checkCreatorInfoCandidate, discoverCreatorInfoChain, type CreatorInfoCandidate, type CreatorInfoChain } from './chain';
import { creatorInfoRevisionTags, itemIsCreatorsRevision } from './item-check';
import { decodeItemBytes, type PendingPublish } from './pending-publish';
import {
  EMPTY_CREATOR_INFO,
  buildCreatorInfoRevision,
  changedCreatorInfoFields,
  serializeSignedCreatorInfoRevision,
  sha256Hex,
  signCreatorInfoRevision,
  validateCreatorInfoInput,
  type CreatorInfoAnchor,
  type CreatorInfoField,
  type CreatorInfoInput,
  type SignedCreatorInfoRevision,
} from './revision';

export class CreatorInfoError extends Error {
  constructor(
    readonly code:
      | 'not-creator'
      | 'chain-anchor-mismatch'
      | 'chain-ambiguous'
      | 'chain-incomplete'
      | 'invalid-input'
      | 'no-changes'
      | 'wrong-wallet'
      | 'quote-mismatch'
      | 'storage-unfunded'
      | 'chain-changed'
      | 'arweave-bytes-mismatch'
      | 'arweave-unavailable',
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'CreatorInfoError';
  }
}

export type PreparedCreatorInfoRevision = Readonly<{
  anchor: CreatorInfoAnchor;
  creator: Address;
  basedOnSha256: string | null;
  signed: SignedCreatorInfoRevision;
  sha256: string;
  bytes: Uint8Array;
  text: string;
  item: SignedDataItem;
  uri: string;
  changes: readonly Readonly<{ field: CreatorInfoField; before: string | null; after: string | null }>[];
}>;

export { creatorInfoRevisionTags };

function sameAnchor(a: CreatorInfoAnchor, b: CreatorInfoAnchor): boolean {
  return a.baseMint === b.baseMint && a.creator === b.creator && a.genesisHash === b.genesisHash && a.launchRecordSha256 === b.launchRecordSha256 && a.creationSignature === b.creationSignature;
}

export async function prepareCreatorInfoRevision(
  params: Readonly<{
    anchor: CreatorInfoAnchor;
    chain: CreatorInfoChain;
    input: CreatorInfoInput;
    signer: CreatorSigner;
    onProgress?: (step: 'revision' | 'item') => void;
  }>,
): Promise<PreparedCreatorInfoRevision> {
  const { anchor, chain, signer } = params;
  if (signer.address !== anchor.creator) {
    throw new CreatorInfoError('not-creator', 'Only the original creator wallet of this launch can publish creator info revisions.');
  }
  if (!bytesEqual(signer.publicKey, new Uint8Array(getAddressEncoder().encode(anchor.creator)))) {
    throw new CreatorInfoError('not-creator', 'The wallet public key is not the creator wallet key of this launch.');
  }
  if (!sameAnchor(chain.anchor, anchor)) throw new CreatorInfoError('chain-anchor-mismatch', 'The creator info chain belongs to a different launch.');
  if (chain.status === 'ambiguous') throw new CreatorInfoError('chain-ambiguous', chain.detail);
  if (chain.status === 'incomplete') throw new CreatorInfoError('chain-incomplete', chain.detail);
  const validation = validateCreatorInfoInput(params.input);
  if (!validation.ok) throw new CreatorInfoError('invalid-input', 'The creator info form has errors.', { errors: validation.errors });
  const before = chain.current?.signed.revision.info ?? EMPTY_CREATOR_INFO;
  const changes = changedCreatorInfoFields(before, validation.value);
  if (changes.length === 0) throw new CreatorInfoError('no-changes', 'Nothing changed compared with the current creator info.');

  const revision = buildCreatorInfoRevision({
    anchor,
    previous: chain.current ? { sha256: chain.current.sha256, sequence: chain.current.signed.revision.sequence } : null,
    info: validation.value,
  });
  params.onProgress?.('revision');
  const signed = await signCreatorInfoRevision(revision, signer);
  const bytes = serializeSignedCreatorInfoRevision(signed);
  params.onProgress?.('item');
  const item = await createSignedDataItem({
    data: bytes,
    tags: creatorInfoRevisionTags(signed),
    signer: { publicKey: signer.publicKey, signMessage: (m) => signer.signMessage(m) },
  });
  return {
    anchor,
    creator: signer.address,
    basedOnSha256: chain.current?.sha256 ?? null,
    signed,
    sha256: await sha256Hex(bytes),
    bytes,
    text: new TextDecoder().decode(bytes),
    item,
    uri: arweaveUri(item.id),
    changes,
  };
}

export async function quoteCreatorInfoStorage(turbo: TurboClient, prepared: PreparedCreatorInfoRevision): Promise<StorageQuote> {
  return quoteStorage(turbo, prepared.creator, [prepared.item]);
}

export async function publishCreatorInfoRevision(
  deps: Readonly<{ turbo: TurboClient; index: ArweaveIndex; fetchData: ArweaveDataFetcher }>,
  prepared: PreparedCreatorInfoRevision,
  quote: StorageQuote,
  options: Readonly<{ readBackAttempts?: number; pollMs?: number; extraCandidates?: readonly CreatorInfoCandidate[]; beforeUpload?: () => void | Promise<void> }> = {},
): Promise<Readonly<{ id: string; uri: string }>> {
  if (quote.payer !== prepared.creator) throw new CreatorInfoError('wrong-wallet', 'The storage quote is for a different wallet.');
  if (!quote.items.some((i) => i.id === prepared.item.id)) throw new CreatorInfoError('quote-mismatch', 'The storage quote does not cover this revision.');
  if (quote.shortfallWinc > 0n) throw new CreatorInfoError('storage-unfunded', 'The creator must fund Turbo storage before publishing.', { quote });

  const latest = await mergeCreatorInfoCandidates(await discoverCreatorInfoChain(deps, prepared.anchor), options.extraCandidates ?? []);
  if (latest.history.some((h) => h.sha256 === prepared.sha256)) return { id: prepared.item.id, uri: prepared.uri };
  if ((latest.status !== 'none' && latest.status !== 'linear') || (latest.current?.sha256 ?? null) !== prepared.basedOnSha256) {
    throw new CreatorInfoError('chain-changed', 'The creator info chain changed since this revision was prepared. Prepare it again so it references the latest revision.', {
      status: latest.status,
      head: latest.current?.sha256 ?? null,
    });
  }

  await options.beforeUpload?.();
  await deps.turbo.upload(prepared.item);
  const attempts = options.readBackAttempts ?? 20;
  for (let i = 0; i < attempts; i++) {
    if (await deps.turbo.isStored?.(prepared.item.id).catch(() => false)) return { id: prepared.item.id, uri: prepared.uri };
    const bytes = await deps.turbo.fetchData(prepared.item.id, (b) => bytesEqual(b, prepared.item.data)).catch(() => null);
    if (bytes !== null) {
      if (!bytesEqual(bytes, prepared.item.data)) throw new CreatorInfoError('arweave-bytes-mismatch', `Gateway bytes for ${prepared.item.id} differ from the signed revision.`);
      return { id: prepared.item.id, uri: prepared.uri };
    }
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 1500));
  }
  throw new CreatorInfoError('arweave-unavailable', `Uploaded revision ${prepared.item.id} is not readable from the gateway yet.`);
}

export async function estimateCreatorInfoStorage(
  params: Readonly<{ anchor: CreatorInfoAnchor; chain: CreatorInfoChain; input: CreatorInfoInput; creator: Address; turbo: TurboClient }>,
): Promise<StorageQuote> {
  const { anchor, chain } = params;
  const validation = validateCreatorInfoInput(params.input);
  if (!validation.ok) throw new CreatorInfoError('invalid-input', 'The creator info form has errors.', { errors: validation.errors });
  const revision = buildCreatorInfoRevision({
    anchor,
    previous: chain.current ? { sha256: chain.current.sha256, sequence: chain.current.signed.revision.sequence } : null,
    info: validation.value,
  });
  const signed: SignedCreatorInfoRevision = { revision, signature: signatureToBase58(new Uint8Array(64).fill(255)) };
  const bytes = serializeSignedCreatorInfoRevision(signed);
  const tags = creatorInfoRevisionTags(signed);
  const rawTags = serializeTags(tags);
  const header = new Uint8Array(2 + 64 + 32 + 2 + 16);
  const signature = new Uint8Array(64).fill(1);
  const item: SignedDataItem = { id: await dataItemId(signature), bytes: concatBytes(header, rawTags, bytes), owner: new Uint8Array(32), signature, tags, data: bytes };
  return quoteStorage(params.turbo, params.creator, [item]);
}

export type CreatorPublishStep = 'revision' | 'item' | 'uploading';

export function creatorPublishStatus(step: CreatorPublishStep, walletName: string): Readonly<{ line: string; button: string }> {
  const name = walletName.trim() === '' ? 'your wallet' : walletName;
  if (step === 'revision') return { line: `Approve 1 of 2 in your wallet (${name})...`, button: `Approve 1 of 2 in ${name}...` };
  if (step === 'item') return { line: `Approve 2 of 2 in your wallet (${name})...`, button: `Approve 2 of 2 in ${name}...` };
  return { line: 'Uploading... nothing is final until it says Published.', button: 'Uploading...' };
}

export class CreatorPublishStopped extends Error {
  constructor(
    readonly stage: 'signing' | 'price' | 'top-up-needed' | 'upload',
    readonly prepared: PreparedCreatorInfoRevision | null,
    readonly quote: StorageQuote | null,
    readonly reason: unknown,
    readonly sent: boolean = false,
  ) {
    super(reason instanceof Error ? reason.message : stage === 'top-up-needed' ? 'The creator wallet storage credit is short.' : String(reason));
    this.name = 'CreatorPublishStopped';
  }
  get stale(): boolean {
    return this.reason instanceof CreatorInfoError && (this.reason.code === 'chain-changed' || this.reason.code === 'chain-ambiguous' || this.reason.code === 'chain-incomplete');
  }
}

export async function runCreatorPublish(
  params: Readonly<{
    deps: Readonly<{ turbo: TurboClient; index: ArweaveIndex; fetchData: ArweaveDataFetcher }>;
    anchor: CreatorInfoAnchor;
    chain: CreatorInfoChain;
    input: CreatorInfoInput;
    signer: CreatorSigner;
    prepared?: PreparedCreatorInfoRevision | null;
    onProgress?: (step: CreatorPublishStep) => void;
    options?: Readonly<{ readBackAttempts?: number; pollMs?: number; extraCandidates?: readonly CreatorInfoCandidate[]; beforeUpload?: (prepared: PreparedCreatorInfoRevision) => void | Promise<void> }>;
  }>,
): Promise<Readonly<{ id: string; uri: string; prepared: PreparedCreatorInfoRevision }>> {
  let prepared = params.prepared ?? null;
  if (prepared === null) {
    try {
      prepared = await prepareCreatorInfoRevision({ anchor: params.anchor, chain: params.chain, input: params.input, signer: params.signer, onProgress: params.onProgress });
    } catch (e) {
      throw new CreatorPublishStopped('signing', null, null, e);
    }
  }
  let quote: StorageQuote;
  try {
    quote = await quoteCreatorInfoStorage(params.deps.turbo, prepared);
  } catch (e) {
    throw new CreatorPublishStopped('price', prepared, null, e);
  }
  if (quote.shortfallWinc > 0n) throw new CreatorPublishStopped('top-up-needed', prepared, quote, null);
  params.onProgress?.('uploading');
  let attempted = false;
  try {
    const r = await publishCreatorInfoRevision(params.deps, prepared, quote, {
      ...params.options,
      beforeUpload: async () => {
        await params.options?.beforeUpload?.(prepared!);
        attempted = true;
      },
    });
    return { id: r.id, uri: r.uri, prepared };
  } catch (e) {
    throw new CreatorPublishStopped('upload', prepared, quote, e, attempted);
  }
}

export function describeCreatorChanges(
  changes: readonly Readonly<{ field: CreatorInfoField; before: string | null; after: string | null }>[],
  labels: Readonly<Record<CreatorInfoField, string>>,
): string[] {
  const show = (v: string | null) => (v === null || v === '' ? '(none)' : `"${v}"`);
  return changes.map((c) => `${labels[c.field]}: ${show(c.before)} -> ${c.after === null ? 'removed' : show(c.after)}`);
}

export async function mergeCreatorInfoCandidates(chain: CreatorInfoChain, extra: readonly CreatorInfoCandidate[]): Promise<CreatorInfoChain> {
  if (extra.length === 0 || (chain.status !== 'none' && chain.status !== 'linear')) return chain;
  const known = chain.history.map((h) => ({ id: h.ids[0] ?? null, bytes: serializeSignedCreatorInfoRevision(h.signed) }));
  return buildCreatorInfoChain(chain.anchor, [...known, ...extra], { rejected: chain.rejected });
}

export type PendingRecovery = Readonly<
  | { status: 'ready'; chain: CreatorInfoChain; reposted: boolean; extra: readonly CreatorInfoCandidate[]; dropped: readonly Readonly<{ sha256: string; notice: string }>[] }
  | { status: 'unavailable'; reason: string }
>;

export const NEVER_SENT_NOTICE = 'It never reached storage and a newer message was published, so it was not sent.';
export const STORED_NOT_FITTING_NOTICE = 'A newer message was published, so this one is no longer used.';

type SavedItem = Pick<PendingPublish, 'id' | 'sha256' | 'item'>;

export async function recoverPendingPublications(
  deps: Readonly<{ turbo: TurboClient }>,
  anchor: CreatorInfoAnchor,
  recs: readonly SavedItem[],
  indexChain: CreatorInfoChain,
  options: Readonly<{ attempts?: number; pollMs?: number }> = {},
): Promise<PendingRecovery> {
  const unavailable = (reason: string): PendingRecovery => ({ status: 'unavailable', reason });
  if (indexChain.status !== 'none' && indexChain.status !== 'linear') return unavailable(`The creator info chain cannot be read right now: ${indexChain.detail}`);
  const decoded: { rec: SavedItem; item: SignedDataItem; sequence: number }[] = [];
  for (const rec of recs) {
    const raw = rec.item ? decodeItemBytes(rec.item) : null;
    const verified = raw ? await verifyDataItem(raw) : null;
    if (!verified || !verified.ok || verified.id !== rec.id) return unavailable('A message published from this device cannot be checked: its saved copy is unusable. Check again in a few minutes.');
    const checked = await checkCreatorInfoCandidate(anchor, verified.item.data);
    if (!checked.ok || checked.sha256 !== rec.sha256 || !itemIsCreatorsRevision(anchor, verified.item, checked.signed)) {
      return unavailable('A message published from this device does not match its saved copy, so it is not used.');
    }
    decoded.push({ rec, item: { id: verified.id, bytes: raw!, owner: verified.item.owner, signature: verified.item.signature, tags: verified.item.tags, data: verified.item.data }, sequence: checked.signed.revision.sequence });
  }
  decoded.sort((a, b) => a.sequence - b.sequence);

  const extra: CreatorInfoCandidate[] = [];
  const dropped: { sha256: string; notice: string }[] = [];
  let reposted = false;
  for (const { rec, item, sequence } of decoded) {
    const name = `Your message number ${sequence}`;
    const listed = indexChain.history.some((h) => h.sha256 === rec.sha256);
    const candidate = { id: item.id, bytes: item.data };
    if (!listed) {
      const tentative = await mergeCreatorInfoCandidates(indexChain, [...extra, candidate]);
      const fits = tentative.status === 'linear' && tentative.history.some((h) => h.sha256 === rec.sha256);
      const present = async (): Promise<'yes' | 'no' | 'different'> => {
        if (await deps.turbo.isStored?.(item.id).catch(() => false)) return 'yes';
        const bytes = await deps.turbo.fetchData(item.id, (b) => bytesEqual(b, item.data)).catch(() => null);
        if (bytes === null) return 'no';
        return bytesEqual(bytes, item.data) ? 'yes' : 'different';
      };
      if (!fits) {
        dropped.push({ sha256: rec.sha256, notice: (await present()) === 'no' ? NEVER_SENT_NOTICE : STORED_NOT_FITTING_NOTICE });
        continue;
      }
      let here = await present();
      if (here === 'different') return unavailable(`${name} is in storage, but the stored bytes are different from what you signed, so it is not used.`);
      if (here === 'no') {
        try {
          await deps.turbo.upload(item);
        } catch (e) {
          return unavailable(`${name} could not be found in storage and sending it again failed (${e instanceof Error ? e.message : String(e)}). Check again in a minute.`);
        }
        reposted = true;
        for (let i = 0; i < (options.attempts ?? 5) && here !== 'yes'; i++) {
          here = await present();
          if (here === 'different') return unavailable(`${name} is in storage, but the stored bytes are different from what you signed, so it is not used.`);
          if (here !== 'yes') await new Promise((r) => setTimeout(r, options.pollMs ?? 1000));
        }
        if (here !== 'yes') return unavailable(`${name} was sent again but storage has not confirmed it yet. Check again in a minute.`);
      }
    }
    extra.push(candidate);
  }
  const chain = await mergeCreatorInfoCandidates(indexChain, extra);
  return { status: 'ready', chain, reposted, extra, dropped };
}

export function recoverPendingPublication(deps: Readonly<{ turbo: TurboClient }>, anchor: CreatorInfoAnchor, rec: SavedItem, indexChain: CreatorInfoChain, options: Readonly<{ attempts?: number; pollMs?: number }> = {}): Promise<PendingRecovery> {
  return recoverPendingPublications(deps, anchor, [rec], indexChain, options);
}
