export const DBC_PROGRAM: string;
export const TOKEN_PROGRAMS: Set<string>;
export const MAX_TX_BASE64: number;
export type CacheSpec = {
  tier?: 'immutable' | 'shared' | 'sweep';
  ttlMs?: number;
  staleMs?: number;
  onlyFinalizedNonNull?: boolean;
  eligible?: (params: unknown) => boolean;
  accept?: (params: unknown, result: unknown) => boolean;
};
export const METHODS: Readonly<Record<string, { job: string; cost: number; cache?: CacheSpec; cacheFor?: (params: unknown, policy: { feeAccounts?: Set<string> | null }) => CacheSpec | null }>>;
export const PRIVATE_JOBS: Set<string>;
export function checkCall(call: unknown, policy?: { allowedConfigs: Set<string> | null; feeAccounts?: Set<string> | null }): { ok: true; method: string; job: string; cost: number; cache: CacheSpec | null } | { ok: false; code: number; message: string };
