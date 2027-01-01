import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './app/App';
import { PRODUCTION_APP_ENVIRONMENT } from './app/environment';
import { startRelayDiscovery } from './chain/relay-address';
import { tidyAddress } from './app/route';
import { createBrowserSessionStore } from './app/session';
import { createBrowserWalletMemory } from './app/wallet-memory';
import { registerMobileWalletAdapter } from './wallet/mobile';
import { MOBILE_WALLET_ADAPTER_NAME, createWalletController } from './wallet/wallet';
import { browserPendingConnectGuard } from './wallet/pending-connect';
import { noteWalletRequestFinished, requestWalletContinue } from './app/wallet-continue';

const tidy = tidyAddress(location.pathname, location.search, location.hash);
if (tidy !== null) history.replaceState(history.state, '', tidy);

registerMobileWalletAdapter({ origin: location.origin, iconPath: 'zkfun-icon.svg' });
const mobileConnectGuard = browserPendingConnectGuard();
const wallet = createWalletController({
  beforeRequest: (name) => (name === MOBILE_WALLET_ADAPTER_NAME ? requestWalletContinue(name) : Promise.resolve()),
  afterRequest: (name) => name === MOBILE_WALLET_ADAPTER_NAME && noteWalletRequestFinished(),
  pendingConnect: (name) => (name === MOBILE_WALLET_ADAPTER_NAME ? mobileConnectGuard : null),
});

startRelayDiscovery();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App wallet={wallet} environment={PRODUCTION_APP_ENVIRONMENT} session={createBrowserSessionStore()} walletMemory={createBrowserWalletMemory()} />
  </StrictMode>,
);

