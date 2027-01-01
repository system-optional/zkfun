import {
  CP_AMM_PROGRAM_ID,
  CpAmmIdl,
  POOL_TOKEN_A_MINT_OFFSET,
  POOL_TOKEN_B_MINT_OFFSET,
  derivePoolAddress,
} from '@meteora-ag/cp-amm-sdk';
import {
  DAMM_V2_MIGRATION_FEE_ADDRESS,
  DAMM_V2_PROGRAM_ID,
  DynamicBondingCurveIdl,
  deriveDbcPoolAuthority,
} from '@meteora-ag/dynamic-bonding-curve-sdk';
import { address } from '@solana/kit';
import { describe, expect, it } from 'vitest';

import { DAMM_V2_CUSTOMIZABLE_CONFIG, DAMM_V2_PROGRAM, DBC_POOL_AUTHORITY, DBC_PROGRAM, WRAPPED_ZEC_MINT } from '../chain/constants';
import { deriveOfficialDammV2PoolAddress } from '../chain/official';
import { APPROVED_THRESHOLDS_ATOMS } from '../policy/selector';
import { toAddress, toPublicKey } from './convert';
import { ACCOUNT_LAYOUTS, anchorAccountSizes, expectedZkfunDbcEconomics, getMeteoraProgramIds } from './index';

const LOCKED_DBC_PROGRAM = 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN';
const LOCKED_DAMM_V2_PROGRAM = 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG';

describe('Meteora adapter', () => {
  it('exposes the locked DBC and DAMM v2 program IDs from the pinned SDKs', () => {
    expect(getMeteoraProgramIds()).toEqual({
      dynamicBondingCurve: LOCKED_DBC_PROGRAM,
      dammV2: LOCKED_DAMM_V2_PROGRAM,
    });
  });

  it('app-pinned program constants match the SDK program IDs', () => {
    expect(getMeteoraProgramIds()).toEqual({ dynamicBondingCurve: DBC_PROGRAM, dammV2: DAMM_V2_PROGRAM });
  });

  it('DBC SDK and DAMM v2 SDK agree on the DAMM v2 program', () => {
    expect(DAMM_V2_PROGRAM_ID.equals(CP_AMM_PROGRAM_ID)).toBe(true);
  });

  it('pins account sizes and discriminators to the SDK IDLs', () => {
    expect(anchorAccountSizes()).toEqual({
      dbcPoolConfig: ACCOUNT_LAYOUTS.dbcPoolConfig.size,
      dbcVirtualPool: ACCOUNT_LAYOUTS.dbcVirtualPool.size,
      dammV2Config: ACCOUNT_LAYOUTS.dammV2Config.size,
      dammV2Pool: ACCOUNT_LAYOUTS.dammV2Pool.size,
    });
    const idlDiscriminator = (idl: { accounts?: { name: string; discriminator: number[] }[] }, name: string) =>
      idl.accounts?.find((a) => a.name === name)?.discriminator;
    expect(idlDiscriminator(DynamicBondingCurveIdl, 'PoolConfig')).toEqual(ACCOUNT_LAYOUTS.dbcPoolConfig.discriminator);
    expect(idlDiscriminator(DynamicBondingCurveIdl, 'VirtualPool')).toEqual(ACCOUNT_LAYOUTS.dbcVirtualPool.discriminator);
    expect(idlDiscriminator(CpAmmIdl, 'Config')).toEqual(ACCOUNT_LAYOUTS.dammV2Config.discriminator);
    expect(idlDiscriminator(CpAmmIdl, 'Pool')).toEqual(ACCOUNT_LAYOUTS.dammV2Pool.discriminator);
    expect(POOL_TOKEN_A_MINT_OFFSET).toBe(168);
    expect(POOL_TOKEN_B_MINT_OFFSET).toBe(200);
  });

  it('pins the Customizable DAMM v2 config, the FixedBps30 config (not used), and DBC pool authority to the SDK', () => {
    expect(toAddress(DAMM_V2_MIGRATION_FEE_ADDRESS[6]!)).toBe(DAMM_V2_CUSTOMIZABLE_CONFIG);
    expect(toAddress(DAMM_V2_MIGRATION_FEE_ADDRESS[1]!)).toBe('2nHK1kju6XjphBLbNxpM5XRGFj7p9U8vvNzyZiha1z6k');
    expect(toAddress(deriveDbcPoolAuthority())).toBe(DBC_POOL_AUTHORITY);
  });

  it('Kit DAMM v2 pool PDA derivation equals the SDK for the Customizable config', async () => {
    const base = address('7BWxr1bynyis5LqUtVYGtSMKfU25okMoPqWBm9NYrGiT');
    const sdk = derivePoolAddress(toPublicKey(DAMM_V2_CUSTOMIZABLE_CONFIG), toPublicKey(base), toPublicKey(WRAPPED_ZEC_MINT));
    expect(await deriveOfficialDammV2PoolAddress(base)).toBe(toAddress(sdk));
  });

  it('expected zkfun DBC economics hold the intended terms for all fourteen thresholds', () => {
    for (const thresholdAtoms of APPROVED_THRESHOLDS_ATOMS) {
      const e = expectedZkfunDbcEconomics(thresholdAtoms);
      expect(e.migrationQuoteThreshold).toBe(thresholdAtoms);
      expect(e.baseFee).toEqual({ cliffFeeNumerator: 12_500_000n, firstFactor: 0, secondFactor: 0n, thirdFactor: 0n, baseFeeMode: 0 });
      expect(e.dynamicFee.initialized).toBe(0);
      expect([e.tokenDecimal, e.tokenType, e.tokenUpdateAuthority, e.fixedTokenSupplyFlag]).toEqual([6, 0, 1, 1]);
      expect([e.preMigrationTokenSupply, e.postMigrationTokenSupply]).toEqual([10n ** 15n, 10n ** 15n]);
      expect([e.collectFeeMode, e.creatorTradingFeePercentage, e.poolCreationFee, e.migrationFeePercentage]).toEqual([0, 30, 0n, 0]);
      expect([e.migrationOption, e.migrationFeeOption, e.migratedPoolFeeBps, e.migratedCollectFeeMode]).toEqual([1, 6, 50, 0]);
      expect([e.migratedDynamicFee, e.migratedCompoundingFeeBps, e.migratedPoolBaseFeeMode, e.enableFirstSwapWithMinFee]).toEqual([0, 0, 0, 0]);
      expect([e.partnerPermanentLockedLiquidityPercentage, e.creatorPermanentLockedLiquidityPercentage]).toEqual([20, 80]);
      expect([e.partnerLiquidityPercentage, e.creatorLiquidityPercentage, e.lockedVesting.amountPerPeriod]).toEqual([0, 0, 0n]);
      expect(e.curve).toHaveLength(20);
      expect(e.swapBaseAmount + e.migrationBaseThreshold).toBeLessThanOrEqual(10n ** 15n);
    }
  });

  it('converts between Kit Address and web3.js PublicKey without loss', () => {
    const original = address(LOCKED_DBC_PROGRAM);
    const publicKey = toPublicKey(original);
    expect(publicKey.toBase58()).toBe(LOCKED_DBC_PROGRAM);
    expect(toAddress(publicKey)).toBe(original);
  });
});
