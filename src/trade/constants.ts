export const DEFAULT_SLIPPAGE_BPS = 100;
export const SLIPPAGE_PRESETS_BPS: readonly number[] = Object.freeze([50, 100, 300, 500]);
export const MIN_SLIPPAGE_BPS = 1;
export const MAX_SLIPPAGE_BPS = 5_000;
export const HIGH_SLIPPAGE_BPS = 1_000;

export const QUOTE_MAX_AGE_MS = 60_000;

export const DBC_TRADING_FEE_BPS = 125n;
export const DBC_PROTOCOL_FEE_PERCENT = 20n;
export const DBC_CREATOR_FEE_PERCENT = 30n;

export const RECORD_INDEXING_GRACE_SECONDS = 1_800n;
export const OLD_POOL_NO_RECORD_SECONDS = 86_400n;
export const NO_VALID_RECORD_SENTENCE = 'No valid launch record found. Treat this as not official.';
