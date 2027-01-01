import { isAddress, type Address } from '@solana/kit';

import { MAINNET_RELEASE_SETTINGS, type BoostLaunchSetting } from '../release/mainnet-settings';

export type BoostTier = Readonly<{
  id: string;
  label: string;
  durationSeconds: number;
  lamports: bigint | null;
  offered: boolean;
}>;

export type BoostConfig = Readonly<{
  recipient: Address | null;
  pricesApproved: boolean;
  productionReviewed: boolean;
  activationBufferSeconds: number;
  tiers: readonly BoostTier[];
  testNote?: string;
}>;

export type PricedBoostTier = BoostTier & Readonly<{ lamports: bigint }>;

export const PRODUCTION_BOOST_DURATIONS_SECONDS: readonly number[] = Object.freeze([1 * 3600, 4 * 3600, 12 * 3600, 24 * 3600]);

const PRODUCTION_TIER_TEMPLATE: readonly BoostTier[] = [
  { id: 'boost-1h', label: 'Boost · 1 hour', durationSeconds: 1 * 3600, lamports: null, offered: true },
  { id: 'boost-4h', label: 'Boost · 4 hours', durationSeconds: 4 * 3600, lamports: null, offered: true },
  { id: 'boost-12h', label: 'Boost · 12 hours', durationSeconds: 12 * 3600, lamports: null, offered: true },
  { id: 'boost-24h', label: 'Boost · 24 hours', durationSeconds: 24 * 3600, lamports: null, offered: true },
];

export function productionBoostConfig(setting: BoostLaunchSetting): BoostConfig {
  const price = (id: string): bigint | null => {
    if (setting.mode !== 'on') return null;
    return id === 'boost-1h' ? setting.lamports.h1 : id === 'boost-4h' ? setting.lamports.h4 : id === 'boost-12h' ? setting.lamports.h12 : id === 'boost-24h' ? setting.lamports.h24 : null;
  };
  return Object.freeze({
    recipient: setting.mode === 'on' && isAddress(setting.recipient) ? setting.recipient : null,
    pricesApproved: setting.mode === 'on',
    productionReviewed: setting.mode !== 'unset',
    activationBufferSeconds: 120,
    tiers: Object.freeze(PRODUCTION_TIER_TEMPLATE.map((t) => Object.freeze({ ...t, lamports: price(t.id) }))),
  });
}

export const PRODUCTION_BOOST_CONFIG: BoostConfig = productionBoostConfig(MAINNET_RELEASE_SETTINGS.boostAtLaunch);

const TIER_ID = /^[a-z0-9-]{1,16}$/;

export function boostAvailable(config: BoostConfig | null | undefined): config is BoostConfig & Readonly<{ recipient: Address }> {
  return (
    config !== null &&
    config !== undefined &&
    config.recipient !== null &&
    config.pricesApproved === true &&
    config.productionReviewed === true &&
    boostConfigProblems(config).length === 0
  );
}

export function boostConfigProblems(config: BoostConfig): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const t of config.tiers) {
    if (!TIER_ID.test(t.id)) problems.push(`tier id ${JSON.stringify(t.id)} must be 1-16 characters a-z 0-9 -`);
    if (ids.has(t.id)) problems.push(`tier id ${t.id} is used twice`);
    ids.add(t.id);
    if (!Number.isSafeInteger(t.durationSeconds) || t.durationSeconds < 60 || t.durationSeconds > 30 * 86_400) problems.push(`tier ${t.id}: duration must be 1 minute to 30 days`);
    if (t.lamports === null) problems.push(`tier ${t.id}: no price set`);
    else if (typeof t.lamports !== 'bigint' || t.lamports <= 0n || t.lamports > 1_000_000_000_000n) problems.push(`tier ${t.id}: amount must be more than 0 and at most 1,000 SOL`);
  }
  if (config.tiers.length === 0) problems.push('no tiers');
  if (!config.tiers.some((t) => t.offered)) problems.push('no tier is offered');
  const offered = config.tiers.filter((t) => t.offered).sort((a, b) => a.durationSeconds - b.durationSeconds);
  if (offered.every((t) => typeof t.lamports === 'bigint')) {
    for (let i = 1; i < offered.length; i++) {
      const [a, b] = [offered[i - 1]! as PricedBoostTier, offered[i]! as PricedBoostTier];
      if (a.durationSeconds === b.durationSeconds) problems.push(`tiers ${a.id} and ${b.id} have the same duration`);
      if (b.lamports <= a.lamports) problems.push(`tier ${b.id} must cost more in total than ${a.id}`);
      if (b.lamports * BigInt(a.durationSeconds) >= a.lamports * BigInt(b.durationSeconds)) problems.push(`tier ${b.id} must be better value per hour than ${a.id}`);
    }
  }
  if (!Number.isSafeInteger(config.activationBufferSeconds) || config.activationBufferSeconds < 0 || config.activationBufferSeconds > 3600) {
    problems.push('activationBufferSeconds must be 0 to 3600 seconds');
  }
  return problems;
}

export const offeredTiers = (config: BoostConfig): PricedBoostTier[] =>
  config.tiers.filter((t): t is PricedBoostTier => t.offered && typeof t.lamports === 'bigint').sort((a, b) => a.durationSeconds - b.durationSeconds);

export const tierById = (config: BoostConfig, id: string): BoostTier | null => config.tiers.find((t) => t.id === id) ?? null;

export const maxBoostDurationSeconds = (config: BoostConfig): number => Math.max(0, ...config.tiers.map((t) => t.durationSeconds));

export function formatSol(lamports: bigint): string {
  const whole = lamports / 1_000_000_000n;
  const frac = (lamports % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '');
  return `${whole}${frac ? `.${frac}` : ''} SOL`;
}

export function formatDuration(seconds: number): string {
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (seconds % 86_400 === 0) return unit(seconds / 86_400, 'day');
  if (seconds % 3600 === 0) return unit(seconds / 3600, 'hour');
  if (seconds % 60 === 0) return unit(seconds / 60, 'minute');
  return unit(seconds, 'second');
}

export const BOOST_PLACEMENT_TEXT = 'Terminal (every active boost) and Home (a small rotating selection), labelled “Boosted · Paid placement”';
