import { getAddressDecoder, getPublicKeyFromAddress, isAddress, verifySignature, type Address, type SignatureBytes } from '@solana/kit';
import { getWallets } from '@wallet-standard/app';
import type { IdentifierString, Wallet, WalletAccount } from '@wallet-standard/base';
import {
  StandardConnect,
  StandardDisconnect,
  StandardEvents,
  type StandardConnectFeature,
  type StandardDisconnectFeature,
  type StandardEventsFeature,
} from '@wallet-standard/features';

import { walletErrorText } from '../chain/wallet-error';
import { MOBILE_CONNECT_CANCELLED_MESSAGE, MOBILE_CONNECT_TIMEOUT_MESSAGE, type AbandonReason, type PendingConnectGuard } from './pending-connect';

export const SOLANA_MAINNET_CHAIN: IdentifierString = 'solana:mainnet';

export const MOBILE_WALLET_ADAPTER_NAME = 'Mobile Wallet Adapter';

export type DiscoveredWallet = Readonly<{ name: string; icon: string; canDisconnect: boolean; sameName: number }>;
export type ConnectedAccount = Readonly<{ address: Address; label: string | null }>;

export type WalletState = Readonly<{
  wallets: readonly DiscoveredWallet[];
  status: 'disconnected' | 'connecting' | 'connected';
  connected: Readonly<{ walletName: string; accounts: readonly ConnectedAccount[] }> | null;
  error: string | null;
}>;

const SOLANA_SIGN_TRANSACTION = 'solana:signTransaction';
const SOLANA_SIGN_MESSAGE = 'solana:signMessage';
type SolanaSignTransactionFeature = {
  readonly [SOLANA_SIGN_TRANSACTION]: {
    readonly supportedTransactionVersions: readonly ('legacy' | 0 | 1)[];
    signTransaction(
      ...inputs: readonly { account: WalletAccount; transaction: Uint8Array; chain?: IdentifierString }[]
    ): Promise<readonly { signedTransaction: Uint8Array }[]>;
  };
};
type SolanaSignMessageFeature = {
  readonly [SOLANA_SIGN_MESSAGE]: {
    signMessage(...inputs: readonly { account: WalletAccount; message: Uint8Array }[]): Promise<readonly { signedMessage: Uint8Array; signature: Uint8Array }[]>;
  };
};

export type CreatorSigner = Readonly<{
  address: Address;
  publicKey: Uint8Array;
  walletName: string;
  signTransaction(transaction: Uint8Array): Promise<Uint8Array>;
  signTransactions?(transactions: readonly Uint8Array[]): Promise<readonly Uint8Array[]>;
  signMessage(message: Uint8Array): Promise<Uint8Array>;
}>;

export type WalletController = Readonly<{
  getState(): WalletState;
  getSigner(): CreatorSigner | null;
  subscribe(listener: () => void): () => void;
  connect(walletName: string, options?: Readonly<{ silent?: boolean }>): Promise<void>;
  restore(walletName: string, waitMs?: number): Promise<void>;
  disconnect(): Promise<void>;
  destroy(): void;
}>;

export type WalletRegistry = Readonly<{
  get(): readonly Wallet[];
  on(event: 'register' | 'unregister', listener: (...wallets: Wallet[]) => void): () => void;
}>;

export function isSolanaMainnetWallet(wallet: Wallet, chain: IdentifierString = SOLANA_MAINNET_CHAIN): boolean {
  return StandardConnect in wallet.features && wallet.chains.includes(chain);
}

export function canSignForZkfun(wallet: Wallet): boolean {
  const tx = (wallet.features as Partial<SolanaSignTransactionFeature>)[SOLANA_SIGN_TRANSACTION];
  return (
    typeof tx?.signTransaction === 'function' &&
    Array.isArray(tx.supportedTransactionVersions) &&
    tx.supportedTransactionVersions.includes(0)
  );
}

export function createWalletController(
  options: Readonly<{
    registry?: WalletRegistry;
    chain?: IdentifierString;
    beforeRequest?: (walletName: string) => Promise<void>;
    afterRequest?: (walletName: string) => void;
    pendingConnect?: (walletName: string) => PendingConnectGuard | null;
  }> = {},
): WalletController {
  const registry = options.registry ?? getWallets();
  const chain = options.chain ?? SOLANA_MAINNET_CHAIN;
  const pendingConnect = options.pendingConnect;
  const listeners = new Set<() => void>();
  let active: { wallet: Wallet; accounts: readonly WalletAccount[]; offChange: (() => void) | null } | null = null;
  let attempt = 0;
  let state: WalletState = { wallets: [], status: 'disconnected', connected: null, error: null };

  const setState = (next: Partial<WalletState>) => {
    state = { ...state, ...next };
    listeners.forEach((listener) => listener());
  };

  const solanaWallets = () => registry.get().filter((wallet) => isSolanaMainnetWallet(wallet, chain));

  const refresh = () => {
    const wallets = solanaWallets();
    const described: DiscoveredWallet[] = [];
    for (const wallet of wallets.filter((w) => canSignForZkfun(w) || refusedAsSignAndSendOnly.has(w))) {
      const sameName = wallets.filter((w) => w.name === wallet.name).length;
      if (described.some((d) => d.name === wallet.name)) continue;
      described.push({ name: wallet.name, icon: wallet.icon, canDisconnect: StandardDisconnect in wallet.features, sameName });
    }
    if (active && !wallets.includes(active.wallet)) {
      clearActive();
      setState({ wallets: described, status: 'disconnected', connected: null, error: 'Wallet was removed' });
      return;
    }
    setState({ wallets: described });
  };

  const clearActive = () => {
    active?.offChange?.();
    active = null;
  };

  const validAccounts = (accounts: readonly WalletAccount[]): WalletAccount[] =>
    accounts
      .filter((account) => account.chains.length === 0 || account.chains.includes(chain))
      .filter((account) => isAddress(account.address) && publicKeyMatches(account));
  const toAccounts = (accounts: readonly WalletAccount[]): ConnectedAccount[] =>
    validAccounts(accounts).map((account) => ({ address: account.address as Address, label: account.label ?? null }));

  const refusedAsSignAndSendOnly = new WeakSet<Wallet>();
  const refuseSignAndSendOnly = (wallet: Wallet) => {
    refusedAsSignAndSendOnly.add(wallet);
    attempt++;
    clearActive();
    setState({ status: 'disconnected', connected: null, error: SIGN_AND_SEND_ONLY_MESSAGE });
    const feature = (wallet.features as Partial<StandardDisconnectFeature>)[StandardDisconnect];
    void feature?.disconnect().catch(() => undefined);
  };

  const offRegister = registry.on('register', refresh);
  const offUnregister = registry.on('unregister', refresh);
  refresh();

  const controller: WalletController = {
    getState: () => state,
    getSigner() {
      const current = active;
      const account = current?.accounts[0];
      if (!current || !account) return null;
      const txFeature = (current.wallet.features as Partial<SolanaSignTransactionFeature>)[SOLANA_SIGN_TRANSACTION];
      const msgFeature = (current.wallet.features as Partial<SolanaSignMessageFeature>)[SOLANA_SIGN_MESSAGE];
      if (!txFeature || !txFeature.supportedTransactionVersions.includes(0)) return null;
      const stillActive = () => {
        if (active !== current || active.accounts[0] !== account) throw new Error('The wallet account changed; request cancelled');
      };
      return {
        address: account.address as Address,
        publicKey: Uint8Array.from(account.publicKey),
        walletName: current.wallet.name,
        async signTransaction(transaction) {
          stillActive();
          await options.beforeRequest?.(current.wallet.name);
          stillActive();
          const [output] = await txFeature.signTransaction({ account, transaction: Uint8Array.from(transaction), chain }).finally(() => options.afterRequest?.(current.wallet.name));
          stillActive();
          if (!output || !(output.signedTransaction instanceof Uint8Array)) throw new Error('The wallet returned no signed transaction');
          return Uint8Array.from(output.signedTransaction);
        },
        async signTransactions(transactions) {
          stillActive();
          await options.beforeRequest?.(current.wallet.name);
          stillActive();
          const outputs = await txFeature.signTransaction(...transactions.map((t) => ({ account, transaction: Uint8Array.from(t), chain }))).finally(() => options.afterRequest?.(current.wallet.name));
          stillActive();
          if (!Array.isArray(outputs) || outputs.some((o) => !o || !(o.signedTransaction instanceof Uint8Array))) throw new Error('The wallet returned no signed transactions');
          return outputs.map((o) => Uint8Array.from(o.signedTransaction));
        },
        async signMessage(message) {
          if (!msgFeature) throw new Error(NO_MESSAGE_SIGNING_MESSAGE);
          stillActive();
          await options.beforeRequest?.(current.wallet.name);
          stillActive();
          const [output] = await msgFeature.signMessage({ account, message: Uint8Array.from(message) }).finally(() => options.afterRequest?.(current.wallet.name));
          stillActive();
          if (!output || !(output.signature instanceof Uint8Array) || output.signature.length !== 64) throw new Error('The wallet returned no valid signature');
          if (!signedMessageMatches(output.signedMessage, message, output.signature)) throw new Error('The wallet signed different message bytes');
          if (!(await verifySignature(await getPublicKeyFromAddress(account.address as Address), Uint8Array.from(output.signature) as SignatureBytes, Uint8Array.from(message)))) {
            throw new Error('The wallet returned a signature that does not match the message');
          }
          return Uint8Array.from(output.signature);
        },
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async connect(walletName, options = {}) {
      const silent = options.silent === true;
      const named = solanaWallets().filter((w) => w.name === walletName);
      const wallet = named[0];
      if (!wallet) {
        setState(silent ? { status: 'disconnected' } : { error: `Wallet "${walletName}" is not available` });
        return;
      }
      if (named.length > 1) {
        attempt++;
        clearActive();
        setState({ status: 'disconnected', connected: null, error: sameNameMessage(walletName, named.length) });
        return;
      }
      if (!canSignForZkfun(wallet) && !(refusedAsSignAndSendOnly.has(wallet) && !silent)) {
        setState(silent ? { status: 'disconnected' } : { error: `Wallet "${walletName.slice(0, 64)}" cannot sign Solana transactions and messages for zkfun` });
        return;
      }
      clearActive();
      const current = ++attempt;
      setState({ status: 'connecting', connected: null, error: null });
      const guard = silent ? null : (pendingConnect?.(wallet.name) ?? null);
      let stopWatch = () => {};
      const abandoned = guard
        ? new Promise<never>((_, reject) => {
            stopWatch = guard.watch((reason) => reject(new PendingConnectAbandoned(reason)));
          })
        : null;
      try {
        const feature = (wallet.features as StandardConnectFeature)[StandardConnect];
        const request = feature.connect(silent ? { silent: true } : undefined);
        const { accounts } = await (abandoned ? Promise.race([request, abandoned]) : request);
        stopWatch();
        if (current !== attempt) return;
        const connectedAccounts = toAccounts(accounts);
        if (connectedAccounts.length === 0) {
          setState(silent ? { status: 'disconnected', error: null } : { status: 'disconnected', error: 'The wallet did not authorize a Solana mainnet account' });
          return;
        }
        const events = (wallet.features as Partial<StandardEventsFeature>)[StandardEvents];
        const offChange =
          events?.on('change', (properties) => {
            if (active?.wallet !== wallet) return;
            if (properties.features && !canSignForZkfun(wallet)) {
              refuseSignAndSendOnly(wallet);
              return;
            }
            if (!properties.accounts) return;
            const next = toAccounts(properties.accounts);
            if (next.length === 0) {
              clearActive();
              setState({ status: 'disconnected', connected: null });
            } else {
              active.accounts = validAccounts(properties.accounts);
              setState({ connected: { walletName: wallet.name, accounts: next } });
            }
          }) ?? null;
        active = { wallet, accounts: validAccounts(accounts), offChange };
        if (!canSignForZkfun(wallet)) {
          refuseSignAndSendOnly(wallet);
          return;
        }
        setState({ status: 'connected', connected: { walletName: wallet.name, accounts: connectedAccounts } });
      } catch (error) {
        stopWatch();
        if (current !== attempt) return;
        if (guard && error instanceof PendingConnectAbandoned) {
          attempt++;
          setState({ status: 'disconnected', connected: null, error: error.reason === 'timeout' ? MOBILE_CONNECT_TIMEOUT_MESSAGE : MOBILE_CONNECT_CANCELLED_MESSAGE });
          try {
            guard.closeWalletUi();
          } catch {}
          const forget = (wallet.features as Partial<StandardDisconnectFeature>)[StandardDisconnect];
          void forget?.disconnect().catch(() => undefined);
          return;
        }
        const message = guard && isCancellation(error) ? MOBILE_CONNECT_CANCELLED_MESSAGE : connectErrorMessage(error);
        setState(silent ? { status: 'disconnected', connected: null, error: null } : { status: 'disconnected', connected: null, error: message });
      }
    },
    async restore(walletName, waitMs = 3_000) {
      if (state.status !== 'disconnected') return;
      const before = attempt;
      if (!solanaWallets().some((w) => w.name === walletName)) {
        setState({ status: 'connecting' });
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            off();
            resolve();
          };
          const timer = setTimeout(done, waitMs);
          const off = registry.on('register', () => {
            if (solanaWallets().some((w) => w.name === walletName)) done();
          });
        });
        if (attempt !== before) return;
        if ((state.status as WalletState['status']) === 'connecting' && active === null) setState({ status: 'disconnected' });
      }
      await controller.connect(walletName, { silent: true });
    },
    async disconnect() {
      attempt++;
      const wallet = active?.wallet;
      clearActive();
      setState({ status: 'disconnected', connected: null, error: null });
      const feature = wallet && (wallet.features as Partial<StandardDisconnectFeature>)[StandardDisconnect];
      if (feature) {
        try {
          await feature.disconnect();
        } catch {}
      }
    },
    destroy() {
      offRegister();
      offUnregister();
      clearActive();
      listeners.clear();
    },
  };
  return controller;
}

function publicKeyMatches(account: WalletAccount): boolean {
  try {
    return account.publicKey.length === 32 && getAddressDecoder().decode(account.publicKey) === account.address;
  } catch {
    return false;
  }
}

export const NO_MESSAGE_SIGNING_MESSAGE = 'This wallet cannot sign messages, which changing creator links and message needs. Launching and trading work. Nothing was signed.';

export const SIGN_AND_SEND_ONLY_MESSAGE =
  'This wallet app can only sign and send in one step. zkfun checks every signed transaction before it is sent, so it needs a wallet that can sign without sending. Nothing was signed. Try another Solana wallet app.';

export function signedMessageMatches(signed: unknown, message: Uint8Array, signature: Uint8Array): boolean {
  if (!(signed instanceof Uint8Array)) return false;
  const prefixMatches = (n: number) => signed.length >= n && message.every((b, i) => signed[i] === b);
  if (signed.length === message.length) return prefixMatches(message.length);
  return signed.length === message.length + 64 && prefixMatches(message.length) && signature.every((b, i) => signed[message.length + i] === b);
}

export function sameNameMessage(walletName: string, count: number): string {
  return `${count} wallets in this browser call themselves "${walletName.slice(0, 64)}". zkfun did not connect to any of them, because one may be pretending to be the other. Turn off or remove the browser extension you do not recognise, then reload this page.`;
}

class PendingConnectAbandoned extends Error {
  constructor(readonly reason: AbandonReason) {
    super(reason === 'timeout' ? 'The wallet app did not answer' : 'The wallet connection was not completed');
  }
}

function isCancellation(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code: unknown }).code : null;
  return code === 4001 || /reject|declin|cancel|denied|closed|dropped|timed out|timeout/i.test(walletErrorText(error));
}

function connectErrorMessage(error: unknown): string {
  const message = walletErrorText(error);
  const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code: unknown }).code : null;
  if (code === 4001 || /reject|declin|cancel|denied|closed/i.test(message)) {
    return `Connection declined in the wallet (${message.slice(0, 120)}). Nothing was connected; you can try again at any time.`;
  }
  return `Connection was not completed: ${message.slice(0, 200)}`;
}
