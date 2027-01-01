export function resolveAllowedOrigins(configOrigins, extraEnv) {
  const extras = String(extraEnv ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  for (const o of extras) {
    let u;
    try { u = new URL(o); } catch { throw new Error(`extra allowed origin is not a URL: ${o}`); }
    if (u.protocol !== 'https:' || u.origin !== o || o.includes('*') || /^https:\/\/REPLACE/i.test(o)) {
      throw new Error(`extra allowed origin must be exactly https://host (no path, no wildcard, no placeholder): ${o}`);
    }
  }
  return [...new Set([...(configOrigins ?? []), ...extras])];
}
