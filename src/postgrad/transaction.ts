import {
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
  type Blockhash,
  type Instruction,
  type Transaction,
} from '@solana/kit';
import { DAMM_TRADE_COMPUTE_UNITS, splitWalletComputeBudget, walletComputeBudget } from '../chain/compute-budget';

import { DAMM_V2_PROGRAM, SPL_TOKEN_PROGRAM, WRAPPED_ZEC_MINT } from '../chain/constants';
import { deriveOfficialDammV2PoolAddress } from '../chain/official';
import { ASSOCIATED_TOKEN_PROGRAM, SYSTEM_PROGRAM } from '../launch/constants';
import {
  DAMM_SWAP_MODE_EXACT_IN,
  DAMM_V2_EVENT_AUTHORITY,
  DAMM_V2_POOL_AUTHORITY,
  buildDammV2SwapInstruction,
  decodeDammV2Swap2Instruction,
  deriveDammV2TokenVaults,
  type DammTradeDirection,
} from '../meteora';
import { createAssociatedTokenAccountIdempotentInstruction, traderTokenAccounts, type TradeTransaction } from '../trade/transaction';

const ATA_CREATE_IDEMPOTENT = 1;
const SOLANA_TRANSACTION_SIZE_LIMIT = 1232;
const U64_MAX = 2n ** 64n - 1n;

export type DammTradeIntent = Readonly<{
  owner: Address;
  direction: DammTradeDirection;
  amountIn: bigint;
  minimumAmountOut: bigint;
  baseMint: Address;
  pool: Address;
  createOutputTokenAccount: boolean;
  blockhash: string;
  lastValidBlockHeight: bigint;
}>;

export type DammTradeTransaction = TradeTransaction;

export async function buildDammTradeTransaction(intent: DammTradeIntent, poolData: Uint8Array): Promise<DammTradeTransaction> {
  const accounts = await traderTokenAccounts(intent.owner, intent.baseMint);
  const buy = intent.direction === 'buy';
  const swap = await buildDammV2SwapInstruction({
    pool: intent.pool,
    poolData,
    owner: intent.owner,
    direction: intent.direction,
    amountIn: intent.amountIn,
    minimumAmountOut: intent.minimumAmountOut,
    inputTokenAccount: buy ? accounts.zec : accounts.token,
    outputTokenAccount: buy ? accounts.token : accounts.zec,
  });
  const instructions: Instruction[] = [
    ...walletComputeBudget(DAMM_TRADE_COMPUTE_UNITS),
    ...(intent.createOutputTokenAccount
      ? [createAssociatedTokenAccountIdempotentInstruction({ payer: intent.owner, owner: intent.owner, mint: buy ? intent.baseMint : WRAPPED_ZEC_MINT, account: buy ? accounts.token : accounts.zec })]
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
  const failures = await validateDammTradeMessage(messageBytes, intent);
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

export async function validateDammTradeMessage(messageBytes: Uint8Array, intent: DammTradeIntent): Promise<readonly string[]> {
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
  const budget = splitWalletComputeBudget(decoded, DAMM_TRADE_COMPUTE_UNITS);
  failures.push(...budget.failures);
  const instructions = budget.rest;

  const accounts = await traderTokenAccounts(intent.owner, intent.baseMint);
  const buy = intent.direction === 'buy';
  const inputAccount = buy ? accounts.zec : accounts.token;
  const outputAccount = buy ? accounts.token : accounts.zec;
  const outputMint = buy ? intent.baseMint : WRAPPED_ZEC_MINT;
  const derivedPool = await deriveOfficialDammV2PoolAddress(intent.baseMint, WRAPPED_ZEC_MINT);
  if (derivedPool !== intent.pool) failures.push('intent-pool-not-derived');
  const vaults = deriveDammV2TokenVaults(derivedPool, intent.baseMint, WRAPPED_ZEC_MINT);

  const expectedCount = intent.createOutputTokenAccount ? 2 : 1;
  if (instructions.length !== expectedCount) failures.push(`unexpected-instruction-count:${instructions.length}`);
  instructions.forEach((ix, i) => {
    const allowed = intent.createOutputTokenAccount && i === 0 ? ASSOCIATED_TOKEN_PROGRAM : i === expectedCount - 1 ? DAMM_V2_PROGRAM : null;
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
  const swap = swapIx ? decodeDammV2Swap2Instruction(swapIx.program!, swapIx.accounts as Address[], new Uint8Array(swapIx.data)) : null;
  if (swap === null) failures.push('damm-swap2-missing');
  else {
    const expected: Record<string, Address> = {
      pool_authority: DAMM_V2_POOL_AUTHORITY,
      pool: derivedPool,
      input_token_account: inputAccount,
      output_token_account: outputAccount,
      token_a_vault: vaults.tokenAVault,
      token_b_vault: vaults.tokenBVault,
      token_a_mint: intent.baseMint,
      token_b_mint: WRAPPED_ZEC_MINT,
      payer: intent.owner,
      token_a_program: SPL_TOKEN_PROGRAM,
      token_b_program: SPL_TOKEN_PROGRAM,
      referral_token_account: DAMM_V2_PROGRAM,
      event_authority: DAMM_V2_EVENT_AUTHORITY,
      program: DAMM_V2_PROGRAM,
    };
    for (const [name, address] of Object.entries(expected)) {
      if (swap.accounts[name] !== address) failures.push(`swap-account:${name}`);
    }
    if (swap.remainingAccounts.length > 0) failures.push('swap-remaining-accounts');
    if (swap.amount0 !== intent.amountIn) failures.push('swap-amount-in-mismatch');
    if (swap.amount1 !== intent.minimumAmountOut) failures.push('swap-minimum-out-mismatch');
    if (swap.swapMode !== DAMM_SWAP_MODE_EXACT_IN) failures.push('swap-mode-mismatch');
  }

  const allowedWritable = new Set<Address>([intent.owner, derivedPool, inputAccount, outputAccount, vaults.tokenAVault, vaults.tokenBVault]);
  const writable = (i: number) =>
    i < header.numSignerAccounts ? i < header.numSignerAccounts - header.numReadonlySignerAccounts : i < keys.length - header.numReadonlyNonSignerAccounts;
  keys.forEach((key, i) => {
    if (writable(i) && !allowedWritable.has(key)) failures.push(`unexpected-writable-account:${key}`);
  });
  for (const key of [derivedPool, inputAccount, outputAccount, vaults.tokenAVault, vaults.tokenBVault]) {
    const i = keys.indexOf(key);
    if (i >= 0 && !writable(i)) failures.push(`required-writable-account-readonly:${key}`);
  }
  return [...new Set(failures)];
}
