#!/usr/bin/env node
import { readFileSync } from 'node:fs';

import { resolveAllowedOrigins } from './origins.mjs';
import { createRelay } from './relay.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const configPath = arg('config', process.env.ZKFUN_RELAY_CONFIG);
if (!configPath) {
  console.error('usage: ZKFUN_RELAY_CONFIG=<config.json> node relay/server.mjs [--port N] [--host H]');
  process.exit(2);
}
const config = JSON.parse(readFileSync(configPath, 'utf8'));
if (config.production === true) {
  const origins = Array.isArray(config.allowedOrigins) ? config.allowedOrigins : [];
  if (origins.length === 0 || origins.some((o) => typeof o !== 'string' || o.includes('*') || /REPLACE/i.test(o))) {
    console.error('production config: allowedOrigins must be a non-empty list of exact https origins (no "*", no placeholder)');
    process.exit(2);
  }
  const configs = config.allowedConfigs;
  if (!Array.isArray(configs) || configs.length === 0 || configs.some((c) => typeof c !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(c))) {
    console.error('production config: allowedConfigs must be the list of the pinned zkfun config addresses (null, empty or a placeholder is refused; the mainnet policy pin step writes it)');
    process.exit(2);
  }
  const fees = config.launchFeeAccounts;
  if (fees !== undefined && (!Array.isArray(fees) || fees.some((c) => typeof c !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(c)))) {
    console.error('production config: launchFeeAccounts must be a list of addresses (the policy\'s launch-fee token account)');
    process.exit(2);
  }
}
const providers = (config.providers ?? []).map((p) => {
  const url = p.urlEnv ? process.env[p.urlEnv] : p.url;
  if (!url) {
    console.error(`provider ${p.label}: environment variable ${p.urlEnv} is not set`);
    process.exit(2);
  }
  return { label: p.label, url, jobs: p.jobs, methods: p.methods, maxAccountsPerCall: p.maxAccountsPerCall, rateLimitCooldownMs: p.rateLimitCooldownMs, rateLimit: p.rateLimit };
});
const relay = createRelay({
  providers,
  allowedOrigins: resolveAllowedOrigins(config.allowedOrigins, process.env.ZKFUN_RELAY_EXTRA_ORIGINS),
  allowedConfigs: config.allowedConfigs,
  launchFeeAccounts: config.launchFeeAccounts,
  trustProxy: config.trustProxy === true,
  ...(config.trustedProxyHops !== undefined ? { trustedProxyHops: config.trustedProxyHops } : {}),
  metricsToken: process.env.ZKFUN_RELAY_METRICS_TOKEN || null,
  limits: config.limits,
  ...(config.cachePolicy !== undefined ? { cachePolicy: config.cachePolicy } : {}),
});
const address = await relay.listen(Number(arg('port', config.port ?? 8899)), arg('host', config.host ?? '127.0.0.1'));
console.log(`zkfun relay on ${address}: ${providers.map((p) => `${p.label}[${(p.jobs ?? ['all']).join(',')}${p.methods ? `; only ${p.methods.join(',')}` : ''}]`).join(' -> ')}`);
const stop = () => relay.close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
