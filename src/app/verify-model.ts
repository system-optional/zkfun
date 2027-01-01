import type { GraduationStatus } from '../graduation/verify';
import type { TradeGate } from '../trade/gate';

export type CheckId = 'provenance' | 'metadata' | 'mint' | 'bonding' | 'graduation' | 'liquidity' | 'chain';
export type CheckState = 'verified' | 'problem' | 'unavailable' | 'not-applicable' | 'pending';
export type Check = Readonly<{ id: CheckId; title: string; state: CheckState; detail: string; failures: readonly string[] }>;

export const CHECK_TITLES: Readonly<Record<CheckId, string>> = {
  provenance: 'Launch provenance',
  metadata: 'Metadata',
  mint: 'Mint and authorities',
  bonding: 'Bonding curve',
  graduation: 'Graduation',
  liquidity: 'Liquidity',
  chain: 'Chain state',
};

export const CHECK_STATE_LABELS: Readonly<Record<CheckState, string>> = {
  verified: 'Verified',
  problem: 'Problem',
  unavailable: 'Unavailable',
  'not-applicable': 'Not applicable',
  pending: 'Pending',
};

export function checkForFailure(code: string): CheckId {
  if (/^(metadata|image)-/.test(code)) return 'metadata';
  if (/^(mint-|freeze-authority|creator-received-tokens|unexpected-base-token-balance)/.test(code)) return 'mint';
  if (/^(pool[:-]|config|wrong-quote|threshold-mismatch|base-mint-mismatch)/.test(code)) return 'bonding';
  if (/^(wrong-cluster|rpc-)/.test(code)) return 'chain';
  return 'provenance';
}

const ok = (id: CheckId, detail: string): Check => ({ id, title: CHECK_TITLES[id], state: 'verified', detail, failures: [] });
const row = (id: CheckId, state: CheckState, detail: string, failures: readonly string[] = []): Check => ({ id, title: CHECK_TITLES[id], state, detail, failures });

export type VerifyVerdict = Readonly<{ kind: 'verified' | 'problem' | 'not-zkfun' | 'unavailable'; headline: string; checks: readonly Check[] }>;

export function buildVerifyChecks(gate: TradeGate, graduation: GraduationStatus | null): VerifyVerdict {
  if (gate.status === 'unavailable') {
    const detail = gate.detail;
    return {
      kind: 'unavailable',
      headline: 'Could not be checked right now',
      checks: (Object.keys(CHECK_TITLES) as CheckId[]).map((id) => (id === 'chain' ? row('chain', 'unavailable', detail) : row(id, 'unavailable', 'Not checked: required data could not be read.'))),
    };
  }
  if (gate.status === 'no-pool') {
    return {
      kind: 'not-zkfun',
      headline: 'Not a zkfun launch',
      checks: [
        row('provenance', 'not-applicable', 'No zkfun launch exists for this mint.'),
        row('metadata', 'not-applicable', 'Not checked.'),
        row('mint', 'not-applicable', 'Not checked.'),
        row('bonding', 'problem', 'No pool exists under an approved zkfun config for this mint.'),
        row('graduation', 'not-applicable', '—'),
        row('liquidity', 'not-applicable', '—'),
        row('chain', 'verified', 'Read from finalized Solana state.'),
      ],
    };
  }
  if (gate.status === 'non-official') {
    const by = new Map<CheckId, string[]>();
    for (const f of gate.failures) by.set(checkForFailure(f), [...(by.get(checkForFailure(f)) ?? []), f]);
    const pick = (id: CheckId, good: string) =>
      by.has(id) ? row(id, 'problem', `${by.get(id)!.length} check${by.get(id)!.length === 1 ? '' : 's'} failed.`, by.get(id)!) : good === '' ? row(id, 'not-applicable', 'No problem reported in this group.') : ok(id, good);
    return {
      kind: 'not-zkfun',
      headline: 'Not a zkfun launch',
      checks: [
        pick('provenance', ''),
        pick('metadata', ''),
        pick('mint', ''),
        pick('bonding', ''),
        row('graduation', 'not-applicable', 'Not checked for a token that is not a zkfun launch.'),
        row('liquidity', 'not-applicable', '—'),
        pick('chain', 'Read from finalized Solana state.'),
      ],
    };
  }
  const progress = gate.thresholdAtoms === 0n ? 0n : (gate.quoteReserve * 10_000n) / gate.thresholdAtoms;
  const pct = `${Number(progress > 10_000n ? 10_000n : progress) / 100}%`;
  const checks: Check[] = [
    ok('provenance', 'Creator-signed launch record matches the launch transaction, the pinned policy and the 0.001 ZEC launch fee.'),
    ok('metadata', 'Immutable metadata; image and details on Arweave match the record’s hashes.'),
    ok('mint', 'Fixed 1,000,000,000 supply; mint and freeze authority revoked; creator received 0 tokens.'),
    ok('bonding', `Approved config, wrapped-ZEC quote, locked fee terms.${gate.trading === 'active' ? ` ${pct} to graduation.` : ''}`),
  ];
  if (graduation === null) {
    checks.push(row('graduation', 'pending', 'Checking…'), row('liquidity', 'pending', 'Checking…'));
  } else if (graduation.phase === 'unavailable') {
    checks.push(row('graduation', 'unavailable', graduation.detail), row('liquidity', 'unavailable', 'Not checked.'));
  } else if (graduation.phase === 'bonding') {
    checks.push(row('graduation', 'not-applicable', `Still on the bonding curve (${pct}).`), row('liquidity', 'not-applicable', 'Bonding-curve reserves are held by the Meteora program; nobody can withdraw them.'));
  } else if (graduation.phase === 'migration-pending') {
    checks.push(row('graduation', 'pending', 'Curve complete; automatic migration pending.', graduation.failures), row('liquidity', 'not-applicable', 'Locked at migration.'));
  } else {
    const e = graduation.evidence;
    const state: CheckState = e.status === 'verified' ? 'verified' : e.status === 'invalid' ? 'problem' : 'unavailable';
    checks.push(
      row('graduation', state, state === 'verified' ? 'Migrated once to the approved Meteora DAMM v2 pool; fee rights 80% creator / 20% zkfun.' : `${e.failures.length + e.unavailable.length} item(s) not verified.`, [...e.failures, ...e.unavailable]),
      row('liquidity', state === 'verified' ? 'verified' : state, state === 'verified' ? 'Migrated liquidity permanently locked.' : 'Lock not verified.'),
    );
  }
  checks.push(ok('chain', `Finalized Solana state at slot ${gate.contextSlot.toString()}.`));
  const problem = checks.some((c) => c.state === 'problem');
  return { kind: problem ? 'problem' : 'verified', headline: problem ? 'zkfun launch — graduation problem found' : 'Verified zkfun launch', checks };
}
