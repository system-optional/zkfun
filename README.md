# zkfun

zkfun is an experiment: what happens when a useful Web3 app is built without automatically adding the Web2 gatekeeping, data harvesting and targeted advertising stack back into it? Each Web2 layer was left out unless the app actually needed it, to find out what a working app still requires.

The result is a Solana memecoin launchpad where each token is paired with wrapped ZEC. There are no accounts, no sign-ups and no user database: everything the site shows comes from public Solana and Arweave data, checked in your browser. Launches use Meteora's Dynamic Bonding Curve (DBC) and graduate to Meteora's DAMM v2 pool. The site's files are stored permanently on Arweave and reached at zkfun.sns. It runs in your browser: there is no zkfun web server. By default most requests go to free public Solana nodes, and zkfun's small RPC relay (below) handles what they can't, such as listing new tokens, and is the fallback. If you set your own RPC in the app, zkfun's relay is not used (free public nodes may still serve as a fallback, unless you choose strict mode).

## Use zkfun

Open zkfun.sns.

Android app: download it from this repo's Releases page. Each release lists the app file, its SHA-256, its permanent copy on Arweave and what changed. How to check and install it: Docs → Android app on the site.

## Build the site

Node 24.14.0 (see `.node-version`) and pnpm via corepack.

```
corepack pnpm install --frozen-lockfile
ZKFUN_RELEASE_BUILD=1 \
VITE_ZKFUN_RELAY_URL=https://zkfun-backup-relay.zkfun.workers.dev/rpc \
VITE_ZKFUN_RELAY_WALLET=35xf5WVHgsyza2nCr8iuo5kAN6UMNrCHgdsZA6vCHiWT \
corepack pnpm build
```

The output is in `dist/`. List the hash of every file:

```
cd dist && find . -type f | sed 's#^\./##' | LC_ALL=C sort | xargs sha256sum
```

Each release's notes publish this list. Every line must match; the sha256 of the whole list is the release's bundle hash.

## Build the Android app

The app is a standalone Android app that bundles the site, built with open-source tools only. You need Linux x86-64 with `tar`, `unzip` and `dpkg-deb`. Fetch the build tools once (about 240 MB, stored in `.tmp-apk/`):

```
node android/setup-static-tools.mjs
```

Build the site as above, then:

```
node android/build-apk-oss.mjs --unsigned --origin https://zkfun.sns --package-id fun.zkfun.app \
  --version-name 1.0.0 --version-code 1 --publisher 9D4K9AQh7ABvUVF4upxKWb9iXyn8kkjaAi1ZSrk3qw7z --sequence 1 \
  --dist ./dist --out ./apk-out
```

This builds the unsigned APK; its SHA-256 is listed in the release notes. Signing only adds a signature block to the APK, so every file inside the signed app must be identical to the files in your build. Check it like this (`zkfun-1.0.0.apk` is the signed app from the release):

```
mkdir a b && unzip -q apk-out/*-unsigned.apk -d a && unzip -q zkfun-1.0.0.apk -d b && diff -r a b
```

To check a downloaded APK before installing it, compare its SHA-256 (`sha256sum zkfun-1.0.0.apk`) and its signing certificate (`apksigner verify --print-certs zkfun-1.0.0.apk`) with the values in the release notes. The signing certificate is also shown in the Android section of the zkfun Docs page. If either differs, do not install it.

## RPC relay

`relay/server.mjs` forwards Solana RPC calls from the site so that RPC provider API keys stay on the relay machine and never reach the browser. To try it locally with the example config, give it the URLs of two RPC providers you have (these may contain your API keys; they are read from the environment, never from the file):

```
ZKFUN_RELAY_PRIMARY_URL=<your RPC URL> ZKFUN_RELAY_BACKUP_URL=<another RPC URL> \
ZKFUN_RELAY_CONFIG=relay/relay.config.example.json node relay/server.mjs --port 8899 --host 127.0.0.1
```

The config lists the providers, which jobs and methods each may serve, and the allowed site origins. The example config accepts any origin for local testing; the production config (`relay/relay.config.production.json`) accepts browser calls only from https://zkfun.sns. The relay forwards only the listed methods, has no accounts and writes no request logs. To limit abuse, it keeps a scrambled (salted hash) form of each caller's IP address in memory, and drops it about a minute after that caller's last request.

`relay/backup/worker.mjs` is a Cloudflare Worker that holds no keys. It reads the main relay's current address from an on-chain record, forwards calls there, and falls back to free keyless public nodes when the main relay does not answer.

Its settings (`relay/backup/wrangler.toml`): `RELAY_WALLET` (the wallet that writes the record), `RELAY_RECORD` (the record account), `ALLOWED_ORIGINS`, and `ALLOWED_CONFIGS` (the zkfun launch config addresses it accepts token-list calls for and passes to the main relay, the same list as `allowedConfigs` in the production relay config). Like the main relay, it keeps only a keyed hash of the caller's IP address for rate limiting; it drops the hash about a minute after the caller's last request (Workers have no timers, so idle hashes are removed the next time the Worker handles any request). Solana's own node refuses Cloudflare Workers, so the backup cannot list new tokens or answer the blockhash check; those wait for the main relay.

## License

MIT. See `LICENSE`.
