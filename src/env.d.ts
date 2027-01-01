interface ImportMetaEnv {
  readonly VITE_ZKFUN_RELAY_URL?: string;
  readonly VITE_ZKFUN_RELAY_WALLET?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
