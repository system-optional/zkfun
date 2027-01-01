import { isAddress } from '@solana/kit';

import { boostConfigProblems, productionBoostConfig } from '../boost/config';
import { associatedTokenAddress } from '../launch/instructions';
import { WRAPPED_ZEC_MINT } from '../chain/constants';
import { PRODUCTION_PINNED_POLICY, PRODUCTION_POLICY, PRODUCTION_SIGNED_POLICY, verifyPolicyManifest } from '../launch/policy';
import { PRODUCTION_CONFIG_REGISTRY } from '../policy/selector';
import { MAINNET_GENESIS_HASH, MAINNET_RELEASE_SETTINGS, PLACEHOLDER_PREFIX } from './mainnet-settings';

export type ReleaseInputs = Readonly<{
  settings: typeof MAINNET_RELEASE_SETTINGS;
  env: Readonly<Record<string, string | undefined>>;
  relayProductionConfigText: string | null;
}>;

export function resolveBuildEnv(fileEnv: Readonly<Record<string, string | undefined>>, shellEnv: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...fileEnv };
  for (const [k, v] of Object.entries(shellEnv)) if (k.startsWith('VITE_') && v !== undefined) out[k] = v;
  return out;
}

const missing = (v: string) => v.startsWith(PLACEHOLDER_PREFIX) || !isAddress(v);

export function releaseProblems(inputs: ReleaseInputs): string[] {
  const { settings, env } = inputs;
  const problems: string[] = [];

  if (missing(settings.feeWallet)) problems.push('the fee wallet address is not set (src/release/mainnet-settings.ts feeWallet): needed for the 14 configs and the launch-fee recipient');

  const boost = settings.boostAtLaunch;
  if (boost.mode === 'unset') problems.push('Boost at launch is undecided (src/release/mainnet-settings.ts boostAtLaunch): set { mode: "off" } or { mode: "on", recipient, lamports }');
  if (boost.mode === 'on') {
    if (missing(boost.recipient)) problems.push('Boost is on but its recipient wallet is missing or not a valid address');
    for (const p of boostConfigProblems(productionBoostConfig(boost))) problems.push(`Boost: ${p}`);
  }

  if (PRODUCTION_PINNED_POLICY === null) problems.push('No pinned production policy (src/launch/policy.ts PRODUCTION_PINNED_POLICY is null): the signed policy manifest has not been published and pinned yet');
  if (PRODUCTION_CONFIG_REGISTRY.some((e) => e.configAddress === null)) problems.push('The 14 mainnet DBC config addresses have not been created and pinned yet (src/policy/selector.ts PRODUCTION_CONFIG_ADDRESSES)');
  if (PRODUCTION_POLICY !== null && PRODUCTION_POLICY.genesisHash !== MAINNET_GENESIS_HASH) {
    problems.push(`The pinned policy is for cluster ${PRODUCTION_POLICY.genesisHash}, not Solana mainnet (${MAINNET_GENESIS_HASH}): it was pinned from a test deployment`);
  }
  if (PRODUCTION_POLICY !== null && !missing(settings.feeWallet) && PRODUCTION_POLICY.launchFeeRecipient !== settings.feeWallet) {
    problems.push(`The pinned policy's launch-fee recipient (${PRODUCTION_POLICY.launchFeeRecipient}) is not the fee wallet in src/release/mainnet-settings.ts (${settings.feeWallet}): the policy was deployed for another wallet`);
  }

  if (env.VITE_ZKFUN_RELAY_WALLET !== settings.relayPublisherWallet) problems.push(`VITE_ZKFUN_RELAY_WALLET must be ${settings.relayPublisherWallet} for a release build (relay discovery)`);
  if (env.VITE_ZKFUN_RELAY_URL !== settings.backupRelayUrl) problems.push(`VITE_ZKFUN_RELAY_URL must be ${settings.backupRelayUrl} for a release build (the keyless backup relay only answers /rpc)`);

  if (inputs.relayProductionConfigText === null) problems.push('relay/relay.config.production.json could not be read');
  else {
    let allowed: unknown = undefined;
    try {
      allowed = (JSON.parse(inputs.relayProductionConfigText) as { allowedConfigs?: unknown }).allowedConfigs;
    } catch {
      problems.push('relay/relay.config.production.json is not valid JSON');
    }
    const registry = PRODUCTION_CONFIG_REGISTRY.map((e) => e.configAddress);
    const same = Array.isArray(allowed) && registry.every((a) => a !== null) && allowed.length === registry.length && new Set(allowed).size === registry.length && registry.every((a) => (allowed as unknown[]).includes(a));
    if (Array.isArray(allowed) && !same) problems.push('relay/relay.config.production.json allowedConfigs is not exactly the 14 pinned production config addresses (src/policy/selector.ts PRODUCTION_CONFIG_ADDRESSES); it is written when the policy is pinned');
  }
  if (inputs.relayProductionConfigText !== null && /REPLACE-WITH/.test(inputs.relayProductionConfigText)) problems.push('relay/relay.config.production.json still has a REPLACE-WITH placeholder (the release site origin in allowedOrigins)');
  if (inputs.relayProductionConfigText !== null) {
    let configs: unknown = null;
    try { configs = (JSON.parse(inputs.relayProductionConfigText) as { allowedConfigs?: unknown }).allowedConfigs; } catch {}
    const real = Array.isArray(configs) && configs.length > 0 && configs.every((c) => typeof c === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(c));
    if (!real) problems.push('relay/relay.config.production.json allowedConfigs is null, empty or still a placeholder: it must list the pinned mainnet config addresses (written when the policy is pinned)');
  }

  return problems;
}

export async function releasePolicyProblems(): Promise<string[]> {
  if (PRODUCTION_PINNED_POLICY === null || PRODUCTION_SIGNED_POLICY === null) return [];
  const r = await verifyPolicyManifest(PRODUCTION_SIGNED_POLICY, PRODUCTION_PINNED_POLICY);
  if (!r.ok) return [`The pinned production policy does not verify: ${r.failures.join(', ')}`];
  const pinnedAddresses = PRODUCTION_CONFIG_REGISTRY.map((e) => e.configAddress).join(',');
  const manifestAddresses = r.policy.registry.map((e) => e.configAddress).join(',');
  return pinnedAddresses === manifestAddresses ? [] : ['The 14 config addresses in src/policy/selector.ts are not the ones in the pinned signed manifest'];
}

export async function releaseFeeAccountProblems(inputs: Pick<ReleaseInputs, 'settings' | 'relayProductionConfigText'>): Promise<string[]> {
  const fee = inputs.settings.feeWallet;
  if (missing(fee) || inputs.relayProductionConfigText === null) return [];
  let accounts: unknown;
  try { accounts = (JSON.parse(inputs.relayProductionConfigText) as { launchFeeAccounts?: unknown }).launchFeeAccounts; } catch { return []; }
  const expected = await associatedTokenAddress(fee as never, WRAPPED_ZEC_MINT);
  const ok = Array.isArray(accounts) && accounts.length === 1 && accounts[0] === expected;
  return ok ? [] : [`relay/relay.config.production.json launchFeeAccounts is not exactly the ZEC token account of the fee wallet (${expected}): it must list the fee wallet's ZEC token account`];
}
