import type { Address, Signature } from '@solana/kit';

import { digest } from '../arweave/ans104';
import { toHex } from '../chain/bytes';
import { DBC_POOL_AUTHORITY, DBC_PROGRAM, SPL_TOKEN_PROGRAM, WRAPPED_ZEC_DECIMALS, WRAPPED_ZEC_MINT } from '../chain/constants';
import type { ChainTransaction, LaunchChain } from '../chain/launch-rpc';
import { decodeTokenMetadata, deriveTokenMetadataAddress } from '../chain/metaplex';
import { readOfficialDbcPool } from '../chain/official';
import type { ReadOnlyChain } from '../chain/rpc';
import { splitWalletAssertions } from '../chain/wallet-returned';
import { decodeSplMint } from '../chain/zec-mint';
import { sha256Check, type ArweaveByteCheck } from '../discovery/arweave-index';
import { dbcInstructionName, decodeDbcInitializePoolInstruction, deriveDbcLaunchAddresses, type DecodedDbcInitializePool } from '../meteora';
import {
  BASE_TOKEN_DECIMALS,
  BASE_TOKEN_SUPPLY_ATOMS,
  COMPUTE_BUDGET_PROGRAM,
  LAUNCH_FEE_ATOMS,
  MEMO_PROGRAM,
} from './constants';
import { decodeComputeBudget, decodeTransferChecked, launchMemoText } from './instructions';
import { arweaveUri, validateImageBytes } from './metadata';
import type { VerifiedPolicy } from './policy';
import type { HistoricalAccountSource } from './historical-accounts';
import { replayOracleSelection } from './orca-updates';
import { launchRecordSha256, validateLaunchRecordEnvelopeShape, type LaunchRecord, type LaunchRecordEnvelope } from './record';

export type CreationFacts = Readonly<{ signature: string; slot: string; blockTime: string }>;

export type RecognitionResult =
  | Readonly<{
      official: true;
      baseMint: Address;
      pool: Address;
      config: Address;
      creator: Address;
      thresholdAtoms: bigint;
      oracleStatus: string;
      recordSha256: string;
      creation: CreationFacts;
    }>
  | Readonly<{ official: false; failures: readonly string[] }>;

export type RecognitionContext = Readonly<{
  policy: VerifiedPolicy;
  chain: LaunchChain;
  readChain: ReadOnlyChain;
  fetchArweave: (id: string, accept?: ArweaveByteCheck) => Promise<Uint8Array | null>;
  historicalAccounts?: readonly HistoricalAccountSource[];
}>;

export type RecognitionOptions = Readonly<{
  nextFeedTouchHint?: Signature;
}>;

export async function verifyOfficialLaunch(envelope: LaunchRecordEnvelope, context: RecognitionContext, options: RecognitionOptions = {}): Promise<RecognitionResult> {
  const { policy, chain, readChain } = context;
  const shapeErrors = validateLaunchRecordEnvelopeShape(envelope);
  if (shapeErrors.length > 0) return { official: false, failures: ['record-malformed', ...shapeErrors] };
  const record = envelope.record;
  const recordSha256 = await launchRecordSha256(record);
  const failures: string[] = [];

  if (record.policy.sha256 !== policy.sha256 || (policy.arweaveId !== null && record.policy.arweaveId !== policy.arweaveId)) {
    failures.push('policy-manifest-mismatch');
  }
  if (record.cluster.genesisHash !== policy.genesisHash || (await chain.getGenesisHash()) !== policy.genesisHash) failures.push('wrong-cluster');
  if (record.quoteMint !== WRAPPED_ZEC_MINT) failures.push('wrong-quote-mint');

  const tx = await chain.getTransaction(envelope.creationSignature as Signature);
  if (tx === null) return { official: false, failures: [...failures, 'creation-tx-not-found'] };
  if (tx.signature !== envelope.creationSignature) return { official: false, failures: [...failures, 'creation-signature-mismatch'] };
  if (tx.err !== null) return { official: false, failures: [...failures, 'creation-tx-failed'] };
  if (tx.blockTime === null) failures.push('creation-block-time-unavailable');

  const init = checkCreationTransaction(tx, record, recordSha256, policy, failures);

  const replay = await replayOracleSelection(chain, record.oracle, { slot: tx.slot, signature: tx.signature }, { nextFeedTouchHint: options.nextFeedTouchHint });
  if (!replay.ok) failures.push(...replay.failures);
  const selectedThresholdAtoms = replay.ok ? replay.selection.thresholdAtoms : BigInt(record.thresholdAtoms);
  if (replay.ok && (selectedThresholdAtoms.toString() !== record.thresholdAtoms || record.oracle.selection.thresholdAtoms !== record.thresholdAtoms)) {
    failures.push('threshold-mismatch');
  }

  const pool = await readOfficialDbcPool(readChain, record.pool, { registry: policy.registry, selectedThresholdAtoms });
  if (!pool.official) failures.push(...pool.failures.map((f) => `pool:${f}`));
  else {
    if (pool.pool.baseMint !== record.baseMint) failures.push('pool-base-mint-mismatch');
    if (pool.pool.config !== record.config) failures.push('pool-config-mismatch');
  }

  await checkMintAndMetadata(record, readChain, init, failures);
  await checkArweaveBytes(record, context.fetchArweave, failures);

  if (failures.length > 0 || tx.blockTime === null) return { official: false, failures: [...new Set(failures)] };
  return {
    official: true,
    baseMint: record.baseMint,
    pool: record.pool,
    config: record.config,
    creator: record.creator,
    thresholdAtoms: selectedThresholdAtoms,
    oracleStatus: record.oracle.selection.status,
    recordSha256,
    creation: { signature: tx.signature, slot: tx.slot.toString(), blockTime: tx.blockTime.toString() },
  };
}

function checkCreationTransaction(tx: ChainTransaction, record: LaunchRecord, recordSha256: string, policy: VerifiedPolicy, failures: string[]): DecodedDbcInitializePool | null {
  const inits: DecodedDbcInitializePool[] = [];
  const transfers: { accounts: readonly Address[]; amount: bigint; decimals: number }[] = [];
  const memos: string[] = [];
  let unitLimits = 0;
  let unitPrices = 0;
  const split = splitWalletAssertions(tx.instructions);
  if (!split.ok) failures.push(`unexpected-wallet-check:${split.reason}`);
  for (const ix of split.ok ? split.own : tx.instructions) {
    if (ix.programAddress === COMPUTE_BUDGET_PROGRAM && decodeComputeBudget(ix.data) !== null) {
      if (decodeComputeBudget(ix.data)!.kind === 'unit-limit') unitLimits++;
      else unitPrices++;
      continue;
    }
    const init = decodeDbcInitializePoolInstruction(ix.programAddress, ix.accounts, ix.data);
    if (init !== null) {
      inits.push(init);
      continue;
    }
    const transfer = ix.programAddress === SPL_TOKEN_PROGRAM ? decodeTransferChecked(ix.data) : null;
    if (transfer !== null && ix.accounts.length === 4) {
      transfers.push({ accounts: ix.accounts, ...transfer });
      continue;
    }
    if (ix.programAddress === MEMO_PROGRAM && ix.accounts.length === 0) {
      try {
        memos.push(new TextDecoder('utf-8', { fatal: true }).decode(ix.data));
        continue;
      } catch {}
    }
    const name = ix.programAddress === DBC_PROGRAM ? `dbc:${dbcInstructionName(ix.data) ?? 'unknown'}` : ix.programAddress;
    failures.push(`unexpected-instruction:${name}`);
  }
  if (unitLimits > 1 || unitPrices > 1) failures.push('unexpected-instruction:compute-budget');
  if (inits.length !== 1) failures.push(inits.length === 0 ? 'dbc-initialize-missing' : 'dbc-initialize-duplicated');
  if (transfers.length !== 1) failures.push(transfers.length === 0 ? 'launch-fee-missing' : 'launch-fee-duplicated');
  if (memos.length !== 1 || memos[0] !== launchMemoText(recordSha256)) failures.push('record-hash-mismatch');

  if (tx.feePayer !== record.creator) failures.push('payer-not-creator');
  if (!tx.signers.includes(record.creator)) failures.push('creator-not-signer');
  if (!tx.signers.includes(record.baseMint)) failures.push('mint-not-signer');
  const init = inits.length === 1 ? inits[0]! : null;
  if (init !== null) {
    const a = init.accounts;
    const derived = deriveDbcLaunchAddresses(record.config, record.baseMint, WRAPPED_ZEC_MINT);
    if (a.creator !== record.creator) failures.push('creator-mismatch');
    if (a.payer !== record.creator) failures.push('payer-not-creator');
    if (a.base_mint !== record.baseMint) failures.push('base-mint-mismatch');
    if (a.config !== record.config) failures.push('config-mismatch');
    if (a.quote_mint !== WRAPPED_ZEC_MINT) failures.push('wrong-quote-mint');
    if (a.token_quote_program !== SPL_TOKEN_PROGRAM) failures.push('wrong-quote-token-program');
    if (a.pool !== record.pool || a.pool !== derived.pool || a.base_vault !== derived.baseVault || a.quote_vault !== derived.quoteVault) {
      failures.push('pool-accounts-mismatch');
    }
    if (a.mint_metadata !== derived.mintMetadata) failures.push('metadata-account-mismatch');
    if (init.remainingAccounts.length > 0) failures.push('unexpected-remaining-accounts');
    if (init.name !== record.metadata.name || init.symbol !== record.metadata.symbol || init.uri !== record.metadata.uri) {
      failures.push('metadata-args-mismatch');
    }
  }

  const fee = transfers.length === 1 ? transfers[0]! : null;
  if (fee !== null) {
    const [, mint, destination, authority] = fee.accounts;
    if (mint !== WRAPPED_ZEC_MINT || fee.decimals !== WRAPPED_ZEC_DECIMALS) failures.push('launch-fee-wrong-mint');
    if (fee.amount !== LAUNCH_FEE_ATOMS) failures.push('launch-fee-wrong-amount');
    if (destination !== policy.launchFeeRecipientTokenAccount) failures.push('launch-fee-wrong-recipient');
    if (authority !== record.creator) failures.push('launch-fee-not-paid-by-creator');
    const balance = (list: ChainTransaction['preTokenBalances']) =>
      list.find((b) => b.account === policy.launchFeeRecipientTokenAccount && b.mint === WRAPPED_ZEC_MINT)?.amount ?? 0n;
    if (balance(tx.postTokenBalances) - balance(tx.preTokenBalances) !== LAUNCH_FEE_ATOMS) failures.push('launch-fee-not-settled');
  }
  const lf = record.launchFee;
  if (
    lf.mint !== WRAPPED_ZEC_MINT ||
    lf.amountAtoms !== LAUNCH_FEE_ATOMS.toString() ||
    lf.recipient !== policy.launchFeeRecipient ||
    lf.recipientTokenAccount !== policy.launchFeeRecipientTokenAccount
  ) {
    failures.push('launch-fee-evidence-mismatch');
  }

  const baseBalances = tx.postTokenBalances.filter((b) => b.mint === record.baseMint);
  const vault = deriveDbcLaunchAddresses(record.config, record.baseMint, WRAPPED_ZEC_MINT).baseVault;
  if (baseBalances.some((b) => b.owner === record.creator)) failures.push('creator-received-tokens');
  if (
    tx.preTokenBalances.some((b) => b.mint === record.baseMint) ||
    baseBalances.length !== 1 ||
    baseBalances[0]!.account !== vault ||
    baseBalances[0]!.owner !== DBC_POOL_AUTHORITY ||
    baseBalances[0]!.amount !== BASE_TOKEN_SUPPLY_ATOMS
  ) {
    failures.push('unexpected-base-token-balance');
  }
  return init;
}

async function checkMintAndMetadata(record: LaunchRecord, readChain: ReadOnlyChain, init: DecodedDbcInitializePool | null, failures: string[]) {
  const metadataAddress = await deriveTokenMetadataAddress(record.baseMint);
  if (init !== null && init.accounts.mint_metadata !== metadataAddress) failures.push('metadata-account-mismatch');
  const [mintSnapshot, metadataSnapshot] = await readChain.getAccounts([record.baseMint, metadataAddress]);
  const mintAccount = mintSnapshot?.account ?? null;
  if (mintAccount === null || mintAccount.owner !== SPL_TOKEN_PROGRAM) failures.push('mint-missing');
  else {
    try {
      const mint = decodeSplMint(mintAccount.data);
      if (!mint.isInitialized || mint.supply !== BASE_TOKEN_SUPPLY_ATOMS || mint.decimals !== BASE_TOKEN_DECIMALS) failures.push('mint-supply-mismatch');
      if (mint.mintAuthority !== null) failures.push('mint-authority-active');
      if (mint.freezeAuthority !== null) failures.push('freeze-authority-present');
    } catch {
      failures.push('mint-malformed');
    }
  }
  const metadata = metadataSnapshot ? decodeTokenMetadata(metadataSnapshot) : null;
  if (metadata === null) failures.push('metadata-account-missing');
  else {
    if (metadata.mint !== record.baseMint || metadata.uri !== record.metadata.uri || metadata.name !== record.metadata.name || metadata.symbol !== record.metadata.symbol) {
      failures.push('metadata-account-mismatch');
    }
    if (!metadata.immutable || metadata.isMutable) failures.push('metadata-mutable');
  }
}

async function checkArweaveBytes(record: LaunchRecord, fetchArweave: RecognitionContext['fetchArweave'], failures: string[]) {
  const m = record.metadata;
  if (m.uri !== arweaveUri(m.metadataId)) failures.push('metadata-uri-mismatch');
  const metadataBytes = await fetchArweave(m.metadataId, sha256Check(m.metadataSha256)).catch(() => null);
  if (metadataBytes === null) {
    failures.push('metadata-bytes-unavailable');
    return;
  }
  const metadataHashOk = toHex(await digest('SHA-256', metadataBytes)) === m.metadataSha256;
  if (!metadataHashOk) failures.push('metadata-bytes-mismatch');
  else {
    try {
    const json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(metadataBytes)) as { name?: unknown; symbol?: unknown; image?: unknown };
    if (json.image !== arweaveUri(m.imageId) || json.name !== m.name || json.symbol !== m.symbol) failures.push('metadata-content-mismatch');
    } catch {
      failures.push('metadata-content-mismatch');
    }
  }
  const imageBytes = await fetchArweave(m.imageId, sha256Check(m.imageSha256)).catch(() => null);
  if (imageBytes === null) failures.push('image-bytes-unavailable');
  else {
    if (toHex(await digest('SHA-256', imageBytes)) !== m.imageSha256) failures.push('image-bytes-mismatch');
    else if (!validateImageBytes(imageBytes, m.imageType).ok) failures.push('image-invalid');
  }
}
