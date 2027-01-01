import {
  getAddressEncoder,
  getBase58Decoder,
  getBase58Encoder,
  getPublicKeyFromAddress,
  isAddress,
  verifySignature,
  type Address,
  type SignatureBytes,
} from '@solana/kit';

import { toHex } from '../chain/bytes';
import {
  DAMM_V2_CUSTOMIZABLE_CONFIG,
  DAMM_V2_PROGRAM,
  DBC_PROGRAM,
  ORCA_WHIRLPOOL_PROGRAM,
  ORCA_ZEC_USDC_POOL,
  SPL_TOKEN_PROGRAM,
  USDC_DECIMALS,
  USDC_MINT,
  WRAPPED_ZEC_DECIMALS,
  WRAPPED_ZEC_MINT,
} from '../chain/constants';
import { HEALTHY_MAX_AGE_SECONDS, ORCA_ORACLE_SOURCE, STALE_GRACE_MAX_AGE_SECONDS } from '../oracle/orca';
import {
  APPROVED_THRESHOLDS_ATOMS,
  HARD_FALLBACK_THRESHOLD_ATOMS,
  createApprovedConfigRegistry,
  type ApprovedConfigRegistry,
} from '../policy/selector';
import { canonicalJson, canonicalJsonBytes, type JsonValue } from './canonical-json';
import {
  BASE_TOKEN_DECIMALS,
  BASE_TOKEN_SUPPLY_ATOMS,
  LAUNCH_FEE_ATOMS,
  MAX_SELECTION_TO_CREATION_SLOTS,
  METAPLEX_TOKEN_METADATA_PROGRAM,
} from './constants';
import { associatedTokenAddress } from './instructions';

export const POLICY_MANIFEST_TYPE = 'zkfun-policy-manifest';
export const POLICY_MANIFEST_VERSION = 2;

export type PolicyManifestInputs = Readonly<{
  genesisHash: string;
  configAddresses: readonly Address[];
  launchFeeRecipient: Address;
}>;

export type SignedPolicyManifest = Readonly<{ manifest: JsonValue; authority: Address; signature: string }>;

export type PinnedPolicy = Readonly<{ authority: Address; sha256: string; arweaveId: string | null }>;

export type VerifiedPolicy = Readonly<{
  sha256: string;
  arweaveId: string | null;
  authority: Address;
  genesisHash: string;
  registry: ApprovedConfigRegistry;
  launchFeeRecipient: Address;
  launchFeeRecipientTokenAccount: Address;
  manifest: JsonValue;
}>;

export const PRODUCTION_PINNED_POLICY: PinnedPolicy | null = {
  authority: '9D4K9AQh7ABvUVF4upxKWb9iXyn8kkjaAi1ZSrk3qw7z' as Address,
  sha256: '227241e0aaa22c497eebcbca7a8b736a40ac9e16cb78bf3483ee5f9f35b64382',
  arweaveId: null,
};
export const PRODUCTION_SIGNED_POLICY: SignedPolicyManifest | null = {
  authority: '9D4K9AQh7ABvUVF4upxKWb9iXyn8kkjaAi1ZSrk3qw7z' as Address,
  signature: '4eRvPAa2Thh8CRfZSgXXeZPMZaEjuoCTJf1bCcVRxJW5y7U7kTrNsWumYn4W4oYCyWxXdih9xMBzjzBYLNBhAekv',
  manifest: {
    "type": "zkfun-policy-manifest",
    "version": 2,
    "cluster": {
      "genesisHash": "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"
    },
    "quote": {
      "mint": "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS",
      "tokenProgram": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      "decimals": 8
    },
    "programs": {
      "dynamicBondingCurve": "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN",
      "dammV2": "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG",
      "orcaWhirlpool": "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc",
      "metaplexTokenMetadata": "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"
    },
    "oracle": {
      "source": "orca-whirlpool-v1",
      "pool": "GTHKH8s82ZR8GTSFZ1dUu6wfdxhy59wpMShxzG5zjiPm",
      "tokenMintA": "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS",
      "tokenMintB": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      "priceField": "post_sqrt_price of the last Traded event the whirlpool program emits for the pool in a successful finalized transaction; spot price of the last trade",
      "price": "post_sqrt_price^2 * 10^2 / 2^128 USD per ZEC (USDC taken as 1 USD)",
      "updateOrder": "same-slot updates form a pre to post price chain; the update is the unique chain end, otherwise fail closed",
      "healthyMaxAgeSeconds": 180,
      "staleGraceMaxAgeSeconds": 86400,
      "fallbackThresholdAtoms": "2000000000",
      "selector": "Q* = argmin over approved Q of |5*Q*P - 100000|; exact tie chooses the smaller Q; integer/rational math",
      "maxSelectionToCreationSlots": 300
    },
    "configs": [
      {
        "thresholdAtoms": "2000000000000",
        "address": "8FGx2Hh7gVda64ZRLA5j6R2yUTsPEYKt9SRzHt3p3FFR"
      },
      {
        "thresholdAtoms": "800000000000",
        "address": "Fp7itE9XgVavyAjEThBjL4RbYuFLMmnkgTp9PNg1ivdD"
      },
      {
        "thresholdAtoms": "300000000000",
        "address": "745WKWadb4vc8mqiYhAHQZ73mEH31yL4hsCVnbm6TYZN"
      },
      {
        "thresholdAtoms": "100000000000",
        "address": "FfGyM1cxRAymM4fraWFt9zsBDJDnR8U5MBj7SprJsshN"
      },
      {
        "thresholdAtoms": "40000000000",
        "address": "HUQ11mK1RbE3JeERiVhXy3SFfBsduqKRpJU8dJg71CMG"
      },
      {
        "thresholdAtoms": "15000000000",
        "address": "DMSaSBYyfaUgt8hLd5ThTJHu2q9RHiJ1XbHwsLzvT584"
      },
      {
        "thresholdAtoms": "5000000000",
        "address": "6DJHWPHGAimyBpNimbg8TTDXSrV25kWiioA7esHZb7mE"
      },
      {
        "thresholdAtoms": "2000000000",
        "address": "AP2TeKr7yaXq6xWLucrmCK7dP19MHPXYbVq1eLFbuPTU"
      },
      {
        "thresholdAtoms": "800000000",
        "address": "BcpqLqQu7oeJZYLryywvAaTfwQRnjh7fZRULMGeHipqz"
      },
      {
        "thresholdAtoms": "300000000",
        "address": "J6JfGtL2GFyX7KZmV3Qo417ptGbT8bNJKBbqJtNzyxH8"
      },
      {
        "thresholdAtoms": "100000000",
        "address": "56VSP2weikZAH8DY5KvP7npXBfFRe7kJmouPqA386G86"
      },
      {
        "thresholdAtoms": "40000000",
        "address": "AQHcCUc8rzEC4FH8UmFweVuZZGAcTdyqD6GbmXvaYchc"
      },
      {
        "thresholdAtoms": "20000000",
        "address": "EEBR8RDZwzkE3ExSBsHtKX9as2CUjygBxEfadFkVrbbQ"
      },
      {
        "thresholdAtoms": "8000000",
        "address": "G6YnDXs5RHdshtFeJSircxPLuimBMXtSRi5fmuk3feKA"
      }
    ],
    "economics": {
      "baseSupplyAtoms": "1000000000000000",
      "baseDecimals": 6,
      "creatorAllocationAtoms": "0",
      "creatorVesting": "none",
      "creatorInitialBuy": "none",
      "curve": "Meteora SDK buildCurve, one constant-product segment, 20% migration supply, zero leftover",
      "tradingFeeBps": 125,
      "nominalFeeSplitBps": {
        "zkfun": 70,
        "creator": 30,
        "meteora": 25
      },
      "dynamicFee": false,
      "poolCreationFeeLamports": "0",
      "migration": {
        "option": "MET_DAMM_V2",
        "feeOption": "Customizable",
        "dammV2Config": "A8gMrEPJkacWkcb3DGwtJwTe16HktSEfvwtuDh2MCtck",
        "dammFeeBps": 50,
        "collectFeeMode": "OnlyB",
        "dammDynamicFee": false,
        "compoundingFeeBps": 0,
        "configurableMigrationFeePercent": 0,
        "permanentlyLockedLiquidityPercent": 100,
        "lockedFeeRightsPercent": {
          "creator": 80,
          "zkfun": 20
        },
        "graduationFeeBps": 0
      }
    },
    "launchFee": {
      "mint": "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS",
      "amountAtoms": "100000",
      "recipient": "3X5tZVhgiEv1BKHa8LXY6t79qasG3v7yrNVypsbPpjBe",
      "recipientTokenAccount": "EvH6Q1QFboodvmjVQuwgkXQjsQz4Lb3neLS9S2sP6sAd"
    }
  },
};

export const PRODUCTION_POLICY: VerifiedPolicy | null = productionPolicy(PRODUCTION_SIGNED_POLICY, PRODUCTION_PINNED_POLICY);

function productionPolicy(signed: SignedPolicyManifest | null, pinned: PinnedPolicy | null): VerifiedPolicy | null {
  if (signed === null || pinned === null) return null;
  const inputs = extractInputs(signed.manifest);
  if (inputs === null) throw new Error('pinned production manifest is malformed');
  const launchFee = (signed.manifest as { launchFee: { recipientTokenAccount: Address } }).launchFee;
  return {
    sha256: pinned.sha256,
    arweaveId: pinned.arweaveId,
    authority: pinned.authority,
    genesisHash: inputs.genesisHash,
    registry: createApprovedConfigRegistry(APPROVED_THRESHOLDS_ATOMS.map((thresholdAtoms, i) => ({ thresholdAtoms, configAddress: inputs.configAddresses[i]! }))),
    launchFeeRecipient: inputs.launchFeeRecipient,
    launchFeeRecipientTokenAccount: launchFee.recipientTokenAccount,
    manifest: signed.manifest,
  };
}

const str = (value: bigint | number) => value.toString();

export async function buildPolicyManifest(inputs: PolicyManifestInputs): Promise<JsonValue> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(inputs.genesisHash)) throw new Error('invalid genesis hash');
  if (inputs.configAddresses.length !== APPROVED_THRESHOLDS_ATOMS.length) throw new Error('exactly fourteen config addresses are required');
  createApprovedConfigRegistry(APPROVED_THRESHOLDS_ATOMS.map((thresholdAtoms, i) => ({ thresholdAtoms, configAddress: inputs.configAddresses[i]! })));
  return {
    type: POLICY_MANIFEST_TYPE,
    version: POLICY_MANIFEST_VERSION,
    cluster: { genesisHash: inputs.genesisHash },
    quote: { mint: WRAPPED_ZEC_MINT, tokenProgram: SPL_TOKEN_PROGRAM, decimals: WRAPPED_ZEC_DECIMALS },
    programs: {
      dynamicBondingCurve: DBC_PROGRAM,
      dammV2: DAMM_V2_PROGRAM,
      orcaWhirlpool: ORCA_WHIRLPOOL_PROGRAM,
      metaplexTokenMetadata: METAPLEX_TOKEN_METADATA_PROGRAM,
    },
    oracle: {
      source: ORCA_ORACLE_SOURCE,
      pool: ORCA_ZEC_USDC_POOL,
      tokenMintA: WRAPPED_ZEC_MINT,
      tokenMintB: USDC_MINT,
      priceField: 'post_sqrt_price of the last Traded event the whirlpool program emits for the pool in a successful finalized transaction; spot price of the last trade',
      price: `post_sqrt_price^2 * 10^${WRAPPED_ZEC_DECIMALS - USDC_DECIMALS} / 2^128 USD per ZEC (USDC taken as 1 USD)`,
      updateOrder: 'same-slot updates form a pre to post price chain; the update is the unique chain end, otherwise fail closed',
      healthyMaxAgeSeconds: Number(HEALTHY_MAX_AGE_SECONDS),
      staleGraceMaxAgeSeconds: Number(STALE_GRACE_MAX_AGE_SECONDS),
      fallbackThresholdAtoms: str(HARD_FALLBACK_THRESHOLD_ATOMS),
      selector: 'Q* = argmin over approved Q of |5*Q*P - 100000|; exact tie chooses the smaller Q; integer/rational math',
      maxSelectionToCreationSlots: Number(MAX_SELECTION_TO_CREATION_SLOTS),
    },
    configs: APPROVED_THRESHOLDS_ATOMS.map((thresholdAtoms, i) => ({ thresholdAtoms: str(thresholdAtoms), address: inputs.configAddresses[i]! })),
    economics: {
      baseSupplyAtoms: str(BASE_TOKEN_SUPPLY_ATOMS),
      baseDecimals: BASE_TOKEN_DECIMALS,
      creatorAllocationAtoms: '0',
      creatorVesting: 'none',
      creatorInitialBuy: 'none',
      curve: 'Meteora SDK buildCurve, one constant-product segment, 20% migration supply, zero leftover',
      tradingFeeBps: 125,
      nominalFeeSplitBps: { zkfun: 70, creator: 30, meteora: 25 },
      dynamicFee: false,
      poolCreationFeeLamports: '0',
      migration: {
        option: 'MET_DAMM_V2',
        feeOption: 'Customizable',
        dammV2Config: DAMM_V2_CUSTOMIZABLE_CONFIG,
        dammFeeBps: 50,
        collectFeeMode: 'OnlyB',
        dammDynamicFee: false,
        compoundingFeeBps: 0,
        configurableMigrationFeePercent: 0,
        permanentlyLockedLiquidityPercent: 100,
        lockedFeeRightsPercent: { creator: 80, zkfun: 20 },
        graduationFeeBps: 0,
      },
    },
    launchFee: {
      mint: WRAPPED_ZEC_MINT,
      amountAtoms: str(LAUNCH_FEE_ATOMS),
      recipient: inputs.launchFeeRecipient,
      recipientTokenAccount: await associatedTokenAddress(inputs.launchFeeRecipient, WRAPPED_ZEC_MINT),
    },
  };
}

export async function policyManifestSha256(manifest: JsonValue): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(canonicalJsonBytes(manifest)))));
}

export function policySigningMessage(sha256Hex: string): Uint8Array {
  return new TextEncoder().encode(`zkfun policy manifest v2\nsha256:${sha256Hex}`);
}

export async function verifyPolicyManifest(
  signed: SignedPolicyManifest,
  pinned: PinnedPolicy,
): Promise<Readonly<{ ok: true; policy: VerifiedPolicy } | { ok: false; failures: readonly string[] }>> {
  const failures: string[] = [];
  let sha256: string;
  try {
    sha256 = await policyManifestSha256(signed.manifest);
  } catch {
    return { ok: false, failures: ['manifest-not-canonical-json'] };
  }
  if (sha256 !== pinned.sha256) failures.push('manifest-hash-not-pinned');
  if (signed.authority !== pinned.authority) failures.push('manifest-authority-not-pinned');
  if (!(await verifyEd25519(signed.authority, signed.signature, policySigningMessage(sha256)))) failures.push('manifest-signature-invalid');

  const inputs = extractInputs(signed.manifest);
  if (inputs === null) return { ok: false, failures: [...failures, 'manifest-malformed'] };
  let rebuilt: JsonValue;
  try {
    rebuilt = await buildPolicyManifest(inputs);
  } catch (error) {
    return { ok: false, failures: [...failures, `manifest-invalid:${error instanceof Error ? error.message : String(error)}`] };
  }
  if (canonicalJson(rebuilt) !== canonicalJson(signed.manifest)) failures.push('manifest-deviates-from-locked-policy');
  if (failures.length > 0) return { ok: false, failures };

  const launchFee = (rebuilt as { launchFee: { recipientTokenAccount: Address } }).launchFee;
  return {
    ok: true,
    policy: {
      sha256,
      arweaveId: pinned.arweaveId,
      authority: signed.authority,
      genesisHash: inputs.genesisHash,
      registry: createApprovedConfigRegistry(
        APPROVED_THRESHOLDS_ATOMS.map((thresholdAtoms, i) => ({ thresholdAtoms, configAddress: inputs.configAddresses[i]! })),
      ),
      launchFeeRecipient: inputs.launchFeeRecipient,
      launchFeeRecipientTokenAccount: launchFee.recipientTokenAccount,
      manifest: signed.manifest,
    },
  };
}

function extractInputs(manifest: JsonValue): PolicyManifestInputs | null {
  const m = manifest as { cluster?: { genesisHash?: unknown }; configs?: unknown; launchFee?: { recipient?: unknown } } | null;
  if (m === null || typeof m !== 'object' || Array.isArray(m)) return null;
  const genesisHash = m.cluster?.genesisHash;
  const recipient = m.launchFee?.recipient;
  if (typeof genesisHash !== 'string' || typeof recipient !== 'string' || !isAddress(recipient) || !Array.isArray(m.configs)) return null;
  const configAddresses: Address[] = [];
  for (const entry of m.configs as unknown[]) {
    const a = (entry as { address?: unknown } | null)?.address;
    if (typeof a !== 'string' || !isAddress(a)) return null;
    configAddresses.push(a);
  }
  return { genesisHash, configAddresses, launchFeeRecipient: recipient };
}

export async function verifyEd25519(signer: Address, signatureBase58: string, message: Uint8Array): Promise<boolean> {
  try {
    const signature = new Uint8Array(getBase58Encoder().encode(signatureBase58));
    if (signature.length !== 64) return false;
    return await verifySignature(await getPublicKeyFromAddress(signer), signature as SignatureBytes, message);
  } catch {
    return false;
  }
}

export function signatureToBase58(signature: Uint8Array): string {
  return getBase58Decoder().decode(signature);
}

export function addressBytes(value: Address): Uint8Array {
  return new Uint8Array(getAddressEncoder().encode(value));
}
