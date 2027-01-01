import type { Address, Signature } from '@solana/kit';

import { createTurboClient } from '../arweave/turbo';
import { createLaunchChain } from '../chain/launch-rpc';
import type { PendingSendStore, SendLocks } from '../chain/pending-sends';
import { createProgramAccountsChain } from '../chain/program-accounts';
import { createReadOnlyChain, type RpcEndpoint } from '../chain/rpc';
import { routeFor, routesFor } from '../chain/rpc-routing';
import { createArweaveDataFetcher, createArweaveIndex, sha256Check, type ArweaveIndexEndpoint } from '../discovery/arweave-index';
import type { ChainDiscovery } from '../discovery/chain-discovery';
import { createArweaveLaunchRecordSource } from '../discovery/launch-records';
import { createIncrementalDiscovery } from '../discovery/incremental-discovery';
import { createOfficialLaunchLister, readDbcMarket, type DbcMarket, type OfficialLaunchLister, type OfficialLaunchListerOptions } from '../discovery/official-launches';
import { IMPORTED_VERIFIER, createMemoryFactStore, createMemoryVerificationCache, createVerificationCache, type FactStore, type StoredFact, type VerificationCache } from '../discovery/verification-cache';
import { CREATOR_FEE_RIGHT_PERCENT, DAMM_FEE_DENOMINATOR, DAMM_PROTOCOL_FEE_PERCENT, DAMM_TRADING_FEE_NUMERATOR, ZKFUN_FEE_RIGHT_PERCENT } from '../graduation/constants';
import { readGraduationStatus, type GraduationStatus } from '../graduation/verify';
import { LAUNCH_FEE_ATOMS } from '../launch/constants';
import { displayText } from '../launch/metadata';
import type { VerifiedPolicy } from '../launch/policy';
import { DBC_CREATOR_FEE_PERCENT, DBC_PROTOCOL_FEE_PERCENT, DBC_TRADING_FEE_BPS } from '../trade/constants';
import { VERIFIER_VERSION, resolveTradeGate, type OfficialTradeGate, type TradeEnvironment, type TradeGate } from '../trade/gate';
import { extractDammPoolTrades, provesCompleteDammHistory } from '../market/damm-trades';
import { createMarketChain } from '../market/rpc';
import { orderSignatures, type MarketTrade } from '../market/trades';
import {
  confirmDammTrade,
  prepareDammTrade,
  quoteDammTrade,
  signAndSubmitDammTrade,
  type DammQuote,
  type DammTradePreview,
  type DammTradeRequest,
  type DammTradeResult,
  type SubmittedDammTrade,
} from '../postgrad/flow';
import { resolveDammMarket, type DammMarketResolution, type VerifiedDammMarket } from '../postgrad/market';
import type { CreatorSigner } from '../wallet/wallet';
import { confirmTrade, prepareTrade, signAndSubmitTrade, type SubmittedTrade, type TradePreview, type TradeRequest, type TradeResult } from '../trade/flow';
import type { BoostConfig } from '../boost/config';
import { scanBoostPayments, type BoostScan } from '../boost/discovery';
import { prepareClaimBatches, runClaimBatches, type ClaimBatchPlan, type ClaimRequest, type ClaimRunOptions, type ClaimRunResult } from '../graduation/claim-batch';
import type { GraduationEnvironment } from '../graduation/migrate';
import { locateFeeRight, readWalletFeeRights, type CreatorFeeRightLocation, type ReadWalletFeeRightsOptions, type WalletFeeRights } from '../graduation/positions';
import { createGraduationChain } from '../graduation/rpc';
import { createHoldingsReader, type HoldingsResult } from '../discovery/holdings';
import type { KnownTokenCandidate } from '../positions/wallet-tokens';

export { VERIFIER_VERSION, type OfficialTradeGate, type TradeGate, type GraduationStatus, type ChainDiscovery, type DbcMarket, type VerificationCache };
export { verifyPolicyManifest } from '../launch/policy';
export { activeBoosts, verifyBoostPayment, type ActiveBoost, type BoostPayment } from '../boost/payment';
export { type BoostConfig } from '../boost/config';
export { type TradePreview, type TradeRequest, type TradeResult, type SubmittedTrade } from '../trade/flow';
export { validateDammTradeMessage } from '../postgrad/transaction';
export { checkDammQuoteArithmetic, DammTradeError, maxBuyAtoms, maxSellAtoms, verifyWalletSignedDammTrade, type DammQuote, type DammTradePreview, type DammTradeResult } from '../postgrad/flow';
export { type DammMarketResolution, type VerifiedDammMarket } from '../postgrad/market';
export { createMemoryVerificationCache } from '../discovery/verification-cache';
export { validateClaimBatchMessage, compareClaimRequests, type ClaimBatchPlan, type ClaimRequest, type ClaimRunResult, type ClaimBatchOutcome } from '../graduation/claim-batch';
export { positionNftCandidates, type WalletFeeRights, type WalletFeeRight, type CreatorFeeRightLocation } from '../graduation/positions';
export { type KnownTokenCandidate, type WalletTokenMethod } from '../positions/wallet-tokens';

export type ZkfunCoreConfig = Readonly<{
  policy: VerifiedPolicy;
  endpoints: readonly RpcEndpoint[];
  arweave: Readonly<{ indexEndpoints: readonly ArweaveIndexEndpoint[]; gateways: readonly string[] }>;
  cache?: VerificationCache;
  label?: string;
  pendingSends?: PendingSendStore;
  sendLocks?: SendLocks;
}>;

export type FeeSchedule = Readonly<{
  launchFeeAtoms: bigint;
  preGraduation: Readonly<{ totalPpm: bigint; meteoraPpm: bigint; creatorPpm: bigint; zkfunPpm: bigint }>;
  postGraduation: Readonly<{ totalPpm: bigint; meteoraPpm: bigint; creatorPpm: bigint; zkfunPpm: bigint }>;
}>;

export function feeSchedule(): FeeSchedule {
  const preTotal = DBC_TRADING_FEE_BPS * 100n;
  const preMeteora = (preTotal * DBC_PROTOCOL_FEE_PERCENT) / 100n;
  const preCreator = ((preTotal - preMeteora) * DBC_CREATOR_FEE_PERCENT) / 100n;
  const postTotal = (DAMM_TRADING_FEE_NUMERATOR * 1_000_000n) / DAMM_FEE_DENOMINATOR;
  const postMeteora = (postTotal * DAMM_PROTOCOL_FEE_PERCENT) / 100n;
  const postLp = postTotal - postMeteora;
  return {
    launchFeeAtoms: LAUNCH_FEE_ATOMS,
    preGraduation: { totalPpm: preTotal, meteoraPpm: preMeteora, creatorPpm: preCreator, zkfunPpm: preTotal - preMeteora - preCreator },
    postGraduation: { totalPpm: postTotal, meteoraPpm: postMeteora, creatorPpm: (postLp * CREATOR_FEE_RIGHT_PERCENT) / 100n, zkfunPpm: (postLp * ZKFUN_FEE_RIGHT_PERCENT) / 100n },
  };
}

export type TokenMetadata = Readonly<{
  name: string;
  symbol: string;
  displayName: string;
  displaySymbol: string;
  uri: string;
  metadataId: string;
  metadataSha256: string;
  image: Readonly<{ id: string; sha256: string; mime: string }>;
  creator: Address;
  launchedAt: Readonly<{ slot: bigint; blockTime: bigint; signature: string }>;
}>;

export type Lifecycle = Readonly<{
  phase: 'bonding' | 'migration-pending' | 'graduated' | 'unavailable';
  market: DbcMarket | null;
  graduation: GraduationStatus;
  fees: FeeSchedule;
}>;

export type ZkfunCore = Readonly<{
  environment: TradeEnvironment;
  cache: VerificationCache;
  enumerateCandidates(): Promise<ChainDiscovery>;
  verifyOfficialLaunch(mint: Address): Promise<TradeGate>;
  metadata(gate: OfficialTradeGate): TokenMetadata;
  fetchImage(gate: OfficialTradeGate): Promise<Uint8Array | null>;
  verifyGraduation(gate: OfficialTradeGate): Promise<GraduationStatus>;
  lifecycle(gate: OfficialTradeGate): Promise<Lifecycle>;
  lister(options?: OfficialLaunchListerOptions): OfficialLaunchLister;
  graduatedMarket(gate: OfficialTradeGate): Promise<DammMarketResolution>;
  quotePostGraduation(market: VerifiedDammMarket, request: DammTradeRequest): Promise<DammQuote>;
  preparePostGraduationTrade(market: VerifiedDammMarket, request: DammTradeRequest, owner: Address): Promise<DammTradePreview>;
  submitSignedPostGraduationTrade(preview: DammTradePreview, signer: Pick<CreatorSigner, 'address' | 'signTransaction'>): Promise<SubmittedDammTrade>;
  confirmPostGraduationTrade(preview: DammTradePreview, submitted: SubmittedDammTrade): Promise<DammTradeResult>;
  prepareBondingCurveTrade(gate: OfficialTradeGate, request: TradeRequest, owner: Address): Promise<TradePreview>;
  submitSignedBondingCurveTrade(preview: TradePreview, signer: Pick<CreatorSigner, 'address' | 'signTransaction'>): Promise<SubmittedTrade>;
  confirmBondingCurveTrade(preview: TradePreview, submitted: SubmittedTrade): Promise<TradeResult>;
  boostPayments(config: BoostConfig): Promise<BoostScan>;
  readPostGraduationTrades(market: VerifiedDammMarket, options?: Readonly<{ before?: Signature; limit?: number }>): Promise<Readonly<{ trades: readonly MarketTrade[]; nextBefore: Signature | null; complete: boolean }>>;
  walletFeeRights(owner: Address, options?: ReadWalletFeeRightsOptions): Promise<WalletFeeRights>;
  locateFeeRight(nftMint: Address): Promise<CreatorFeeRightLocation>;
  walletHoldings(owner: Address, candidates?: () => Promise<readonly KnownTokenCandidate[]>): Promise<HoldingsResult>;
  claimRequests(owner: Address, options?: Readonly<{ bondingCreatorGates?: readonly OfficialTradeGate[]; operatorGates?: readonly OfficialTradeGate[] }>): Promise<readonly ClaimRequest[]>;
  prepareClaimBatches(requests: readonly ClaimRequest[], claimer: Address): Promise<ClaimBatchPlan>;
  runClaimBatches(plan: ClaimBatchPlan, requests: readonly ClaimRequest[], signer: Pick<CreatorSigner, 'address' | 'signTransaction' | 'signTransactions'>, options?: ClaimRunOptions): Promise<ClaimRunResult>;
}>;

export function createZkfunCore(config: ZkfunCoreConfig): ZkfunCore {
  if (config.endpoints.length === 0) throw new Error('at least one RPC endpoint is required');
  const cache = config.cache ?? createMemoryVerificationCache();
  const baseRoutes = routesFor(config.endpoints);
  const routes = baseRoutes.verify !== undefined && baseRoutes.verify.length > 0 ? baseRoutes : { ...baseRoutes, verify: routeFor(config.endpoints, 'reads').endpoints };
  const index = createArweaveIndex({ endpoints: config.arweave.indexEndpoints });
  const fetchData = createArweaveDataFetcher({ gateways: config.arweave.gateways });
  const turbo = createTurboClient({ endpoints: { uploadUrl: config.arweave.gateways[0]!, paymentUrl: config.arweave.gateways[0]!, gatewayUrl: config.arweave.gateways[0]!, solanaDepositAddresses: [] } });
  const environment: TradeEnvironment = {
    label: config.label ?? 'zkfun core',
    readChain: createReadOnlyChain({ endpoints: routeFor(config.endpoints, 'reads').endpoints }),
    chain: createLaunchChain({ endpoints: routeFor(config.endpoints, 'reads').endpoints, routes }),
    policy: config.policy,
    launchRecords: createArweaveLaunchRecordSource({ index, fetchData }),
    fetchArweave: (id, accept) => turbo.fetchData(id, accept),
    verificationCache: cache,
    ...(config.pendingSends ? { pendingSends: config.pendingSends } : {}),
    ...(config.sendLocks ? { sendLocks: config.sendLocks } : {}),
  };
  const programAccounts = createProgramAccountsChain({ endpoints: routeFor(config.endpoints, 'discovery').endpoints });
  const marketChain = createMarketChain({ endpoints: config.endpoints, routes });
  const graduationEnv: GraduationEnvironment = { ...environment, graduation: createGraduationChain({ endpoints: routeFor(config.endpoints, 'wallet').endpoints, routes }) };
  let enumerator: ReturnType<typeof createIncrementalDiscovery> | null = null;
  return {
    environment,
    cache,
    enumerateCandidates: () => (enumerator ??= createIncrementalDiscovery({ programAccounts, history: environment.chain, readChain: environment.readChain, feeAccount: config.policy.launchFeeRecipientTokenAccount })).discover(programAccounts, config.policy.registry),
    verifyOfficialLaunch: (mint) => resolveTradeGate(environment, mint),
    metadata(gate) {
      const r = gate.record.record;
      return {
        name: r.metadata.name,
        symbol: r.metadata.symbol,
        displayName: displayText(r.metadata.name),
        displaySymbol: displayText(r.metadata.symbol),
        uri: r.metadata.uri,
        metadataId: r.metadata.metadataId,
        metadataSha256: r.metadata.metadataSha256,
        image: { id: r.metadata.imageId, sha256: r.metadata.imageSha256, mime: r.metadata.imageType },
        creator: gate.creator,
        launchedAt: { slot: BigInt(gate.creation.slot), blockTime: BigInt(gate.creation.blockTime), signature: gate.creation.signature },
      };
    },
    async fetchImage(gate) {
      const bytes = await environment.fetchArweave(gate.record.record.metadata.imageId, sha256Check(gate.record.record.metadata.imageSha256)).catch(() => null);
      if (bytes === null) return null;
      const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
      return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('') === gate.record.record.metadata.imageSha256 ? bytes : null;
    },
    verifyGraduation: (gate) => readGraduationStatus(environment, gate),
    async lifecycle(gate) {
      const graduation = await readGraduationStatus(environment, gate);
      const market = await readDbcMarket(environment.readChain, gate).catch(() => null);
      return { phase: graduation.phase, market, graduation, fees: feeSchedule() };
    },
    lister: (options = {}) => createOfficialLaunchLister(environment, { programAccounts }, { incrementalDiscovery: true, ...options }),
    graduatedMarket: async (gate) => resolveDammMarket(gate, await readGraduationStatus(environment, gate)),
    quotePostGraduation: (market, request) => quoteDammTrade(environment, market, request),
    preparePostGraduationTrade: (market, request, owner) => prepareDammTrade(environment, market, request, owner),
    submitSignedPostGraduationTrade: (preview, signer) => signAndSubmitDammTrade(environment, preview, signer),
    confirmPostGraduationTrade: (preview, submitted) => confirmDammTrade(environment, preview, submitted),
    prepareBondingCurveTrade: (gate, request, owner) => prepareTrade(environment, gate, request, owner),
    submitSignedBondingCurveTrade: (preview, signer) => signAndSubmitTrade(environment, preview, signer),
    confirmBondingCurveTrade: (preview, submitted) => confirmTrade(environment, preview, submitted),
    boostPayments: (boost) => scanBoostPayments(environment.chain, boost, Math.floor(Date.now() / 1000)),
    async readPostGraduationTrades(market, options = {}) {
      const limit = options.limit ?? 250;
      const page = await marketChain.getSignatures(market.pool, { limit, ...(options.before ? { before: options.before } : {}) });
      const ordered = orderSignatures(page);
      const trades: MarketTrade[] = [];
      for (const s of ordered) {
        if (s.err !== null) continue;
        const tx = await marketChain.getTransaction(s.signature);
        if (tx !== null) trades.push(...extractDammPoolTrades(tx, market.pool, s.txOrder));
      }
      const oldest = page.at(-1)?.signature ?? null;
      return {
        trades: trades.reverse(),
        nextBefore: page.length < limit || page.some((p) => p.signature === market.migration.signature) ? null : oldest,
        complete: provesCompleteDammHistory({ reachedMigration: page.some((p) => p.signature === market.migration.signature || p.slot < market.migration.slot), capped: false }),
      };
    },
    walletFeeRights: (owner, options) => readWalletFeeRights(graduationEnv, owner, undefined, options),
    locateFeeRight: (nftMint) => locateFeeRight(graduationEnv, nftMint),
    walletHoldings: (owner, candidates) => createHoldingsReader({ endpoints: routeFor(config.endpoints, 'wallet').endpoints }).getHoldings(owner, candidates),
    async claimRequests(owner, options = {}) {
      const rights = await readWalletFeeRights(graduationEnv, owner);
      return [
        ...(options.bondingCreatorGates ?? []).filter((g) => g.poolCreator === owner).map((gate) => ({ key: `dbc:${gate.baseMint}`, gate, target: { kind: 'dbc-creator' as const } })),
        ...rights.rights.map((r) => ({ key: `damm:${r.position}`, gate: r.gate, target: { kind: 'damm-position' as const, position: r.position, nftAccount: r.nftAccount } })),
        ...(options.operatorGates ?? []).map((gate) => ({ key: `partner:${gate.baseMint}`, gate, target: { kind: 'dbc-partner' as const } })),
      ];
    },
    prepareClaimBatches: (requests, claimer) => prepareClaimBatches(graduationEnv, requests, claimer),
    runClaimBatches: (plan, requests, signer, options) => runClaimBatches(graduationEnv, plan, requests, signer, options),
  };
}

export const BOT_CACHE_FORMAT = 'zkfun-bot-cache';
export const BOT_CACHE_SCHEMA = 3;
export const BOT_CACHE_MIN_KEY_CHARS = 16;

const hmacHex = async (key: string, text: string): Promise<string> => {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return Buffer.from(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`${BOT_CACHE_FORMAT}:${BOT_CACHE_SCHEMA}:${text}`))).toString('hex');
};

export type CacheFileIO = Readonly<{ read(): Promise<string | null>; write(text: string): Promise<void> }>;

type JsonFact = Omit<StoredFact, 'z' | 'raw'> & { z?: string; raw?: string };
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

export function createPersistentFactStore(io: CacheFileIO, options: Readonly<{ flushMs?: number; operatorKey?: string }> = {}): FactStore & { load(): Promise<number>; flush(): Promise<void> } {
  const operatorKey = options.operatorKey;
  if (operatorKey !== undefined && operatorKey.length < BOT_CACHE_MIN_KEY_CHARS) throw new Error(`operatorKey must be at least ${BOT_CACHE_MIN_KEY_CHARS} characters`);
  const memory = createMemoryFactStore();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;
  const flush = async () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (!dirty) return;
    dirty = false;
    const facts: JsonFact[] = (await memory.all()).map(({ z, raw, ...rest }) => ({ ...rest, ...(z ? { z: b64(z) } : {}), ...(raw ? { raw: b64(raw) } : {}) }));
    const factsText = JSON.stringify(facts);
    const mac = operatorKey !== undefined ? await hmacHex(operatorKey, factsText) : null;
    await io.write(`{"format":${JSON.stringify(BOT_CACHE_FORMAT)},"schema":${BOT_CACHE_SCHEMA},${mac !== null ? `"mac":"${mac}",` : ''}"facts":${factsText}}`);
  };
  const touch = () => {
    dirty = true;
    if (timer === null) timer = setTimeout(() => void flush(), options.flushMs ?? 2_000);
  };
  return {
    kind: 'device',
    get: (k) => memory.get(k),
    put: async (f) => (await memory.put(f), touch()),
    delete: async (k) => (await memory.delete(k), touch()),
    all: () => memory.all(),
    count: () => memory.count(),
    deleteOldest: async (n) => {
      const d = await memory.deleteOldest(n);
      if (d > 0) touch();
      return d;
    },
    clear: async () => (await memory.clear(), touch()),
    async load() {
      const text = await io.read().catch(() => null);
      if (text === null) return 0;
      let parsed: { format?: unknown; schema?: unknown; facts?: unknown; mac?: unknown };
      try {
        parsed = JSON.parse(text);
      } catch {
        return 0;
      }
      if (parsed.format !== BOT_CACHE_FORMAT || typeof parsed.schema !== 'number' || parsed.schema > BOT_CACHE_SCHEMA || !Array.isArray(parsed.facts)) return 0;
      const own = operatorKey !== undefined && parsed.schema === BOT_CACHE_SCHEMA && typeof parsed.mac === 'string' && parsed.mac === (await hmacHex(operatorKey, JSON.stringify(parsed.facts)));
      let n = 0;
      for (const f of parsed.facts as JsonFact[]) {
        if (typeof f?.k !== 'string' || typeof f.at !== 'number') continue;
        const fact = { ...f, ...(typeof f.z === 'string' ? { z: unb64(f.z) } : {}), ...(typeof f.raw === 'string' ? { raw: unb64(f.raw) } : {}) } as StoredFact;
        await memory.put(own ? fact : { ...fact, src: 'imported', ...(typeof fact.verifier === 'string' ? { verifier: IMPORTED_VERIFIER } : {}), at: 1 });
        n++;
      }
      return n;
    },
    flush,
  };
}

export function createBotCache(io: CacheFileIO, options: Readonly<{ maxFacts?: number; flushMs?: number; operatorKey?: string }> = {}): VerificationCache & { ready: Promise<number>; flush(): Promise<void> } {
  const store = createPersistentFactStore(io, { flushMs: options.flushMs, operatorKey: options.operatorKey });
  const cache = createVerificationCache(store, { maxFacts: options.maxFacts });
  return Object.assign(cache, { ready: store.load(), flush: () => store.flush() });
}
