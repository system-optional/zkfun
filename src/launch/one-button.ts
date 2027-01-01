import { scrubKitWording } from '../chain/rpc-plain-error';
import {
  generateKeyPair,
  getAddressEncoder,
  getAddressFromPublicKey,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction,
  getTransactionEncoder,
  getTransactionSize,
  partiallySignTransaction,
  signBytes,
  type Address,
  type Signature,
  type Transaction,
} from '@solana/kit';

import { createSignedDataItem, digest, type DataItemTag, type MessageSigner, type SignedDataItem } from '../arweave/ans104';
import { bytesEqual, toHex } from '../chain/bytes';
import { ORCA_ZEC_USDC_POOL, WRAPPED_ZEC_MINT } from '../chain/constants';
import { EXPIRY_MARGIN_BLOCKS, checkExpired, followUntilExpired } from '../chain/expiry';
import type { SimulationResult } from '../chain/launch-rpc';
import { fetchFreshBlockhash, refreshTransactionBlockhash } from '../chain/fresh-blockhash';
import { readOfficialDbcConfig } from '../chain/official';
import { findPendingSend, pendingSendsOf, persistPendingSend, type PendingSend } from '../chain/pending-sends';
import { readWrappedZecMint } from '../chain/reads';
import { classifySendError, describeSendError, rejectedSendMessage } from '../chain/send-errors';
import { decodeTokenAccount } from '../chain/token-account';
import { checkWalletReturn } from '../chain/wallet-returned';
import { walletErrorText } from '../chain/wallet-error';
import { localLaunchMints, noteFinalizedLaunch, rememberStoredBytes } from '../discovery/local-launches';
import { ORCA_ORACLE_SOURCE } from '../oracle/orca';
import { deriveDbcLaunchAddresses } from '../meteora';
import { formatZecAtoms, getRegistryEntryForThreshold } from '../policy/selector';
import { formatTokenAmount } from '../trade/amount';
import type { CreatorSigner } from '../wallet/wallet';
import { LAUNCH_FEE_ATOMS, MAX_SELECTION_TO_CREATION_SLOTS, MEMO_PROGRAM } from './constants';
import { ESTIMATED_LAUNCH_RENT_LAMPORTS, LAUNCH_NETWORK_FEE_ESTIMATE_LAMPORTS, METAPLEX_METADATA_FEE_LAMPORTS, estimateLaunchSolCost, rentExemptLamports, type LaunchSolCost } from './cost';
import {
  LaunchError,
  MAX_ORACLE_TO_BLOCKHASH_SLOTS,
  checkPendingLaunch,
  launchIntent,
  refuseWhilePreviousLaunchPending,
  requirePendingStorage,
  requirePolicy,
  savePendingOrRefuse,
  simulationFailure,
  storeItem,
  waitForFinalized,
  withLaunchSendLock,
  type LaunchEnvironment,
} from './flow';
import { draftsOf, itemsOfDraft } from './launch-draft-store';
import { SOLANA_TRANSACTION_SIZE_LIMIT, buildLaunchTransaction, type LaunchTransactionPlan } from './launch-tx';
import { launchMemoText, associatedTokenAddress } from './instructions';
import {
  arweaveUri,
  buildTokenMetadataBytes,
  validateImageBytes,
  validateLaunchForm,
  type ImageMime,
  type LaunchFormInput,
  type ValidatedLaunchForm,
} from './metadata';
import { ORACLE_RECHECK_CREATION_LAG_SLOTS, OracleReadError, RETRY_MESSAGE, oracleReaderFor, selectionEvidence, updateEvidence, type OracleEvidence, type OracleReader } from './orca-updates';
import { LAUNCH_RECORD_TYPE, LAUNCH_RECORD_VERSION, launchRecordSha256, parseLaunchRecordEnvelope, serializeLaunchRecordEnvelope, type LaunchRecord, type LaunchRecordEnvelope } from './record';

const APP_TAG: DataItemTag = { name: 'App-Name', value: 'zkfun' };
const utf8 = new TextDecoder('utf-8', { fatal: true });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const MSG_SLOW_ANSWER = 'Solana is slow to answer. Nothing was sent.';
export const MSG_CANCELLED = 'Cancelled. Nothing was published or paid.';
export const MSG_STORAGE_FAILED = 'Your picture could not be stored, so the token was not launched. Nothing was paid.';
export const MSG_STORAGE_NOT_FREE = 'Permanent storage is not free right now, so the token was not launched. Nothing was paid or published.';
export const MSG_TOO_SLOW = 'That took longer than Solana allows. Nothing was paid.';
export const MSG_SENT_UNKNOWN = 'Sent. Checking the result. Do not launch again.';
export const MSG_FAILED_ON_CHAIN = 'Solana rejected the launch. Only the network fee was paid.';
export const MSG_WALLET_CHECKS_TOO_BIG = 'Your wallet added more safety checks than fit. Try a shorter name or symbol. Nothing was sent.';
export const MSG_REFUSED_UNVERIFIED = 'Solana refused the transaction before it was sent, but zkfun could not read the network to make sure nothing landed. Do not launch again yet.';
export const MSG_LIVE = 'Your token is live.';
export const MSG_LIVE_SOON = 'Your token is live. Trading opens in about 10 seconds.';
export const MSG_PRICE_MOVED = (thresholdAtoms: bigint) => `The ZEC price moved. The graduation target is now ${formatZecAtoms(thresholdAtoms)} ZEC. Nothing was sent.`;

export type DraftFiles = Readonly<{
  image: SignedDataItem & Readonly<{ mime: ImageMime; sha256: string; uri: string }>;
  metadata: SignedDataItem & Readonly<{ sha256: string; uri: string; text: string }>;
}>;

export type LaunchDraft = {
  readonly creator: Address;
  readonly form: ValidatedLaunchForm;
  readonly image: Readonly<{ bytes: Uint8Array; mime: ImageMime }>;
  readonly mintKeyPair: CryptoKeyPair;
  readonly baseMint: Address;
  files?: DraftFiles;
  storedAttempts: number;
};

export const MAX_STORED_ATTEMPTS_PER_DRAFT = 10;

export async function createLaunchDraft(params: Readonly<{ form: LaunchFormInput; image: Readonly<{ bytes: Uint8Array; mime: string }>; creator: Address }>): Promise<LaunchDraft> {
  const validation = validateLaunchForm(params.form);
  if (!validation.ok) throw new LaunchError('invalid-form', 'The launch form has errors.', { errors: validation.errors });
  const image = validateImageBytes(params.image.bytes, params.image.mime);
  if (!image.ok) throw new LaunchError('invalid-image', image.error);
  const mintKeyPair = await generateKeyPair();
  return { creator: params.creator, form: validation.value, image: { bytes: params.image.bytes, mime: image.mime }, mintKeyPair, baseMint: await getAddressFromPublicKey(mintKeyPair.publicKey), storedAttempts: 0 };
}

export async function mintFileSigner(keyPair: CryptoKeyPair): Promise<MessageSigner> {
  const publicKey = new Uint8Array(getAddressEncoder().encode(await getAddressFromPublicKey(keyPair.publicKey)));
  return { publicKey, signMessage: async (message) => new Uint8Array(await signBytes(keyPair.privateKey, message)) };
}

const sha256Hex = async (bytes: Uint8Array) => toHex(await digest('SHA-256', bytes));

export async function signDraftFiles(draft: LaunchDraft): Promise<DraftFiles> {
  if (draft.files !== undefined) return draft.files;
  const signer = await mintFileSigner(draft.mintKeyPair);
  const imageItem = await createSignedDataItem({ data: draft.image.bytes, tags: [{ name: 'Content-Type', value: draft.image.mime }, APP_TAG, { name: 'Type', value: 'token-image' }], signer });
  const metadataBytes = buildTokenMetadataBytes(draft.form, { id: imageItem.id, mime: draft.image.mime });
  const metadataItem = await createSignedDataItem({ data: metadataBytes, tags: [{ name: 'Content-Type', value: 'application/json' }, APP_TAG, { name: 'Type', value: 'token-metadata' }], signer });
  draft.files = {
    image: { ...imageItem, mime: draft.image.mime, sha256: await sha256Hex(draft.image.bytes), uri: arweaveUri(imageItem.id) },
    metadata: { ...metadataItem, sha256: await sha256Hex(metadataBytes), uri: arweaveUri(metadataItem.id), text: new TextDecoder().decode(metadataBytes) },
  };
  return draft.files;
}

export async function signRecordFile(draft: LaunchDraft, envelope: LaunchRecordEnvelope): Promise<SignedDataItem> {
  const { record } = envelope;
  return createSignedDataItem({
    data: serializeLaunchRecordEnvelope(envelope),
    tags: [
      { name: 'Content-Type', value: 'application/json' },
      APP_TAG,
      { name: 'Type', value: 'launch-record' },
      { name: 'Base-Mint', value: record.baseMint },
      { name: 'Creator', value: record.creator },
      { name: 'Policy-Sha256', value: record.policy.sha256 },
    ],
    signer: await mintFileSigner(draft.mintKeyPair),
  });
}

export const PLACEHOLDER_CREATION_SIGNATURE: string = getBase58Decoder().decode(new Uint8Array(64).fill(255));

export function oracleEvidenceOf(read: Readonly<{ contextSlot: bigint; contextBlockTime: bigint; update: Parameters<typeof updateEvidence>[0]; selection: Parameters<typeof selectionEvidence>[0] }>): OracleEvidence {
  return {
    source: ORCA_ORACLE_SOURCE,
    pool: ORCA_ZEC_USDC_POOL,
    contextSlot: read.contextSlot.toString(),
    contextBlockTime: read.contextBlockTime.toString(),
    update: updateEvidence(read.update),
    selection: selectionEvidence(read.selection),
  };
}

export function buildLaunchRecordV3(params: Readonly<{ env: LaunchEnvironment; draft: LaunchDraft; files: DraftFiles; config: Address; pool: Address; thresholdAtoms: bigint; oracle: OracleEvidence }>): LaunchRecord {
  const policy = requirePolicy(params.env);
  const { draft, files } = params;
  return {
    type: LAUNCH_RECORD_TYPE,
    version: LAUNCH_RECORD_VERSION,
    cluster: { genesisHash: policy.genesisHash },
    policy: { sha256: policy.sha256, arweaveId: policy.arweaveId },
    creator: draft.creator,
    baseMint: draft.baseMint,
    pool: params.pool,
    config: params.config,
    quoteMint: WRAPPED_ZEC_MINT,
    thresholdAtoms: params.thresholdAtoms.toString(),
    metadata: {
      name: draft.form.name,
      symbol: draft.form.symbol,
      uri: files.metadata.uri,
      metadataId: files.metadata.id,
      metadataSha256: files.metadata.sha256,
      imageId: files.image.id,
      imageSha256: files.image.sha256,
      imageType: files.image.mime,
    },
    oracle: params.oracle,
    launchFee: { mint: WRAPPED_ZEC_MINT, amountAtoms: LAUNCH_FEE_ATOMS.toString(), recipient: policy.launchFeeRecipient, recipientTokenAccount: policy.launchFeeRecipientTokenAccount },
  };
}

export function memosOfMessage(messageBytes: Uint8Array): readonly string[] {
  const message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  const out: string[] = [];
  if (message.version !== 0 && message.version !== 'legacy') return out;
  for (const ix of message.instructions) {
    if (message.staticAccounts[ix.programAddressIndex] === MEMO_PROGRAM) out.push(new TextDecoder().decode(ix.data ?? new Uint8Array(0)));
  }
  return out;
}

const fail = (what: string): never => {
  throw new LaunchError('record-self-check-failed', `The launch record did not check out (${what}). Nothing was sent.`, { what });
};

export async function selfCheckLaunch(params: Readonly<{
  env: LaunchEnvironment;
  draft: LaunchDraft;
  files: DraftFiles;
  record: LaunchRecord;
  plan: Pick<LaunchTransactionPlan, 'creator' | 'baseMint' | 'config' | 'addresses' | 'thresholdAtoms' | 'name' | 'symbol' | 'uri' | 'recordSha256' | 'memo' | 'launchFeeRecipientTokenAccount'>;
  messageBytes: Uint8Array;
  creationSignature: string;
}>): Promise<Uint8Array> {
  const { env, draft, files, record, plan } = params;
  const policy = requirePolicy(env);
  const envelope: LaunchRecordEnvelope = { creationSignature: params.creationSignature, record };
  const bytes = serializeLaunchRecordEnvelope(envelope);
  const parsed = parseLaunchRecordEnvelope(bytes);
  if (!parsed.ok) return fail('envelope does not parse');
  if (!bytesEqual(serializeLaunchRecordEnvelope(parsed.value), bytes)) fail('envelope has no single byte form');
  const r = parsed.value.record;
  const sha = await launchRecordSha256(r);
  if (sha !== plan.recordSha256 || sha !== (await launchRecordSha256(record))) fail('hash differs from the plan');
  if (plan.memo !== launchMemoText(sha)) fail('memo text');
  const memos = memosOfMessage(params.messageBytes);
  if (memos.length !== 1 || memos[0] !== launchMemoText(sha)) fail('the transaction does not carry exactly this record hash');
  const same = (a: unknown, b: unknown, name: string) => {
    if (a !== b) fail(name);
  };
  same(r.type, LAUNCH_RECORD_TYPE, 'type');
  same(r.version, LAUNCH_RECORD_VERSION, 'version');
  same(r.creator, plan.creator, 'creator');
  same(r.creator, draft.creator, 'creator');
  same(r.baseMint, plan.baseMint, 'token');
  same(r.baseMint, draft.baseMint, 'token');
  same(r.pool, plan.addresses.pool, 'pool');
  same(r.config, plan.config, 'config');
  same(r.quoteMint, WRAPPED_ZEC_MINT, 'quote token');
  same(r.thresholdAtoms, plan.thresholdAtoms.toString(), 'graduation target');
  same(r.oracle.selection.thresholdAtoms, r.thresholdAtoms, 'price selection');
  same(r.cluster.genesisHash, policy.genesisHash, 'network');
  same(r.policy.sha256, policy.sha256, 'policy');
  same(r.policy.arweaveId, policy.arweaveId, 'policy file');
  same(r.metadata.name, plan.name, 'name');
  same(r.metadata.symbol, plan.symbol, 'symbol');
  same(r.metadata.name, draft.form.name, 'name');
  same(r.metadata.symbol, draft.form.symbol, 'symbol');
  same(r.metadata.uri, plan.uri, 'details link');
  same(r.metadata.uri, arweaveUri(r.metadata.metadataId), 'details link');
  same(r.metadata.metadataId, files.metadata.id, 'details file');
  same(r.metadata.metadataSha256, files.metadata.sha256, 'details hash');
  same(r.metadata.imageId, files.image.id, 'picture file');
  same(r.metadata.imageSha256, files.image.sha256, 'picture hash');
  same(r.metadata.imageType, files.image.mime, 'picture type');
  same(r.launchFee.mint, WRAPPED_ZEC_MINT, 'fee token');
  same(r.launchFee.amountAtoms, LAUNCH_FEE_ATOMS.toString(), 'fee amount');
  same(r.launchFee.recipient, policy.launchFeeRecipient, 'fee recipient');
  same(r.launchFee.recipientTokenAccount, policy.launchFeeRecipientTokenAccount, 'fee account');
  same(plan.launchFeeRecipientTokenAccount, policy.launchFeeRecipientTokenAccount, 'fee account');
  same(await sha256Hex(files.metadata.data), r.metadata.metadataSha256, 'details hash');
  same(await sha256Hex(draft.image.bytes), r.metadata.imageSha256, 'picture hash');
  same(await sha256Hex(files.image.data), r.metadata.imageSha256, 'picture hash');
  if (!validateImageBytes(files.image.data, r.metadata.imageType).ok) fail('picture type');
  try {
    const json = JSON.parse(utf8.decode(files.metadata.data)) as { name?: unknown; symbol?: unknown; image?: unknown };
    if (json.image !== arweaveUri(r.metadata.imageId) || json.name !== r.metadata.name || json.symbol !== r.metadata.symbol) fail('details content');
  } catch (error) {
    if (error instanceof LaunchError) throw error;
    fail('details content');
  }
  return bytes;
}

export async function filesAreFree(turbo: LaunchEnvironment['turbo'], signerAddress: Address, sizes: readonly number[]): Promise<boolean> {
  const [info, remaining] = await Promise.all([turbo.info(), turbo.freeBytesRemaining(signerAddress)]);
  if (!(info.freeItemMaxBytes > 0) || sizes.some((n) => n > info.freeItemMaxBytes)) return false;
  return remaining === null || remaining >= BigInt(sizes.reduce((a, b) => a + b, 0));
}

export const STORE_WAIT_MS_ONE_BUTTON = 10_000;

export type LaunchStage = 'preparing' | 'wallet' | 'storing' | 'sending' | 'refused';

export type SentLaunch = Readonly<{
  signature: Signature;
  mint: Address;
  creator: Address;
  lastValidBlockHeight: bigint;
  blockhash?: string | undefined;
  recordSha256: string;
  envelopeBytes: Uint8Array;
  sendUncertain: boolean;
}>;

export type LaunchOptions = Readonly<{
  shownThresholdAtoms: bigint | null;
  onStage?: (stage: LaunchStage) => void;
  storeWaitMs?: number;
  expiry?: Readonly<{ pollMs?: number; maxMs?: number }>;
}>;

const chainReadFailed = (error: unknown): LaunchError => {
  if (error instanceof LaunchError) return error;
  if (error instanceof OracleReadError) return new LaunchError('oracle-unavailable', error.message, { code: error.code });
  return new LaunchError('chain-read-failed', MSG_SLOW_ANSWER, { detail: error instanceof Error ? `${error.message} ${error.stack?.split('\n')[1] ?? ''}` : String(error) });
};
const guard = <T>(promise: Promise<T>): Promise<T> => promise.catch((error: unknown) => Promise.reject(chainReadFailed(error)));

const solText = (lamports: bigint) => `${formatTokenAmount(lamports, 9)} SOL`;
const zecText = (atoms: bigint) => `${formatTokenAmount(atoms, 8)} ZEC`;
export const WALLET_KEEP_MINIMUM_LAMPORTS = rentExemptLamports(0);
export const SOL_NEEDED_ESTIMATE_LAMPORTS = LAUNCH_NETWORK_FEE_ESTIMATE_LAMPORTS + ESTIMATED_LAUNCH_RENT_LAMPORTS + METAPLEX_METADATA_FEE_LAMPORTS;

export async function launchOneButton(env: LaunchEnvironment, draft: LaunchDraft, signer: CreatorSigner, options: LaunchOptions): Promise<SentLaunch> {
  const policy = requirePolicy(env);
  if (signer.address !== draft.creator) throw new LaunchError('wrong-wallet', 'The connected wallet is not the one this launch was prepared for.');
  return withLaunchSendLock(env, launchIntent(env, draft.creator), async () => {
    await refuseWhilePreviousLaunchPending(env, draft.creator);
    requirePendingStorage(env);
    const run = async (): Promise<SentLaunch> => {
    options.onStage?.('preparing');
    const reader: OracleReader = env.oracleReader ?? oracleReaderFor(env.chain);

    const creatorZecAccount = await associatedTokenAddress(draft.creator, WRAPPED_ZEC_MINT);
    const [files, oracle, blockhash0, zecMint, accounts, genesis, free] = await Promise.all([
      signDraftFiles(draft),
      guard(reader.read()),
      guard(env.chain.getLatestBlockhash()),
      guard(readWrappedZecMint(env.readChain)),
      guard(env.readChain.getAccounts([draft.creator, creatorZecAccount, policy.launchFeeRecipientTokenAccount])),
      guard(env.chain.getGenesisHash()),
      Promise.all([env.turbo.info(), env.turbo.freeBytesRemaining(draft.baseMint)]).then(
        ([info, remaining]) => ({ info, remaining }),
        () => null,
      ),
    ]);
    if (genesis !== policy.genesisHash) throw new LaunchError('wrong-cluster', 'This network is not the one zkfun’s launch policy is for. Nothing was sent.');
    const thresholdAtoms = oracle.selection.thresholdAtoms;
    if (options.shownThresholdAtoms !== null && options.shownThresholdAtoms !== thresholdAtoms) {
      throw new LaunchError('threshold-moved', MSG_PRICE_MOVED(thresholdAtoms), { thresholdAtoms: thresholdAtoms.toString() });
    }
    if (blockhash0.contextSlot - oracle.contextSlot > MAX_ORACLE_TO_BLOCKHASH_SLOTS) throw new LaunchError('price-too-old', RETRY_MESSAGE, { code: 'oracle-context-stale' });
    if (!zecMint.ok) throw new LaunchError('zec-mint-invalid', 'The canonical wrapped-ZEC mint failed verification. Nothing was sent.', { zecMint });
    const config = getRegistryEntryForThreshold(policy.registry, thresholdAtoms).configAddress;
    if (config === null) throw new LaunchError('config-missing', `No approved config exists for ${formatZecAtoms(thresholdAtoms)} ZEC. Nothing was sent.`);

    const [creatorAccount, zecAccountRaw, recipientRaw] = accounts;
    const zec = zecAccountRaw?.account ? decodeTokenAccount(zecAccountRaw) : null;
    if (zec === null || zec.mint !== WRAPPED_ZEC_MINT || zec.owner !== draft.creator || zec.frozen) {
      throw new LaunchError('insufficient-zec', `This wallet has no wrapped ZEC to pay the launch fee. A launch costs ${zecText(LAUNCH_FEE_ATOMS)}. Nothing was sent.`, { haveAtoms: '0', needAtoms: LAUNCH_FEE_ATOMS.toString() });
    }
    if (zec.amount < LAUNCH_FEE_ATOMS) {
      throw new LaunchError('insufficient-zec', `Not enough ZEC. The launch fee is ${zecText(LAUNCH_FEE_ATOMS)} and this wallet has ${zecText(zec.amount)}. Nothing was sent.`, {
        haveAtoms: zec.amount.toString(),
        needAtoms: LAUNCH_FEE_ATOMS.toString(),
      });
    }
    const recipient = recipientRaw?.account ? decodeTokenAccount(recipientRaw) : null;
    if (recipient === null || recipient.mint !== WRAPPED_ZEC_MINT || recipient.owner !== policy.launchFeeRecipient || recipient.frozen) {
      throw new LaunchError('recipient-invalid', 'The pinned launch-fee recipient token account is not valid on this network. Nothing was sent.');
    }
    const lamports = creatorAccount?.account?.lamports ?? 0n;

    const pool = deriveDbcLaunchAddresses(config, draft.baseMint, WRAPPED_ZEC_MINT).pool;
    const record = buildLaunchRecordV3({ env, draft, files, config, pool, thresholdAtoms, oracle: oracleEvidenceOf(oracle) });
    const recordSha256 = await launchRecordSha256(record);
    const plan = await buildLaunchTransaction({
      policy,
      creator: draft.creator,
      thresholdAtoms,
      name: draft.form.name,
      symbol: draft.form.symbol,
      uri: files.metadata.uri,
      blockhash: blockhash0,
      baseMintKeyPair: draft.mintKeyPair,
      recordSha256,
    });
    const simulateWithRetry = async (): Promise<SimulationResult> => {
      const first = await env.chain.simulateTransaction(plan.unsignedWireBase64);
      if (first.err !== 'BlockhashNotFound') return first;
      const newer = await fetchFreshBlockhash(env.chain, (message) => new LaunchError('blockhash-expired', message));
      const again = refreshTransactionBlockhash(
        { transaction: plan.transaction, messageBytes: new Uint8Array(plan.transaction.messageBytes), wireBytes: plan.unsignedWireBytes, wireBase64: plan.unsignedWireBase64, sizeBytes: plan.sizeBytes },
        newer,
      );
      return env.chain.simulateTransaction(again.wireBase64);
    };
    const [officialConfig, simulation] = await Promise.all([
      guard(readOfficialDbcConfig(env.readChain, config, { registry: policy.registry, selectedThresholdAtoms: thresholdAtoms })),
      guard(simulateWithRetry()),
    ]);
    if (!officialConfig.official) throw new LaunchError('config-not-official', 'The selected config failed official validation. Nothing was sent.', { failures: officialConfig.failures });
    if (simulation.err !== null) {
      if (lamports < SOL_NEEDED_ESTIMATE_LAMPORTS + WALLET_KEEP_MINIMUM_LAMPORTS) {
        const short = SOL_NEEDED_ESTIMATE_LAMPORTS + WALLET_KEEP_MINIMUM_LAMPORTS - lamports;
        throw new LaunchError(
          'insufficient-sol',
          `Not enough SOL. A launch needs about ${solText(SOL_NEEDED_ESTIMATE_LAMPORTS)} (network fee, account deposits and Metaplex’s fee), and Solana requires the wallet to keep at least ${solText(WALLET_KEEP_MINIMUM_LAMPORTS)} afterwards. This wallet has ${solText(lamports)}; add about ${solText(short)}. Nothing was sent.`,
          { haveLamports: lamports.toString(), needLamports: SOL_NEEDED_ESTIMATE_LAMPORTS.toString(), keepLamports: WALLET_KEEP_MINIMUM_LAMPORTS.toString() },
        );
      }
      throw simulationFailure('The launch transaction', simulation);
    }

    const checkArgs = { env, draft, files, record, plan, messageBytes: new Uint8Array(plan.transaction.messageBytes) } as const;
    const placeholderBytes = await selfCheckLaunch({ ...checkArgs, creationSignature: PLACEHOLDER_CREATION_SIGNATURE });
    if (free === null) throw new LaunchError('storage-unavailable', MSG_STORAGE_FAILED);
    const recordFileEstimate = (await signRecordFile(draft, { creationSignature: PLACEHOLDER_CREATION_SIGNATURE, record })).bytes.length + 16;
    void placeholderBytes;
    const sizes = [files.image.bytes.length, files.metadata.bytes.length, recordFileEstimate];
    if (!(free.info.freeItemMaxBytes > 0) || sizes.some((n) => n > free.info.freeItemMaxBytes) || (free.remaining !== null && free.remaining < BigInt(sizes.reduce((a, b) => a + b, 0)))) {
      throw new LaunchError('storage-not-free', MSG_STORAGE_NOT_FREE, { sizes, freeItemMaxBytes: free.info.freeItemMaxBytes });
    }

    const fresh = await fetchFreshBlockhash(env.chain, (message) => new LaunchError('blockhash-expired', message));
    if (fresh.contextSlot - oracle.contextSlot > MAX_ORACLE_TO_BLOCKHASH_SLOTS) {
      throw new LaunchError('price-too-old', MSG_TOO_SLOW, { oracleContextSlot: oracle.contextSlot.toString(), blockhashContextSlot: fresh.contextSlot.toString() });
    }
    const refreshed = refreshTransactionBlockhash(
      { transaction: plan.transaction, messageBytes: new Uint8Array(plan.transaction.messageBytes), wireBytes: plan.unsignedWireBytes, wireBase64: plan.unsignedWireBase64, sizeBytes: plan.sizeBytes },
      fresh,
    );
    options.onStage?.('wallet');
    let returned: Uint8Array;
    try {
      returned = await signer.signTransaction(new Uint8Array(getTransactionEncoder().encode(refreshed.transaction)));
    } catch (error) {
      const text = walletErrorText(error);
      if (/reject|declin|cancel|denied|refus|dismiss|close|4001/i.test(text)) throw new LaunchError('wallet-cancelled', MSG_CANCELLED, { detail: text.slice(0, 200) });
      throw new LaunchError('wallet-failed', `Your wallet did not approve the launch (${text.slice(0, 160)}). Nothing was published or paid.`, { detail: text.slice(0, 300) });
    }

    const checked = await checkWalletReturn(returned, new Uint8Array(refreshed.transaction.messageBytes), signer.address);
    if (!checked.ok) {
      if ((checked.details as { reason?: string } | undefined)?.reason === 'too-large') throw new LaunchError('wallet-checks-too-big', MSG_WALLET_CHECKS_TOO_BIG, checked.details);
      const text = checked.code === 'wallet-invalid-transaction' ? 'The wallet returned an unreadable transaction.' : 'The wallet signature is missing or invalid.';
      throw new LaunchError(checked.code, checked.message ?? text, checked.details);
    }
    const walletSigned: Transaction = checked.transaction;
    if (getTransactionSize(walletSigned) > SOLANA_TRANSACTION_SIZE_LIMIT) throw new LaunchError('wallet-checks-too-big', MSG_WALLET_CHECKS_TOO_BIG, { bytes: getTransactionSize(walletSigned) });
    const memos = memosOfMessage(new Uint8Array(walletSigned.messageBytes));
    if (memos.length !== 1 || memos[0] !== plan.memo) throw new LaunchError('wallet-modified-transaction', 'The wallet returned a transaction without the launch record hash. Nothing was published or paid.');
    const signature = getSignatureFromTransaction(walletSigned);
    const lastValid = fresh.lastValidBlockHeight;

    const envelopeBytes = await selfCheckLaunch({ ...checkArgs, messageBytes: new Uint8Array(walletSigned.messageBytes), creationSignature: signature });
    const envelope: LaunchRecordEnvelope = { creationSignature: signature, record };
    const recordItem = await signRecordFile(draft, envelope);
    if (!bytesEqual(recordItem.data, envelopeBytes)) throw new LaunchError('record-self-check-failed', 'The launch record file differs from the checked record. Nothing was sent.');
    const items = [files.image, files.metadata, recordItem] as const;
    for (const item of items) rememberStoredBytes(item.id, item.data);
    const saved = draftsOf(env)
      .put({ v: 1, mint: draft.baseMint, creator: draft.creator, network: env.label, createdAt: Date.now(), items: items.map((i) => i.bytes), envelope: envelopeBytes })
      .then(() => true, () => false);

    draft.storedAttempts += 1;
    options.onStage?.('storing');
    const waitMs = options.storeWaitMs ?? STORE_WAIT_MS_ONE_BUTTON;
    await Promise.all([
      ...items.map((item) =>
        storeItem(env.turbo, item, { waitMs, pollMs: 400 }).catch((error: unknown) => {
          throw new LaunchError('storage-failed', MSG_STORAGE_FAILED, { id: item.id, detail: error instanceof Error ? error.message : String(error) });
        }),
      ),
      reader.recheck(record.oracle).then(
        (result) => {
          if (result.ok) return;
          const tooOld = result.failures.some((f) => f === 'oracle-context-too-old');
          throw new LaunchError(tooOld ? 'launch-too-slow' : 'oracle-unavailable', tooOld ? MSG_TOO_SLOW : MSG_SLOW_ANSWER, { failures: result.failures });
        },
        (error: unknown) => {
          throw chainReadFailed(error);
        },
      ),
    ]);
    await saved;

    const height = await guard(env.chain.getBlockHeight());
    if (height > lastValid - EXPIRY_MARGIN_BLOCKS) throw new LaunchError('launch-too-slow', MSG_TOO_SLOW, { height: height.toString(), lastValidBlockHeight: lastValid.toString() });
    const finalizedNow = await guard(env.chain.getSlot());
    const latestLanding = finalizedNow + ORACLE_RECHECK_CREATION_LAG_SLOTS + ((lastValid - height) * 5n) / 4n;
    if (latestLanding - oracle.contextSlot > MAX_SELECTION_TO_CREATION_SLOTS) {
      throw new LaunchError('launch-too-slow', MSG_TOO_SLOW, { latestLanding: latestLanding.toString(), oracleContextSlot: oracle.contextSlot.toString() });
    }

    const fullySigned = await partiallySignTransaction([draft.mintKeyPair], walletSigned);
    if (Object.values(fullySigned.signatures).some((s) => s === null)) throw new LaunchError('missing-signature', 'The launch transaction is not fully signed. Nothing was sent.');
    if (getSignatureFromTransaction(fullySigned) !== signature) throw new LaunchError('missing-signature', 'The launch signature changed. Nothing was sent.');

    const pending: PendingSend = { kind: 'launch', network: env.label, wallet: draft.creator, signature, lastValidBlockHeight: lastValid, blockhash: fresh.blockhash, createdAt: Date.now(), target: draft.baseMint };
    savePendingOrRefuse(env, pending);
    options.onStage?.('sending');
    const store = pendingSendsOf(env);
    const base = { signature, mint: draft.baseMint, creator: draft.creator, lastValidBlockHeight: lastValid, blockhash: fresh.blockhash, recordSha256, envelopeBytes };
    let sent: Signature;
    try {
      sent = await env.chain.sendTransaction(getBase64EncodedWireTransaction(fullySigned));
    } catch (error) {
      const kind = classifySendError(error);
      if (kind === 'rejected') {
        options.onStage?.('refused');
        const outcome = await followUntilExpired(env.chain, signature, lastValid, fresh.blockhash, options.expiry ?? {});
        if (outcome === 'expired') {
          store.remove(signature);
          throw new LaunchError('send-rejected', rejectedSendMessage(error), { detail: describeSendError(error).slice(0, 600) });
        }
        if (outcome === 'unknown') {
          throw new LaunchError('send-rejected-unverified', MSG_REFUSED_UNVERIFIED, { detail: describeSendError(error).slice(0, 600) });
        }
        return { ...base, sendUncertain: true };
      }
      if (kind === 'blockhash-not-found' && (await followUntilExpired(env.chain, signature, lastValid, fresh.blockhash)) === 'expired') {
        store.remove(signature);
        throw new LaunchError('blockhash-expired', MSG_TOO_SLOW, { detail: describeSendError(error).slice(0, 300) });
      }
      return { ...base, sendUncertain: true };
    }
    return { ...base, sendUncertain: sent !== signature };
    };
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof LaunchError && error.code === 'price-too-old')) throw error;
      try {
        return await run();
      } catch (second) {
        if (second instanceof LaunchError && second.code === 'price-too-old') throw new LaunchError('oracle-unavailable', MSG_SLOW_ANSWER, { code: 'oracle-context-stale', ...second.details });
        throw second;
      }
    }
  });
}

export type FollowResult = 'confirmed' | 'failed' | 'expired' | 'unknown';

export async function followLaunch(env: LaunchEnvironment, sent: Pick<SentLaunch, 'signature' | 'lastValidBlockHeight' | 'blockhash'>, options: Readonly<{ pollMs?: number; timeoutMs?: number }> = {}): Promise<FollowResult> {
  const deadline = Date.now() + (options.timeoutMs ?? 120_000);
  const store = pendingSendsOf(env);
  for (;;) {
    let status: Awaited<ReturnType<typeof env.chain.getSignatureStatus>> | undefined;
    try {
      status = await env.chain.getSignatureStatus(sent.signature);
    } catch {
      status = undefined;
    }
    if (status !== undefined) {
      if (status !== null && status.err && status.confirmationStatus === 'finalized') {
        store.remove(sent.signature);
        return 'failed';
      }
      if (status !== null && !status.err && (status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized')) return 'confirmed';
      if (status === null) {
        const verdict = await checkExpired(env.chain, sent.signature, sent.lastValidBlockHeight, sent.blockhash);
        if (verdict.state === 'expired') {
          store.remove(sent.signature);
          return 'expired';
        }
        if (verdict.state === 'seen') {
          if (verdict.status.err && verdict.status.confirmationStatus === 'finalized') {
            store.remove(sent.signature);
            return 'failed';
          }
          if (!verdict.status.err && (verdict.status.confirmationStatus === 'confirmed' || verdict.status.confirmationStatus === 'finalized')) return 'confirmed';
        }
      }
    }
    if (Date.now() > deadline) return 'unknown';
    await sleep(options.pollMs ?? 700);
  }
}

export type LaunchTrack = Readonly<{ mint: Address; signature: Signature; phase: 'checking' | 'confirmed' | 'slow' | 'unknown' | 'finalized' | 'failed' | 'expired'; lastValidBlockHeight?: bigint; blockhash?: string | undefined }>;
const tracks = new Map<Address, LaunchTrack>();
const trackListeners = new Set<() => void>();
const setTrack = (track: LaunchTrack) => {
  tracks.set(track.mint, track);
  for (const listener of [...trackListeners]) listener();
};
export const launchTrackOf = (mint: Address): LaunchTrack | null => tracks.get(mint) ?? null;
export const isFreshLocalLaunch = (mint: Address): boolean => launchTrackOf(mint)?.phase === 'finalized' || localLaunchMints().includes(mint);
export function subscribeLaunchTracks(listener: () => void): () => void {
  trackListeners.add(listener);
  return () => void trackListeners.delete(listener);
}
export function clearLaunchTracks(): void {
  tracks.clear();
  following.clear();
}

async function announceLaunch(env: LaunchEnvironment, mint: Address, envelopeBytes: Uint8Array | null | undefined): Promise<void> {
  const draft = await draftsOf(env).get(mint).catch(() => null);
  const bytes = envelopeBytes != null && envelopeBytes.length > 0 ? envelopeBytes : (draft?.envelope ?? null);
  if (draft !== null) for (const item of await itemsOfDraft(draft).catch(() => [])) rememberStoredBytes(item.id, item.data);
  noteFinalizedLaunch(mint, bytes);
}

const background = new Set<Promise<unknown>>();
export const launchBackgroundWork = async (): Promise<void> => void (await Promise.allSettled([...background]));
const inBackground = (work: Promise<unknown>) => {
  const tracked = work.catch(() => undefined).finally(() => background.delete(tracked));
  background.add(tracked);
};

async function repostFromDraft(env: LaunchEnvironment, mint: Address): Promise<void> {
  const drafts = draftsOf(env);
  const draft = await drafts.get(mint).catch(() => null);
  if (draft !== null) {
    const items = await itemsOfDraft(draft).catch(() => []);
    await Promise.allSettled(items.map((item) => storeItem(env.turbo, item, { waitMs: STORE_WAIT_MS_ONE_BUTTON, pollMs: 400 })));
  }
  await drafts.remove(mint).catch(() => undefined);
}

const following = new Set<Address>();
export const TRACK_TIMEOUT_MS = 300_000;

export function trackSentLaunch(env: LaunchEnvironment, sent: Pick<SentLaunch, 'mint' | 'signature' | 'lastValidBlockHeight' | 'blockhash'> & Readonly<{ envelopeBytes: Uint8Array | null }>, options: Readonly<{ pollMs?: number; timeoutMs?: number }> = {}): Promise<LaunchTrack['phase']> {
  setTrack({ mint: sent.mint, signature: sent.signature, phase: 'confirmed', lastValidBlockHeight: sent.lastValidBlockHeight, blockhash: sent.blockhash });
  following.add(sent.mint);
  return waitForFinalized(env, sent.signature, sent.lastValidBlockHeight, { blockhash: sent.blockhash, pollMs: options.pollMs ?? 1500, timeoutMs: options.timeoutMs ?? TRACK_TIMEOUT_MS, tolerateReadErrors: true }).then(
    async () => {
      following.delete(sent.mint);
      await announceLaunch(env, sent.mint, sent.envelopeBytes);
      setTrack({ mint: sent.mint, signature: sent.signature, phase: 'finalized', lastValidBlockHeight: sent.lastValidBlockHeight, blockhash: sent.blockhash });
      inBackground(repostFromDraft(env, sent.mint));
      return 'finalized' as const;
    },
    (error: unknown) => {
      following.delete(sent.mint);
      const code = error instanceof LaunchError ? error.code : '';
      if (code === 'transaction-failed' || code === 'wallet-check-failed') {
        setTrack({ mint: sent.mint, signature: sent.signature, phase: 'failed' });
        return 'failed' as const;
      }
      if (code === 'transaction-expired') {
        setTrack({ mint: sent.mint, signature: sent.signature, phase: 'expired' });
        return 'expired' as const;
      }
      setTrack({ mint: sent.mint, signature: sent.signature, phase: 'slow', lastValidBlockHeight: sent.lastValidBlockHeight, blockhash: sent.blockhash });
      return 'slow' as const;
    },
  );
}

export async function resumeLaunchTracking(env: LaunchEnvironment, mint: Address, options: Readonly<{ pollMs?: number; timeoutMs?: number }> = {}): Promise<void> {
  const known = tracks.get(mint);
  if (following.has(mint)) return;
  if (known !== undefined && (known.phase === 'finalized' || known.phase === 'failed' || known.phase === 'expired')) return;
  const record = pendingSendsOf(env)
    .list()
    .find((r) => r.kind === 'launch' && r.network === env.label && r.target === mint);
  const pending = record ?? (known?.lastValidBlockHeight !== undefined ? { signature: known.signature, lastValidBlockHeight: known.lastValidBlockHeight, blockhash: known.blockhash } : undefined);
  if (pending === undefined) return;
  following.add(mint);
  try {
    if (known === undefined || (known.phase !== 'confirmed' && known.phase !== 'slow')) setTrack({ mint, signature: pending.signature, phase: 'checking', lastValidBlockHeight: pending.lastValidBlockHeight, blockhash: pending.blockhash });
    const draft = await draftsOf(env).get(mint).catch(() => null);
    const result = await followLaunch(env, pending, { pollMs: options.pollMs, timeoutMs: options.timeoutMs });
    following.delete(mint);
    if (result === 'confirmed') await trackSentLaunch(env, { mint, signature: pending.signature, lastValidBlockHeight: pending.lastValidBlockHeight, blockhash: pending.blockhash, envelopeBytes: draft?.envelope ?? null }, options);
    else if (result === 'failed' || result === 'expired') setTrack({ mint, signature: pending.signature, phase: result });
    else setTrack({ mint, signature: pending.signature, phase: 'unknown', lastValidBlockHeight: pending.lastValidBlockHeight, blockhash: pending.blockhash });
  } finally {
    following.delete(mint);
  }
}

export type LaunchRecovery =
  | Readonly<{ status: 'none' }>
  | Readonly<{ status: 'landed'; mint: Address }>
  | Readonly<{ status: 'unknown'; signature: Signature }>
  | Readonly<{ status: 'busy' }>;

export async function recoverLaunch(env: LaunchEnvironment, creator: Address): Promise<LaunchRecovery> {
  const drafts = draftsOf(env);
  const earlier = findPendingSend(pendingSendsOf(env), { kind: 'launch', network: env.label, wallet: creator });
  if (earlier === null) {
    await withLaunchSendLock(env, launchIntent(env, creator), async () => {
      if (findPendingSend(pendingSendsOf(env), { kind: 'launch', network: env.label, wallet: creator }) !== null) return;
      for (const draft of await drafts.list()) if (draft.creator === creator && draft.network === env.label) await drafts.remove(draft.mint);
    }).catch(() => undefined);
    return { status: 'none' };
  }
  const check = await checkPendingLaunch(env, creator);
  if (check.status === 'landed') {
    await announceLaunch(env, check.mint, null);
    setTrack({ mint: check.mint, signature: check.signature, phase: 'finalized' });
    inBackground(repostFromDraft(env, check.mint));
    return { status: 'landed', mint: check.mint };
  }
  if (check.status === 'unknown') return { status: 'unknown', signature: check.signature };
  if (check.status === 'busy') return { status: 'busy' };
  return { status: 'none' };
}

export type LaunchProblem = Readonly<{
  text: string;
  button: 'Try again' | 'Launch' | 'Check again' | 'Open token' | null;
  tone: 'bad' | 'notice';
  mint?: Address;
}>;

export function describeLaunchProblem(error: unknown): LaunchProblem {
  if (!(error instanceof LaunchError)) return { text: `${scrubKitWording(error instanceof Error ? error.message : String(error))} Nothing was sent.`, button: 'Try again', tone: 'bad' };
  switch (error.code) {
    case 'oracle-unavailable':
    case 'chain-read-failed':
      return { text: MSG_SLOW_ANSWER, button: 'Try again', tone: 'bad' };
    case 'threshold-moved':
      return { text: error.message, button: 'Launch', tone: 'notice' };
    case 'wallet-cancelled':
      return { text: MSG_CANCELLED, button: 'Launch', tone: 'notice' };
    case 'storage-failed':
    case 'storage-unavailable':
      return { text: MSG_STORAGE_FAILED, button: 'Try again', tone: 'bad' };
    case 'storage-not-free':
      return { text: MSG_STORAGE_NOT_FREE, button: 'Try again', tone: 'bad' };
    case 'launch-too-slow':
    case 'blockhash-expired':
    case 'review-too-old':
      return { text: MSG_TOO_SLOW, button: 'Launch', tone: 'notice' };
    case 'launch-uncertain':
      return { text: MSG_SENT_UNKNOWN, button: 'Check again', tone: 'notice' };
    case 'previous-launch-landed':
      return { text: MSG_LIVE, button: 'Open token', tone: 'notice', mint: error.details.mint as Address };
    case 'send-rejected-unverified':
      return { text: MSG_REFUSED_UNVERIFIED, button: 'Check again', tone: 'notice' };
    case 'wallet-checks-too-big':
      return { text: MSG_WALLET_CHECKS_TOO_BIG, button: 'Launch', tone: 'notice' };
    case 'wallet-check-failed':
      return { text: error.message, button: 'Launch', tone: 'bad' };
    case 'transaction-failed':
      return { text: MSG_FAILED_ON_CHAIN, button: 'Launch', tone: 'bad' };
    case 'insufficient-sol':
    case 'insufficient-zec':
    case 'send-in-progress':
    case 'send-lock-unavailable':
    case 'pending-state-unsaved':
    case 'wrong-wallet':
    case 'wrong-cluster':
    case 'policy-unavailable':
    case 'wallet-failed':
      return { text: error.message, button: 'Launch', tone: 'notice' };
    default:
      const plain = scrubKitWording(error.message);
      return { text: plain.endsWith('.') ? plain : `${plain}.`, button: 'Try again', tone: 'bad' };
  }
}

export async function estimateLaunchCost(
  env: LaunchEnvironment,
  graduation: Parameters<typeof estimateLaunchSolCost>[0]['graduation'],
  params: Readonly<{ creator: Address; name: string; symbol: string; thresholdAtoms: bigint }>,
): Promise<LaunchSolCost> {
  const policy = requirePolicy(env);
  const [blockhash, keyPair] = await Promise.all([env.chain.getLatestBlockhash(), generateKeyPair()]);
  const plan = await buildLaunchTransaction({
    policy,
    creator: params.creator,
    thresholdAtoms: params.thresholdAtoms,
    name: params.name,
    symbol: params.symbol,
    uri: arweaveUri('A'.repeat(43)),
    blockhash,
    baseMintKeyPair: keyPair,
    recordSha256: '0'.repeat(64),
  });
  return estimateLaunchSolCost({ readChain: env.readChain, graduation }, plan);
}
