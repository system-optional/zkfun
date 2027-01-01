export const U64_MAX = 2n ** 64n - 1n;

const MAX_INPUT_CHARS = 40;
const AMOUNT_PATTERN = /^(\d*)(?:\.(\d*))?$/;

export type ParsedAmount = Readonly<{ ok: true; atoms: bigint }> | Readonly<{ ok: false; error: string }>;

export function parseTokenAmount(input: string, decimals: number): ParsedAmount {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw new RangeError('decimals must be 0-18');
  const text = input.trim();
  if (text === '') return { ok: false, error: 'Enter an amount.' };
  if (text.length > MAX_INPUT_CHARS) return { ok: false, error: 'Amount is too long.' };
  const match = text.match(AMOUNT_PATTERN);
  const whole = match?.[1] ?? '';
  const fraction = match?.[2] ?? '';
  if (!match || (whole === '' && fraction === '')) return { ok: false, error: 'Use digits and at most one decimal point (for example 1.5).' };
  if (fraction.length > decimals) return { ok: false, error: `At most ${decimals} decimal places are allowed.` };
  const atoms = BigInt(whole || '0') * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0') || '0');
  if (atoms === 0n) return { ok: false, error: 'Amount must be greater than zero.' };
  if (atoms > U64_MAX) return { ok: false, error: 'Amount is too large.' };
  return { ok: true, atoms };
}

export function formatTokenAmount(atoms: bigint, decimals: number): string {
  if (atoms < 0n) return `-${formatTokenAmount(-atoms, decimals)}`;
  const scale = 10n ** BigInt(decimals);
  const fraction = (atoms % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return fraction ? `${atoms / scale}.${fraction}` : (atoms / scale).toString();
}
