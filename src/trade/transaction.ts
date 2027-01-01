import {
  AccountRole,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getCompiledTransactionMessageDecoder,
  getTransactionEncoder,
  getTransactionSize,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Base64EncodedWireTransaction,
  type Blockhash,
  type Instruction,
  type Transaction,
} from '@solana/kit';

import { DBC_POOL_AUTHORITY, DBC_PROGRAM, SPL_TOKEN_PROGRAM, WRAPPED_ZEC_MINT } from '../chain/constants';
import { DBC_TRADE_COMPUTE_UNITS, splitWalletComputeBudget, walletComputeBudget } from '../chain/compute-budget';
import { ASSOCIATED_TOKEN_PROGRAM, SYSTEM_PROGRAM } from '../launch/constants';
import { associatedTokenAddress } from '../launch/instructions';
import {
  DBC_SWAP_MODE_EXACT_IN,
  DBC_SWAP_MODE_PARTIAL_FILL,
  buildDbcSwapInstruction,
  decodeDbcSwap2Instruction,
  deriveDbcLaunchAddresses,
  type DbcSwapMode,
  type DbcTradeDirection,
} from '../meteora';

const ATA_CREATE_IDEMPOTENT = 1;
const SOLANA_TRANSACTION_SIZE_LIMIT = 1232;
const U64_MAX = 2n ** 64n - 1n;

export type TradeIntent = Readonly<{
  owner: Address;
  direction: DbcTradeDirection;
  amountIn: bigint;
  minimumAmountOut: bigint;
  baseMint: Address;
  pool: Address;
  config: Address;
  createOutputTokenAccount: boolean;
  blockhash: string;
  lastValidBlockHeight: bigint;
}>;

export function swapModeFor(direction: DbcTradeDirection): DbcSwapMode {
  return direction === 'buy' ? DBC_SWAP_MODE_PARTIAL_FILL : DBC_SWAP_MODE_EXACT_IN;
}

export type TraderTokenAccounts = Readonly<{ zec: Address; token: Address }>;

export async function traderTokenAccounts(owner: Address, baseMint: Address): Promise<TraderTokenAccounts> {
  const [zec, token] = await Promise.all([associatedTokenAddress(owner, WRAPPED_ZEC_MINT), associatedTokenAddress(owner, baseMint)]);
  return { zec, token };
}

export function createAssociatedTokenAccountIdempotentInstruction(
  params: Readonly<{ payer: Address; owner: Address; mint: Address; account: Address }>,
): Instruction {
  return {
    programAddress: ASSOCIATED_TOKEN_PROGRAM,
    accounts: [
      { address: params.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: params.account, role: AccountRole.WRITABLE },
      { address: params.owner, role: AccountRole.READONLY },
      { address: params.mint, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM, role: AccountRole.READONLY },
      { address: SPL_TOKEN_PROGRAM, role: AccountRole.READONLY },
    ],
    data: Uint8Array.of(ATA_CREATE_IDEMPOTENT),
  };
}

export type TradeTransaction = Readonly<{
  transaction: Transaction;
  instructions: readonly Instruction[];
  messageBytes: Uint8Array;
  wireBytes: Uint8Array;
  wireBase64: Base64EncodedWireTransaction;
  sizeBytes: number;
}>;

export async function buildTradeTransaction(
  intent: TradeIntent,
  poolAccounts: Readonly<{ poolData: Uint8Array; configData: Uint8Array }>,
): Promise<TradeTransaction> {
  const accounts = await traderTokenAccounts(intent.owner, intent.baseMint);
  const buy = intent.direction === 'buy';
  const swap = await buildDbcSwapInstruction({
    pool: intent.pool,
    poolData: poolAccounts.poolData,
    configData: poolAccounts.configData,
    owner: intent.owner,
    direction: intent.direction,
    swapMode: swapModeFor(intent.direction),
    amountIn: intent.amountIn,
    minimumAmountOut: intent.minimumAmountOut,
    inputTokenAccount: buy ? accounts.zec : accounts.token,
    outputTokenAccount: buy ? accounts.token : accounts.zec,
  });
  const instructions: Instruction[] = [
    ...walletComputeBudget(DBC_TRADE_COMPUTE_UNITS),
    ...(intent.createOutputTokenAccount
      ? [
          createAssociatedTokenAccountIdempotentInstruction({
            payer: intent.owner,
            owner: intent.owner,
            mint: buy ? intent.baseMint : WRAPPED_ZEC_MINT,
            account: buy ? accounts.token : accounts.zec,
          }),
        ]
      : []),
    swap,
  ];
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(intent.owner, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: intent.blockhash as Blockhash, lastValidBlockHeight: intent.lastValidBlockHeight }, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const transaction = compileTransaction(message) as Transaction;
  const sizeBytes = getTransactionSize(transaction);
  if (sizeBytes > SOLANA_TRANSACTION_SIZE_LIMIT) throw new Error(`trade transaction is ${sizeBytes} bytes (limit ${SOLANA_TRANSACTION_SIZE_LIMIT})`);
  const messageBytes = new Uint8Array(transaction.messageBytes);
  const failures = await validateTradeMessage(messageBytes, intent);
  if (failures.length > 0) throw new Error(`trade transaction failed validation: ${failures.join(', ')}`);
  return {
    transaction,
    instructions,
    messageBytes,
    wireBytes: new Uint8Array(getTransactionEncoder().encode(transaction)),
    wireBase64: getBase64EncodedWireTransaction(transaction),
    sizeBytes,
  };
}

export async function validateTradeMessage(messageBytes: Uint8Array, intent: TradeIntent): Promise<readonly string[]> {
  let message: ReturnType<ReturnType<typeof getCompiledTransactionMessageDecoder>['decode']>;
  try {
    message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  } catch {
    return ['message-undecodable'];
  }
  const failures: string[] = [];
  if (message.version !== 0) return ['not-version-0-message'];
  if ((message.addressTableLookups?.length ?? 0) > 0) failures.push('address-table-lookups-present');
  const keys = message.staticAccounts;
  const header = message.header;
  if (new Set(keys).size !== keys.length) failures.push('duplicate-static-account');
  if (header.numSignerAccounts !== 1 || header.numReadonlySignerAccounts !== 0 || keys[0] !== intent.owner) failures.push('trader-not-sole-signer-and-fee-payer');
  if (message.lifetimeToken !== intent.blockhash) failures.push('wrong-blockhash');
  if (intent.amountIn <= 0n || intent.amountIn > U64_MAX || intent.minimumAmountOut <= 0n || intent.minimumAmountOut > U64_MAX) failures.push('intent-amount-out-of-range');

  const decoded = message.instructions.map((ix) => ({
    program: keys[ix.programAddressIndex],
    accounts: (ix.accountIndices ?? []).map((i) => keys[i]),
    data: ix.data ?? new Uint8Array(0),
  }));
  if (decoded.some((ix) => ix.program === undefined || ix.accounts.some((a) => a === undefined))) return [...failures, 'account-index-out-of-range'];
  const budget = splitWalletComputeBudget(decoded, DBC_TRADE_COMPUTE_UNITS);
  failures.push(...budget.failures);
  const instructions = budget.rest;

  const accounts = await traderTokenAccounts(intent.owner, intent.baseMint);
  const buy = intent.direction === 'buy';
  const inputAccount = buy ? accounts.zec : accounts.token;
  const outputAccount = buy ? accounts.token : accounts.zec;
  const outputMint = buy ? intent.baseMint : WRAPPED_ZEC_MINT;
  const derived = deriveDbcLaunchAddresses(intent.config, intent.baseMint, WRAPPED_ZEC_MINT);
  if (derived.pool !== intent.pool) failures.push('intent-pool-not-derived');

  const expectedCount = intent.createOutputTokenAccount ? 2 : 1;
  if (instructions.length !== expectedCount) failures.push(`unexpected-instruction-count:${instructions.length}`);
  instructions.forEach((ix, i) => {
    const allowed = intent.createOutputTokenAccount && i === 0 ? ASSOCIATED_TOKEN_PROGRAM : i === expectedCount - 1 ? DBC_PROGRAM : null;
    if (ix.program !== allowed) failures.push(`unexpected-instruction:${i}:${ix.program}`);
  });

  if (intent.createOutputTokenAccount) {
    const ata = instructions[0];
    const a = ata?.accounts ?? [];
    if (ata === undefined || ata.data.length !== 1 || ata.data[0] !== ATA_CREATE_IDEMPOTENT) failures.push('token-account-instruction-data');
    if (a.length !== 6 || a[0] !== intent.owner || a[1] !== outputAccount || a[2] !== intent.owner || a[3] !== outputMint || a[4] !== SYSTEM_PROGRAM || a[5] !== SPL_TOKEN_PROGRAM) {
      failures.push('token-account-instruction-accounts');
    }
  }

  const swapIx = instructions[expectedCount - 1];
  const swap = swapIx ? decodeDbcSwap2Instruction(swapIx.program!, swapIx.accounts as Address[], new Uint8Array(swapIx.data)) : null;
  if (swap === null) failures.push('dbc-swap2-missing');
  else {
    const expected: Record<string, Address> = {
      pool_authority: DBC_POOL_AUTHORITY,
      config: intent.config,
      pool: intent.pool,
      input_token_account: inputAccount,
      output_token_account: outputAccount,
      base_vault: derived.baseVault,
      quote_vault: derived.quoteVault,
      base_mint: intent.baseMint,
      quote_mint: WRAPPED_ZEC_MINT,
      payer: intent.owner,
      token_base_program: SPL_TOKEN_PROGRAM,
      token_quote_program: SPL_TOKEN_PROGRAM,
      referral_token_account: DBC_PROGRAM,
      event_authority: derived.eventAuthority,
      program: DBC_PROGRAM,
    };
    for (const [name, address] of Object.entries(expected)) {
      if (swap.accounts[name] !== address) failures.push(`swap-account:${name}`);
    }
    if (swap.remainingAccounts.length > 0) failures.push('swap-remaining-accounts');
    if (swap.amount0 !== intent.amountIn) failures.push('swap-amount-in-mismatch');
    if (swap.amount1 !== intent.minimumAmountOut) failures.push('swap-minimum-out-mismatch');
    if (swap.swapMode !== swapModeFor(intent.direction)) failures.push('swap-mode-mismatch');
  }

  const allowedWritable = new Set<Address>([intent.owner, intent.pool, inputAccount, outputAccount, derived.baseVault, derived.quoteVault]);
  const writable = (i: number) =>
    i < header.numSignerAccounts ? i < header.numSignerAccounts - header.numReadonlySignerAccounts : i < keys.length - header.numReadonlyNonSignerAccounts;
  keys.forEach((key, i) => {
    if (writable(i) && !allowedWritable.has(key)) failures.push(`unexpected-writable-account:${key}`);
  });
  for (const key of [intent.pool, inputAccount, outputAccount, derived.baseVault, derived.quoteVault]) {
    const i = keys.indexOf(key);
    if (i >= 0 && !writable(i)) failures.push(`required-writable-account-readonly:${key}`);
  }
  return [...new Set(failures)];
}
