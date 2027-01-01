import {
  DynamicBondingCurveIdl,
  PartnerService,
  PoolService,
  buildCurve,
  deriveDbcEventAuthority,
  deriveDbcPoolAddress,
  deriveDbcPoolAuthority,
  deriveDbcTokenVaultAddress,
  deriveMintMetadata,
} from '@meteora-ag/dynamic-bonding-curve-sdk';
import { AccountRole, type Address, type Instruction } from '@solana/kit';
import { Connection, type TransactionInstruction } from '@solana/web3.js';

import { bytesEqual } from '../chain/bytes';
import { DBC_PROGRAM, SPL_TOKEN_PROGRAM } from '../chain/constants';
import { toAddress, toPublicKey } from './convert';
import { zkfunBuildCurveParams } from './curve-params';

const OFFLINE_CONNECTION = new Connection('http://offline.invalid');

class OfflinePoolService extends PoolService {
  buildInitializeSplPool(params: Parameters<PoolService['initializeSplPool']>[0]) {
    return this.initializeSplPool(params);
  }
}

type IdlInstruction = { name: string; discriminator: number[]; accounts: { name: string }[] };
const idlInstructions = (DynamicBondingCurveIdl as unknown as { instructions: IdlInstruction[] }).instructions;
const INITIALIZE_SPL = idlInstructions.find((ix) => ix.name === 'initialize_virtual_pool_with_spl_token');
if (!INITIALIZE_SPL) throw new Error('DBC IDL has no initialize_virtual_pool_with_spl_token');
const INITIALIZE_SPL_DISCRIMINATOR = Uint8Array.from(INITIALIZE_SPL.discriminator);
const INITIALIZE_SPL_ACCOUNTS = INITIALIZE_SPL.accounts.map((a) => a.name);

export type DbcLaunchAddresses = Readonly<{
  pool: Address;
  baseVault: Address;
  quoteVault: Address;
  mintMetadata: Address;
  poolAuthority: Address;
  eventAuthority: Address;
}>;

const poolAddressMemo = new Map<string, Address>();
export function deriveDbcPoolAddressOnly(config: Address, baseMint: Address, quoteMint: Address): Address {
  const key = `${config}|${baseMint}|${quoteMint}`;
  let pool = poolAddressMemo.get(key);
  if (pool === undefined) {
    pool = toAddress(deriveDbcPoolAddress(toPublicKey(quoteMint), toPublicKey(baseMint), toPublicKey(config)));
    if (poolAddressMemo.size >= 250_000) poolAddressMemo.clear();
    poolAddressMemo.set(key, pool);
  }
  return pool;
}

export function deriveDbcLaunchAddresses(config: Address, baseMint: Address, quoteMint: Address): DbcLaunchAddresses {
  const pool = deriveDbcPoolAddress(toPublicKey(quoteMint), toPublicKey(baseMint), toPublicKey(config));
  return {
    pool: toAddress(pool),
    baseVault: toAddress(deriveDbcTokenVaultAddress(pool, toPublicKey(baseMint))),
    quoteVault: toAddress(deriveDbcTokenVaultAddress(pool, toPublicKey(quoteMint))),
    mintMetadata: toAddress(deriveMintMetadata(toPublicKey(baseMint))),
    poolAuthority: toAddress(deriveDbcPoolAuthority()),
    eventAuthority: toAddress(deriveDbcEventAuthority()),
  };
}

export async function buildDbcInitializePoolInstruction(
  params: Readonly<{ config: Address; creator: Address; baseMint: Address; quoteMint: Address; name: string; symbol: string; uri: string }>,
): Promise<Instruction> {
  const addresses = deriveDbcLaunchAddresses(params.config, params.baseMint, params.quoteMint);
  const service = new OfflinePoolService(OFFLINE_CONNECTION, 'finalized');
  const tx = await service.buildInitializeSplPool({
    name: params.name,
    symbol: params.symbol,
    uri: params.uri,
    pool: toPublicKey(addresses.pool),
    config: toPublicKey(params.config),
    payer: toPublicKey(params.creator),
    poolCreator: toPublicKey(params.creator),
    mintMetadata: toPublicKey(addresses.mintMetadata),
    baseMint: toPublicKey(params.baseMint),
    baseVault: toPublicKey(addresses.baseVault),
    quoteVault: toPublicKey(addresses.quoteVault),
    quoteMint: toPublicKey(params.quoteMint),
    tokenQuoteProgram: toPublicKey(SPL_TOKEN_PROGRAM),
  });
  if (tx.instructions.length !== 1) throw new Error(`expected one DBC instruction, got ${tx.instructions.length}`);
  return toKitInstruction(tx.instructions[0]!);
}

export async function buildDbcCreateConfigInstruction(
  params: Readonly<{ thresholdAtoms: bigint; config: Address; feeClaimer: Address; leftoverReceiver: Address; quoteMint: Address; payer: Address }>,
): Promise<Instruction> {
  const service = new PartnerService(OFFLINE_CONNECTION, 'finalized');
  const tx = await service.createConfig({
    ...buildCurve(zkfunBuildCurveParams(params.thresholdAtoms)),
    config: toPublicKey(params.config),
    feeClaimer: toPublicKey(params.feeClaimer),
    leftoverReceiver: toPublicKey(params.leftoverReceiver),
    quoteMint: toPublicKey(params.quoteMint),
    payer: toPublicKey(params.payer),
  });
  if (tx.instructions.length !== 1) throw new Error(`expected one DBC instruction, got ${tx.instructions.length}`);
  return toKitInstruction(tx.instructions[0]!);
}

export type DecodedDbcInitializePool = Readonly<{
  name: string;
  symbol: string;
  uri: string;
  accounts: Readonly<Record<string, Address>>;
  remainingAccounts: readonly Address[];
}>;

export function decodeDbcInitializePoolInstruction(
  programAddress: Address,
  accounts: readonly Address[],
  data: Uint8Array,
): DecodedDbcInitializePool | null {
  if (programAddress !== DBC_PROGRAM || data.length < 8 || !bytesEqual(data.subarray(0, 8), INITIALIZE_SPL_DISCRIMINATOR)) return null;
  if (accounts.length < INITIALIZE_SPL_ACCOUNTS.length) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let offset = 8;
  const readString = (): string | null => {
    if (offset + 4 > data.length) return null;
    const length = view.getUint32(offset, true);
    offset += 4;
    if (offset + length > data.length) return null;
    try {
      const value = decoder.decode(data.subarray(offset, offset + length));
      offset += length;
      return value;
    } catch {
      return null;
    }
  };
  const name = readString();
  const symbol = readString();
  const uri = readString();
  if (name === null || symbol === null || uri === null || offset !== data.length) return null;
  const named: Record<string, Address> = {};
  INITIALIZE_SPL_ACCOUNTS.forEach((accountName, i) => (named[accountName] = accounts[i]!));
  return { name, symbol, uri, accounts: named, remainingAccounts: accounts.slice(INITIALIZE_SPL_ACCOUNTS.length) };
}

export function dbcInstructionName(data: Uint8Array): string | null {
  if (data.length < 8) return null;
  return idlInstructions.find((ix) => bytesEqual(data.subarray(0, 8), Uint8Array.from(ix.discriminator)))?.name ?? null;
}

function toKitInstruction(ix: TransactionInstruction): Instruction {
  return {
    programAddress: toAddress(ix.programId),
    accounts: ix.keys.map((key) => ({
      address: toAddress(key.pubkey),
      role: key.isSigner
        ? key.isWritable
          ? AccountRole.WRITABLE_SIGNER
          : AccountRole.READONLY_SIGNER
        : key.isWritable
          ? AccountRole.WRITABLE
          : AccountRole.READONLY,
    })),
    data: Uint8Array.from(ix.data),
  };
}
