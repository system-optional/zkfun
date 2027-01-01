import {
  address,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash,
} from '@solana/kit';

import { DBC_PROGRAM, SPL_TOKEN_PROGRAM, WRAPPED_ZEC_MINT } from './constants';
import { DEFAULT_RPC_TIMEOUT_MS } from './rpc';
import { RPC_JOBS, type JobSupport, type UserRpcJob as RpcJob, type UserRpcSupport } from './rpc-routing';

export const FULL_HISTORY_LOOKBACK_SLOTS = 365 * 216_000;
const SYSTEM_PROGRAM = address('11111111111111111111111111111111');

export type RpcClass = 'full' | 'limited' | 'unusable';

export type RpcCapabilityReport = Readonly<{
  class: RpcClass;
  support: UserRpcSupport;
  details: Readonly<Record<RpcJob, string>>;
  problem: 'unreachable' | 'not-an-rpc' | 'wrong-cluster' | null;
  genesisHash: string | null;
  historyDays: number | null;
  requests: number;
  checkedAt: number;
}>;

type FetchImpl = (input: string, init?: RequestInit) => Promise<Response>;

export type ProbeOptions = Readonly<{
  expectedGenesisHash: string | null;
  fetchImpl?: FetchImpl;
  liveProbe?: (() => Promise<boolean>) | null;
  timeoutMs?: number;
  now?: () => number;
}>;

export function emptyProbeTransaction(): string {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(SYSTEM_PROGRAM, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: '11111111111111111111111111111111' as Blockhash, lastValidBlockHeight: 0n }, m),
  );
  return getBase64EncodedWireTransaction(compileTransaction(message));
}

class RpcRefused extends Error {}
class NotAnRpc extends Error {}

function urlSecretParts(url: string): string[] {
  const parts = new Set<string>();
  try {
    const u = new URL(url);
    for (const v of u.searchParams.values()) if (v.length >= 6) parts.add(v);
    for (const seg of u.pathname.split('/')) if (seg.length >= 8) parts.add(seg);
    for (const label of u.hostname.split('.')) if (label.length >= 16) parts.add(label);
  } catch {}
  return [...parts].sort((a, b) => b.length - a.length);
}

export async function probeRpcCapabilities(url: string, options: ProbeOptions): Promise<RpcCapabilityReport> {
  const doFetch: FetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  let requests = 0;
  const call = async (method: string, params: unknown[]): Promise<unknown> => {
    requests++;
    const response = await doFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new RpcRefused(`HTTP ${response.status}`);
    }
    let json: { result?: unknown; error?: { code?: unknown; message?: unknown } };
    try {
      json = (await response.json()) as typeof json;
    } catch (e) {
      throw new NotAnRpc(e instanceof Error ? e.message : String(e));
    }
    if (json === null || typeof json !== 'object' || (!('result' in json) && !('error' in json))) throw new NotAnRpc('the answer is not a JSON-RPC response');
    if (json.error) throw new RpcRefused(`${String(json.error.code ?? '')} ${String(json.error.message ?? '')}`.trim().slice(0, 120));
    return json.result;
  };
  const support: Record<RpcJob, JobSupport> = Object.fromEntries(RPC_JOBS.map((j) => [j, 'unknown'])) as Record<RpcJob, JobSupport>;
  const details: Record<RpcJob, string> = Object.fromEntries(RPC_JOBS.map((j) => [j, 'Not checked, because the check above failed.'])) as Record<RpcJob, string>;
  const secretParts = urlSecretParts(url);
  const why = (e: unknown) =>
    secretParts
      .reduce((t, part) => t.split(part).join('[redacted]'), e instanceof Error ? e.message : String(e))
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]')
      .slice(0, 120);
  const done = (cls: RpcClass, problem: RpcCapabilityReport['problem'], genesisHash: string | null, historyDays: number | null): RpcCapabilityReport => ({
    class: cls,
    support: { ...support },
    details: { ...details },
    problem,
    genesisHash,
    historyDays,
    requests,
    checkedAt: (options.now ?? Date.now)(),
  });

  let genesis: string;
  try {
    const g = await call('getGenesisHash', []);
    if (typeof g !== 'string') throw new Error('malformed genesis hash');
    genesis = g;
  } catch (e) {
    for (const j of RPC_JOBS) support[j] = 'no';
    if (e instanceof NotAnRpc) {
      details.reads = `This address answered, but not as a Solana RPC (${why(e)}). Check the URL.`;
      return done('unusable', 'not-an-rpc', null, null);
    }
    details.reads = `Could not reach this RPC (${why(e)}).`;
    return done('unusable', 'unreachable', null, null);
  }
  if (options.expectedGenesisHash !== null && genesis !== options.expectedGenesisHash) {
    for (const j of RPC_JOBS) support[j] = 'no';
    details.reads = 'This RPC serves a different Solana cluster than zkfun, so it cannot be used.';
    return done('unusable', 'wrong-cluster', genesis, null);
  }
  try {
    const r = (await call('getMultipleAccounts', [[WRAPPED_ZEC_MINT], { commitment: 'finalized', encoding: 'base64' }])) as { context?: { slot?: unknown }; value?: unknown };
    if (typeof r?.context?.slot !== 'number' || !Array.isArray(r.value)) throw new Error('malformed answer');
    support.reads = 'yes';
    details.reads = 'Reads current Solana state.';
  } catch (e) {
    support.reads = 'no';
    details.reads = `Account reads failed (${why(e)}).`;
  }

  try {
    const r = (await call('getProgramAccounts', [DBC_PROGRAM, { commitment: 'finalized', encoding: 'base64', withContext: true, filters: [{ dataSize: 424 }, { memcmp: { offset: 72, bytes: '11111111111111111111111111111111', encoding: 'base58' } }] }])) as { value?: unknown };
    if (!Array.isArray(r?.value)) throw new Error('malformed answer');
    support.discovery = 'yes';
    details.discovery = 'Supports the full zkfun token list (program-account queries).';
  } catch (e) {
    support.discovery = 'no';
    details.discovery = `Refuses program-account queries (${why(e)}), so it cannot build the full token list.`;
  }

  let historyDays: number | null = null;
  try {
    const slot = Number(await call('getSlot', [{ commitment: 'finalized' }]));
    const target = Math.max(0, slot - FULL_HISTORY_LOOKBACK_SLOTS);
    const first = await call('getFirstAvailableBlock', []).then(Number, () => Number.NaN);
    let full = Number.isFinite(first) && first <= target;
    if (!full) {
      const blocks = await call('getBlocks', [target, target + 64, { commitment: 'finalized' }]).catch(() => null);
      full = Array.isArray(blocks) && blocks.length > 0;
    }
    if (full) {
      support.history = 'yes';
      details.history = 'Keeps full transaction history (old launches and graduations can be verified).';
    } else {
      support.history = 'no';
      historyDays = Number.isFinite(first) && first > 0 ? Math.max(0, Math.round((slot - first) / 216_000)) : null;
      details.history = `Keeps limited history${historyDays !== null ? ` (about ${historyDays} days)` : ''}, so older tokens cannot be verified through it.`;
    }
  } catch (e) {
    support.history = 'no';
    details.history = `History reads failed (${why(e)}).`;
  }

  try {
    const r = (await call('getTokenAccountsByOwner', [SYSTEM_PROGRAM, { programId: SPL_TOKEN_PROGRAM }, { commitment: 'finalized', encoding: 'base64' }])) as { value?: unknown };
    if (!Array.isArray(r?.value)) throw new Error('malformed answer');
    support.wallet = 'yes';
    details.wallet = 'Reads wallet token accounts (Positions, fee rights).';
  } catch (e) {
    support.wallet = 'no';
    details.wallet = `Refuses wallet token-account reads (${why(e)}).`;
  }

  try {
    const r = (await call('simulateTransaction', [emptyProbeTransaction(), { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }])) as { value?: unknown };
    if (typeof r?.value !== 'object' || r.value === null) throw new Error('malformed answer');
    support.simulation = 'yes';
    details.simulation = 'Simulates transactions before your wallet signs.';
  } catch (e) {
    support.simulation = 'no';
    details.simulation = `Refuses transaction simulation (${why(e)}).`;
  }
  details.send = 'Sending is only confirmed by a real transaction; it is tried when you sign one.';

  if (options.liveProbe) {
    const ok = await options.liveProbe().catch(() => false);
    support.live = ok ? 'yes' : 'no';
    details.live = ok ? 'Streams live token-page updates over WebSocket.' : 'No live WebSocket stream; token pages poll instead.';
    requests++;
  }

  const testable: RpcJob[] = ['reads', 'discovery', 'history', 'wallet', 'simulation', ...(options.liveProbe ? (['live'] as const) : [])];
  const cls: RpcClass = support.reads !== 'yes' ? 'unusable' : testable.every((j) => support[j] === 'yes') ? 'full' : 'limited';
  return done(cls, cls === 'unusable' ? 'unreachable' : null, genesis, historyDays);
}

export function unsupportedJobs(report: RpcCapabilityReport): readonly RpcJob[] {
  return RPC_JOBS.filter((j) => report.support[j] === 'no');
}

export const JOB_LABELS: Readonly<Record<RpcJob, string>> = {
  reads: 'current reads',
  discovery: 'full token list',
  history: 'full history',
  live: 'live updates',
  wallet: 'wallet reads',
  simulation: 'simulation',
  send: 'sending',
};
