import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getAddressFromPublicKey,
  getBase64EncodedWireTransaction,
  getTransactionEncoder,
  getTransactionSize,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Base64EncodedWireTransaction,
  type Blockhash,
  type Instruction,
  type Transaction,
} from '@solana/kit';

import { WRAPPED_ZEC_DECIMALS, WRAPPED_ZEC_MINT } from '../chain/constants';
import { buildDbcInitializePoolInstruction, deriveDbcLaunchAddresses, type DbcLaunchAddresses } from '../meteora';
import { getRegistryEntryForThreshold } from '../policy/selector';
import { LAUNCH_COMPUTE_UNIT_LIMIT, LAUNCH_FEE_ATOMS } from './constants';
import { associatedTokenAddress, launchMemoText, memoInstruction, transferCheckedInstruction } from './instructions';
import { walletComputeBudget } from '../chain/compute-budget';
import { NAME_MAX_BYTES, SYMBOL_MAX_BYTES, URI_MAX_BYTES } from './metadata';
import type { VerifiedPolicy } from './policy';

export const SOLANA_TRANSACTION_SIZE_LIMIT = 1232;

export type LaunchTransactionPlan = Readonly<{
  creator: Address;
  baseMint: Address;
  baseMintKeyPair: CryptoKeyPair;
  config: Address;
  thresholdAtoms: bigint;
  addresses: DbcLaunchAddresses;
  creatorZecAccount: Address;
  launchFeeRecipientTokenAccount: Address;
  recordSha256: string;
  memo: string;
  name: string;
  symbol: string;
  uri: string;
  instructions: readonly Instruction[];
  transaction: Transaction;
  unsignedWireBytes: Uint8Array;
  unsignedWireBase64: Base64EncodedWireTransaction;
  sizeBytes: number;
  blockhash: string;
  lastValidBlockHeight: bigint;
}>;

export async function buildLaunchTransaction(
  params: Readonly<{
    policy: VerifiedPolicy;
    creator: Address;
    thresholdAtoms: bigint;
    name: string;
    symbol: string;
    uri: string;
    blockhash: Readonly<{ blockhash: string; lastValidBlockHeight: bigint }>;
    baseMintKeyPair: CryptoKeyPair;
    recordSha256: string;
  }>,
): Promise<LaunchTransactionPlan> {
  const { policy, creator, thresholdAtoms } = params;
  const bytes = (s: string) => new TextEncoder().encode(s).length;
  if (bytes(params.name) > NAME_MAX_BYTES || bytes(params.symbol) > SYMBOL_MAX_BYTES || bytes(params.uri) > URI_MAX_BYTES) {
    throw new Error('name, symbol, or uri exceeds Metaplex limits');
  }
  const config = getRegistryEntryForThreshold(policy.registry, thresholdAtoms).configAddress;
  if (config === null) throw new Error(`no approved config address exists for threshold ${thresholdAtoms}`);

  const baseMintKeyPair = params.baseMintKeyPair;
  const baseMint = await getAddressFromPublicKey(baseMintKeyPair.publicKey);
  const recordSha256 = params.recordSha256;
  const memo = launchMemoText(recordSha256);
  const creatorZecAccount = await associatedTokenAddress(creator, WRAPPED_ZEC_MINT);
  if (creatorZecAccount === policy.launchFeeRecipientTokenAccount) throw new Error('creator cannot be the launch-fee recipient');

  const instructions: Instruction[] = [
    ...walletComputeBudget(LAUNCH_COMPUTE_UNIT_LIMIT),
    await buildDbcInitializePoolInstruction({ config, creator, baseMint, quoteMint: WRAPPED_ZEC_MINT, name: params.name, symbol: params.symbol, uri: params.uri }),
    transferCheckedInstruction({
      source: creatorZecAccount,
      mint: WRAPPED_ZEC_MINT,
      destination: policy.launchFeeRecipientTokenAccount,
      authority: creator,
      amount: LAUNCH_FEE_ATOMS,
      decimals: WRAPPED_ZEC_DECIMALS,
    }),
    memoInstruction(memo),
  ];

  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(creator, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: params.blockhash.blockhash as Blockhash, lastValidBlockHeight: params.blockhash.lastValidBlockHeight }, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const transaction = compileTransaction(message) as Transaction;
  const sizeBytes = getTransactionSize(transaction);
  if (sizeBytes > SOLANA_TRANSACTION_SIZE_LIMIT) throw new Error(`launch transaction is ${sizeBytes} bytes (limit ${SOLANA_TRANSACTION_SIZE_LIMIT})`);
  const signers = Object.keys(transaction.signatures).sort();
  if (signers.length !== 2 || !signers.includes(creator) || !signers.includes(baseMint)) throw new Error('unexpected launch transaction signers');

  return {
    creator,
    baseMint,
    baseMintKeyPair,
    config,
    thresholdAtoms,
    addresses: deriveDbcLaunchAddresses(config, baseMint, WRAPPED_ZEC_MINT),
    creatorZecAccount,
    launchFeeRecipientTokenAccount: policy.launchFeeRecipientTokenAccount,
    recordSha256,
    memo,
    name: params.name,
    symbol: params.symbol,
    uri: params.uri,
    instructions,
    transaction,
    unsignedWireBytes: new Uint8Array(getTransactionEncoder().encode(transaction)),
    unsignedWireBase64: getBase64EncodedWireTransaction(transaction),
    sizeBytes,
    blockhash: params.blockhash.blockhash,
    lastValidBlockHeight: params.blockhash.lastValidBlockHeight,
  };
}
