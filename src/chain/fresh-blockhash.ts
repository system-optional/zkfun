import {
  getBase64EncodedWireTransaction,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getTransactionEncoder,
  getTransactionSize,
  type Base64EncodedWireTransaction,
  type Transaction,
} from '@solana/kit';

import { bytesEqual } from './bytes';

export type FreshBlockhash = Readonly<{ blockhash: string; lastValidBlockHeight: bigint }>;

export type RefreshableTransaction = Readonly<{
  transaction: Transaction;
  messageBytes: Uint8Array;
  wireBytes: Uint8Array;
  wireBase64: Base64EncodedWireTransaction;
  sizeBytes: number;
}>;

const PLACEHOLDER_LIFETIME = '11111111111111111111111111111111';

export function replaceLifetimeInMessage(messageBytes: Uint8Array, blockhash: string): Uint8Array {
  const decoder = getCompiledTransactionMessageDecoder();
  const encoder = getCompiledTransactionMessageEncoder();
  const original = decoder.decode(messageBytes);
  if (!bytesEqual(new Uint8Array(encoder.encode(original)), messageBytes)) throw new Error('fresh-blockhash: message does not re-encode to the same bytes');
  const replaced = new Uint8Array(encoder.encode({ ...original, lifetimeToken: blockhash as typeof original.lifetimeToken }));
  const blank = (bytes: Uint8Array) => new Uint8Array(encoder.encode({ ...decoder.decode(bytes), lifetimeToken: PLACEHOLDER_LIFETIME as typeof original.lifetimeToken }));
  if (!bytesEqual(blank(messageBytes), blank(replaced))) throw new Error('fresh-blockhash: refreshed message differs beyond the blockhash');
  if (replaced.length !== messageBytes.length) throw new Error('fresh-blockhash: refreshed message has a different length');
  if (decoder.decode(replaced).lifetimeToken !== blockhash) throw new Error('fresh-blockhash: blockhash was not applied');
  return replaced;
}

export function refreshTransactionBlockhash<T extends RefreshableTransaction>(tx: T, fresh: FreshBlockhash): T {
  const messageBytes = replaceLifetimeInMessage(tx.messageBytes, fresh.blockhash);
  const signatures = Object.fromEntries(Object.keys(tx.transaction.signatures).map((address) => [address, null])) as unknown as Transaction['signatures'];
  const transaction = { messageBytes, signatures } as unknown as Transaction;
  return {
    ...tx,
    transaction,
    messageBytes,
    wireBytes: new Uint8Array(getTransactionEncoder().encode(transaction)),
    wireBase64: getBase64EncodedWireTransaction(transaction),
    sizeBytes: getTransactionSize(transaction),
  };
}

export function refreshBareTransaction(transaction: Transaction, fresh: FreshBlockhash): Transaction {
  const encoded = new Uint8Array(getTransactionEncoder().encode(transaction));
  return refreshTransactionBlockhash(
    { transaction, messageBytes: new Uint8Array(transaction.messageBytes), wireBytes: encoded, wireBase64: getBase64EncodedWireTransaction(transaction), sizeBytes: encoded.length },
    fresh,
  ).transaction;
}

export const BLOCKHASH_UNUSABLE_MESSAGE = 'Solana gave block information that could not be used just now. Nothing was signed or sent. Please review and approve again.';
export const MAX_LAST_VALID_AHEAD_BLOCKS = 300n;
export const BLOCKHASH_LIFETIME_BLOCKS = 150n;

type FreshChain = Readonly<{
  getLatestBlockhash(): Promise<Readonly<{ blockhash: string; lastValidBlockHeight: bigint; contextSlot: bigint }>>;
  getBlockHeight(): Promise<bigint>;
}>;

const SLOW_READ_MS = 5_000;
export async function fetchFreshBlockhash(chain: FreshChain, unusable: (message: string) => Error): Promise<Readonly<{ blockhash: string; lastValidBlockHeight: bigint; contextSlot: bigint }>> {
  const read = async () => { const startedAt = Date.now(); const [f, h] = await Promise.all([chain.getLatestBlockhash(), chain.getBlockHeight()]); return { f, h, slow: Date.now() - startedAt > SLOW_READ_MS }; };
  let got = await read();
  if (got.slow) got = await read();
  const { f: fresh, h: height } = got;
  if (typeof fresh.blockhash !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(fresh.blockhash)) throw unusable(BLOCKHASH_UNUSABLE_MESSAGE);
  if (!(height <= fresh.lastValidBlockHeight && fresh.lastValidBlockHeight <= height + MAX_LAST_VALID_AHEAD_BLOCKS)) throw unusable(BLOCKHASH_UNUSABLE_MESSAGE);
  const floor = height + BLOCKHASH_LIFETIME_BLOCKS;
  return fresh.lastValidBlockHeight >= floor ? fresh : { ...fresh, lastValidBlockHeight: floor };
}
