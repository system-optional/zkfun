export const RECORD_PROGRAM = 'recr1L3PCGKLbckBqMNcJhuuyU1zgo8nBhfLVsJNwr5';
export const RECORD_SEED = 'zkfun-relay-v1';
export const HEADER_LEN = 33;
export const DATA_LEN = 100;
export const ACCOUNT_LEN = HEADER_LEN + DATA_LEN;
export const TEXT_PREFIX = 'zkfun-relay:v1:';
export const URL_PATTERN = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/;

export function encodeText(url) {
  if (typeof url !== 'string' || !URL_PATTERN.test(url)) throw new Error('relay address must match https://<name>.trycloudflare.com');
  const text = `${TEXT_PREFIX}${url}`;
  if (text.length > DATA_LEN) throw new Error('relay address too long for the record');
  return text;
}

export function parseText(text) {
  if (typeof text !== 'string' || !text.startsWith(TEXT_PREFIX)) return null;
  const url = text.slice(TEXT_PREFIX.length);
  return URL_PATTERN.test(url) ? url : null;
}

export function encodeRecordData(url) {
  const out = new Uint8Array(DATA_LEN);
  out.set(new TextEncoder().encode(encodeText(url)));
  return out;
}

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = '';
  while (n > 0n) { s = ALPHABET[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = '1' + s; }
  return s;
}

function fromBase64(b64) {
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function addressFromAccount(info, walletPubkey) {
  if (!info || info.owner !== RECORD_PROGRAM) return null;
  const data = Array.isArray(info.data) && info.data[1] === 'base64' ? info.data[0] : null;
  if (typeof data !== 'string') return null;
  let bytes;
  try { bytes = fromBase64(data); } catch { return null; }
  if (bytes.length < HEADER_LEN || bytes[0] !== 1) return null;
  if (base58(bytes.subarray(1, HEADER_LEN)) !== walletPubkey) return null;
  let end = bytes.length;
  while (end > HEADER_LEN && bytes[end - 1] === 0) end--;
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(HEADER_LEN, end)); } catch { return null; }
  return parseText(text);
}

export async function readRelayAddress(rpcUrl, walletPubkey, recordPubkey, fetchImpl = fetch) {
  const res = await fetchImpl(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(3000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [recordPubkey, { encoding: 'base64', commitment: 'confirmed' }] }) });
  if (!res.ok) throw new Error(`getAccountInfo: HTTP ${res.status}`);
  const j = await res.json();
  if (j.error) throw new Error(`getAccountInfo: ${j.error.message}`);
  return addressFromAccount(j.result?.value ?? null, walletPubkey);
}
