export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export function canonicalJson(value: JsonValue): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isSafeInteger(value)) throw new TypeError(`canonical JSON numbers must be safe integers, got ${value}`);
      return String(value);
    case 'object': {
      if (Array.isArray(value)) return `[${value.map((v: JsonValue) => canonicalJson(v)).join(',')}]`;
      const record = value as { readonly [key: string]: JsonValue };
      return `{${Object.keys(record)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key] as JsonValue)}`)
        .join(',')}}`;
    }
    default:
      throw new TypeError(`unsupported canonical JSON value of type ${typeof value}`);
  }
}

export function canonicalJsonBytes(value: JsonValue): Uint8Array {
  return new TextEncoder().encode(canonicalJson(value));
}

export function parseCanonicalJson(bytes: Uint8Array): JsonValue {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const value = JSON.parse(text) as JsonValue;
  const canonical = canonicalJsonBytes(value);
  if (canonical.length !== bytes.length || canonical.some((b, i) => b !== bytes[i])) throw new Error('document is not canonical JSON');
  return value;
}
