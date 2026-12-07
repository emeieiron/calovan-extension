import { buildDelegateTraderIx, type Authority, type TraderAddress } from "@ellipsis-labs/rise";
import { address, type Blockhash } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  resolveJupiterExecutionRoute,
  resolvePhoenixExecutionRoute,
} from "../src/background/hybridExecutionPolicy";
import {
  decryptSeedWithPassphrase,
  deriveAddressFromSeed,
  encryptSeedWithPassphrase,
  exportSolanaSecretKeyBase58,
  parseSolanaSecretKey,
  signWireTransactionWithSeed,
} from "../src/background/pipWalletVault";
import {
  DEFAULT_PIP_WALLET_STATUS,
  type PipWalletStatusSnapshot,
} from "../src/shared/roomTypes";
import { compileUnsignedSolanaTransaction } from "../src/venues/phoenix/phoenixTxBuilder";

describe("pipWalletVault (PBKDF2 + AES-GCM encryption & local Ed25519 Solana signing)", () => {
  it("encrypts, decrypts, exports, parses, and rejects wrong passphrases", async () => {
    const seed = crypto.getRandomValues(new Uint8Array(32));
    const expectedPubkey = await deriveAddressFromSeed(seed);

    await expect(encryptSeedWithPassphrase(seed, "123")).rejects.toThrow(/at least 6/i);

    const encrypted = await encryptSeedWithPassphrase(seed, "my-strong-pass");
    expect(encrypted.version).toBe(1);
    expect(encrypted.publicKey).toBe(expectedPubkey);
    expect(encrypted.ciphertextB64).toBeTruthy();

    const decrypted = await decryptSeedWithPassphrase(encrypted, "my-strong-pass");
    expect(Array.from(decrypted)).toEqual(Array.from(seed));

    await expect(decryptSeedWithPassphrase(encrypted, "wrong-pass")).rejects.toThrow(
      /incorrect passphrase/i,
    );

    // Phantom-compatible 64-byte Base58 export & round-trip import
    const exportedB58 = await exportSolanaSecretKeyBase58(seed);
    const parsedFromB58 = parseSolanaSecretKey(exportedB58);
    expect(Array.from(parsedFromB58)).toEqual(Array.from(seed));

    // JSON 32-byte array import
    const parsedFromJson = parseSolanaSecretKey(JSON.stringify(Array.from(seed)));
    expect(Array.from(parsedFromJson)).toEqual(Array.from(seed));
  });

  it("compiles a Phoenix Rise SDK v0 transaction and signs it locally with Web Crypto Ed25519", async () => {
    const ownerSeed = crypto.getRandomValues(new Uint8Array(32));
    const delegateSeed = crypto.getRandomValues(new Uint8Array(32));
    const ownerPubkey = await deriveAddressFromSeed(ownerSeed);
    const delegatePubkey = await deriveAddressFromSeed(delegateSeed);

    const delegateIx = buildDelegateTraderIx({
      traderWallet: address(ownerPubkey) as Authority,
      traderAccount: address("11111111111111111111111111111112") as TraderAddress,
      newPositionAuthority: address(delegatePubkey),
    });

    const unsignedB64 = compileUnsignedSolanaTransaction({
      instructions: [delegateIx],
      feePayer: ownerPubkey,
      blockhash: "11111111111111111111111111111111" as Blockhash,
      lastValidBlockHeight: 123_456n,
      computeUnitLimit: 150_000,
    });
    expect(unsignedB64.length).toBeGreaterThan(80);

    const signed = await signWireTransactionWithSeed(unsignedB64, ownerSeed);
    expect(signed.signerAddress).toBe(ownerPubkey);
    expect(signed.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/);
    expect(signed.signedTransactionBase64).not.toBe(unsignedB64);
  });
});

describe("hybridExecutionPolicy (strict Option 1 fallback unless Option 2 is fully configured & funded)", () => {
  const MAIN_WALLET = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
  const PIP_WALLET = "5jBL6Z9uM3Q98qg6tGY1UrvUsAMsAGCo9eAWxDczNxwi";

  const readyStatus: PipWalletStatusSnapshot = {
    configured: true,
    unlocked: true,
    publicKey: PIP_WALLET,
    solBalance: 0.02,
    usdcBalance: 25,
    phoenixOwnerWallet: MAIN_WALLET,
    phoenixTraderExists: true,
    phoenixPositionAuthority: PIP_WALLET,
    phoenixDelegated: true,
    lastCheckedAtMs: Date.now(),
    checkError: null,
  };

  it("defaults Phoenix Perps to Option 1 whenever delegated key is missing, locked, unauthorized, or out of SOL gas", () => {
    expect(resolvePhoenixExecutionRoute(DEFAULT_PIP_WALLET_STATUS, MAIN_WALLET).route).toBe(
      "option1_wallet",
    );
    expect(
      resolvePhoenixExecutionRoute({ ...readyStatus, unlocked: false }, MAIN_WALLET).route,
    ).toBe("option1_wallet");
    expect(
      resolvePhoenixExecutionRoute({ ...readyStatus, phoenixDelegated: false }, MAIN_WALLET).route,
    ).toBe("option1_wallet");
    expect(
      resolvePhoenixExecutionRoute(
        { ...readyStatus, phoenixOwnerWallet: "OtherWallet111111111111111111111111111111" },
        MAIN_WALLET,
      ).route,
    ).toBe("option1_wallet");
    expect(
      resolvePhoenixExecutionRoute({ ...readyStatus, solBalance: 0.0002 }, MAIN_WALLET).route,
    ).toBe("option1_wallet");
  });

  it("uses Option 2 for Phoenix Perps ONLY when delegated key is unlocked, authorized for main wallet, and funded with SOL gas", () => {
    const decision = resolvePhoenixExecutionRoute(readyStatus, MAIN_WALLET);
    expect(decision.route).toBe("option2_local");
  });

  it("defaults Jupiter 5m to Option 1 whenever PiP wallet is unconfigured, locked, underfunded in USDC, or missing SOL gas", () => {
    expect(resolveJupiterExecutionRoute(DEFAULT_PIP_WALLET_STATUS, 10).route).toBe(
      "option1_wallet",
    );
    expect(resolveJupiterExecutionRoute({ ...readyStatus, unlocked: false }, 10).route).toBe(
      "option1_wallet",
    );
    expect(resolveJupiterExecutionRoute({ ...readyStatus, usdcBalance: 0 }, 10).route).toBe(
      "option1_wallet",
    );
    // Topped up with $25 USDC, user tries a $50 bet -> automatically falls back to Option 1!
    expect(resolveJupiterExecutionRoute(readyStatus, 50).route).toBe("option1_wallet");
    // Has USDC but 0 SOL gas -> defaults to Option 1
    expect(resolveJupiterExecutionRoute({ ...readyStatus, solBalance: 0 }, 10).route).toBe(
      "option1_wallet",
    );
  });

  it("uses Option 2 for Jupiter 5m when PiP Quick Wallet is unlocked and has sufficient USDC + SOL gas", () => {
    expect(resolveJupiterExecutionRoute(readyStatus, 10).route).toBe("option2_local");
    expect(resolveJupiterExecutionRoute(readyStatus, 25).route).toBe("option2_local");
  });
});
