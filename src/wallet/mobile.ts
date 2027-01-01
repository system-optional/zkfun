import { registerMwa, type Authorization, type AuthorizationCache } from '@solana-mobile/wallet-standard-mobile';

export { MOBILE_WALLET_ADAPTER_NAME } from './wallet';

export function createMemoryAuthorizationCache(): AuthorizationCache {
  let current: Authorization | undefined;
  return {
    clear: async () => void (current = undefined),
    get: async () => current,
    set: async (authorization) => void (current = authorization),
  };
}

export function registerMobileWalletAdapter(options: Readonly<{ origin: string; iconPath: string }>): void {
  try {
    registerMwa({
      appIdentity: { name: 'zkfun', uri: options.origin, icon: options.iconPath },
      authorizationCache: createMemoryAuthorizationCache(),
      chains: ['solana:mainnet'],
      chainSelector: { select: async () => 'solana:mainnet' },
      onWalletNotFound: async () => undefined,
    });
  } catch {}
}
