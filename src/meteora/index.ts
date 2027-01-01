import './buffer-global';
import { CP_AMM_PROGRAM_ID } from '@meteora-ag/cp-amm-sdk';
import { DYNAMIC_BONDING_CURVE_PROGRAM_ID } from '@meteora-ag/dynamic-bonding-curve-sdk';
import type { Address } from '@solana/kit';

import { toAddress } from './convert';

export {
  ACCOUNT_LAYOUTS,
  anchorAccountSizes,
  decodeDammV2Config,
  decodeDammV2Pool,
  decodeDbcPoolConfig,
  decodeDbcVirtualPool,
  type DammV2BaseFeeState,
  type DammV2ConfigState,
  type DammV2DynamicFeeState,
  type DammV2PoolState,
  type DbcConfigEconomics,
  type DbcDynamicFeeConfigState,
  type DbcMigrationProgress,
  type DbcPoolConfigState,
  type DbcVirtualPoolState,
  type Decoded,
  type LiquidityVestingInfoState,
  type MeteoraAccountFailure,
} from './accounts';
export { DBC_EVENT_AUTHORITY, DBC_SWAP2_EVENT_LENGTH, decodeDbcSwap2Event, decodeDbcSwapTrader, type DbcSwap2Event } from './events';
export {
  DAMM_SWAP2_ACCOUNTS,
  DAMM_SWAP2_EVENT_LENGTH,
  DAMM_SWAP_MODE_EXACT_IN,
  DAMM_V2_EVENT_AUTHORITY,
  buildDammV2SwapInstruction,
  dammV2ActivationType,
  decodeDammV2Swap2Instruction,
  deriveDammV2TokenVaults,
  decodeDammV2SwapEvent,
  decodeDammV2SwapTrader,
  quoteDammV2Swap,
  type DammSwap2Event,
  type DammSwapQuote,
  type DammTradeDirection,
  type DecodedDammSwap2,
} from './damm-swap';
export { expectedZkfunDbcEconomics, flattenDbcEconomics } from './expected';
export {
  DAMM_V2_POOL_AUTHORITY,
  DAMM_V2_POSITION_SIZE,
  DBC_MIGRATE_DAMM_V2_ACCOUNTS,
  DBC_MIGRATION_METADATA_PLACEHOLDER,
  TOKEN_2022_PROGRAM,
  buildDammV2ClaimPositionFeeInstruction,
  buildDbcClaimCreatorTradingFeeInstruction,
  buildDbcClaimPartnerTradingFeeInstruction,
  buildDbcMigrateDammV2Instruction,
  dammV2ProgramErrorName,
  decodeDammV2ClaimPositionFeeInstruction,
  decodeDammV2MigrationCpis,
  decodeDammV2PoolAccounting,
  decodeDammV2Position,
  decodeDbcClaimTradingFeeInstruction,
  decodeDbcGraduationFacts,
  decodeDbcMigrateDammV2Instruction,
  decodeToken2022Account,
  deriveDammV2MigrationAddresses,
  deriveDammV2PositionAccounts,
  pendingDammV2PositionFees,
  type DammV2MigrationAddresses,
  type DammV2MigrationCpis,
  type DammV2PoolAccounting,
  type DammV2PositionState,
  type DbcGraduationFacts,
  type DecodedDbcClaimTradingFee,
  type DecodedDbcMigrateDammV2,
  type DecodedNamedInstruction,
} from './graduation';
export {
  buildDbcCreateConfigInstruction,
  buildDbcInitializePoolInstruction,
  dbcInstructionName,
  decodeDbcInitializePoolInstruction,
  deriveDbcLaunchAddresses,
  deriveDbcPoolAddressOnly,
  type DbcLaunchAddresses,
  type DecodedDbcInitializePool,
} from './launch';
export {
  DBC_SWAP_MODE_EXACT_IN,
  DBC_SWAP_MODE_PARTIAL_FILL,
  buildDbcSwapInstruction,
  dbcProgramErrorName,
  decodeDbcPoolAccounting,
  decodeDbcPoolMetrics,
  decodeDbcSwap2Instruction,
  quoteDbcSwap,
  type DbcPoolAccounting,
  type DbcPoolMetrics,
  type DbcSwapMode,
  type DbcSwapQuote,
  type DbcTradeDirection,
  type DecodedDbcSwap2,
} from './swap';

export type MeteoraProgramIds = {
  dynamicBondingCurve: Address;
  dammV2: Address;
};

export function getMeteoraProgramIds(): MeteoraProgramIds {
  return {
    dynamicBondingCurve: toAddress(DYNAMIC_BONDING_CURVE_PROGRAM_ID),
    dammV2: toAddress(CP_AMM_PROGRAM_ID),
  };
}
