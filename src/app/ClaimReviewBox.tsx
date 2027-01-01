import type { ReactNode } from 'react';

import type { Address } from '@solana/kit';

import { foldLines, usdText, zecText, type ClaimLine } from './claim-review-model';
import { shortAddress } from './ui';
import type { UsdRate } from './zec-usd';

function Lines({ lines, usdRate }: { lines: readonly ClaimLine[]; usdRate: UsdRate }) {
  const row = (l: ClaimLine) => (
    <li key={l.key} className="zk-claim-line" data-testid="claim-review-line" data-claim={l.key}>
      <span className="zk-claim-line-name">
        {l.name} {l.symbol !== '' && <span className="zk-symbol">{l.symbol}</span>}
      </span>
      <span className="zk-claim-line-amount zk-num" title={usdRate !== null && l.atoms > 0n ? (usdText(l.atoms, usdRate) ?? undefined) : undefined}>
        {zecText(l.atoms)}
      </span>
    </li>
  );
  const { open, folded, moreLabel } = foldLines(lines);
  return (
    <>
      <ul className="zk-claim-lines" data-testid="claim-review-lines" data-count={lines.length}>
        {open.map(row)}
      </ul>
      {moreLabel !== null && (
        <details className="zk-claim-more" data-testid="claim-review-more" data-count={folded.length}>
          <summary>{moreLabel}</summary>
          <ul className="zk-claim-lines zk-claim-lines-folded">{folded.map(row)}</ul>
        </details>
      )}
    </>
  );
}

export function ClaimReviewBox({
  testId,
  title = 'Review your claim',
  stage,
  lines,
  totalAtoms,
  approximate = false,
  usdRate = null,
  amountTestId,
  wallet,
  networkCost,
  transactions,
  notice,
  details,
  primary,
  cancel,
  progress,
  children,
}: {
  testId: string;
  title?: string;
  stage: 'review' | 'wallet' | 'network';
  lines: readonly ClaimLine[];
  totalAtoms: bigint;
  approximate?: boolean;
  usdRate?: UsdRate;
  amountTestId: string;
  wallet: Address | string;
  networkCost: string;
  transactions: string;
  notice?: ReactNode;
  details: ReactNode;
  primary: Readonly<{ label: string; testId: string; onClick: () => void; busy: boolean }>;
  cancel?: Readonly<{ testId: string; onClick: () => void; disabled: boolean }>;
  progress?: ReactNode;
  children?: ReactNode;
}) {
  const usd = usdText(totalAtoms, usdRate);
  return (
    <div className="zk-review zk-claim-box" data-testid={testId} data-stage={stage} data-count={lines.length}>
      <h3 className="zk-claim-box-title">{title}</h3>
      {notice}
      <Lines lines={lines} usdRate={usdRate} />
      <dl className="zk-claim-sum">
        <div>
          <dt>You receive</dt>
          <dd>
            {approximate && 'about '}
            <strong data-testid={amountTestId}>{zecText(totalAtoms)}</strong>
            {usd !== null && <span className="zk-muted" data-testid="claim-review-usd"> ({usd})</span>}
          </dd>
        </div>
        <div>
          <dt>To</dt>
          <dd>
            Your wallet <code title={wallet} data-testid="claim-review-wallet">{shortAddress(wallet)}</code>
          </dd>
        </div>
        <div>
          <dt>Network cost</dt>
          <dd data-testid="claim-review-cost">{networkCost}</dd>
        </div>
        <div>
          <dt>Approvals</dt>
          <dd data-testid="claim-review-approvals">{transactions}</dd>
        </div>
      </dl>
      <details className="zk-claim-details zk-small" data-testid="claim-review-details">
        <summary>Details</summary>
        <div className="zk-claim-details-body">{details}</div>
      </details>
      <div className="zk-claim-actions">
        <button type="button" className="zk-btn zk-btn-primary zk-claim-go" data-testid={primary.testId} aria-busy={primary.busy ? 'true' : undefined} disabled={primary.busy} onClick={primary.onClick}>
          {primary.label}
        </button>
        {cancel && (
          <button type="button" className="zk-btn-sm" data-testid={cancel.testId} disabled={cancel.disabled} onClick={cancel.onClick}>
            Cancel
          </button>
        )}
      </div>
      {progress}
      {children}
    </div>
  );
}
