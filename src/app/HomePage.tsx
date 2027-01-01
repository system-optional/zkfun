import { BoostedStrip, useBoostFeed } from './boosts';
import { oracleStatusWords } from './PolicyInfo';
import type { AppEnvironment } from './environment';
import { TokenCard, useOfficialListings } from './ListingPages';
import { useNetworkChecks } from './network-checks';
import { faqAnswer } from './InfoPages';
import { Badge, FaqAccordion, NoteOrnament } from './ui';
import { useDisplayCurrency } from './zec-usd';

export function NetworkStatus({ environment }: { environment: AppEnvironment }) {
  const { check } = useNetworkChecks(environment);
  const okCount =
    check === null ? 0 : [check.zecMintOk, check.oracleStatus === 'healthy', check.dammConfigOk, environment.policy !== null].filter(Boolean).length;
  return (
    <div className="zk-footer-checks" aria-label="Network status" data-testid="network-checks">
      <div className="zk-status-line zk-small zk-muted">
        <span>
          Checked in your browser:
        </span>
        {check === null ? (
          <span>reading chain state…</span>
        ) : (
          <>
            <span className="zk-checks-full">
              <Badge kind={check.zecMintOk ? 'official' : 'unverified'}>wrapped ZEC {check.zecMintOk ? 'verified' : 'not verified'}</Badge>
              <Badge kind={check.oracleStatus === 'healthy' ? 'official' : 'unavailable'}>
                ZEC/USD oracle {oracleStatusWords(check.oracleStatus)}
              </Badge>
              <Badge kind={check.dammConfigOk ? 'official' : 'unverified'}>graduation pool {check.dammConfigOk ? 'verified' : 'not verified'}</Badge>
              <Badge kind={environment.policy === null ? 'unavailable' : 'official'}>launch policy {environment.policy === null ? 'not published yet' : 'pinned'}</Badge>
            </span>
            <span className="zk-checks-compact" data-ok={okCount === 4 ? 'true' : 'false'}>
              {okCount} of 4 OK
            </span>
          </>
        )}
        <a href="#/network" className="zk-checks-details">Details</a>
      </div>
    </div>
  );
}

export const HIGHLIGHTS: readonly (readonly [string, string])[] = [
  ['No User Database', 'zkfun was built without accounts, profiles or a history of what you browse, hold or trade.'],
  ['No Identity Gatekeepers', 'No Google, Apple, email or social login. No ID document, selfie or zkfun age check.'],
  ['No Tracking or Ad Business', 'Instead of harvesting data to build profiles or sell ads, zkfun charges transparent product fees.'],
  ['No Location Blocking', 'zkfun does not check where you are or block anyone by country.'],
];

export const HOME_TERMS: readonly (readonly [string, string])[] = [
  ['No platform token', 'zkfun has no token of its own.'],
  ['No token taxes', 'No snipe-decay tricks. Every trade pays the same fixed fee.'],
  ['No points', 'No points system or engagement rewards.'],
  ['No paid ranking', 'Boosts are labelled and never change the organic order.'],
];

const LIFECYCLE: readonly (readonly [string, string])[] = [
  ['Launch', 'Name, symbol and image, signed from your wallet.'],
  ['Bond', 'Anyone trades on a public bonding curve.'],
  ['Graduate', 'At its threshold the pool migrates to Meteora.'],
  ['Trade · Earn', 'Liquidity stays locked; the creator keeps earning from every trade.'],
];

export const HOME_FAQ: readonly (readonly [string, string])[] = [
  ['Do I need an account to log in?', 'No. Connect a Solana wallet and you are in.'],
  ['What does zkfun collect?', 'Nothing about you. zkfun does not record what you browse, hold or trade.'],
  ['Does zkfun track me?', 'No. There are no analytics, ad networks or tracking cookies. Details: Privacy page.'],
  [
    'Why ZEC?',
    'On Zcash you choose shielded or transparent ZEC. On Solana, wrapped ZEC and every zkfun trade are public. More: Docs → Why ZEC.',
  ],
  [
    'Does zkfun ask for ID, age verification or location?',
    'No. It never asks who you are or where you are, and it does not block anyone by location.',
  ],
  ['What is public?', 'Everything on Solana: wallet addresses, balances, launches and trades. zkfun only shows that public data. What else can see you: Privacy page.'],
  ['Does zkfun hold my funds?', 'No. Your wallet keeps them, and you sign every action.'],
  [
    'How is zkfun different?',
    'It is a Web3 launchpad with the Web2 data-harvesting machine removed: no accounts, profiles, ads or tracking, and no user database.',
  ],
  ['Is there a zkfun token?', 'No. zkfun has no platform token.'],
  [
    'What is the Boosted token?',
    'Optional, clearly labelled paid placement. It never changes the organic ranking. Details: Docs → Boosting.',
  ],
];

function LiveTokens({ environment }: { environment: AppEnvironment }) {
  const { state, listings, services } = useOfficialListings(environment, undefined, environment.policy !== null);
  const boostFeed = useBoostFeed(environment);
  const currency = useDisplayCurrency(environment);
  if (environment.policy === null) return null;
  const live = listings.filter((l) => l.market?.trading === 'active').slice(0, 4);
  const boosted = <BoostedStrip environment={environment} feed={boostFeed} listings={listings} services={services} surface="home" unit={currency.unit} usdPerZec={currency.rate} />;
  if (state.value && live.length === 0) return boosted;
  return (
    <section className="zk-section" aria-labelledby="home-live-heading">
      {boosted}
      <div className="zk-section-head zk-section-head-center">
        <h2 id="home-live-heading">On the curve now</h2>
      </div>
      {live.length === 0 ? (
        <p className="zk-muted">Verifying the newest launches…</p>
      ) : (
        <div className="zk-token-grid" data-testid="home-live" data-unit={currency.rate !== null ? 'usd' : 'zec'}>
          {live.map((l) => (
            <TokenCard key={l.mint} listing={l} services={services} unit={currency.unit} usdPerZec={currency.rate} />
          ))}
        </div>
      )}
      <p className="zk-more" style={{ marginTop: 14 }}>
        <a href="#/terminal" data-testid="home-live-terminal">Open Terminal →</a>
      </p>
      {currency.reader}
      {currency.unit === 'usd' && currency.rate === null && live.length > 0 && (
        <p className="zk-small zk-muted" data-testid="home-usd-unavailable">
          USD unavailable: {currency.note || 'reading the reference…'}
        </p>
      )}
    </section>
  );
}

function Faq() {
  return (
    <section className="zk-section zk-home-faq" aria-labelledby="home-faq-heading" data-testid="home-faq">
      <h2 id="home-faq-heading" className="zk-home-faq-title">
        Quick FAQ
      </h2>
      <FaqAccordion
        items={HOME_FAQ.map(([q, a]) => [q, faqAnswer(a)] as const)}
        testId="home-faq-list"
        actions={
          <>
            <a href="#/faq" data-testid="home-faq-more">
              More questions
            </a>
            <a href="#/privacy" data-testid="home-faq-privacy">
              Privacy facts
            </a>
          </>
        }
      />
    </section>
  );
}

function ZecNote() {
  return (
    <div className="zk-zec-line" data-testid="home-zec">
      <p>Every zkfun pool trades against wrapped ZEC: shielded or transparent on Zcash, public on Solana.</p>
      <a href="#/docs/zec" data-testid="home-zec-more">More on ZEC →</a>
    </div>
  );
}

function Terms() {
  return (
    <section className="zk-section" aria-labelledby="home-terms-heading" data-testid="home-terms">
      <div className="zk-section-head zk-section-head-center">
        <h2 id="home-terms-heading">No platform gimmicks</h2>
      </div>
      <dl className="zk-terms">
        {HOME_TERMS.map(([value, text]) => (
          <div key={value}>
            <dt>{value}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      <p className="zk-more" style={{ marginTop: 14 }}>
        <a href="#/docs/fees" data-testid="home-terms-all">See all fees →</a>
      </p>
    </section>
  );
}

export function HomePage({ environment }: { environment: AppEnvironment }) {
  return (
    <div data-testid="home">
      <section className="zk-hero" aria-labelledby="home-headline">
        <h1 id="home-headline" data-testid="home-headline">
          <span className="zk-hero-line">Launch Meme Coins</span> <span className="zk-hero-line">Not Your Identity</span>
        </h1>
        <p className="zk-hero-sub" data-testid="home-wallet-only">
          A Web3 launchpad with the Web2 data-harvesting machine removed: no accounts, no profiles, no ads, no tracking.
        </p>
        <div className="zk-actions">
          <a className="zk-btn zk-btn-primary" href="#/terminal" data-testid="home-explore">
            Explore Tokens
          </a>
          <a className="zk-btn zk-btn-primary" href="#/launch" data-testid="home-launch">
            Launch a Token
          </a>
        </div>
        <a className="zk-paper-link" href="#/papers/zkfun-experiment" data-testid="home-paper">
          The zkfun experiment →
        </a>
      </section>

      <section className="zk-section" aria-labelledby="home-why-heading" data-testid="home-why">
        <div className="zk-section-head zk-section-head-center">
          <h2 id="home-why-heading">Built without the identity and tracking layer</h2>
        </div>
        <div className="zk-highlights" data-testid="home-privacy">
          {HIGHLIGHTS.map(([title, text]) => (
            <article key={title} className="zk-highlight">
              <NoteOrnament testId="home-highlight-mark" />
              <h3>{title}</h3>
              <p>{text}</p>
            </article>
          ))}
        </div>
        <ZecNote />
      </section>

      <section className="zk-section" aria-labelledby="home-lifecycle-heading" data-testid="home-lifecycle">
        <div className="zk-section-head zk-section-head-center">
          <h2 id="home-lifecycle-heading">How zkfun works</h2>
        </div>
        <ol className="zk-lifecycle">
          {LIFECYCLE.map(([title, text]) => (
            <li key={title}>
              <strong>{title}</strong>
              <span>{text}</span>
            </li>
          ))}
        </ol>
      </section>

      <Terms />

      <LiveTokens environment={environment} />

      <Faq />

    </div>
  );
}
