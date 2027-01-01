import { BoostShortcut } from './BoostPanel';
import { oracleStatusWords } from './PolicyInfo';
import type { Address } from '@solana/kit';
import { useMemo } from 'react';

import { isFreshLocalLaunch } from '../launch/one-button';

import type { TokenMetadataState } from '../chain/metaplex';
import { creatorLinkDisplayHost, normalizeCreatorLink, sha256Hex, type CreatorLinkKind } from '../creator-info/revision';
import { sha256Check, type ArweaveDataFetcher } from '../discovery/arweave-index';
import { discoverLaunchRecords } from '../discovery/launch-records';
import { formatUsd } from '../launch/flow';
import { METADATA_MAX_BYTES, displayMultilineText, displayText } from '../launch/metadata';
import { serializeLaunchRecordEnvelope, type LaunchRecord } from '../launch/record';
import { fetchArweaveWithRetry } from './arweave-retry';
import { PRICE_DECIMALS, formatCompactPrice, formatPrice, zecPerTokenFromSqrt } from '../market/candles';
import type { LivePoolState } from '../market/feed';
import { USDC_DECIMALS, WRAPPED_ZEC_DECIMALS } from '../chain/constants';
import { formatZecAtoms, orcaSqrtPriceToRational } from '../policy/selector';
import type { OfficialTradeGate, TradeGate } from '../trade/gate';
import type { AppEnvironment } from './environment';
import { tradingLabel } from './ListingPages';
import { usdFromZec, type ZecUsdReference } from './zec-usd';
import type { DiscoveryServices } from './services';
import { usePref } from './prefs';
import { ExplorerLink } from './MarketPanels';
import { NumText, AddressText, Badge, Collapsible, CopyAddress, CopyButton, FoldCard, KeyValues, Metric, ProgressBar, SafeExternalLink, VerifiedTokenImage, formatBps, formatUtc, useAsync } from './ui';

export function TokenHero({
  mint,
  gate,
  gateError,
  onChainMetadata,
  services,
  live,
  usd,
  lifecycle = null,
  creatorLinks = null,
  environment = null,
}: {
  mint: Address;
  gate: TradeGate | null;
  gateError: string | null;
  onChainMetadata: TokenMetadataState | null;
  services: DiscoveryServices;
  live: LivePoolState | null;
  usd: ZecUsdReference;
  lifecycle?: Readonly<{ text: string; kind: string }> | null;
  creatorLinks?: Readonly<{ source: 'revision' | 'launch'; links: readonly Readonly<{ kind: CreatorLinkKind; href: string }>[] }> | null;
  environment?: AppEnvironment | null;
}) {
  const [unitPref] = usePref('displayUnit');
  if (gate?.status === 'official') {
    const m = gate.record.record.metadata;
    const explorer = environment?.explorer ?? null;
    const gateway = environment ? environment.turboEndpoints.gatewayUrl.replace(/\/+$/, '') : null;
    const stateText = lifecycle?.text ?? (live?.trading ? tradingLabel(live.trading) : 'Reading pool…');
    return (
      <header className="zk-token-hero" data-testid="token-hero">
        <VerifiedTokenImage fetchData={services.fetchData} image={{ id: m.imageId, sha256: m.imageSha256, mime: m.imageType }} alt={`${displayText(m.name)} token image`} symbol={displayText(m.symbol)} size={76} testId="token-image" />
        <div style={{ minWidth: 0 }}>
          <div className="zk-token-name-row">
            <h1 id="token-heading">
              <span data-testid="token-name">{displayText(m.name)}</span>
            </h1>
            <BoostShortcut environment={environment} />
          </div>
          <div className="zk-id-line">
            <span className="zk-symbol" data-testid="token-symbol" title="Symbol">
              {displayText(m.symbol)}
            </span>
            <span className="zk-state" data-testid="token-status" data-badge="official" data-state={live?.trading === 'migrated' ? 'graduated' : (live?.trading ?? '')}>
              {stateText}
            </span>
            <span className="zk-copy">
              CA <AddressText value={mint} testId="token-hero-mint" />
              <CopyButton value={mint} label="Copy" testId="token-copy-mint" />
            </span>
            <span className="zk-creator">
              Creator <AddressText value={gate.creator} testId="token-hero-creator" />
              {gate.poolCreator !== gate.creator && (
                <span className="zk-small zk-muted" data-testid="token-hero-pool-creator" title={`The launch creator transferred the bonding-curve creator role to ${gate.poolCreator}; that wallet receives the creator fees.`}>
                  {' '}
                  (creator role now <AddressText value={gate.poolCreator} />)
                </span>
              )}
            </span>
          </div>
          <ul className="zk-hero-links" data-testid="token-hero-links" data-source={creatorLinks?.source ?? ''} aria-label="Links">
            {creatorLinks?.links.map((l) => (
              <li key={l.kind}>
                <HeroLink kind={l.kind} href={l.href} />
              </li>
            ))}
            {explorer && (
              <li>
                <ExplorerLink explorer={explorer} path={`/token/${mint}`} label={`${explorer.name} ↗`} testId="token-hero-explorer" />
              </li>
            )}
            {gateway && (
              <li>
                <SafeLabelLink href={`${gateway}/${m.metadataId}`} label="Arweave record ↗" testId="token-hero-arweave" />
              </li>
            )}
            <li>
              <a href={`#/verify?mint=${mint}`} target="_blank" rel="noopener" title="Re-run every launch check in a new tab" data-testid="token-hero-verify">
                Verify ↗
              </a>
            </li>
          </ul>
        </div>
        <div className="zk-token-hero-price">
          <strong data-testid="market-price" data-sqrt={live?.sqrtPrice.toString() ?? ''} data-unit={live && usd.ok && unitPref === 'usd' ? 'usd' : 'zec'}>
            {live ? (
              (() => {
                const zec = zecPerTokenFromSqrt(live.sqrtPrice);
                const usdText = usd.ok ? (
                  <span data-testid="market-price-usd" title={`${formatPrice(usdFromZec(zec, usd.usdPerZec), PRICE_DECIMALS)} USD per token (exact)`}>
                    <NumText text={`$${formatCompactPrice(usdFromZec(zec, usd.usdPerZec), 4)}`} />
                  </span>
                ) : null;
                const zecText = (
                  <span data-testid="market-price-zec">
                    <span title={`${formatPrice(zec, PRICE_DECIMALS)} wrapped ZEC per token (exact)`}><NumText text={formatCompactPrice(zec)} /></span> <span className="zk-unit">ZEC per token</span>
                  </span>
                );
                return usdText !== null && unitPref === 'usd' ? (
                  <>
                    <span className="zk-price-main">{usdText}</span>
                    <span className="zk-price-alt">{zecText}</span>
                  </>
                ) : (
                  <>
                    <span className="zk-price-main">{zecText}</span>
                    {usdText !== null && <span className="zk-price-alt">{usdText} per token</span>}
                  </>
                );
              })()
            ) : (
              '—'
            )}
          </strong>
          {live && live.trading === 'active' && <ProgressBar bps={live.progressBps} label="Bonding curve progress" />}
          <div className="zk-row zk-small">
            <span data-testid="market-state" data-lifecycle={lifecycle?.kind ?? ''} className={live?.trading === 'active' ? 'zk-pill zk-pill-live' : 'zk-pill'}>
              {live?.trading === 'active' ? `${formatBps(live.progressBps)} to graduation` : stateText}
            </span>
          </div>
        </div>
      </header>
    );
  }
  const nonOfficial = gate?.status === 'non-official' || (gate?.status === 'no-pool' && !isFreshLocalLaunch(mint));
  const unverified = gateError !== null || gate?.status === 'unavailable';
  return (
    <header className="zk-token-hero" style={{ gridTemplateColumns: 'minmax(0,1fr)' }}>
      <div>
      <h1 id="token-heading">
        Token <CopyAddress value={mint} />
      </h1>
      {nonOfficial ? (
        <Badge kind="non-official" testId="token-status">
          NOT A zkfun LAUNCH
        </Badge>
      ) : unverified ? (
        <Badge kind="unverified" testId="token-status">
          UNVERIFIED
        </Badge>
      ) : (
        <Badge kind="checking" testId="token-status">
          Checking official status…
        </Badge>
      )}
      {nonOfficial && (
        <p data-testid="token-nonofficial-note" style={{ marginTop: 10 }}>
          This mint did not pass zkfun's launch checks. zkfun shows no branding for it and offers no trading.
          {onChainMetadata && (
            <>
              {' '}Its own on-chain metadata claims the name “<bdi>{displayText(onChainMetadata.name)}</bdi>” and symbol “<bdi>{displayText(onChainMetadata.symbol)}</bdi>” (untrusted).
            </>
          )}
        </p>
      )}
      {unverified && (
        <>
          <p data-testid="token-unverified-note" style={{ marginTop: 10 }}>
            The launch checks could not run right now, for example because the RPC provider lacks this token's history or Arweave data is unreachable. This is not a
            verdict. zkfun offers no trading until the checks pass.
          </p>
          <details className="zk-small" data-testid="token-unverified-detail">
            <summary>Details</summary>
            <p>{gateError ?? (gate?.status === 'unavailable' ? gate.detail : '')}</p>
          </details>
        </>
      )}
      </div>
    </header>
  );
}

const HERO_LINK_LABELS: Readonly<Record<CreatorLinkKind, string>> = { website: 'Website', x: 'X', telegram: 'Telegram', discord: 'Discord', github: 'GitHub' };

export function HeroLink({ kind, href }: { kind: CreatorLinkKind; href: string }) {
  let url: URL | null = null;
  try {
    url = new URL(href);
  } catch {
    url = null;
  }
  if (url === null || url.protocol !== 'https:' || url.username !== '' || url.password !== '') return <span>{HERO_LINK_LABELS[kind]}</span>;
  const host = kind === 'website' ? creatorLinkDisplayHost(url.href) : null;
  return (
    <a href={url.href} title={url.href} target="_blank" rel="noopener noreferrer nofollow ugc" referrerPolicy="no-referrer" data-testid={`token-hero-link-${kind}`} data-host={host ?? undefined}>
      {HERO_LINK_LABELS[kind]}
      {host !== null && (
        <>
          {' · '}
          <span className="zk-hero-host">{host}</span>
        </>
      )}{' '}
      ↗
    </a>
  );
}

function SafeLabelLink({ href, label, testId }: { href: string; label: string; testId?: string }) {
  let url: URL | null = null;
  try {
    url = new URL(href);
  } catch {
    url = null;
  }
  if (url === null || url.protocol !== 'https:') return <span data-testid={testId}>{label}</span>;
  return (
    <a href={url.href} title={url.href} target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer" data-testid={testId}>
      {label}
    </a>
  );
}

type LaunchMetadataView = Readonly<{ description: string | null; message: string | null; links: readonly Readonly<{ kind: CreatorLinkKind; href: string }>[] }>;

async function loadLaunchMetadata(fetchData: ArweaveDataFetcher, metadata: LaunchRecord['metadata']): Promise<LaunchMetadataView | null> {
  const bytes = await fetchArweaveWithRetry(fetchData, metadata.metadataId, METADATA_MAX_BYTES, { accept: sha256Check(metadata.metadataSha256) });
  if (bytes === null || (await sha256Hex(bytes)) !== metadata.metadataSha256) return null;
  const json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as { description?: unknown; extensions?: Record<string, unknown> };
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.length > 0 && v.length <= max ? displayMultilineText(v) : null);
  const links: { kind: CreatorLinkKind; href: string }[] = [];
  for (const kind of ['website', 'x', 'telegram'] as const) {
    const raw = json.extensions?.[kind];
    if (typeof raw !== 'string') continue;
    const normalized = normalizeCreatorLink(kind, raw);
    if (normalized.ok && normalized.value !== null) links.push({ kind, href: normalized.value });
  }
  return { description: text(json.description, 500), message: text(json.extensions?.message, 280), links };
}

export function useLaunchMetadata(gate: OfficialTradeGate | null, services: DiscoveryServices) {
  return useAsync(gate ? gate.record.record.metadata.metadataId : null, () => loadLaunchMetadata(services.fetchData, gate!.record.record.metadata));
}

export function AboutCard({ description, message }: { description: string | null; message: string | null }) {
  if (!description && !message) return null;
  return (
    <section className="zk-about-card" data-testid="token-about" aria-labelledby="token-about-heading">
      <h2 id="token-about-heading">About</h2>
      {description && <p data-testid="token-about-description">{description}</p>}
      {message && (
        <>
          <h3 className="zk-metric-label">Creator message</h3>
          <p data-testid="token-about-message">{message}</p>
        </>
      )}
    </section>
  );
}

export function LaunchTermsPanel({ gate, metadata }: { gate: OfficialTradeGate; metadata: ReturnType<typeof useLaunchMetadata> }) {
  const md = metadata.value;
  return (
    <FoldCard testId="token-terms" headingId="terms-heading" title="Terms and fees" hint="1.25% trading fee · 0 creator allocation · 0.50% after graduation">
      <div className="zk-metrics">
        <Metric label="Creator allocation" value="0" hint="No vesting · no bundled buy" tone="good" />
        <Metric label="Trading fee" value="1.25%" hint="0.70% zkfun · 0.30% creator · 0.25% Meteora" />
        <Metric label="Launch fee" value="0.001 ZEC" hint="Paid in the launch transaction" />
        <Metric label="After graduation" value="0.50%" hint="Creator ~0.32% · zkfun ~0.08% · Meteora ~0.10% · locked liquidity · no graduation fee" />
        <Metric label="Supply" value="1B" hint="6 decimals · mint and freeze authority revoked" />
        <Metric label="Network fees" value="SOL" hint="Paid to Solana, not zkfun" />
      </div>
      {md && (md.description || md.message || md.links.length > 0) && (
        <div style={{ marginTop: 16 }}>
          <h3>From the launch (permanent)</h3>
          {md.description && <p>{md.description}</p>}
          {md.message && <p className="zk-muted">“{md.message}”</p>}
          {md.links.length > 0 && (
            <ul>
              {md.links.map((l) => (
                <li key={l.kind}>
                  {l.kind}: <SafeExternalLink href={l.href} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {metadata.status === 'done' && md === null && <p className="zk-small zk-muted">Launch-time metadata bytes could not be read or did not match the record.</p>}
    </FoldCard>
  );
}

export function PermanentRecord({ gate }: { gate: OfficialTradeGate }) {
  const r = gate.record.record;
  const oracle = r.oracle;
  const price =
    oracle.selection.status !== 'fallback'
      ? `$${formatUsd(orcaSqrtPriceToRational(BigInt(oracle.update.postSqrtPrice), WRAPPED_ZEC_DECIMALS, USDC_DECIMALS))} per ZEC (Orca ZEC/USDC pool, last trade)`
      : 'Not used: the oracle fallback selected the 20 ZEC config, and no USD price is recorded';
  return (
    <Collapsible title="Permanent launch record" testId="permanent-record">
      <p className="zk-small zk-muted">From the permanent launch record, checked against Solana and Arweave. These facts can never be changed.</p>
      <KeyValues
        testId="token-facts"
        items={[
          ['Name', displayText(r.metadata.name)],
          ['Symbol', displayText(r.metadata.symbol)],
          ['Mint', <AddressText full value={gate.baseMint} testId="fact-mint" />],
          ['Creator wallet (public)', <AddressText full value={gate.creator} testId="fact-creator" />],
          [
            'Official status',
            <span>
              Verified zkfun launch: the creator approved this record in the launch itself, checked in this browser (<a href="#/docs/verification">what this means</a>)
            </span>,
          ],
          ['Launch transaction', <code data-testid="fact-launch-tx">{gate.creation.signature}</code>],
          ['Launched', <span data-testid="fact-launch-time">{`${formatUtc(gate.creation.blockTime)}, slot ${gate.creation.slot}`}</span>],
          ['Bonding threshold', <span data-testid="fact-threshold">{formatZecAtoms(gate.thresholdAtoms)} wrapped ZEC, fixed for this pool</span>],
          ['Bonding config', <AddressText full value={gate.config} />],
          ['Pool', <AddressText full value={gate.pool} testId="fact-pool" />],
          ['Launch-time ZEC reference price', <span data-testid="fact-zec-price">{price}</span>],
          [
            'Oracle',
            <span data-testid="fact-oracle">
              {oracleStatusWords(oracle.selection.status)}
              {oracle.selection.reason ? ` (${oracle.selection.reason})` : ''} — Orca ZEC/USDC pool (last trade), finalized context slot {oracle.contextSlot}
            </span>,
          ],
          ['Launch fee', '0.001 wrapped ZEC, paid in the launch transaction'],
          ['Economics', 'Supply 1,000,000,000 (6 decimals); creator allocation 0; no vesting; trading fee 1.25% (0.70% zkfun, 0.30% creator, 0.25% Meteora)'],
        ]}
      />
    </Collapsible>
  );
}

export function LaunchEvidence({ gate, environment, services }: { gate: OfficialTradeGate; environment: AppEnvironment; services: DiscoveryServices }) {
  const r = gate.record.record;
  const bytes = useMemo(() => serializeLaunchRecordEnvelope(gate.record), [gate]);
  const evidence = useAsync(gate.recordSha256, async () => {
    const sha256 = await sha256Hex(bytes);
    const found = await discoverLaunchRecords(services, { baseMint: gate.baseMint, sort: 'HEIGHT_ASC', maxPages: 1, maxFetches: 20 }).catch(() => null);
    return { sha256, ids: found?.accepted.find((a) => a.sha256 === sha256)?.ids ?? null };
  });
  const gateway = environment.turboEndpoints.gatewayUrl.replace(/\/+$/, '');
  const pretty = useMemo(() => JSON.stringify(JSON.parse(new TextDecoder().decode(bytes)), null, 2), [bytes]);
  const o = r.oracle;
  return (
    <Collapsible title="Technical verification evidence" testId="evidence-section">
      <section aria-label="Verification evidence" data-testid="token-evidence">
        <p className="zk-small zk-muted">
          Checked in this browser: the record hash inside the launch transaction, pinned policy manifest and cluster, the exact creation-transaction instructions, settled launch fee,
          creator-zero token balances, oracle replay and threshold, pool/config economics, fixed supply with revoked authorities, immutable metadata, and Arweave bytes.
        </p>
        <KeyValues
          items={[
            ['Launch record fingerprint (SHA-256)', <code data-testid="evidence-record-sha256">{evidence.value?.sha256 ?? '…'}</code>],
            [
              'Launch record on Arweave',
              evidence.value?.ids && evidence.value.ids.length > 0 ? (
                <ul style={{ margin: 0 }} data-testid="evidence-record-ids">
                  {evidence.value.ids.map((id) => (
                    <li key={id} className="zk-arweave-id">
                      <code data-testid="evidence-record-id">{id}</code> <CopyButton value={id} label="Copy" describedAs="Copy Arweave id" testId="evidence-record-id-copy" />{' '}
                      <SafeExternalLink href={`${gateway}/${id}`} />
                    </li>
                  ))}
                </ul>
              ) : evidence.status === 'loading' ? (
                '…'
              ) : (
                'Still being listed by the Arweave index (the verified record is shown below)'
              ),
            ],
            ['Record hash (approved inside the launch transaction)', <code data-testid="evidence-record-hash">{gate.recordSha256}</code>],
            ['Launch policy fingerprint (SHA-256)', <code data-testid="evidence-policy">{r.policy.sha256}</code>],
            ['Launch policy Arweave id', r.policy.arweaveId ?? 'none'],
            ['Cluster genesis hash', <code>{r.cluster.genesisHash}</code>],
            ['Token metadata', <span><code>{r.metadata.metadataId}</code> <CopyButton value={r.metadata.metadataId} label="Copy" describedAs="Copy Arweave id" /> (SHA-256 <code>{r.metadata.metadataSha256}</code>)</span>],
            ['Token image', <span><code>{r.metadata.imageId}</code> ({r.metadata.imageType}, SHA-256 <code>{r.metadata.imageSha256}</code>)</span>],
            [
              'Launch fee evidence',
              <span data-testid="evidence-fee">
                {r.launchFee.amountAtoms} raw wrapped ZEC to <code>{r.launchFee.recipientTokenAccount}</code> (owner <code>{r.launchFee.recipient}</code>) in transaction{' '}
                <code>{gate.creation.signature}</code>
              </span>,
            ],
            [
              'Oracle evidence',
              <span>
                selection {o.selection.status}, threshold {formatZecAtoms(BigInt(o.selection.thresholdAtoms))} ZEC; context slot {o.contextSlot}
                {`; last trade ${o.update.signature} (slot ${o.update.slot})`}
              </span>,
            ],
          ]}
        />
        <details>
          <summary>Exact stored launch record</summary>
          <pre data-testid="evidence-raw">{pretty}</pre>
        </details>
      </section>
    </Collapsible>
  );
}
