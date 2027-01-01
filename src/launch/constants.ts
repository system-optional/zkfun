import { address } from '@solana/kit';

export const LAUNCH_FEE_ATOMS = 100_000n;
export const BASE_TOKEN_SUPPLY_ATOMS = 1_000_000_000_000_000n;
export const BASE_TOKEN_DECIMALS = 6;

export const SYSTEM_PROGRAM = address('11111111111111111111111111111111');
export const COMPUTE_BUDGET_PROGRAM = address('ComputeBudget111111111111111111111111111111');
export const MEMO_PROGRAM = address('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
export const ASSOCIATED_TOKEN_PROGRAM = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const METAPLEX_TOKEN_METADATA_PROGRAM = address('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s');
export const LAUNCH_COMPUTE_UNIT_LIMIT = 250_000;

export const MAX_SELECTION_TO_CREATION_SLOTS = 300n;

export const LAUNCH_MEMO_PREFIX = 'zkfun:';

export const ARWEAVE_URI_PREFIX = 'https://arweave.net/';
