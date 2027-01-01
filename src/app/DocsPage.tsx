import type { ReactNode } from 'react';

import type { AppEnvironment } from './environment';
import { FEES } from './fees';
import { OracleStatusExplainer, ThresholdPolicyTable } from './PolicyInfo';
import { DOCS_SECTIONS, type DocsSection } from './route';
import { FONT_LICENSES } from './theme';
import { Collapsible } from './ui';
import { MAX_CACHED_FACTS } from '../discovery/verification-cache';
import { boostAvailable, formatDuration, formatSol } from '../boost/config';
import { PapersList } from './PapersPage';
import { RESEARCH_REPO_URL, PAPERS_WHERE_NOTE } from './papers';
import { ESTIMATED_LAUNCH_RENT_LAMPORTS, LAUNCH_NETWORK_FEE_ESTIMATE_LAMPORTS, METAPLEX_METADATA_FEE_LAMPORTS } from '../launch/cost';

const TITLES: Readonly<Record<DocsSection, string>> = {
  start: 'What is zkfun?',
  wallets: 'Wallets',
  mobile: 'Phones and mobile wallets',
  android: 'Android app',
  launching: 'Launching and costs',
  trading: 'Trading and the bonding curve',
  graduation: 'Graduation and locked liquidity',
  ownership: 'Creator ownership and fee rights',
  fees: 'Fees',
  positions: 'Positions, earnings and claims',
  terminal: 'Terminal, charts and history',
  boosting: 'Boosting (paid placement)',
  verification: 'Verification',
  rpc: 'RPC providers',
  privacy: 'Privacy and data',
  zec: 'Why ZEC',
  risks: 'Limits and risks',
  troubleshooting: 'Troubleshooting',
  faq: 'FAQ',
  architecture: 'How zkfun is built',
  developers: 'Developers',
  papers: 'The zkfun experiment',
};

const sectionHref = (s: DocsSection) => (s === 'faq' ? '#/faq' : `#/docs/${s}`);
export const DOCS_GROUPS: readonly (readonly [string, readonly DocsSection[]])[] = [
  ['Start here', ['start', 'wallets', 'mobile', 'android']],
  ['Using zkfun', ['launching', 'trading', 'graduation', 'ownership', 'fees', 'positions', 'terminal', 'boosting']],
  ['Trust and data', ['verification', 'rpc', 'privacy', 'zec', 'risks']],
  ['Help', ['troubleshooting', 'faq']],
  ['Background', ['architecture', 'developers', 'papers']],
];

function solAbout(lamports: bigint): string {
  const v = Number(lamports) / 1e9;
  return `${v.toFixed(v >= 0.001 ? 4 : 5).replace(/0+$/, '').replace(/\.$/, '')} SOL`;
}

function Body({ section, environment }: { section: DocsSection; environment: AppEnvironment }): ReactNode {
  const relay = environment.endpoints.some((e) => e.kind === 'relay');
  switch (section) {
    case 'start':
      return (
        <>
          <p>
            zkfun is a Solana meme-coin launchpad. Anyone can launch a token; it trades against wrapped ZEC on a public Meteora bonding curve, and when the curve fills it
            graduates to a Meteora pool whose liquidity is locked forever. You use it with your own wallet: there is no zkfun account.
          </p>
          <h3>Why zkfun</h3>
          <p data-testid="docs-why">
            Most platforms ask for an account and learn from what you do. zkfun is an experiment in leaving that out. It earns from published product fees and optional, clearly labelled Boosts. What it
            cannot remove is stated just as plainly: Solana activity is public, and the providers your browser talks to see its requests.{' '}
            <a href="#/docs/papers">The zkfun experiment</a> has the full reasoning.
          </p>
          <h3>First steps</h3>
          <ul>
            <li>Browse without anything: open the <a href="#/terminal">Terminal</a>.</li>
            <li>
              To trade or launch, install a Solana wallet that supports the Wallet Standard and press <strong>Connect wallet</strong> (see <a href="#/docs/wallets">Wallets</a>). No
              zkfun account exists.
            </li>
            <li>You need SOL for network fees, and wrapped ZEC to buy or to pay the launch fee (explained next).</li>
            <li>Every token page shows its checks; <a href="#/verify">Verify</a> repeats them for any mint.</li>
          </ul>
          <h3>What is wrapped ZEC?</h3>
          <p data-testid="docs-wrapped-zec">
            Wrapped ZEC is Zcash’s coin (ZEC) shown as a token on Solana. Every zkfun launch is priced in one fixed wrapped ZEC token. zkfun has no bridge or on-ramp: you
            get wrapped ZEC with a swap on a Solana exchange, outside zkfun. Why ZEC, and the risks wrapped ZEC carries: <a href="#/docs/zec">Why ZEC</a>.
          </p>
          <h3>The life of a token</h3>
          <ol>
            <li><strong>Launch:</strong> a creator approves one transaction that creates the token and its bonding curve. The creator starts with zero tokens.</li>
            <li><strong>Bonding curve:</strong> anyone buys and sells; the price rises as wrapped ZEC flows in and falls as it flows out.</li>
            <li><strong>Graduation:</strong> when the curve holds its threshold of wrapped ZEC, the pool moves once to Meteora’s standard pool (DAMM v2) and its liquidity is locked forever.</li>
            <li><strong>After graduation:</strong> trading continues on the same token page; the fee-right holders keep earning from every trade.</li>
          </ol>
        </>
      );
    case 'launching':
      return (
        <>
          <h3>How to launch a token</h3>
          <ol data-testid="docs-launch-steps">
            <li>Connect a wallet (see <a href="#/docs/wallets">Wallets</a>) and open <a href="#/launch">Launch</a>. You need SOL and at least 0.001 wrapped ZEC.</li>
            <li>
              Under <strong>1 · Your token</strong> choose an image (PNG, JPEG, WebP or GIF) and fill in the name and symbol. The description is optional. These are
              permanent.
            </li>
            <li>Under <strong>2 · Creator links and message</strong> you can add a message and website, X and Telegram links. All are optional.</li>
            <li>
              Under <strong>3 · Launch</strong> press <strong>Launch token</strong>. The button is ready once the wallet is connected and the name, symbol and picture are
              valid.
            </li>
            <li>
              Your wallet opens <strong>once</strong>. That one approval is the whole launch: it creates the token and its curve, pays the launch fee, and also proves the
              token’s details, because a fingerprint of them is inside the launch transaction. The Launch page shows the exact costs before you press the button.
            </li>
            <li>
              Nothing is published until you approve, and <strong>cancelling in the wallet publishes nothing and costs nothing</strong>. After you approve, zkfun stores the
              picture, the details and the launch record, and only when all three are safely stored does it send the launch.
            </li>
            <li>
              Your token page opens as soon as Solana confirms the launch. Trading opens when Solana finalizes it, about 10 seconds later.
            </li>
          </ol>
          <p data-testid="docs-launch-failure">
            If something stops the launch, the message says what happened and whether anything was paid. A launch that was stopped before it was sent costs nothing, and a
            launch that was already sent is never sent twice. The 0.001 ZEC launch fee is paid inside the launch transaction, so it is only taken if the launch itself lands.
            Some wallets add their own safety checks to the transaction; zkfun accepts those and only those, and refuses anything else.
          </p>
          <h3>What is fixed at launch</h3>
          <ul>
            <li>Name, symbol, image and description are permanent. They are stored on Arweave and the token's metadata is immutable.</li>
            <li>
              The creator message and the website, X and Telegram links set at launch are stored permanently too. Later the creator wallet can publish signed revisions of the
              links and message; nothing is overwritten and every revision stays visible.
            </li>
            <li>Name and symbol limits are 32 and 10 bytes of text: plain letters and digits count one each, emoji and accented letters 2–4.</li>
            <li>Supply is fixed at 1,000,000,000 (6 decimals). Mint and freeze authority are revoked. The creator gets 0 tokens and cannot add a buy inside the launch.</li>
            <li>The graduation threshold is chosen automatically from the ZEC price in the Orca ZEC/USDC pool at launch and never changes for that token.</li>
            <li>
              Your image is resized to at most 512 px and compressed in your browser to 100 KB or less; only that version is stored. Animated GIFs are stored as a still
              image. A picture that cannot be made that small is refused with a message, before anything is sent to your wallet.
            </li>
          </ul>
          <h3>Launch costs</h3>
          <p>The Launch page shows every cost before you press the button. Amounts you pay are shown in ZEC and SOL, never converted.</p>
          <div className="zk-table-wrap">
            <table data-testid="docs-launch-costs">
              <tbody>
                <tr>
                  <th scope="row">zkfun launch fee</th>
                  <td>{FEES.launch} (wrapped ZEC), paid inside the launch transaction to the fixed zkfun wallet named in the launch policy. The only part that goes to zkfun.</td>
                </tr>
                <tr>
                  <th scope="row">Solana network fee</th>
                  <td>A small SOL fee for the transaction itself</td>
                </tr>
                <tr>
                  <th scope="row">Account deposit</th>
                  <td>
                    What Solana calls rent, for the five accounts a launch creates: about {solAbout(ESTIMATED_LAUNCH_RENT_LAMPORTS)} at today’s rate. It stays in those accounts for the token’s life.
                  </td>
                </tr>
                <tr>
                  <th scope="row">Metaplex metadata fee</th>
                  <td>0.01 SOL, a Metaplex protocol fee charged on every token whose metadata is created through Metaplex; not refundable and not paid to zkfun</td>
                </tr>
                <tr>
                  <th scope="row">Picture and details storage</th>
                  <td>Free for items this small today. It is stored permanently before your launch is sent.</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p>
            Together the SOL costs are about {solAbout(LAUNCH_NETWORK_FEE_ESTIMATE_LAMPORTS + ESTIMATED_LAUNCH_RENT_LAMPORTS + METAPLEX_METADATA_FEE_LAMPORTS)}. They are shown as an estimate until the exact amounts come from simulating your transaction. Uploads to Arweave are
            public and permanent from the moment they are made.
          </p>
          <Collapsible title="Graduation threshold table (14 approved configs)" testId="threshold-policy">
            <ThresholdPolicyTable testId="threshold-table" />
          </Collapsible>
          <Collapsible title="Oracle status: healthy, older price still used, fallback" testId="oracle-status-help">
            <OracleStatusExplainer />
          </Collapsible>
        </>
      );
    case 'trading':
      return (
        <>
          <h3>The bonding curve</h3>
          <ul>
            <li>
              A new token starts on a Meteora Dynamic Bonding Curve: a pool that sells the token for wrapped ZEC at a price set by a formula. Buying adds wrapped ZEC and moves
              the price up; selling takes wrapped ZEC out and moves it down. There is no order book and no separate seller.
            </li>
            <li>About 80% of the supply is sold along the curve. The remaining 20% is kept for the graduated pool.</li>
          </ul>
          <h3>How to buy or sell</h3>
          <ol data-testid="docs-trade-steps">
            <li>Open the token’s page and connect your wallet. The Trade box is on that page. After graduation it is the same box, trading the graduated pool.</li>
            <li>Choose <strong>Buy</strong> (spends wrapped ZEC, receives the token) or <strong>Sell</strong> (spends the token, receives wrapped ZEC).</li>
            <li>Type an amount or use a shortcut: preset ZEC amounts when buying; 25%, 50%, 75% or MAX of your balance when selling.</li>
            <li>An <strong>Estimate</strong> appears: what you should receive, the fee, the price impact and the minimum you will accept. Press <strong>Review buy</strong> or <strong>Review sell</strong>.</li>
            <li>zkfun simulates the exact transaction and shows it. Nothing is signed yet. <strong>Back / edit trade</strong> or <strong>Cancel</strong> leaves without signing.</li>
            <li>Press <strong>Sign and buy</strong> or <strong>Sign and sell</strong>, approve in your wallet, and wait. zkfun shows the result once Solana has finalized it. If it fails, see <a href="#/docs/troubleshooting">Troubleshooting</a>.</li>
          </ol>
          <h3>Slippage, FDV and progress</h3>
          <ul data-testid="docs-trade-terms">
            <li>
              <strong>Slippage</strong> is how much worse than the estimate you accept if the price moves before your trade lands. The default is 1% (presets 0.5%, 1%, 3%,
              5%, or a custom value). The transaction itself fails if you would receive less than the minimum, so you never get a worse price than the one you accepted. A
              custom value above 10% needs you to tick a confirmation.
            </li>
            <li><strong>FDV</strong> (fully diluted value) is the price times the fixed supply of 1,000,000,000 tokens. It is a size reference.</li>
            <li><strong>Progress</strong> is the wrapped ZEC in the curve’s reserve as a share of the token’s graduation threshold; at 100% the token graduates.</li>
          </ul>
          <h3>What zkfun checks</h3>
          <ul>
            <li>zkfun checks the exact transaction your wallet returns and refuses to send a changed one; see <a href="#/docs/wallets">Wallets</a>.</li>
            <li>After graduation zkfun verifies the token’s official Meteora pool (DAMM v2) on Solana and trades it on-site with the same simulated review. Meteora’s pool page stays linked as an option.</li>
            <li>Bots and other tools can trade the same public pools directly (see <a href="#/docs/developers">Developers</a>). Fees: <a href="#/docs/fees">Fees</a>.</li>
          </ul>
        </>
      );
    case 'graduation':
      return (
        <>
          <ul>
            <li>When the curve's reserve reaches the token's threshold, bonding-curve trading closes and the pool migrates once to Meteora DAMM v2.</li>
            <li>Migration is normally done automatically by Meteora's keepers within seconds to minutes. It is also permissionless: anyone can complete it, and the caller receives nothing.</li>
            <li>zkfun charges no graduation fee; what Meteora deducts is on <a href="#/docs/fees">Fees</a>.</li>
            <li>A token page watching the pool switches to the graduated market by itself, and the chart marks the moment of graduation.</li>
          </ul>
          <h3>DAMM v2</h3>
          <p>
            DAMM v2 is Meteora’s standard pool for two tokens (here the token and wrapped ZEC). After graduation the token trades there like on any public pool, through zkfun
            or any other app that supports it. The trading fee is on <a href="#/docs/fees">Fees</a>.
          </p>
          <h3>The liquidity lock</h3>
          <ul>
            <li>The migrated liquidity is permanently locked. Meteora's rounding can leave at most one raw liquidity unit outside the lock counter; it withdraws nothing.</li>
            <li>Nobody can withdraw the locked liquidity: not the creator, not a fee-right holder, not zkfun. There is no rug-pull path through the pool’s principal.</li>
            <li>Claiming fees does not unlock anything. Fee rights pay out trading fees only.</li>
            <li>The creator and zkfun earn the pool’s trading fees through permanent fee rights, not through withdrawable liquidity. Who holds them: <a href="#/docs/ownership">Creator ownership and fee rights</a>.</li>
          </ul>
          <p>
            A locked pool does not make a token valuable or safe: the price can still fall to almost nothing if holders sell. See <a href="#/docs/risks">Limits and risks</a>.
          </p>
        </>
      );
    case 'ownership':
      return (
        <>
          <p data-testid="docs-ownership-intro">
            On many launchpads “the creator” is one fixed wallet that earns a token’s fees forever. On zkfun three different things are involved, and two of them can change
            hands. Knowing which is which tells you who earns what.
          </p>
          <div className="zk-table-wrap">
            <table data-testid="docs-ownership-table">
              <thead>
                <tr>
                  <th scope="col">What</th>
                  <th scope="col">Who holds it</th>
                  <th scope="col">What it earns or allows</th>
                  <th scope="col">Can it move?</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Launch creator</th>
                  <td>The wallet that approved the launch</td>
                  <td>Shown on the token page; the only wallet that can publish new link and message revisions</td>
                  <td>No. It is a permanent fact of the launch.</td>
                </tr>
                <tr>
                  <th scope="row">Bonding-curve creator role</th>
                  <td>The launch creator at first</td>
                  <td>The creator’s share of every bonding-curve trade, including fees not yet claimed</td>
                  <td>Yes. The current holder can hand it to another wallet with Meteora’s own tools; the fees follow the role.</td>
                </tr>
                <tr>
                  <th scope="row">Creator fee right (after graduation)</th>
                  <td>Whoever held the bonding-curve role at graduation, then whoever holds the NFT</td>
                  <td>The creator’s share of every trade in the graduated pool, forever</td>
                  <td>Yes. It is an NFT and can be transferred like any NFT.</td>
                </tr>
              </tbody>
            </table>
          </div>
          <h3>Before graduation</h3>
          <ul>
            <li>The creator’s share of each bonding-curve trade (the numbers are on <a href="#/docs/fees">Fees</a>) goes to whoever holds the bonding-curve creator role, who claims it on <a href="#/positions">Positions → Earnings</a>.</li>
          </ul>
          <h3>At graduation</h3>
          <ul>
            <li>
              Meteora’s migration creates two permanently locked positions in the new pool and gives each a position NFT: the creator fee right (80% of the pool’s trading fees) to
              whoever holds the bonding-curve creator role at that moment, and zkfun’s fee right (20%) to zkfun’s fee-claimer wallet.
            </li>
            <li>Bonding-curve fees earned before graduation stay with the bonding-curve creator role and can still be claimed after graduation.</li>
          </ul>
          <h3>After graduation</h3>
          <ul data-testid="docs-ownership-after">
            <li>The current holder of the creator fee-right NFT is the one who claims its fees. zkfun always reads the current holder from Solana.</li>
            <li>
              Transferring the fee-right NFT moves only the post-graduation fees still to come and any not yet claimed. It does <strong>not</strong> move bonding-curve fees from
              before graduation; those stay with the bonding-curve creator role.
            </li>
            <li>zkfun’s own fee right is a separate position. Transferring the creator’s NFT never affects it, and zkfun cannot take the creator’s share.</li>
            <li>The liquidity under both positions stays locked forever. Holding or claiming a fee right never gives access to it.</li>
            <li>If a fee right was transferred to your wallet, Positions → Earnings lists it as “transferred to you”. If you transferred yours away, it shows who holds it now.</li>
          </ul>
          <h3>Send fee right</h3>
          <p data-testid="docs-send-fee-right-intro">
            <strong>Send fee right</strong> moves the creator fee-right NFT from your wallet to another. It is on <a href="#/positions">Positions → Earnings</a>. A row shows
            <strong> Send</strong> only for a creator fee right of a graduated zkfun launch that your wallet holds now. zkfun’s own 20% position and bonding-curve fees never
            get one.
          </p>
          <ol data-testid="docs-send-fee-right-steps">
            <li>Press <strong>Send</strong> on the row, then type or paste the destination wallet address. zkfun never fills it in for you. Press <strong>Review</strong>.</li>
            <li>
              zkfun checks the chain and shows what moves (the right to claim all future fees and the fees earned but not yet claimed, which the new holder gets), what stays
              (the locked liquidity, zkfun’s 20% and your bonding-curve fees from before graduation), the full destination address and the network cost. If the destination has no token account for it yet, you pay a deposit to open one.
            </li>
            <li>If there are unclaimed fees, zkfun recommends claiming them first, because after the send only the new holder can.</li>
            <li>Tick <strong>I checked the address</strong>, press <strong>Send fee right</strong> and approve in your wallet. zkfun waits for finalization and shows the result.</li>
          </ol>
          <p className="zk-small zk-muted">zkfun cannot undo a send. Only the new holder can send it on or back, so a wrong address loses the fee right. A send that is not final yet cannot be repeated.</p>
        </>
      );
    case 'fees':
      return (
        <>
          <h3>Cost of a launch</h3>
          <p data-testid="docs-fees-launch">
            zkfun’s own launch fee is {FEES.launch}, paid in wrapped ZEC. Everything else a launch costs (the Solana network fee, account deposits, Metaplex’s metadata fee and
            Arweave storage) is paid to Solana, Metaplex or Arweave, not to zkfun. The amounts, with an estimated total, are in
            <a href="#/docs/launching"> Launching and costs</a>. Boosts are optional and are not a trading fee: <a href="#/docs/boosting">Boosting</a>.
          </p>
          <h3>Trading fees</h3>
          <div className="zk-table-wrap">
            <table data-testid="docs-fees-trading">
              <thead>
                <tr>
                  <th scope="col"></th>
                  <th scope="col">Each trade</th>
                  <th scope="col">Who gets it</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Bonding curve (before graduation)</th>
                  <td>{FEES.preGrad.total}</td>
                  <td>{FEES.preGrad.zkfun} zkfun, {FEES.preGrad.creator} creator, {FEES.preGrad.meteora} Meteora</td>
                </tr>
                <tr>
                  <th scope="row">After graduation</th>
                  <td>{FEES.postGrad.total}</td>
                  <td>about {FEES.postGrad.creator} creator, {FEES.postGrad.zkfun} zkfun, {FEES.postGrad.meteora} Meteora</td>
                </tr>
                <tr>
                  <th scope="row">Graduation itself</th>
                  <td>No zkfun fee</td>
                  <td>Meteora takes 0.20% of the migrated liquidity as its migration fee</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p>
            No token taxes, no snipe-decay mechanic and no engagement-points system, and no creator-set fee. <span data-testid="docs-no-gimmicks">Every trade pays the same fixed, published fee.</span>
          </p>
          <h3>Why the fees are set this way</h3>
          <ul data-testid="docs-fees-why">
            <li>{FEES.preGrad.total} on the bonding curve is competitive, and it includes the fee Meteora requires. Most trading is expected on zkfun, and this is how zkfun earns, instead of selling data.</li>
            <li>
              After graduation the fee drops to {FEES.postGrad.total}. We do not want high fees. Meteora requires its share, and the lower fee leaves room in case Meteora raises
              that share.
            </li>
            <li>If you trade a graduated token on another site, you pay that site’s fees on top. A lower zkfun fee keeps it cheaper, and may keep people trading here.</li>
            <li>
              The post-graduation fee was raised from 0.30% so the creator still gets about {FEES.postGrad.creator} of each trade. At 0.30%, Meteora’s cut and the 80/20 split between creator and zkfun would have left
              the creator about 0.18%.
            </li>
            <li>The platform’s feature is that it collects no data. The creator fee is a bonus on top.</li>
          </ul>
          <h3>Other</h3>
          <ul>
            <li>zkfun does not custody user wallets or trading balances; it receives only these published fees.</li>
            <li>Fees are paid and claimed in wrapped ZEC (USD figures are only a reference; see <a href="#/docs/terminal">Terminal</a>).</li>
            <li>
              Who earns what, and how to claim it: <a href="#/docs/ownership">Creator ownership and fee rights</a> and <a href="#/docs/positions">Positions, earnings and claims</a>.
            </li>
          </ul>
        </>
      );
    case 'positions':
      return (
        <>
          <p>Positions shows what the connected wallet holds and earns, read from finalized Solana state in your browser. zkfun keeps no server copy of it; what this browser keeps is listed on the <a href="#/privacy">Privacy</a> page.</p>
          <h3>Positions tab</h3>
          <ul>
            <li>Every zkfun token in the wallet, with its balance, price, value and bonding progress. Tokens that are not zkfun launches are marked as such.</li>
            <li>Values follow your ZEC / USD choice (<a href="#/docs/terminal">Terminal</a>).</li>
          </ul>
          <h3>Launches</h3>
          <ul>
            <li>Launches whose bonding-curve creator role this wallet holds now, including roles handed to it by someone else.</li>
            <li>If the post-graduation fee right of one of your launches was transferred away, the card says who holds it now.</li>
          </ul>
          <h3>Earnings</h3>
          <ul>
            <li>Bonding-curve creator fees of every launch whose creator role this wallet holds.</li>
            <li>Post-graduation fee rights this wallet holds now, its own and any transferred to it.</li>
            <li>
              Every claim is listed. If a fee amount cannot be read right now, Earnings says so instead of leaving it out silently, and Claim All waits until the list is
              complete.
            </li>
          </ul>
          <h3>Claim and Claim All</h3>
          <ul data-testid="docs-claim-all">
            <li>You can claim one fee at a time, or press Claim All to claim everything in a section.</li>
            <li>
              Claim All packs the claims into as few transactions as fit. Before your wallet is asked, it shows the number of transactions, the network fees and any
              temporary token-account deposit. Most wallets sign all of them in one request.
            </li>
            <li>
              Meteora’s claim needs a token account for the launched token even though fees are paid only in wrapped ZEC. When you do not have one, Claim All opens it and
              closes it again in the same transaction, so its deposit comes straight back.
            </li>
            <li>
              If anything costs more than you reviewed by the time it is sent, Claim All stops and asks you to review again. The only exception is a small network-fee
              margin: 10% of the reviewed network fee or 0.000005 SOL, whichever is larger.
            </li>
            <li>
              If a claim may have been sent but its result is unknown (for example the connection dropped), zkfun says so and offers <strong>Check again</strong> rather
              than claiming twice. A fee can never be paid out twice.
            </li>
            <li>
              Launches, trades, storage payments, boosts and claims are guarded across browser tabs: while one tab is sending, another tab cannot start the same
              action, and is told so before your wallet opens. This only saves the network fee of a pointless second claim.
            </li>
          </ul>
          <p className="zk-small zk-muted">
            Wallets holding zkfun’s fee-claimer authority also see a separate operator section with zkfun’s own fee shares. It is never mixed with creator earnings.
          </p>
        </>
      );
    case 'terminal':
      return (
        <>
          <h3>Terminal</h3>
          <ul>
            <li>
              The token list comes from Solana: every pool under zkfun’s approved Meteora configs is found on chain and verified in your browser before it is listed. A
              newly found token shows as being checked, never as verified, until its checks pass.
            </li>
            <li>
              Tabs: <strong>New</strong> (launched in the last 24 hours, still on the curve), <strong>Trending</strong> (ranked by average volume per hour since launch),{' '}
              <strong>Graduating</strong> (at least 75% of the way, or full and moving to the main pool), <strong>Graduated</strong> and <strong>All</strong>.
            </li>
            <li>Search by name, symbol or mint address. A mint address opens its token page even if the list cannot show it.</li>
            <li>Sort by age, FDV, price, volume, progress, trending or name; switch between cards and a table; choose 36, 72 or 144 tokens per page.</li>
            <li>There is no cap on how many tokens are listed: every verified zkfun token can be reached by paging or search.</li>
            <li>Copy a token’s contract address (CA) from its card or row.</li>
          </ul>
          <h3>ZEC or USD</h3>
          <p data-testid="docs-display-unit">
            Choose ZEC or USD in the Terminal or on a token chart. Every page (Home, Terminal, token pages, Positions, Earnings, Stats) follows that one choice, and it is
            saved only in this browser. USD is a reference from the ZEC price in the Orca ZEC/USDC pool: if that price is unavailable or too old, values stay in ZEC and the page says why.
            Amounts you pay, receive or sign are always in wrapped ZEC and SOL.
          </p>
          <h3>Charts and history</h3>
          <ul>
            <li>The chart is built in your browser from the pool's real swaps. Nothing is estimated or filled in.</li>
            <li>Recent trades load first. <strong>Load earlier trades</strong> reads older history on request and extends the chart back.</li>
            <li>The note under the chart says how far the loaded history reaches: back to launch, or only the most recent trades.</li>
            <li>After graduation the chart continues in the DAMM v2 pool, with a marker at the moment of graduation.</li>
            <li>
              Older history needs an RPC provider that keeps it.{' '}
              {relay
                ? 'The default path has one (through the zkfun RPC relay); your own RPC works too.'
                : 'This build has no zkfun RPC relay, and its public endpoints keep only about two days; use your own RPC for older history.'}{' '}
              See <a href="#/docs/rpc">RPC providers</a>.
            </li>
          </ul>
        </>
      );
    case 'verification':
      return (
        <>
          <h3>How to use the Verify page</h3>
          <ol data-testid="docs-verify-steps">
            <li>Open <a href="#/verify">Verify</a>, paste the token’s mint address into <strong>Token mint address</strong> and press <strong>Verify token</strong>. An address that is not a valid Solana address is refused at once.</li>
            <li>Your browser runs the checks below. A badge says <strong>VERIFIED</strong>, <strong>UNAVAILABLE</strong>, <strong>PROBLEM</strong> or <strong>NOT A zkfun LAUNCH</strong>, with a checklist under it.</li>
            <li>Open a row to see its details or why it failed. An Unavailable row also says which providers were asked and offers RPC settings. Try again later, or use an RPC with full history.</li>
            <li><strong>Open token page →</strong> goes to the token. To check one Arweave item (a launch record or a creator revision), paste its Arweave id, ar:// address or gateway link under <strong>Verify an Arweave record</strong> and press <strong>Verify record</strong>.</li>
          </ol>
          <h3>What is checked</h3>
          <p>A zkfun launch is accepted only when your browser verifies all of this from public Solana and Arweave data:</p>
          <ul>
            <li>A launch record exists on Arweave for the mint, naming the pinned zkfun policy and the correct Solana cluster, and its fingerprint is inside the launch transaction the creator approved.</li>
            <li>The creation transaction contains exactly the approved steps: pool creation under an approved config, the 0.001 ZEC launch fee to the pinned recipient, and the record’s fingerprint. Any extra step is refused, except the safety checks a wallet may add. The creator received zero tokens.</li>
            <li>Replaying the ZEC price (Orca ZEC/USDC pool) at launch selects exactly the pool's threshold.</li>
            <li>Pool, config, vaults and the wrapped-ZEC quote match the locked economics; supply is fixed; authorities are revoked; metadata is immutable.</li>
            <li>Metadata and image bytes on Arweave match the hashes in the record.</li>
          </ul>
          <p>A token that fails a check is not a zkfun launch: zkfun shows no branding and offers no trading. If a check cannot run (for example an RPC without old history), the result is Unavailable — never a pass. Verified means the launch followed the rules; it never means a token is safe or valuable.</p>
          <p>Arweave search indexes only suggest candidates. They can hide a record but can never make one valid.</p>
          <h3>There is no official zkfun token</h3>
          <p data-testid="docs-no-official-token">
            zkfun has no platform token. Tokens the zkfun team launches for testing, demonstrations or examples are ordinary launches, not an
            “official zkfun token”, and carry no special rights. Anyone offering a zkfun token, airdrop or presale is not speaking for zkfun. Verified on a token page means
            the launch followed the rules, nothing more.
          </p>
          <h3>Staying safe</h3>
          <ul>
            <li>Identify a token by its mint address, never by its name or image: anyone can copy a name.</li>
            <li>A token page shows the creator’s website as its hostname. Check that it is the site you expect before you open it.</li>
            <li>zkfun never asks for your recovery phrase or private key, and never sends you a message first.</li>
          </ul>
        </>
      );
    case 'rpc':
      return (
        <>
          <p>
            Your browser needs a Solana RPC provider (a server that answers questions about the chain and forwards the transactions you sign). zkfun works out of the box,
            but <strong>using your own RPC is the best way to use zkfun: it’s faster, you choose who sees your requests, and it helps keep zkfun fresh for everyone.</strong>
          </p>
          <h3>Use your own RPC</h3>
          <ul>
            <li>Open <strong>RPC settings</strong> in the header and paste your provider’s URL. It is kept for this tab only and is never sent to zkfun. A free Helius key works well and gives full history.</li>
            <li>zkfun tests what your RPC can do and uses it first for those requests.</li>
            <li>
              When it cannot do something, you choose: let public requests use the free public nodes (the default; requests about your wallet stay on your RPC), let
              everything fall back to those nodes, or <strong>strict</strong>: only your RPC, nothing else, even if that means a feature shows as unsupported.
            </li>
            <li>With your own RPC you are not affected by outages of zkfun’s relay, and the relay never sees your requests.</li>
            <li>An RPC cannot make a token pass verification: every check still runs in your browser on the data it returns.</li>
          </ul>
          <h3>How zkfun chooses a provider by default</h3>
          <p>
            Providers are not equal: some keep years of history and can list every pool, others keep about two days and answer only simple questions. zkfun sends each kind
            of request only to a provider that can do it. No single provider is used for everything, and the list can change as providers change.
          </p>
          <div className="zk-table-wrap">
            <table data-testid="docs-rpc-providers">
              <tbody>
                <tr>
                  <th scope="row">Your own RPC (optional)</th>
                  <td>Tried first for every kind of request it can do, after zkfun tests it. The zkfun relay is never used with it. In strict mode nothing else is used either.</td>
                </tr>
                <tr>
                  <th scope="row">PublicNode, Pocket</th>
                  <td>
                    Free public endpoints (about two days of history), tried first for current reads, wallet reads, simulation and sending, and the only source of live updates. Your
                    browser uses them directly. They are also the fallback for recent history, and for what your own RPC cannot do (if you allow it).
                  </td>
                </tr>
                <tr>
                  <th scope="row">zkfun RPC relay</th>
                  <td>
                    Does the heavy reading for the site: the full token list and older history. It runs on the zkfun builder’s own computer and holds the provider keys
                    there. If that computer is offline, a small keyless backup on Cloudflare answers instead, using public providers only (no provider keys). It cannot list new tokens or do the blockhash check; those wait for the main relay.
                  </td>
                </tr>
                <tr>
                  <th scope="row">Behind the relay</th>
                  <td>
                    The relay tries the public Solana endpoint first for the token list and older history, then Solana Tracker and Alchemy for small reads. Helius, the
                    complete provider with full chart and trade history, is used last.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="zk-small zk-muted">
            {relay
              ? 'This build uses the zkfun RPC relay. The relay keeps no logs, accounts or profiles, and no private API key is shipped to your browser.'
              : 'This build has no zkfun RPC relay configured, so it uses keyless public endpoints only and cannot build the full token list.'}{' '}
            Who sees what: <a href="#/privacy">Privacy</a>.
          </p>
          <h3 data-testid="docs-rpc-help">If new tokens do not appear or charts do not load</h3>
          <p>
            If the relay’s computer is offline (the backup then uses free public nodes only), or the relay and its backup are both down or busy, prices, balances, buying and selling keep working through free public nodes, but <strong>new tokens</strong>{' '}
            may stop appearing in the list, tokens older than about 2 days that this browser has not already checked show as unavailable, and charts of older tokens may show only about the last 2 days and say “older trades not loaded”. The fix is your own RPC (above).
            Without one, try again a little later: the site recovers on its own once the relay is back.
          </p>
        </>
      );
    case 'privacy':
      return (
        <>
          <ul>
            <li>
              <strong>What zkfun keeps about you:</strong> nothing on any zkfun server. No account, email, ID or age check, profile, user database, analytics, ads or cookies.
            </li>
            <li>
              <strong>What is public:</strong> everything you do on Solana: wallet addresses, balances, trades, launches and claims.
            </li>
            <li>
              <strong>What stays in this browser:</strong> nothing leaves your device. It holds, for example, display settings, the name of the wallet you last connected, short records of
              transactions you signed that are not final yet, copies of public verification evidence and Boost payment hints; a custom RPC address is kept
              only for the open tab. The table on the Privacy page lists every item and lets you
              export or clear them.
            </li>
          </ul>
          <p data-testid="docs-relay">
            {relay
              ? 'Without your own RPC, your browser reads Solana through the free public nodes first for current reads, wallet reads, simulation and sending (the zkfun relay is their fallback), and only through the public nodes for live updates. The token list and trade history go to the relay first, and the blockhash check goes only to the relay. Requests to the relay travel through Cloudflare, which sees your IP address and the request. With your own RPC, the relay is never used.'
              : 'Your browser reads Solana through keyless public endpoints; no private API key is shipped to it.'}{' '}
            Who sees what, and what zkfun cannot remove, are on the Privacy page.
          </p>
          <p>
            <strong>
              Full details: <a href="#/privacy">Privacy page →</a>
            </strong>
          </p>
        </>
      );
    case 'zec':
      return (
        <ul>
          <li>Every launch is quoted in canonical wrapped ZEC on Solana: reserves, fees and thresholds are in it.</li>
          <li>On the Zcash network, ZEC can be held and sent shielded or transparent, so people have more choice in how they acquire it and where it goes after.</li>
          <li>On Solana, wrapped ZEC and every trade are public. zkfun provides no bridge, on-ramp or shielded Solana trading.</li>
          <li>Wrapped ZEC depends on its bridge and custodian and has an active mint authority. Those risks are inherited, not controlled by zkfun.</li>
          <li>Nothing on zkfun is paid in USD; USD is only a display reference (<a href="#/docs/terminal">Terminal</a>).</li>
        </ul>
      );
    case 'risks':
      return (
        <ul>
          <li>Meme coins are extremely risky. Prices on a bonding curve can go to zero.</li>
          <li>Locked liquidity stops anyone from withdrawing the pool, but it does not hold the price up.</li>
          <li>Meteora holds upgrade authority over its programs; wrapped ZEC carries bridge and custodian risk.</li>
          <li>Public RPC endpoints keep limited history, so older tokens can show Unavailable until a capable endpoint is used. <a href="#/docs/rpc">Your own RPC</a> avoids this.</li>
          <li>zkfun is a website: if the providers it relies on (or its relay) are down, parts of it can be slow or unavailable. Your funds stay on Solana either way.</li>
          <li>Nobody, zkfun included, can delete data from Solana or Arweave.</li>
        </ul>
      );
    case 'troubleshooting':
      return (
        <dl className="zk-faq-list" data-testid="docs-troubleshooting">
          <dt>A buy, sell or launch did not go through</dt>
          <dd>
            <strong>Trade:</strong> zkfun shows <em>Failed</em>, <em>Expired</em> or an error message. Declining in your wallet, a price that moved past your slippage, a quote that went
            stale or an expired transaction all mean nothing was traded; review a new quote and try again. If it says the trade may still land, wait and check your balance
            before trying again. <strong>Launch:</strong> the failed step shows ✕ and a red “Stopped:” message; press <strong>Retry from the failed step</strong>. Solana keeps its
            small network fee for a transaction that reached it and failed; a trade that never landed costs nothing.
          </dd>
          <dt>My wallet is not in the Connect wallet list</dt>
          <dd>
            Install or enable a Solana wallet in this browser, create a Solana account in it, then refresh the page. See <a href="#/docs/wallets">Wallets</a>.
          </dd>
          <dt>zkfun refused what my wallet signed</dt>
          <dd>
            Your wallet changed the transaction after zkfun showed it to you. zkfun sends only what you reviewed. The one thing a wallet may add is its own safety checks
            (Lighthouse), which only read accounts and can stop a transaction, never move funds. The message names what your wallet added. Turn off any wallet mode that
            changes fees (see <a href="#/docs/wallets">Wallets</a>) and try again; nothing was sent.
          </dd>
          <dt>“A safety check that your wallet added stopped this transaction”</dt>
          <dd>
            Your wallet (not zkfun) added a check of your balances, and they were not what it expected, usually because the price moved. Nothing was traded or paid out. Review
            again and approve. If the transaction had already reached Solana, its small network fee is kept.
          </dd>
          <dt>A check shows Unavailable</dt>
          <dd>
            A provider could not answer (often missing old history). It is not a verdict and nothing is traded until it passes. Try again later or use an RPC with full
            history.
          </dd>
          <dt>“…so sending is turned off here”</dt>
          <dd>
            zkfun must be able to save a note in this browser and make sure only one tab sends at a time, so that a reload or a second tab can never send twice. If site
            data is blocked, storage is full, or the browser is too old for that check, zkfun turns sending off instead of taking the risk. Allow site data for this site,
            free some space, or update the browser; nothing was sent.
          </dd>
          <dt>“Another tab is already sending or checking this transaction”</dt>
          <dd>Finish the action in the other zkfun tab first. Only one tab at a time can send the same action for a wallet.</dd>
          <dt>A claim “may have been sent”</dt>
          <dd>The result is not known yet. Press Check again before retrying; a fee can never be paid out twice.</dd>
          <dt>A Claim All transaction failed with a token-account error</dt>
          <dd>
            Someone may have sent a tiny amount of the launched token to a temporary account, which stops it from closing. The transaction fails as a whole and nothing is
            lost except its network fee; review and claim again.
          </dd>
          <dt>USD is not shown</dt>
          <dd>The ZEC price is unavailable or too old right now, so values stay in wrapped ZEC until it is usable again (see <a href="#/docs/terminal">Terminal</a>).</dd>
        </dl>
      );
    case 'faq':
      return (
        <p data-testid="docs-faq-link">
          The most common questions have short answers on the <a href="#/faq">FAQ page</a>. The details behind them are in the other Docs sections.
        </p>
      );
    case 'architecture':
      return (
        <>
          <p>
            zkfun is a client-side Web3 application: the page runs in your browser, reads public blockchains directly, and asks your wallet to sign. There is no zkfun account,
            profile or user database.
          </p>
          <h3 className="zk-docs-where-title">Where it lives</h3>
          <div className="zk-table-wrap">
            <table data-testid="docs-where">
              <tbody>
                <tr>
                  <th scope="row">This site and its content</th>
                  <td>A static build, stored permanently on Arweave</td>
                </tr>
                <tr>
                  <th scope="row">Name</th>
                  <td>zkfun.sns (Solana Name Service), pointing at the Arweave release</td>
                </tr>
                <tr>
                  <th scope="row">Tokens, pools, trades, fee rights</th>
                  <td>Solana</td>
                </tr>
                <tr>
                  <th scope="row">Token images, details, launch records, creator revisions</th>
                  <td>Arweave (permanent storage)</td>
                </tr>
                <tr>
                  <th scope="row">Bonding curve and post-graduation market</th>
                  <td>Meteora Dynamic Bonding Curve (DBC, the pricing curve), then Meteora DAMM v2 (its standard two-token pool)</td>
                </tr>
                <tr>
                  <th scope="row">Creator and zkfun fee rights after graduation</th>
                  <td>Meteora position NFTs held by the wallets</td>
                </tr>
                <tr>
                  <th scope="row">ZEC/USD price reference</th>
                  <td>Orca ZEC/USDC pool (last trade, read from Solana), used once per launch to fix the graduation threshold, and as a display reference</td>
                </tr>
                <tr>
                  <th scope="row">Keys and signatures</th>
                  <td>Your wallet, on your device; zkfun never holds keys</td>
                </tr>
              </tbody>
            </table>
          </div>
          <h3 className="zk-docs-infra-title">Infrastructure, honestly</h3>
          <ul>
            <li>
              Your browser reaches Solana through RPC providers (choice and order: <a href="#/docs/rpc">RPC providers</a>). Who sees what is on the <a href="#/privacy">Privacy</a> page.
            </li>
            <li>Arweave is read through gateways and public indexes; uploads go through Turbo. Indexes only suggest candidates; every record is verified in your browser.</li>
            <li>
              {relay
                ? <>The zkfun RPC relay keeps no records of you; what it is and how requests reach it are in <a href="#/docs/rpc">RPC providers</a>. Every check still runs in your browser.</>
                : 'This build has no zkfun RPC relay. Every check runs in your browser.'}
            </li>
            <li>
              The token list comes from Solana, not Arweave: Arweave stores token content and launch records but never decides which tokens exist. How the list is built:{' '}
              <a href="#/docs/terminal">Terminal</a>. Without an RPC that can list all zkfun pools, zkfun says so, and any token still opens by its address.
            </li>
          </ul>
          <p className="zk-small zk-muted" data-testid="docs-fonts">
            Fonts bundled with this site (no font service is contacted): {FONT_LICENSES.map((f, i) => (
              <span key={f.font}>
                {i > 0 ? ', ' : ''}
                <a href={f.url} target="_blank" rel="noopener">
                  {f.font}
                </a>
              </span>
            ))}{' '}
            — SIL Open Font License 1.1. Charts: TradingView Lightweight Charts (Apache-2.0).
          </p>
        </>
      );
    case 'developers':
      return (
        <>
          <p>
            zkfun has no private API and no developer account. Everything a zkfun launch is lives in public Solana and Arweave data, so you can build on it with any Solana or
            Arweave tooling. This section is a starting map.
          </p>
          <div data-testid="docs-developers">
            <h3>Data and identity</h3>
            <ul>
              <li>
                <strong>Launch records:</strong> each launch has a JSON record on Arweave, proven by the launch transaction itself (its memo holds the record’s SHA-256), naming the mint, pool, config, cluster, policy manifest, oracle
                evidence and launch-fee payment. Arweave tags help find records but are never proof; verify the memo hash and every field against Solana.
              </li>
              <li>
                <strong>Identifying official zkfun launches:</strong> a token is an official zkfun launch only if its pool sits under a zkfun-approved Meteora config and its launch record
                passes every check listed under Verification. Names and symbols never identify a token; the mint address does.
              </li>
              <li>
                <strong>On-chain configs:</strong> the approved Meteora DBC configs (one per graduation threshold) and the DAMM v2 graduation config are fixed and named in
                the published policy manifest.
              </li>
              <li>
                <strong>Token and pool addresses:</strong> each token page lists its mint, pool, config and launch transaction under Verification and Chain state; Verify shows the same for
                any mint.
              </li>
              <li>
                <strong>Creator revisions:</strong> later link and message updates are signed Arweave items chained to the launch record; the newest valid revision in an
                unbroken chain is current.
              </li>
            </ul>
            <h3>Bots and automation</h3>
            <ul>
              <li>
                The pools are ordinary public Meteora pools. Bots can trade them directly with Meteora’s SDKs; the fixed fee applies to every trade (<a href="#/docs/fees">Fees</a>), and nothing gives zkfun’s own page priority. zkfun’s open core library has the same graduated-pool checks and trade review the site uses.
              </li>
              <li>There is no zkfun API key or developer account to apply for. Bots should use their own RPC; zkfun’s relay, where one runs, serves this website and is rate-limited.</li>
            </ul>
            <h3>Public and on-chain integrations</h3>
            <ul>
              <li>Wallets, explorers and aggregators can read the same Solana accounts and Arweave records this site reads.</li>
              <li>
                <strong>RPC expectations:</strong> verification needs an RPC with full transaction history for older tokens, and listing every token needs an RPC that can list all zkfun pools
                (<a href="#/docs/rpc">RPC providers</a>).
              </li>
            </ul>
            <h3>Verification tooling</h3>
            <ul>
              <li>
                Independent verifiers can repeat the checks listed under Verification from public data alone. The source includes a library-level interface for bots and
                tools (<code>src/sdk/zkfun-core.ts</code>): enumerate candidate pools, verify an official launch, read verified metadata, verify graduation, and read
                lifecycle and economics, with the bot’s own verification cache. It can also list the fee rights a wallet holds now (including transferred ones) and
                build, check and submit Claim All batches. It needs no browser, no zkfun server and no account.
              </li>
              <li data-testid="docs-bot-cache">
                <strong>One cache per operator.</strong> A bot’s verification cache belongs to whoever wrote it and is sealed with that operator’s own secret key, kept
                outside the file. Never share a cache file or the key. A cache copied from someone else is used only as a hint: every token is verified again from chain
                state first, and a cache never carries wallet keys, signing permission or provider API keys.
              </li>
            </ul>
          </div>
          <p className="zk-small zk-muted">References: Meteora Dynamic Bonding Curve and DAMM v2 documentation, Orca Whirlpools documentation, Arweave and Turbo documentation.</p>
        </>
      );
    case 'wallets':
      return (
        <>
          <p data-testid="docs-wallets-standard">
            zkfun connects through the Solana Wallet Standard. <strong>Connect wallet</strong> shows the compatible Solana wallets installed in this browser,
            found automatically. It is not a complete list of the wallets zkfun can work with.
          </p>
          <h3>What compatible means</h3>
          <p>
            The wallet offers a Solana account and can sign Solana transactions (version 0) and messages. zkfun checks this from what the wallet itself reports,
            not from its name. Wallets for other blockchains only are not shown.
          </p>
          <h3>On a computer (browser extension)</h3>
          <ul data-testid="docs-wallets-verified">
            <li>Phantom</li>
            <li>Backpack</li>
            <li>Solflare</li>
            <li>Trust Wallet</li>
          </ul>
          <p className="zk-small zk-muted">
            Each of these connects, reconnects after a reload, disconnects, and signs or declines a trade. Wallets update, so a newer version may behave differently.
          </p>
          <h3>On an Android phone (wallet app, the zkfun app or Chrome)</h3>
          <ul data-testid="docs-wallets-android">
            <li>Backpack</li>
            <li>Solflare</li>
            <li>Phantom</li>
            <li>Jupiter Mobile</li>
            <li>Espresso Cash</li>
            <li>Seed Vault Wallet (built into the Solana Seeker)</li>
          </ul>
          <p className="zk-small zk-muted" data-testid="docs-wallets-android-note">
            These wallet apps support Mobile Wallet Adapter, so they connect from the zkfun app or from Chrome on Android. Install one from Google Play. Backpack also offers its Android app as a direct download on its own site, backpack.exchange/download, for phones without Google Play. Trust Wallet’s phone app
            cannot connect this way yet. If more than one is installed, Android asks which one to open. On a Solana Seeker, its built-in Seed Vault Wallet and Backpack both connected from the zkfun app. More in <a href="#/docs/mobile">Phones and mobile wallets</a>.
          </p>
          <h3>Other wallets</h3>
          <p data-testid="docs-wallets-principle">
            Other Solana wallets that support the Wallet Standard and these capabilities appear automatically and can work without any wallet-specific zkfun
            code.
          </p>
          <h3>Wallet modes that change transactions</h3>
          <p data-testid="docs-wallets-turbo">
            zkfun sends only the exact transaction you reviewed. Backpack’s optional Turbo mode raises the fee and adds a tip to that
            transaction, so zkfun refuses what it returns and sends nothing. Backpack’s standard mode works normally. Any wallet mode that
            changes a transaction gets the same refusal.
          </p>
          <h3>Your wallet is not listed</h3>
          <ol data-testid="docs-wallets-steps">
            <li>Install a Solana-compatible wallet in this browser, or turn it on if it is installed but disabled.</li>
            <li>Create or import a Solana account inside the wallet.</li>
            <li>Refresh this page, then press <strong>Connect wallet</strong>.</li>
          </ol>
          <p className="zk-small zk-muted">
            If two installed wallets use the same name, zkfun connects to neither, because one may be pretending to be the other: turn off the one you do not
            recognise. zkfun never asks for your recovery phrase or private key.
          </p>
        </>
      );
    case 'mobile':
      return (
        <>
          <p data-testid="docs-mobile-intro">
            On a phone there are no browser extensions. Wallets are separate apps, and how zkfun reaches them depends on the phone.
          </p>
          <h3>Android (Chrome and other Chromium-based browsers)</h3>
          <ul data-testid="docs-mobile-android">
            <li>
              Install a Solana wallet app that supports Mobile Wallet Adapter. In zkfun press <strong>Connect wallet</strong> and choose{' '}
              <strong>Mobile Wallet Adapter</strong>. Android opens your wallet app; approve there, and you return to zkfun.
            </li>
            <li>This is the Solana Mobile Wallet Adapter standard. Every request goes from zkfun to the wallet app on the same phone; no zkfun server is involved.</li>
            <li>
              Your browser may ask once to allow connections to apps on this device (“local network access”). Allow it, or the wallet app cannot answer.
            </li>
            <li>
              zkfun needs a wallet app that can <em>sign without sending</em>, because zkfun checks every signed transaction before it sends it. A wallet app that
              can only sign and send in one step is refused with an explanation, and nothing is signed.
            </li>
            <li>
              If a step needs the wallet app a second time, Android only lets a website open an app
              right after you tap, so zkfun then shows <strong>Continue in wallet app</strong>: tap it to open the wallet again. Nothing is signed
              until you approve it in the wallet.
            </li>
            <li>For privacy, zkfun does not store the wallet app’s address or authorization. After a reload you connect again with one tap.</li>
            <li data-testid="docs-mobile-supported-wallets">
              Wallet apps that support Mobile Wallet Adapter include Backpack, Solflare, Phantom, Jupiter Mobile and Espresso Cash. Install one from Google Play.
              Backpack also offers its Android app as a direct download on its own site, backpack.exchange/download, for phones without Google Play.
              Trust Wallet's phone app can't connect this way yet. If more than one is installed, Android asks which one to open; if only one is installed, Android opens it directly.
              On a Solana Seeker, its built-in Seed Vault Wallet and Backpack both connected from the zkfun app.
            </li>
            <li data-testid="docs-mobile-apkmirror">
              Some sites, such as APKMirror, re-host Google Play apps for phones without Google Play. APKMirror says it checks that each file is signed by the same developer key as the
              Play Store version, but the file still comes from a third party, not the wallet maker. A wallet app guards your funds, so the safest sources are the wallet maker’s own
              site or an app store.
            </li>
          </ul>
        </>
      );
    case 'android':
      return <AndroidApp />;
    case 'boosting':
      return <BoostingDocs environment={environment} />;
    case 'papers':
      return (
        <>
          <p data-testid="docs-experiment">
            zkfun is an experiment with a narrow question: how much of the usual account, identity, tracking and advertising machinery behind a web app can be left out while
            the launchpad stays fast, usable and reliable? It is not an attempt to remove every server or provider at any cost.
          </p>
          <h3>What was left out</h3>
          <ul>
            <li>Accounts and logins: your wallet is the only thing you connect.</li>
            <li>A user or profile database, and any history of what you browse, hold or trade.</li>
            <li>
              Analytics, tracking pixels, cookies, ad networks and targeted advertising. zkfun is paid through published product fees and optional, labelled, untargeted
              paid placements (see <a href="#/docs/boosting">Boosting</a>).
            </li>
            <li>Identity checks: no email, phone, ID document, selfie or age check by zkfun.</li>
          </ul>
          <h3>What remains, and why</h3>
          <ul>
            <li>Solana itself is public, so every trade and balance is visible to anyone.</li>
            <li>RPC providers, Arweave gateways, your wallet, browser, internet provider and any exchange you used each still see what they handle.</li>
            <li>Finding a Web3 name such as zkfun.sns still depends on the browser and its name resolution, which most browsers do not offer natively today.</li>
          </ul>
          <h3>The papers</h3>
          <div data-testid="docs-papers">
            <PapersList />
          </div>
          <p className="zk-small zk-muted">
            Both papers and the evidence behind them are published in the{' '}
            <a href={RESEARCH_REPO_URL} target="_blank" rel="noopener noreferrer" data-testid="docs-papers-repo">
              research repository on GitHub
            </a>
            . The sections of these Docs and the <a href="#/privacy">Privacy</a> page describe how zkfun works today.
          </p>
          <p className="zk-small zk-muted" data-testid="docs-papers-where-note">
            {PAPERS_WHERE_NOTE}
          </p>
        </>
      );
  }
}

function DocsPager({ section }: { section: DocsSection }) {
  const order = DOCS_GROUPS.flatMap(([, sections]) => sections).filter((s) => s !== 'faq' || section === 'faq');
  const i = order.indexOf(section);
  const prev = i > 0 ? order[i - 1]! : null;
  const next = i >= 0 && i < order.length - 1 ? order[i + 1]! : null;
  return (
    <nav className="zk-docs-pager" aria-label="Previous and next section" data-testid="docs-pager">
      {prev !== null ? (
        <a className="zk-docs-pager-prev" href={`#/docs/${prev}`} data-testid="docs-prev" rel="prev">
          <span className="zk-docs-pager-dir">← Previous</span>
          <span>{TITLES[prev]}</span>
        </a>
      ) : (
        <span />
      )}
      {next !== null ? (
        <a className="zk-docs-pager-next" href={`#/docs/${next}`} data-testid="docs-next" rel="next">
          <span className="zk-docs-pager-dir">Next →</span>
          <span>{TITLES[next]}</span>
        </a>
      ) : (
        <span />
      )}
    </nav>
  );
}

export function DocsPage({ section, environment }: { section: DocsSection; environment: AppEnvironment }) {
  return (
    <div data-testid="docs" data-section={section}>
      <div className="zk-page-head">
        <div>
          <h1>Docs</h1>
          <p className="zk-muted">How zkfun works and how to use it. The zkfun experiment explains why it was built this way.</p>
        </div>
      </div>
      <div className="zk-docs">
        <nav className="zk-docs-nav" aria-label="Docs sections">
          <label className="zk-docs-jump">
            <span className="zk-sr-only">Docs section</span>
            <select
              value={section}
              data-testid="docs-jump"
              onChange={(e) => {
                location.hash = sectionHref(e.currentTarget.value as DocsSection);
              }}
            >
              {DOCS_GROUPS.map(([group, sections]) => (
                <optgroup key={group} label={group}>
                  {sections.map((s) => (
                    <option key={s} value={s}>
                      {TITLES[s]}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          {DOCS_GROUPS.map(([group, sections]) => (
            <div key={group} className="zk-docs-group">
              <p className="zk-docs-group-title">{group}</p>
              <ul>
                {sections.map((s) => (
                  <li key={s}>
                    <a href={sectionHref(s)} aria-current={s === section ? 'page' : undefined}>
                      {TITLES[s]}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <article className="zk-docs-body" aria-labelledby="docs-heading">
          <h2 id="docs-heading">{TITLES[section]}</h2>
          <Body section={section} environment={environment} />
          <DocsPager section={section} />
        </article>
      </div>
    </div>
  );
}

export const DOCS_TITLES = TITLES;
export const DOCS_ALL_SECTIONS = DOCS_SECTIONS;

const ANDROID_RELEASES_URL = 'https://github.com/system-optional/zkfun/releases';
const ANDROID_SIGNING_CERT_SHA256 = '82:6D:13:5D:6F:32:CD:0D:25:8A:84:7F:48:8C:63:A5:43:F7:97:09:1C:A6:6F:1B:7D:43:85:8C:73:79:32:19';

function AndroidApp() {
  return (
    <>
      <p data-testid="docs-android-intro">
        The zkfun Android app is a standalone app, not on Google Play. It needs no browser: the website is inside the app and opens as{' '}
        <strong>https://zkfun.sns</strong>, so security and privacy are the same as on the web. Wallet apps connect through Mobile Wallet Adapter (
        <a href="#/docs/mobile">Phones and mobile wallets</a>).
      </p>
      <h3>Where to get it</h3>
      <p data-testid="docs-android-where">
        Get the app from zkfun’s GitHub Releases page:{' '}
        <a href={ANDROID_RELEASES_URL} rel="noopener" data-testid="docs-android-releases-link">
          github.com/system-optional/zkfun/releases
        </a>
        . Each release lists the app file, its SHA-256 fingerprint, its permanent copy on Arweave and what changed. Any “zkfun APK” offered anywhere else is not from
        zkfun.
      </p>
      <p data-testid="docs-android-cert">
        Every zkfun app file is signed with the same certificate (SHA-256 <code>{ANDROID_SIGNING_CERT_SHA256}</code>), and Android refuses an update signed by anything
        else.
      </p>
      <h3>How the app updates itself</h3>
      <p data-testid="docs-android-updates">
        At each start the app looks up the current zkfun release (the zkfun.sns name on Solana, then the files on Arweave) and downloads it in the background. It
        accepts an update only if it carries a signature from the zkfun publisher key built into the app, and only if every file matches. The new version is used from the
        next start; if anything fails, the app keeps the last good version or the one it shipped with.
      </p>
      <p data-testid="docs-android-more-updates">
        zkfun is still being improved, so expect regular updates. Most of them change only the pages and reach the app by themselves this way. When the app’s own code
        changes, a new app file is published, and you install it over the old one.
      </p>
      <h3>Before you install: check the file</h3>
      <ol data-testid="docs-android-verify">
        <li>Download the app file only from zkfun’s GitHub Releases page or the Arweave copy listed there.</li>
        <li>
          Check its SHA-256 matches the one listed for that release (on a computer: <code>sha256sum zkfun-…apk</code>; on Android, a file-hash app). If it differs,
          delete it.
        </li>
        <li>On first install Android shows the signing certificate; later updates must come from the same certificate, or Android refuses them.</li>
      </ol>
      <h3>Installing (sideloading)</h3>
      <ol data-testid="docs-android-install">
        <li>Open the downloaded file. Android asks you to allow installing apps from the browser or file manager you used; allow it for that app only.</li>
        <li data-testid="docs-android-play-protect">
          On phones with Google Play, Play Protect may show “App scan recommended”, because it has not seen the app before. It shows this for any app that does not come
          from Google Play. You can choose <strong>Scan app</strong>, which sends a copy of the app to Google, or open <strong>More details</strong> and choose{' '}
          <strong>Install without scanning</strong>.
        </li>
        <li>Install, then turn that permission off again if you like.</li>
        <li>Open zkfun and connect your wallet app through Mobile Wallet Adapter.</li>
      </ol>
      <h3>Permissions</h3>
      <p data-testid="docs-android-permissions">
        The app asks only for internet access (for the site’s data requests): no storage, camera, location or contacts. Android grants internet access without asking, so
        no permission box appears when you install or open the app. Links to other websites open in your phone’s default browser, only when you tap them. On the Privacy
        page, “Export” opens Android’s save box, so you choose where the file goes; the app itself gets no access to your storage.
      </p>
      <p className="zk-small zk-muted">There is no zkfun app for iPhone or iPad.</p>
    </>
  );
}

function BoostingDocs({ environment }: { environment: AppEnvironment }) {
  const config = environment.boost;
  const on = boostAvailable(config);
  const tiers = config ? config.tiers.filter((t) => t.offered).sort((a, b) => a.durationSeconds - b.durationSeconds) : [];
  return (
    <>
      {!on && (
        <p className="zk-alert zk-small" data-testid="docs-boost-not-final">
          Boosting is not open on this network. The rules below apply whenever it is.
        </p>
      )}
      <p data-testid="docs-boost-intro">
        A <strong>boost</strong> is paid placement for a verified zkfun token. <strong>Any wallet</strong> can pay a fixed price in SOL for a fixed time, and the token
        appears in a separate section marked <strong>Boosted · Paid placement</strong>: the Terminal shows every boosted token (as many as fit, changing about every 20
        seconds), and Home shows a few of them at a time, also changing about every 20 seconds.
      </p>
      <h3>What boosting does not do</h3>
      <ul data-testid="docs-boost-organic">
        <li>
          <strong>It never changes organic ranking.</strong> Trending, New, Graduating, Graduated, market cap and every other sort are computed exactly as without
          boosts. A boosted token also appears in its normal organic place, no higher.
        </li>
        <li data-testid="docs-boost-no-control">
          It gives the buyer nothing but the placement: paying does not make anyone the token’s creator and gives no token authority, fee rights, ownership or control.
        </li>
        <li>It is not targeted. Everyone sees the same Boosted section; zkfun has no profile, no tracking and no advertising network.</li>
        <li>It is not an endorsement. Boosted tokens pass the same verification as every listed token, nothing more. Do your own research.</li>
      </ul>
      <h3>How it works</h3>
      <ol data-testid="docs-boost-how">
        <li>
          Any verified zkfun token can be boosted, on the bonding curve or after graduation. On the token page, connect any wallet and open <strong>Boost this token</strong>{' '}
          (the <strong>Boost</strong> button next to the token’s name jumps there; creators also find it in Positions → Launches).
        </li>
        <li>Choose an option and review the exact price, duration and receiving address, then sign one SOL payment in your wallet.</li>
        <li data-testid="docs-boost-start">
          <strong>When it starts:</strong> boost time starts after a short activation period (
          {config ? formatDuration(config.activationBufferSeconds) : '—'} after your payment lands on Solana), so finding and showing the payment in every browser does
          not reduce the time you paid for. The start and end are the same in every browser. If the token is already boosted, your time is added to the end of the
          current boost instead; if that end comes sooner than the activation period after your payment, your full time starts at the end of the activation period, and
          the token keeps its one Boosted card in between. It ends automatically.
        </li>
        <li data-testid="docs-boost-propagation">
          After the payment finalizes, a boost usually appears in other open tabs and devices within the activation period; the full paid time is shown after it.
        </li>
        <li data-testid="docs-boost-stacking">
          One boost per token: if several wallets boost the same token, it still has one Boosted card, and each verified purchase adds its time. There is no limit on how
          far ahead purchases can be added.
        </li>
      </ol>
      <h3>Where the truth is</h3>
      <p data-testid="docs-boost-truth">
        There is no zkfun database of boosts. A boost is a public Solana payment to zkfun’s boost address with a short memo naming the token and the option. Your
        browser reads those finalized payments and checks each one (amount, address, option, verified token) before showing anything. A small list of recently verified
        payment signatures may be kept in your browser to show boosts sooner; it is checked again every time (see <a href="#/privacy">Privacy</a>).
      </p>
      <h3>Options</h3>
      <div className="zk-table-wrap">
        <table data-testid="docs-boost-tiers">
          <thead>
            <tr>
              <th scope="col">Duration</th>
              <th scope="col">Price</th>
            </tr>
          </thead>
          <tbody>
            {tiers.map((t) => (
              <tr key={t.id}>
                <td>{formatDuration(t.durationSeconds)}</td>
                <td>{t.lamports === null ? '—' : formatSol(t.lamports)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!on && <p data-testid="docs-boost-off">Boosting is not available on this network.</p>}
      <p className="zk-small zk-muted">
        Prices are in SOL plus the normal Solana network fee. The shortest option is the cheapest; longer options cost less per hour. Boost payments are not refundable
        and cannot be cancelled.
      </p>
    </>
  );
}
