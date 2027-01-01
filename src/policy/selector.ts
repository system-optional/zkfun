import type { Address } from '@solana/kit';

export type Rational = Readonly<{ num: bigint; den: bigint }>;

export const ZEC_ATOMS_PER_ZEC = 100_000_000n;

export const APPROVED_THRESHOLDS_ATOMS: readonly bigint[] = Object.freeze([
  2_000_000_000_000n,
  800_000_000_000n,
  300_000_000_000n,
  100_000_000_000n,
  40_000_000_000n,
  15_000_000_000n,
  5_000_000_000n,
  2_000_000_000n,
  800_000_000n,
  300_000_000n,
  100_000_000n,
  40_000_000n,
  20_000_000n,
  8_000_000n,
]);

export const HARD_FALLBACK_THRESHOLD_ATOMS = 2_000_000_000n;

const TARGET_GRADUATION_FDV_USD = 100_000n;
const GRADUATION_FDV_PER_THRESHOLD = 5n;

export function selectThresholdAtoms(priceUsdPerZec: Rational): bigint {
  const { num, den } = priceUsdPerZec;
  if (den <= 0n || num <= 0n) {
    throw new RangeError('selector requires a positive price with a positive denominator');
  }
  const target = TARGET_GRADUATION_FDV_USD * ZEC_ATOMS_PER_ZEC * den;
  let best: bigint | undefined;
  let bestDistance = 0n;
  for (const q of APPROVED_THRESHOLDS_ATOMS) {
    const diff = GRADUATION_FDV_PER_THRESHOLD * q * num - target;
    const distance = diff < 0n ? -diff : diff;
    if (best === undefined || distance < bestDistance || (distance === bestDistance && q < best)) {
      best = q;
      bestDistance = distance;
    }
  }
  return best!;
}

export function pythPriceToRational(mantissa: bigint, exponent: number): Rational {
  if (!Number.isInteger(exponent)) throw new RangeError('exponent must be an integer');
  return exponent >= 0
    ? { num: mantissa * 10n ** BigInt(exponent), den: 1n }
    : { num: mantissa, den: 10n ** BigInt(-exponent) };
}

export function orcaSqrtPriceToRational(sqrtPriceX64: bigint, decimalsA: number, decimalsB: number): Rational {
  if (!Number.isInteger(decimalsA) || !Number.isInteger(decimalsB) || decimalsA < decimalsB) throw new RangeError('unsupported decimals');
  return { num: sqrtPriceX64 * sqrtPriceX64 * 10n ** BigInt(decimalsA - decimalsB), den: 1n << 128n };
}

export function formatZecAtoms(atoms: bigint): string {
  const whole = atoms / ZEC_ATOMS_PER_ZEC;
  const fraction = (atoms % ZEC_ATOMS_PER_ZEC).toString().padStart(8, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export type ApprovedConfigEntry = Readonly<{
  thresholdAtoms: bigint;
  configAddress: Address | null;
}>;

export type ApprovedConfigRegistry = readonly ApprovedConfigEntry[];

export function createApprovedConfigRegistry(entries: readonly ApprovedConfigEntry[]): ApprovedConfigRegistry {
  if (entries.length !== APPROVED_THRESHOLDS_ATOMS.length) {
    throw new Error(`approved config registry must have exactly ${APPROVED_THRESHOLDS_ATOMS.length} entries`);
  }
  const seen = new Set<string>();
  entries.forEach((entry, i) => {
    if (entry.thresholdAtoms !== APPROVED_THRESHOLDS_ATOMS[i]) {
      throw new Error(`registry entry ${i} threshold ${entry.thresholdAtoms} is not the approved threshold`);
    }
    if (entry.configAddress !== null) {
      if (seen.has(entry.configAddress)) throw new Error(`duplicate config address ${entry.configAddress}`);
      seen.add(entry.configAddress);
    }
  });
  return Object.freeze(entries.map((entry) => Object.freeze({ ...entry })));
}

export const PRODUCTION_CONFIG_ADDRESSES: readonly (Address | null)[] = Object.freeze([
  '8FGx2Hh7gVda64ZRLA5j6R2yUTsPEYKt9SRzHt3p3FFR' as Address,
  'Fp7itE9XgVavyAjEThBjL4RbYuFLMmnkgTp9PNg1ivdD' as Address,
  '745WKWadb4vc8mqiYhAHQZ73mEH31yL4hsCVnbm6TYZN' as Address,
  'FfGyM1cxRAymM4fraWFt9zsBDJDnR8U5MBj7SprJsshN' as Address,
  'HUQ11mK1RbE3JeERiVhXy3SFfBsduqKRpJU8dJg71CMG' as Address,
  'DMSaSBYyfaUgt8hLd5ThTJHu2q9RHiJ1XbHwsLzvT584' as Address,
  '6DJHWPHGAimyBpNimbg8TTDXSrV25kWiioA7esHZb7mE' as Address,
  'AP2TeKr7yaXq6xWLucrmCK7dP19MHPXYbVq1eLFbuPTU' as Address,
  'BcpqLqQu7oeJZYLryywvAaTfwQRnjh7fZRULMGeHipqz' as Address,
  'J6JfGtL2GFyX7KZmV3Qo417ptGbT8bNJKBbqJtNzyxH8' as Address,
  '56VSP2weikZAH8DY5KvP7npXBfFRe7kJmouPqA386G86' as Address,
  'AQHcCUc8rzEC4FH8UmFweVuZZGAcTdyqD6GbmXvaYchc' as Address,
  'EEBR8RDZwzkE3ExSBsHtKX9as2CUjygBxEfadFkVrbbQ' as Address,
  'G6YnDXs5RHdshtFeJSircxPLuimBMXtSRi5fmuk3feKA' as Address,
]);

export const PRODUCTION_CONFIG_REGISTRY: ApprovedConfigRegistry = createApprovedConfigRegistry(
  APPROVED_THRESHOLDS_ATOMS.map((thresholdAtoms, i) => ({ thresholdAtoms, configAddress: PRODUCTION_CONFIG_ADDRESSES[i] ?? null })),
);

export function getRegistryEntryForThreshold(
  registry: ApprovedConfigRegistry,
  thresholdAtoms: bigint,
): ApprovedConfigEntry {
  const entry = registry.find((e) => e.thresholdAtoms === thresholdAtoms);
  if (!entry) throw new Error(`threshold ${thresholdAtoms} is not approved`);
  return entry;
}

export function findApprovedConfigByAddress(
  registry: ApprovedConfigRegistry,
  configAddress: Address,
): ApprovedConfigEntry | null {
  return registry.find((e) => e.configAddress !== null && e.configAddress === configAddress) ?? null;
}
