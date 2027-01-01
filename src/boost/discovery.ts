import type { Address, Signature } from '@solana/kit';

import type { LaunchChain, SignatureInfo } from '../chain/launch-rpc';
import { tierById, type BoostConfig } from './config';
import { boostWindows, parseBoostMemo, verifyBoostPayment, type BoostMemo, type BoostPayment } from './payment';

export type BoostChain = Pick<LaunchChain, 'getSignaturesForAddress' | 'getTransaction'>;

export const BOOST_HISTORY_PAGE = 1000;
export const BOOST_SCAN_REQUEST_BUDGET = Math.floor(2_000 / 2 / 3);
export const BOOST_SCAN_HISTORY_PAGES = Math.floor(BOOST_SCAN_REQUEST_BUDGET / 2);
const DOWNLOAD_CONCURRENCY = 4;

export type BoostScan = Readonly<{
  payments: readonly BoostPayment[];
  complete: boolean;
  more: boolean;
  readAt: number;
  rejected: number;
}>;

const verified = new Map<string, BoostPayment | null>();

type Candidate = Readonly<{ signature: Signature; slot: bigint; blockTime: bigint | null; memo: BoostMemo | undefined }>;

type HistoryState = {
  candidates: Candidate[];
  newest: Signature | null;
  oldest: Signature | null;
  reachedStart: boolean;
  queue: Promise<unknown>;
};

const histories = new WeakMap<BoostChain, Map<string, HistoryState>>();

function historyOf(chain: BoostChain, recipient: string): HistoryState {
  let byRecipient = histories.get(chain);
  if (byRecipient === undefined) histories.set(chain, (byRecipient = new Map()));
  let state = byRecipient.get(recipient);
  if (state === undefined) byRecipient.set(recipient, (state = { candidates: [], newest: null, oldest: null, reachedStart: false, queue: Promise.resolve() }));
  return state;
}

export function boostMemoFromSummary(summary: string): ReturnType<typeof parseBoostMemo> {
  const m = /^\[(\d+)\] ([\s\S]*)$/.exec(summary);
  if (m === null) return null;
  const bytes = new TextEncoder().encode(m[2]!);
  if (bytes.length !== Number(m[1])) return null;
  return parseBoostMemo(bytes);
}

function candidateOf(info: SignatureInfo, config: BoostConfig): Candidate | null {
  if (info.err !== null) return null;
  const base = { signature: info.signature, slot: info.slot, blockTime: info.blockTime };
  if (info.memo === undefined) return { ...base, memo: undefined };
  const memo = info.memo === null ? null : boostMemoFromSummary(info.memo);
  if (memo === null || tierById(config, memo.tierId) === null) return null;
  return { ...base, memo };
}

type Budget = { left: number; pages: number };

async function readNewer(chain: BoostChain, recipient: Address, state: HistoryState, config: BoostConfig, budget: Budget): Promise<boolean> {
  const until = state.newest!;
  const fresh: Candidate[] = [];
  let newest: Signature | null = null;
  let before: Signature | undefined;
  for (;;) {
    if (budget.pages <= 0) return false;
    budget.pages--;
    budget.left--;
    const batch = await chain.getSignaturesForAddress(recipient, { limit: BOOST_HISTORY_PAGE, until, ...(before ? { before } : {}) });
    let joined = false;
    for (const info of batch) {
      if (info.signature === until) {
        joined = true;
        break;
      }
      newest ??= info.signature;
      const c = candidateOf(info, config);
      if (c !== null) fresh.push(c);
    }
    if (joined || batch.length < BOOST_HISTORY_PAGE) break;
    before = batch[batch.length - 1]!.signature;
  }
  if (newest !== null) {
    state.newest = newest;
    state.candidates = [...fresh, ...state.candidates];
  }
  return true;
}

async function readOlder(chain: BoostChain, recipient: Address, state: HistoryState, config: BoostConfig, budget: Budget): Promise<void> {
  while (!state.reachedStart && budget.pages > 0) {
    budget.pages--;
    budget.left--;
    const batch = await chain.getSignaturesForAddress(recipient, { limit: BOOST_HISTORY_PAGE, ...(state.oldest ? { before: state.oldest } : {}) });
    for (const info of batch) {
      const c = candidateOf(info, config);
      if (c !== null) state.candidates.push(c);
    }
    if (batch.length > 0) {
      state.newest ??= batch[0]!.signature;
      state.oldest = batch[batch.length - 1]!.signature;
    }
    if (batch.length < BOOST_HISTORY_PAGE) state.reachedStart = true;
  }
}

async function downloadAndVerify(
  chain: BoostChain,
  config: BoostConfig,
  signatures: readonly Signature[],
  budget: Budget,
): Promise<{ payments: BoostPayment[]; rejected: number; missing: number }> {
  const payments: BoostPayment[] = [];
  let rejected = 0;
  let missing = 0;
  const queue = [...new Set(signatures)];
  const worker = async () => {
    for (let sig = queue.shift(); sig !== undefined; sig = queue.shift()) {
      const key = `${config.recipient}:${sig}`;
      let result = verified.get(key);
      if (result === undefined) {
        if (budget.left <= 0) {
          missing++;
          continue;
        }
        budget.left--;
        const tx = await chain.getTransaction(sig);
        if (tx === null) {
          missing++;
          continue;
        }
        const check = verifyBoostPayment(tx, config);
        if (!check.ok && check.reason === 'no-block-time') {
          missing++;
          continue;
        }
        result = check.ok && check.payment.signature === sig ? check.payment : null;
        verified.set(key, result);
      }
      if (result === null) rejected++;
      else payments.push(result);
    }
  };
  await Promise.all(Array.from({ length: DOWNLOAD_CONCURRENCY }, worker));
  return { payments, rejected, missing };
}

export async function scanBoostPayments(chain: BoostChain, config: BoostConfig, nowSeconds: number): Promise<BoostScan> {
  const recipient = config.recipient;
  if (recipient === null) return { payments: [], complete: true, more: false, readAt: nowSeconds, rejected: 0 };
  const state = historyOf(chain, recipient);
  const run = state.queue.then(() => scanOnce(chain, config, recipient, state, nowSeconds));
  state.queue = run.catch(() => undefined);
  return run;
}

async function scanOnce(chain: BoostChain, config: BoostConfig, recipient: Address, state: HistoryState, nowSeconds: number): Promise<BoostScan> {
  const budget: Budget = { left: BOOST_SCAN_REQUEST_BUDGET, pages: BOOST_SCAN_HISTORY_PAGES };
  if (state.newest === null) Object.assign(state, { candidates: [], oldest: null, reachedStart: false });
  else if (!(await readNewer(chain, recipient, state, config, budget))) {
    Object.assign(state, { candidates: [], newest: null, oldest: null, reachedStart: false });
  }
  await readOlder(chain, recipient, state, config, budget);
  const unknown = state.candidates.filter((c) => c.memo === undefined || c.blockTime === null).map((c) => c.signature);
  const first = await downloadAndVerify(chain, config, unknown, budget);
  const exact = new Set(unknown);
  const planned: BoostPayment[] = [...first.payments];
  for (const c of state.candidates) {
    if (exact.has(c.signature) || c.memo === undefined || c.blockTime === null) continue;
    const tier = tierById(config, c.memo.tierId)!;
    const start = Number(c.blockTime);
    planned.push({ signature: c.signature, slot: c.slot, payer: c.signature as unknown as BoostPayment['payer'], mint: c.memo.mint, tier, nonce: c.memo.nonce, start, end: start + tier.durationSeconds });
  }
  const needed: Signature[] = [];
  for (const windows of boostWindows(planned, () => true, config.activationBufferSeconds).values()) {
    for (const w of windows) if (w.until > nowSeconds) for (const c of w.contributions) if (!exact.has(c.payment.signature)) needed.push(c.payment.signature);
  }
  const second = await downloadAndVerify(chain, config, needed, budget);
  const payments = [...first.payments, ...second.payments];
  const keep = new Set<Signature>();
  for (const windows of boostWindows(payments, () => true, config.activationBufferSeconds).values()) {
    for (const w of windows) if (w.until > nowSeconds) for (const c of w.contributions) keep.add(c.payment.signature);
  }
  const complete = state.reachedStart && first.missing === 0 && second.missing === 0;
  return {
    payments: payments.filter((p) => keep.has(p.signature)),
    complete,
    more: !complete && (budget.left <= 0 || (budget.pages <= 0 && !state.reachedStart)),
    readAt: nowSeconds,
    rejected: first.rejected + second.rejected,
  };
}

export async function verifyBoostHints(chain: BoostChain, config: BoostConfig, hints: readonly Signature[]): Promise<readonly BoostPayment[]> {
  if (config.recipient === null || hints.length === 0) return [];
  return (await downloadAndVerify(chain, config, hints, { left: Math.max(hints.length, 1), pages: 0 })).payments;
}
