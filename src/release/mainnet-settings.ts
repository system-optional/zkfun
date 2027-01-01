export const MAINNET_GENESIS_HASH = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';

export const PLACEHOLDER_PREFIX = 'TO-FILL';

export type BoostLaunchSetting =
  | Readonly<{ mode: 'unset' }>
  | Readonly<{ mode: 'off' }>
  | Readonly<{ mode: 'on'; recipient: string; lamports: Readonly<{ h1: bigint; h4: bigint; h12: bigint; h24: bigint }> }>;

export const ZKFUN_FEES_WALLET: string = '3X5tZVhgiEv1BKHa8LXY6t79qasG3v7yrNVypsbPpjBe';

export const MAINNET_RELEASE_SETTINGS = Object.freeze({
  feeWallet: ZKFUN_FEES_WALLET,

  boostAtLaunch: {
    mode: 'on',
    recipient: ZKFUN_FEES_WALLET,
    lamports: { h1: 300_000_000n, h4: 600_000_000n, h12: 1_000_000_000n, h24: 1_500_000_000n },
  } as BoostLaunchSetting,

  relayPublisherWallet: '35xf5WVHgsyza2nCr8iuo5kAN6UMNrCHgdsZA6vCHiWT',

  backupRelayUrl: 'https://zkfun-backup-relay.zkfun.workers.dev/rpc',
});
