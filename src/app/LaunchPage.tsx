import type { WalletController } from '../wallet/wallet';
import type { AppEnvironment } from './environment';
import { LaunchPanel } from './LaunchPanel';

export function LaunchPage({ wallet, environment }: { wallet: WalletController; environment: AppEnvironment }) {
  return (
    <div data-testid="launch-page">
      <div className="zk-page-head">
        <div>
          <h1>Launch</h1>
          <p className="zk-muted">Create a token with fixed public rules. You see every cost before your wallet is asked.</p>
        </div>
      </div>
      <LaunchPanel wallet={wallet} environment={environment} />
    </div>
  );
}
