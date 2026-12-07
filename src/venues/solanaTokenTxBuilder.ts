import {
  AccountRole,
  address,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from "@solana/kit";
import { SOLANA_USDC_MINT } from "../shared/endpoints";
import { compileUnsignedSolanaTransaction } from "./phoenix/phoenixTxBuilder";
import { fetchAccountExists, fetchLatestBlockhash } from "./solanaRpc";

export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
export const SPL_TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

export const USDC_DECIMALS = 6;
export const LAMPORTS_PER_SOL_BIGINT = 1_000_000_000n;
/** Standard single-signature Solana transaction fee without priority fee (0.000005 SOL). */
export const BASE_SOLANA_TX_FEE_LAMPORTS = 5_000n;
/** Rent-exempt minimum for a 0-byte System Account (0.00089088 SOL). */
export const SYSTEM_ACCOUNT_RENT_EXEMPT_LAMPORTS = 890_880n;
/** Rent-exempt minimum for a 165-byte SPL Token Account (0.00203928 SOL). */
export const SPL_TOKEN_ACCOUNT_RENT_LAMPORTS = 2_039_280n;

const addressEncoder = getAddressEncoder();

function writeU32LE(view: DataView, offset: number, value: number): void {
  view.setUint32(offset, value, true);
}

function writeU64LE(view: DataView, offset: number, value: bigint): void {
  view.setBigUint64(offset, value, true);
}

export function usdcToMicroUnits(usdcAmount: number): bigint {
  if (!Number.isFinite(usdcAmount) || usdcAmount < 0) {
    throw new Error("Enter a valid non-negative USDC amount.");
  }
  return BigInt(Math.round(usdcAmount * 1_000_000));
}

export function solToLamports(solAmount: number): bigint {
  if (!Number.isFinite(solAmount) || solAmount < 0) {
    throw new Error("Enter a valid non-negative SOL amount.");
  }
  return BigInt(Math.round(solAmount * 1_000_000_000));
}

/**
 * Derives the canonical Associated Token Account (ATA) PDA for `(owner, mint)` under SPL Token.
 */
export async function deriveAssociatedTokenAddress(
  owner: string,
  mint: string = SOLANA_USDC_MINT,
  tokenProgram: string = SPL_TOKEN_PROGRAM_ID,
): Promise<Address> {
  const [ata] = await getProgramDerivedAddress({
    programAddress: address(ASSOCIATED_TOKEN_PROGRAM_ID),
    seeds: [
      addressEncoder.encode(address(owner)),
      addressEncoder.encode(address(tokenProgram)),
      addressEncoder.encode(address(mint)),
    ],
  });
  return ata;
}

/**
 * Builds an SPL Associated Token Account `CreateIdempotent` instruction (opcode `1`).
 * Succeeds safely even if the destination ATA already exists on-chain.
 */
export function buildCreateAssociatedTokenAccountIdempotentIx(params: {
  payer: string;
  associatedToken: string;
  owner: string;
  mint?: string;
  tokenProgram?: string;
}): Instruction {
  const mint = params.mint ?? SOLANA_USDC_MINT;
  const tokenProgram = params.tokenProgram ?? SPL_TOKEN_PROGRAM_ID;
  return {
    programAddress: address(ASSOCIATED_TOKEN_PROGRAM_ID),
    accounts: [
      { address: address(params.payer), role: AccountRole.WRITABLE_SIGNER },
      { address: address(params.associatedToken), role: AccountRole.WRITABLE },
      { address: address(params.owner), role: AccountRole.READONLY },
      { address: address(mint), role: AccountRole.READONLY },
      { address: address(SYSTEM_PROGRAM_ID), role: AccountRole.READONLY },
      { address: address(tokenProgram), role: AccountRole.READONLY },
    ],
    data: new Uint8Array([1]),
  };
}

/**
 * Builds an SPL Token `TransferChecked` instruction (opcode `12`, 10-byte payload).
 */
export function buildSplTransferCheckedIx(params: {
  source: string;
  destination: string;
  authority: string;
  amount: bigint;
  mint?: string;
  decimals?: number;
  tokenProgram?: string;
}): Instruction {
  if (params.amount <= 0n) {
    throw new Error("SPL transfer amount must be greater than zero.");
  }
  const mint = params.mint ?? SOLANA_USDC_MINT;
  const decimals = params.decimals ?? USDC_DECIMALS;
  const tokenProgram = params.tokenProgram ?? SPL_TOKEN_PROGRAM_ID;

  const data = new Uint8Array(10);
  const view = new DataView(data.buffer);
  data[0] = 12; // TokenInstruction::TransferChecked
  writeU64LE(view, 1, params.amount);
  data[9] = decimals;

  return {
    programAddress: address(tokenProgram),
    accounts: [
      { address: address(params.source), role: AccountRole.WRITABLE },
      { address: address(mint), role: AccountRole.READONLY },
      { address: address(params.destination), role: AccountRole.WRITABLE },
      { address: address(params.authority), role: AccountRole.READONLY_SIGNER },
    ],
    data,
  };
}

/**
 * Builds a Solana System Program `Transfer` instruction (opcode `2`, 12-byte payload).
 */
export function buildSystemTransferIx(params: {
  from: string;
  to: string;
  lamports: bigint;
}): Instruction {
  if (params.lamports <= 0n) {
    throw new Error("SOL transfer amount must be greater than zero.");
  }
  const data = new Uint8Array(12);
  const view = new DataView(data.buffer);
  writeU32LE(view, 0, 2); // SystemInstruction::Transfer
  writeU64LE(view, 4, params.lamports);

  return {
    programAddress: address(SYSTEM_PROGRAM_ID),
    accounts: [
      { address: address(params.from), role: AccountRole.WRITABLE_SIGNER },
      { address: address(params.to), role: AccountRole.WRITABLE },
    ],
    data,
  };
}

export interface BuiltSolanaTransferTransaction {
  transactionBase64: string;
  feePayer: string;
  title: string;
  summary: string;
  usdcAmount: number;
  solAmount: number;
  createdDestinationAta: boolean;
}

/**
 * Builds a single atomic Solana v0 transaction signed by the user's Main Wallet to fund their
 * 1-Click Session Key with USDC and/or SOL gas (idempotently creating the Session Key's USDC ATA).
 */
export async function buildSessionTopUpTransaction(params: {
  ownerWallet: string;
  sessionWallet: string;
  usdcAmount: number;
  solGasAmount?: number;
  rpcUrl?: string;
  blockhashOverride?: { blockhash: string; lastValidBlockHeight: bigint };
  destinationAtaExistsOverride?: boolean;
}): Promise<BuiltSolanaTransferTransaction> {
  const ownerWallet = params.ownerWallet.trim();
  const sessionWallet = params.sessionWallet.trim();
  if (!ownerWallet || !sessionWallet) {
    throw new Error("Both Main Wallet and 1-Click Session Key addresses are required.");
  }
  if (ownerWallet === sessionWallet) {
    throw new Error("Main Wallet and 1-Click Session Key addresses must be different.");
  }

  const usdcMicro = usdcToMicroUnits(params.usdcAmount);
  const solLamports = solToLamports(params.solGasAmount ?? 0);
  if (usdcMicro === 0n && solLamports === 0n) {
    throw new Error("Select a USDC amount or SOL gas amount to transfer.");
  }

  const instructions: Instruction[] = [];
  let createdDestinationAta = false;

  if (usdcMicro > 0n) {
    const [sourceAta, destAta] = await Promise.all([
      deriveAssociatedTokenAddress(ownerWallet, SOLANA_USDC_MINT),
      deriveAssociatedTokenAddress(sessionWallet, SOLANA_USDC_MINT),
    ]);
    const destAtaExists =
      params.destinationAtaExistsOverride !== undefined
        ? params.destinationAtaExistsOverride
        : await fetchAccountExists(String(destAta), params.rpcUrl).catch(() => false);

    if (!destAtaExists) {
      createdDestinationAta = true;
      instructions.push(
        buildCreateAssociatedTokenAccountIdempotentIx({
          payer: ownerWallet,
          associatedToken: String(destAta),
          owner: sessionWallet,
          mint: SOLANA_USDC_MINT,
        }),
      );
    }

    instructions.push(
      buildSplTransferCheckedIx({
        source: String(sourceAta),
        destination: String(destAta),
        authority: ownerWallet,
        amount: usdcMicro,
        mint: SOLANA_USDC_MINT,
        decimals: USDC_DECIMALS,
      }),
    );
  }

  if (solLamports > 0n) {
    instructions.push(
      buildSystemTransferIx({
        from: ownerWallet,
        to: sessionWallet,
        lamports: solLamports,
      }),
    );
  }

  const latest = params.blockhashOverride
    ? {
        blockhash: params.blockhashOverride.blockhash as Parameters<
          typeof compileUnsignedSolanaTransaction
        >[0]["blockhash"],
        lastValidBlockHeight: params.blockhashOverride.lastValidBlockHeight,
      }
    : await fetchLatestBlockhash(params.rpcUrl);

  const transactionBase64 = compileUnsignedSolanaTransaction({
    instructions,
    feePayer: ownerWallet,
    blockhash: latest.blockhash,
    lastValidBlockHeight: latest.lastValidBlockHeight,
  });

  const usdcDisplay = Number(usdcMicro) / 1_000_000;
  const solDisplay = Number(solLamports) / 1_000_000_000;
  const parts: string[] = [];
  if (usdcDisplay > 0) parts.push(`$${usdcDisplay.toFixed(2)} USDC`);
  if (solDisplay > 0) parts.push(`${solDisplay.toFixed(4)} SOL gas`);
  const shortSession = `${sessionWallet.slice(0, 4)}…${sessionWallet.slice(-4)}`;

  return {
    transactionBase64,
    feePayer: ownerWallet,
    title: "Top Up 1-Click Session Key",
    summary: `Send ${parts.join(" + ")} to your 1-Click Session Key (${shortSession}).`,
    usdcAmount: usdcDisplay,
    solAmount: solDisplay,
    createdDestinationAta,
  };
}

/**
 * Computes how many lamports can safely be swept from the 1-Click Session Key without triggering
 * `InsufficientFundsForRent` (either drains cleanly to exactly 0 lamports, or leaves rent-exempt reserve).
 */
export function computeSafeSolSweepLamports(params: {
  sessionSolLamports: bigint;
  createsDestinationAta: boolean;
  keepRentReserve?: boolean;
}): bigint {
  const overhead =
    BASE_SOLANA_TX_FEE_LAMPORTS +
    (params.createsDestinationAta ? SPL_TOKEN_ACCOUNT_RENT_LAMPORTS : 0n);
  const reserve = params.keepRentReserve ? SYSTEM_ACCOUNT_RENT_EXEMPT_LAMPORTS : 0n;
  const sweepable = params.sessionSolLamports - overhead - reserve;
  if (sweepable <= 0n) return 0n;
  const postBalance = params.sessionSolLamports - overhead - sweepable;
  if (postBalance > 0n && postBalance < SYSTEM_ACCOUNT_RENT_EXEMPT_LAMPORTS) {
    // Never leave a dust non-zero balance below Solana's rent-exempt floor
    return 0n;
  }
  return sweepable;
}

/**
 * Builds a single atomic Solana v0 transaction signed locally by the unlocked 1-Click Session Key
 * to withdraw USDC (and optionally sweep SOL) back to the user's Main Wallet with zero wallet popups.
 */
export async function buildSessionWithdrawTransaction(params: {
  sessionWallet: string;
  destinationWallet: string;
  usdcAmount: number;
  sweepSol?: boolean;
  sessionSolBalance?: number;
  keepSolGasReserve?: boolean;
  rpcUrl?: string;
  blockhashOverride?: { blockhash: string; lastValidBlockHeight: bigint };
  destinationAtaExistsOverride?: boolean;
}): Promise<BuiltSolanaTransferTransaction> {
  const sessionWallet = params.sessionWallet.trim();
  const destinationWallet = params.destinationWallet.trim();
  if (!sessionWallet || !destinationWallet) {
    throw new Error("Both 1-Click Session Key and destination Main Wallet addresses are required.");
  }
  if (sessionWallet === destinationWallet) {
    throw new Error("Session Key and destination Main Wallet addresses must be different.");
  }

  const usdcMicro = usdcToMicroUnits(params.usdcAmount);
  const instructions: Instruction[] = [];
  let createdDestinationAta = false;

  if (usdcMicro > 0n) {
    const [sourceAta, destAta] = await Promise.all([
      deriveAssociatedTokenAddress(sessionWallet, SOLANA_USDC_MINT),
      deriveAssociatedTokenAddress(destinationWallet, SOLANA_USDC_MINT),
    ]);
    const destAtaExists =
      params.destinationAtaExistsOverride !== undefined
        ? params.destinationAtaExistsOverride
        : await fetchAccountExists(String(destAta), params.rpcUrl).catch(() => true);

    if (!destAtaExists) {
      createdDestinationAta = true;
      instructions.push(
        buildCreateAssociatedTokenAccountIdempotentIx({
          payer: sessionWallet,
          associatedToken: String(destAta),
          owner: destinationWallet,
          mint: SOLANA_USDC_MINT,
        }),
      );
    }

    instructions.push(
      buildSplTransferCheckedIx({
        source: String(sourceAta),
        destination: String(destAta),
        authority: sessionWallet,
        amount: usdcMicro,
        mint: SOLANA_USDC_MINT,
        decimals: USDC_DECIMALS,
      }),
    );
  }

  let sweepLamports = 0n;
  if (params.sweepSol) {
    const sessionLamports = solToLamports(params.sessionSolBalance ?? 0);
    sweepLamports = computeSafeSolSweepLamports({
      sessionSolLamports: sessionLamports,
      createsDestinationAta: createdDestinationAta,
      keepRentReserve: Boolean(params.keepSolGasReserve),
    });
    if (sweepLamports > 0n) {
      instructions.push(
        buildSystemTransferIx({
          from: sessionWallet,
          to: destinationWallet,
          lamports: sweepLamports,
        }),
      );
    }
  }

  if (instructions.length === 0) {
    throw new Error("Nothing available to withdraw from your 1-Click Session Key.");
  }

  const latest = params.blockhashOverride
    ? {
        blockhash: params.blockhashOverride.blockhash as Parameters<
          typeof compileUnsignedSolanaTransaction
        >[0]["blockhash"],
        lastValidBlockHeight: params.blockhashOverride.lastValidBlockHeight,
      }
    : await fetchLatestBlockhash(params.rpcUrl);

  const transactionBase64 = compileUnsignedSolanaTransaction({
    instructions,
    feePayer: sessionWallet,
    blockhash: latest.blockhash,
    lastValidBlockHeight: latest.lastValidBlockHeight,
  });

  const usdcDisplay = Number(usdcMicro) / 1_000_000;
  const solDisplay = Number(sweepLamports) / 1_000_000_000;
  const parts: string[] = [];
  if (usdcDisplay > 0) parts.push(`$${usdcDisplay.toFixed(2)} USDC`);
  if (solDisplay > 0) parts.push(`${solDisplay.toFixed(4)} SOL`);
  const shortDest = `${destinationWallet.slice(0, 4)}…${destinationWallet.slice(-4)}`;

  return {
    transactionBase64,
    feePayer: sessionWallet,
    title: "Withdraw from 1-Click Session Key",
    summary: `Return ${parts.join(" + ")} to Main Wallet (${shortDest}).`,
    usdcAmount: usdcDisplay,
    solAmount: solDisplay,
    createdDestinationAta,
  };
}
