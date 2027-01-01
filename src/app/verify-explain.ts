import { NO_VALID_RECORD_SENTENCE } from '../trade/constants';

type Rule = Readonly<{ test: RegExp; expected: string }>;

const RULES: readonly Rule[] = [
  { test: /^launch-record-(not-found|malformed)|^record-malformed/, expected: 'A zkfun launch record on Arweave for this mint, in the published format.' },
  { test: /^launch-record-(for-other-pool|binding-mismatch)|^record-hash-mismatch|^creation-slot-mismatch/, expected: 'A launch record bound to exactly this pool and carried by this launch transaction: the record’s fingerprint must be inside the launch the creator approved.' },
  { test: /^creator-signature-invalid|^creator-mismatch|^payer-not-creator|^pool-creator-mismatch/, expected: 'One creator wallet that approved the launch, paid for it and created the pool.' },
  { test: /^launch-fee-/, expected: 'Exactly 0.001 wrapped ZEC paid by the creator to the pinned zkfun recipient inside the launch transaction.' },
  { test: /^policy-manifest-mismatch|^wrong-cluster/, expected: 'A record naming the pinned zkfun policy manifest and this Solana cluster.' },
  { test: /^(creation-tx-|dbc-initialize-|unit-limit|unexpected-remaining-accounts|created-pool|pre-bonding-curve)/, expected: 'A launch transaction containing exactly the approved steps: pool creation, the launch fee, and the record’s fingerprint memo.' },
  { test: /^(creator-received-tokens|unexpected-base-token-balance)/, expected: 'The creator receives 0 tokens at launch (no bundled buy).' },
  { test: /^mint-(supply|invalid|missing|malformed)/, expected: 'A standard token mint with a fixed 1,000,000,000 supply and 6 decimals.' },
  { test: /^(mint-authority-|freeze-authority-)/, expected: 'Mint authority and freeze authority both revoked.' },
  { test: /^metadata-mutable/, expected: 'Immutable token metadata.' },
  { test: /^metadata-/, expected: 'On-chain metadata that matches the record, with metadata bytes on Arweave matching the record’s SHA-256.' },
  { test: /^image-/, expected: 'Image bytes on Arweave that match the record’s SHA-256 and declared type.' },
  { test: /^(config-|not-customizable-config-pool|wrong-config-address|multiple-approved-config-pools)/, expected: 'Exactly one pool, under a zkfun-approved Meteora config.' },
  { test: /^threshold-mismatch/, expected: 'The graduation threshold that replaying the ZEC price (Orca ZEC/USDC pool) at launch selects.' },
  { test: /^(oracle-|orca-)/, expected: 'ZEC price evidence in the launch record that matches Solana history: the last trade of the Orca ZEC/USDC pool at the recorded moment, with no other price change after it.' },
  { test: /^(pool-|base-vault|quote-vault|wrong-base-mint|base-mint-mismatch)/, expected: 'Pool accounts and vaults that match the approved config and this mint.' },
  { test: /^wrong-quote/, expected: 'A pool quoted in canonical wrapped ZEC.' },
];

const GENERAL: Readonly<Record<string, string>> = {
  provenance: 'A launch record whose fingerprint is inside the launch transaction, and that matches the pinned policy and the 0.001 ZEC fee.',
  metadata: 'Immutable metadata whose bytes on Arweave match the record.',
  mint: 'Fixed supply, revoked authorities, and 0 tokens to the creator.',
  bonding: 'A pool under an approved zkfun config with the locked fee terms.',
  graduation: 'One migration to the approved Meteora DAMM v2 pool with the fixed fee-right split.',
  liquidity: 'Migrated liquidity permanently locked.',
  chain: 'Finalized state from the right Solana cluster.',
};

export type FailureExplanation = Readonly<{ code: string; expected: string; found: string }>;

export function explainFailure(code: string, row: string): FailureExplanation {
  const rule = RULES.find((r) => r.test.test(code));
  const found = code.replace(/[:_]/g, ' ').replace(/-/g, ' ');
  return { code, expected: rule?.expected ?? GENERAL[row] ?? 'The published zkfun launch rules.', found: found.charAt(0).toUpperCase() + found.slice(1) + '.' };
}

export function explainUnavailable(reason: string | null, treatAsNotOfficial = false): string {
  if (treatAsNotOfficial) return `${NO_VALID_RECORD_SENTENCE} This pool is more than a day old and no valid launch record could be read for it; the check is repeated later, but until a valid record is found treat it as not official.`;
  switch (reason) {
    case 'policy-unavailable':
      return 'zkfun’s launch policy is not published on this network, so nothing can be checked against it yet.';
    case 'rpc-wrong-cluster':
      return 'The RPC provider serves a different Solana cluster, so its data cannot be used.';
    case 'record-source-unavailable':
    case 'record-source-failed':
      return 'The Arweave sources for launch records could not be reached.';
    case 'record-not-indexed-yet':
      return 'This token was launched minutes ago. Its launch record is published right after the launch and the Arweave index has not listed it yet; check again shortly.';
    case 'evidence-unavailable':
      return 'Part of the evidence (for example an old transaction) could not be read. Public RPC providers keep limited history.';
    case 'record-lookup-incomplete':
      return 'Not every stored launch record for this token could be checked right now. This is not a verdict; check again shortly.';
    default:
      return 'The data this check needs could not be read right now. This is not a verdict.';
  }
}
