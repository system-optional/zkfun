export type RelayProvider = { label: string; url: string; jobs?: readonly string[]; methods?: readonly string[]; maxAccountsPerCall?: number; rateLimitCooldownMs?: number; rateLimit?: RelayRateLimit };
export type RelayRateLimit = {
  windowMs?: number;
  requestsPerWindow?: number;
  perMethodPerWindow?: number;
  perMethod?: Readonly<Record<string, number>>;
  maxWaitMs?: number;
  maxWaitLastMs?: number;
  cooldownBaseMs?: number;
  cooldownMaxMs?: number;
};
export const RELAY_SECURITY_HEADERS: Readonly<Record<string, string>>;
export type RelayConfig = {
  providers: readonly RelayProvider[];
  allowedOrigins?: readonly string[];
  allowedConfigs?: readonly string[] | null;
  launchFeeAccounts?: readonly string[] | null;
  trustProxy?: boolean;
  trustedProxyHops?: number;
  metricsToken?: string | null;
  limits?: Partial<typeof DEFAULT_LIMITS>;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => () => void;
  cachePolicy?: Readonly<Record<string, null | { ttlMs?: number; staleMs?: number }>>;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
};
export function clientAddress(forwardedFor: string | undefined, socketAddress: string | undefined, trustProxy: boolean, hops?: number): string;
export function providerSecretParts(urls: readonly string[]): string[];
export const DEFAULT_LIMITS: {
  maxBodyBytes: number;
  maxBatch: number;
  bucketSize: number;
  refillPerSecond: number;
  clientIdleMs: number;
  maxClients: number;
  maxInFlightPerClient: number;
  maxInFlight: number;
  maxQueue: number;
  upstreamTimeoutMs: number;
  maxResponseBytes: number;
  cacheMaxBytes: number;
  immutableCacheMaxBytes: number;
  sweepCacheMaxBytes: number;
  cacheHitCost: number;
  immutableTtlMs: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RelayMetrics = any;
export function createRelay(config: RelayConfig): {
  server: import('node:http').Server;
  listen(port?: number, host?: string): Promise<string>;
  close(): Promise<void>;
  metrics(): RelayMetrics;
  clientCount(): number;
  rpc(body: unknown, address?: string): Promise<{ status: number; body: any; extra?: Record<string, string> }>;
};
