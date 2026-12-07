import { AccountRole } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  deriveAddressFromSeed,
  signWireTransactionWithSeed,
} from "../src/background/pipWalletVault";
import { SOLANA_USDC_MINT } from "../src/shared/endpoints";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  BASE_SOLANA_TX_FEE_LAMPORTS,
  buildCreateAssociatedTokenAccountIdempotentIx,
  buildSessionTopUpTransaction,
  buildSessionWithdrawTransaction,
  buildSplTransferCheckedIx,
  buildSystemTransferIx,
  computeSafeSolSweepLamports,
  deriveAssociatedTokenAddress,
  SPL_TOKEN_ACCOUNT_RENT_LAMPORTS,
  SPL_TOKEN_PROGRAM_ID,
  SYSTEM_ACCOUNT_RENT_EXEMPT_LAMPORTS,
  SYSTEM_PROGRAM_ID,
} from "../src/venues/solanaTokenTxBuilder";

const DUMMY_BLOCKHASH = {
  blockhash: "11111111111111111111111111111111",
  lastValidBlockHeight: 123_456n,
};

describe("solanaTokenTxBuilder", () => {
  it("derives canonical deterministic Associated Token Addresses for USDC", async () => {
    const owner = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
    const ata1 = await deriveAssociatedTokenAddress(owner, SOLANA_USDC_MINT);
    const ata2 = await deriveAssociatedTokenAddress(owner, SOLANA_USDC_MINT);
    const otherAta = await deriveAssociatedTokenAddress(
      "5jBL6Z9uM3Q98qg6tGY1UrvUsAMsAGCo9eAWxDczNxwi",
      SOLANA_USDC_MINT,
    );

    expect(String(ata1)).toBe(String(ata2));
    expect(String(ata1)).not.toBe(owner);
    expect(String(ata1)).not.toBe(String(otherAta));
    expect(String(ata1)).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  });

  it("encodes ATA CreateIdempotent, SPL TransferChecked, and System Transfer instructions accurately", () => {
    const payer = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
    const dest = "5jBL6Z9uM3Q98qg6tGY1UrvUsAMsAGCo9eAWxDczNxwi";
    const srcAta = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
    const dstAta = "8xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

    const ataIx = buildCreateAssociatedTokenAccountIdempotentIx({
      payer,
      associatedToken: dstAta,
      owner: dest,
    });
    expect(String(ataIx.programAddress)).toBe(ASSOCIATED_TOKEN_PROGRAM_ID);
    expect(Array.from(ataIx.data ?? [])).toEqual([1]);
    expect(ataIx.accounts).toHaveLength(6);
    expect(ataIx.accounts?.[0]).toEqual({ address: payer, role: AccountRole.WRITABLE_SIGNER });
    expect(ataIx.accounts?.[1]).toEqual({ address: dstAta, role: AccountRole.WRITABLE });
    expect(String(ataIx.accounts?.[4].address)).toBe(SYSTEM_PROGRAM_ID);
    expect(String(ataIx.accounts?.[5].address)).toBe(SPL_TOKEN_PROGRAM_ID);

    const splIx = buildSplTransferCheckedIx({
      source: srcAta,
      destination: dstAta,
      authority: payer,
      amount: 25_000_000n,
    });
    expect(String(splIx.programAddress)).toBe(SPL_TOKEN_PROGRAM_ID);
    const splBytes = splIx.data!;
    expect(splBytes).toHaveLength(10);
    expect(splBytes[0]).toBe(12);
    expect(new DataView(splBytes.buffer, splBytes.byteOffset).getBigUint64(1, true)).toBe(
      25_000_000n,
    );
    expect(splBytes[9]).toBe(6);
    expect(splIx.accounts).toHaveLength(4);
    expect(splIx.accounts?.[3]).toEqual({ address: payer, role: AccountRole.READONLY_SIGNER });

    const sysIx = buildSystemTransferIx({
      from: payer,
      to: dest,
      lamports: 5_000_000n,
    });
    expect(String(sysIx.programAddress)).toBe(SYSTEM_PROGRAM_ID);
    const sysBytes = sysIx.data!;
    expect(sysBytes).toHaveLength(12);
    const sysView = new DataView(sysBytes.buffer, sysBytes.byteOffset);
    expect(sysView.getUint32(0, true)).toBe(2);
    expect(sysView.getBigUint64(4, true)).toBe(5_000_000n);
  });

  it("builds atomic Top-Up transactions (USDC + SOL gas, USDC only, or gas only) that sign cleanly", async () => {
    const ownerSeed = crypto.getRandomValues(new Uint8Array(32));
    const sessionSeed = crypto.getRandomValues(new Uint8Array(32));
    const ownerWallet = await deriveAddressFromSeed(ownerSeed);
    const sessionWallet = await deriveAddressFromSeed(sessionSeed);

    const fullTopUp = await buildSessionTopUpTransaction({
      ownerWallet,
      sessionWallet,
      usdcAmount: 25,
      solGasAmount: 0.005,
      blockhashOverride: DUMMY_BLOCKHASH,
      destinationAtaExistsOverride: false,
    });
    expect(fullTopUp.feePayer).toBe(ownerWallet);
    expect(fullTopUp.usdcAmount).toBe(25);
    expect(fullTopUp.solAmount).toBe(0.005);
    expect(fullTopUp.createdDestinationAta).toBe(true);
    expect(fullTopUp.summary).toContain("$25.00 USDC");
    expect(fullTopUp.summary).toContain("0.0050 SOL gas");

    // Verify wire tx is valid and signable by ownerWallet
    const signed = await signWireTransactionWithSeed(fullTopUp.transactionBase64, ownerSeed);
    expect(signed.signerAddress).toBe(ownerWallet);
    expect(signed.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/);

    // Gas-only top-up (0 USDC + 0.005 SOL)
    const gasOnly = await buildSessionTopUpTransaction({
      ownerWallet,
      sessionWallet,
      usdcAmount: 0,
      solGasAmount: 0.005,
      blockhashOverride: DUMMY_BLOCKHASH,
    });
    expect(gasOnly.usdcAmount).toBe(0);
    expect(gasOnly.solAmount).toBe(0.005);
    expect(gasOnly.createdDestinationAta).toBe(false);

    // Rejects self-transfer and empty transfer
    await expect(
      buildSessionTopUpTransaction({
        ownerWallet,
        sessionWallet: ownerWallet,
        usdcAmount: 10,
        blockhashOverride: DUMMY_BLOCKHASH,
      }),
    ).rejects.toThrow(/must be different/i);

    await expect(
      buildSessionTopUpTransaction({
        ownerWallet,
        sessionWallet,
        usdcAmount: 0,
        solGasAmount: 0,
        blockhashOverride: DUMMY_BLOCKHASH,
      }),
    ).rejects.toThrow(/select a usdc amount or sol gas/i);
  });

  it("builds local-sign Withdraw transactions and calculates rent-safe SOL sweeps", async () => {
    const ownerSeed = crypto.getRandomValues(new Uint8Array(32));
    const sessionSeed = crypto.getRandomValues(new Uint8Array(32));
    const ownerWallet = await deriveAddressFromSeed(ownerSeed);
    const sessionWallet = await deriveAddressFromSeed(sessionSeed);

    // Clean drain to 0 lamports (no dust left below rent-exempt floor)
    expect(
      computeSafeSolSweepLamports({
        sessionSolLamports: 5_000_000n,
        createsDestinationAta: false,
      }),
    ).toBe(5_000_000n - BASE_SOLANA_TX_FEE_LAMPORTS);

    // Accounting for destination ATA creation rent
    expect(
      computeSafeSolSweepLamports({
        sessionSolLamports: 5_000_000n,
        createsDestinationAta: true,
      }),
    ).toBe(5_000_000n - BASE_SOLANA_TX_FEE_LAMPORTS - SPL_TOKEN_ACCOUNT_RENT_LAMPORTS);

    // Keeping rent-exempt reserve leaves >= SYSTEM_ACCOUNT_RENT_EXEMPT_LAMPORTS
    expect(
      computeSafeSolSweepLamports({
        sessionSolLamports: 5_000_000n,
        createsDestinationAta: false,
        keepRentReserve: true,
      }),
    ).toBe(5_000_000n - BASE_SOLANA_TX_FEE_LAMPORTS - SYSTEM_ACCOUNT_RENT_EXEMPT_LAMPORTS);

    // Insufficient balance returns 0n rather than negative
    expect(
      computeSafeSolSweepLamports({
        sessionSolLamports: 4_000n,
        createsDestinationAta: false,
      }),
    ).toBe(0n);

    const withdraw = await buildSessionWithdrawTransaction({
      sessionWallet,
      destinationWallet: ownerWallet,
      usdcAmount: 18.5,
      sweepSol: true,
      sessionSolBalance: 0.005,
      blockhashOverride: DUMMY_BLOCKHASH,
      destinationAtaExistsOverride: true,
    });
    expect(withdraw.feePayer).toBe(sessionWallet);
    expect(withdraw.usdcAmount).toBe(18.5);
    expect(withdraw.solAmount).toBeCloseTo(0.004995, 6);
    expect(withdraw.createdDestinationAta).toBe(false);

    // Verify local Ed25519 signing by Session Key succeeds (zero popups!)
    const signed = await signWireTransactionWithSeed(withdraw.transactionBase64, sessionSeed);
    expect(signed.signerAddress).toBe(sessionWallet);
    expect(signed.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/);
  });
});
