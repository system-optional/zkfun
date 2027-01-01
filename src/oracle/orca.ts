import { getBase64Encoder, type Address, type Signature } from '@solana/kit';

import { bytesEqual, readAddress, readU64, readU8 } from '../chain/bytes';
import { ORCA_WHIRLPOOL_PROGRAM, ORCA_ZEC_USDC_POOL, USDC_DECIMALS, WRAPPED_ZEC_DECIMALS } from '../chain/constants';
import type { ChainTransaction } from '../chain/launch-rpc';
import { HARD_FALLBACK_THRESHOLD_ATOMS, orcaSqrtPriceToRational, selectThresholdAtoms, type Rational } from '../policy/selector';

export const ORCA_ORACLE_SOURCE = 'orca-whirlpool-v1';

export const HEALTHY_MAX_AGE_SECONDS = 180n;
export const STALE_GRACE_MAX_AGE_SECONDS = 86_400n;

export const TRADED_EVENT_DISCRIMINATOR = Uint8Array.from([0xe1, 0xca, 0x49, 0xaf, 0x93, 0x2b, 0xa0, 0x96]);
export const WHIRLPOOL_SWAP_DISCRIMINATORS: Readonly<Record<'swap' | 'swap_v2' | 'two_hop_swap' | 'two_hop_swap_v2', Uint8Array>> = {
  swap: Uint8Array.from([0xf8, 0xc6, 0x9e, 0x91, 0xe1, 0x75, 0x87, 0xc8]),
  swap_v2: Uint8Array.from([0x2b, 0x04, 0xed, 0x0b, 0x1a, 0xc9, 0x1e, 0x62]),
  two_hop_swap: Uint8Array.from([0xc3, 0x60, 0xed, 0x6c, 0x44, 0xa2, 0xdb, 0xe6]),
  two_hop_swap_v2: Uint8Array.from([0xba, 0x8f, 0xd1, 0x1d, 0xfe, 0x02, 0xc2, 0x75]),
};
const WHIRLPOOL_ACCOUNT_POSITIONS: Readonly<Record<keyof typeof WHIRLPOOL_SWAP_DISCRIMINATORS, readonly number[]>> = {
  swap: [2],
  swap_v2: [4],
  two_hop_swap: [2, 3],
  two_hop_swap_v2: [0, 1],
};
const TRADED_LENGTH = 121;
const U128_MAX = (1n << 128n) - 1n;

export type OrcaPoolUpdate = Readonly<{
  signature: Signature;
  slot: bigint;
  preSqrtPrice: bigint;
  postSqrtPrice: bigint;
}>;

export type OrcaScan = Readonly<{
  update: OrcaPoolUpdate | null;
  unrecognizedWrite: boolean;
  unavailable?: true;
}>;

const INVOKE = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) invoke \[(\d+)\]$/;
const END = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) (?:success|failed(?:: .*)?)$/;
const DATA = 'Program data: ';

export function readU128(data: Uint8Array, offset: number): bigint {
  return readU64(data, offset) | (readU64(data, offset + 8) << 64n);
}

function isSwapInstruction(data: Uint8Array): keyof typeof WHIRLPOOL_SWAP_DISCRIMINATORS | null {
  const head = data.subarray(0, 8);
  for (const [name, discriminator] of Object.entries(WHIRLPOOL_SWAP_DISCRIMINATORS)) {
    if (bytesEqual(head, discriminator)) return name as keyof typeof WHIRLPOOL_SWAP_DISCRIMINATORS;
  }
  return null;
}

function attributedTradedEvents(logs: readonly string[]): Readonly<{ events: readonly Readonly<{ pre: bigint; post: bigint }>[]; stackBroken: boolean }> {
  const stack: string[] = [];
  const events: { pre: bigint; post: bigint }[] = [];
  let stackBroken = false;
  for (const line of logs) {
    const invoke = INVOKE.exec(line);
    if (invoke) {
      stack.push(invoke[1]!);
      continue;
    }
    const end = END.exec(line);
    if (end) {
      if (stack.at(-1) === end[1]) stack.pop();
      else stackBroken = true;
      continue;
    }
    if (!line.startsWith(DATA) || stack.at(-1) !== ORCA_WHIRLPOOL_PROGRAM) continue;
    const text = line.slice(DATA.length);
    if (text.includes(' ')) continue;
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(getBase64Encoder().encode(text));
    } catch {
      continue;
    }
    if (bytes.length !== TRADED_LENGTH || !bytesEqual(bytes.subarray(0, 8), TRADED_EVENT_DISCRIMINATOR)) continue;
    if (readAddress(bytes, 8) !== ORCA_ZEC_USDC_POOL) continue;
    readU8(bytes, 40);
    events.push({ pre: readU128(bytes, 41), post: readU128(bytes, 57) });
  }
  return { events, stackBroken };
}

export function scanPoolUpdate(tx: ChainTransaction): OrcaScan {
  if (tx.err !== null) return { update: null, unrecognizedWrite: false };
  if (tx.metaUnavailable === true) return { update: null, unrecognizedWrite: false, unavailable: true };
  let expectedEvents = 0;
  const instructions = [...tx.instructions, ...tx.innerInstructions.flatMap((g) => g.instructions)];
  for (const ix of instructions) {
    if (ix.programAddress !== ORCA_WHIRLPOOL_PROGRAM) continue;
    const swap = isSwapInstruction(ix.data);
    if (swap === null) continue;
    expectedEvents += WHIRLPOOL_ACCOUNT_POSITIONS[swap].filter((i) => ix.accounts[i] === ORCA_ZEC_USDC_POOL).length;
  }
  const { events, stackBroken } = attributedTradedEvents(tx.logMessages);
  const truncated = tx.logMessages.some((line) => line === 'Log truncated');
  if (expectedEvents === 0 && events.length === 0) return { update: null, unrecognizedWrite: false };
  if (expectedEvents !== events.length || truncated || stackBroken) return { update: null, unrecognizedWrite: true };
  const first = events[0]!;
  const last = events[events.length - 1]!;
  return { update: { signature: tx.signature, slot: tx.slot, preSqrtPrice: first.pre, postSqrtPrice: last.post }, unrecognizedWrite: false };
}

export function changesPrice(update: Pick<OrcaPoolUpdate, 'preSqrtPrice' | 'postSqrtPrice'>): boolean {
  return update.preSqrtPrice !== update.postSqrtPrice;
}

export function chainTail(updates: readonly OrcaPoolUpdate[]): OrcaPoolUpdate | null {
  updates = updates.filter(changesPrice);
  const tails = updates.filter((u) => !updates.some((other) => other !== u && other.preSqrtPrice === u.postSqrtPrice));
  return tails.length === 1 ? tails[0]! : null;
}

export type OrcaFallbackReason = 'update-after-context' | 'update-time-after-context' | 'nonpositive-price' | 'too-old';

export type OracleSelection =
  | Readonly<{
      status: 'healthy' | 'stale-grace';
      thresholdAtoms: bigint;
      pool: Address;
      contextSlot: bigint;
      contextBlockTime: bigint;
      updateSlot: bigint;
      updateBlockTime: bigint;
      sqrtPrice: bigint;
      usdPerZec: Rational;
      ageSeconds: bigint;
      warning?: string;
    }>
  | Readonly<{
      status: 'fallback';
      thresholdAtoms: bigint;
      reason: OrcaFallbackReason;
      pool: Address;
      contextSlot: bigint;
      contextBlockTime: bigint;
    }>;

export type OracleInput = Readonly<{
  update: Pick<OrcaPoolUpdate, 'slot' | 'postSqrtPrice'>;
  updateBlockTime: bigint;
  contextSlot: bigint;
  contextBlockTime: bigint;
}>;

export function evaluateOrcaZecUsd(input: OracleInput): OracleSelection {
  const { update, updateBlockTime, contextSlot, contextBlockTime } = input;
  const context = { pool: ORCA_ZEC_USDC_POOL, contextSlot, contextBlockTime };
  const fallback = (reason: OrcaFallbackReason): OracleSelection => ({ status: 'fallback', thresholdAtoms: HARD_FALLBACK_THRESHOLD_ATOMS, reason, ...context });

  if (update.slot > contextSlot) return fallback('update-after-context');
  if (updateBlockTime > contextBlockTime) return fallback('update-time-after-context');
  if (update.postSqrtPrice <= 0n || update.postSqrtPrice > U128_MAX) return fallback('nonpositive-price');
  const ageSeconds = contextBlockTime - updateBlockTime;
  if (ageSeconds > STALE_GRACE_MAX_AGE_SECONDS) return fallback('too-old');

  const usdPerZec = orcaSqrtPriceToRational(update.postSqrtPrice, WRAPPED_ZEC_DECIMALS, USDC_DECIMALS);
  const accepted = {
    ...context,
    thresholdAtoms: selectThresholdAtoms(usdPerZec),
    updateSlot: update.slot,
    updateBlockTime,
    sqrtPrice: update.postSqrtPrice,
    usdPerZec,
    ageSeconds,
  };
  if (ageSeconds <= HEALTHY_MAX_AGE_SECONDS) return { status: 'healthy', ...accepted };
  return {
    status: 'stale-grace',
    ...accepted,
    warning: `The ZEC price is ${ageSeconds}s old (over 180s); using the last Orca ZEC/USDC trade under the 24-hour grace.`,
  };
}
