import { buildDelegateTraderIx, type Authority, type TraderAddress } from "@ellipsis-labs/rise";
import { address, type Blockhash } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  checkJupiterOrderGasReadiness,
  checkJupiterTopUpReadiness,
  checkJupiterWithdrawReadiness,
  checkPhoenixAuthorizationReadiness,
  resolveEffectivePhoenixOwner,
  resolveJupiterAccountStatus,
  resolveJupiterExecutionRoute,
  resolvePhoenixAccountStatus,
  resolvePhoenixExecutionRoute,
} from "../src/background/hybridExecutionPolicy";
import {
  bytesToBase64,
  bytesToBase64Url,
  decryptSeedWithPasskeyAssertion,
  decryptSeedWithPasskeyPrf,
  decryptSeedWithPassphrase,
  derSignatureToP1363,
  deriveAddressFromSeed,
  encryptSeedWithPasskeyAssertion,
  encryptSeedWithPasskeyPrf,
  encryptSeedWithPassphrase,
  exportSolanaSecretKeyBase58,
  getVaultUnlockMethod,
  parseSolanaSecretKey,
  readUnlockedVaultSeed,
  signWireTransactionWithSeed,
  STORAGE_PIP_VAULT_SESSION_KEY,
  UNLOCKED_VAULT_TTL_MS,
  verifyPasskeyAssertion,
} from "../src/background/pipWalletVault";
import { DEFAULT_PIP_WALLET_STATUS, type PipWalletStatusSnapshot } from "../src/shared/roomTypes";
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

  it("encrypts and decrypts via WebAuthn Passkey PRF (HKDF-SHA-256 + AES-256-GCM) and rejects wrong PRF secrets", async () => {
    const seed = crypto.getRandomValues(new Uint8Array(32));
    const expectedPubkey = await deriveAddressFromSeed(seed);
    const prfSalt = crypto.getRandomValues(new Uint8Array(32));
    const prfSecret = crypto.getRandomValues(new Uint8Array(32));
    const wrongPrfSecret = crypto.getRandomValues(new Uint8Array(32));
    const credIdB64 = bytesToBase64(crypto.getRandomValues(new Uint8Array(24)));

    const encrypted = await encryptSeedWithPasskeyPrf(seed, {
      credentialIdB64: credIdB64,
      rpId: null,
      prfSaltB64: bytesToBase64(prfSalt),
      prfSecret,
    });
    expect(encrypted.version).toBe(2);
    expect(encrypted.unlockMethod).toBe("passkey_prf");
    expect(getVaultUnlockMethod(encrypted)).toBe("passkey_prf");
    expect(encrypted.publicKey).toBe(expectedPubkey);
    expect("deviceWrapKeyB64" in encrypted).toBe(false);

    const decrypted = await decryptSeedWithPasskeyPrf(encrypted, prfSecret);
    expect(Array.from(decrypted)).toEqual(Array.from(seed));

    await expect(decryptSeedWithPasskeyPrf(encrypted, wrongPrfSecret)).rejects.toThrow(
      /passkey verification/i,
    );
  });

  it("verifies real ECDSA P-256 WebAuthn DER assertions for non-PRF passkey fallback and rejects tampered proofs", async () => {
    const p1363ToDer = (raw64: Uint8Array): Uint8Array => {
      const encodeInt = (bytes: Uint8Array): Uint8Array => {
        let start = 0;
        while (start < bytes.length - 1 && bytes[start] === 0) start++;
        let trimmed = bytes.subarray(start);
        if (trimmed[0] & 0x80) {
          const prefixed = new Uint8Array(trimmed.length + 1);
          prefixed[0] = 0x00;
          prefixed.set(trimmed, 1);
          trimmed = prefixed;
        }
        const out = new Uint8Array(2 + trimmed.length);
        out[0] = 0x02;
        out[1] = trimmed.length;
        out.set(trimmed, 2);
        return out;
      };
      const rDer = encodeInt(raw64.subarray(0, 32));
      const sDer = encodeInt(raw64.subarray(32, 64));
      const seq = new Uint8Array(2 + rDer.length + sDer.length);
      seq[0] = 0x30;
      seq[1] = rDer.length + sDer.length;
      seq.set(rDer, 2);
      seq.set(sDer, 2 + rDer.length);
      return seq;
    };

    const seed = crypto.getRandomValues(new Uint8Array(32));
    const ecKeyPair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    const spkiBytes = new Uint8Array(await crypto.subtle.exportKey("spki", ecKeyPair.publicKey));
    const credIdB64 = bytesToBase64(crypto.getRandomValues(new Uint8Array(24)));

    const encrypted = await encryptSeedWithPasskeyAssertion(seed, {
      credentialIdB64: credIdB64,
      rpId: "live.mcxross.xyz",
      publicKeySpkiB64: bytesToBase64(spkiBytes),
      publicKeyAlg: -7,
    });
    expect(encrypted.version).toBe(2);
    expect(getVaultUnlockMethod(encrypted)).toBe("passkey_assertion");

    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const expectedOrigin = "chrome-extension://test-ext-id";
    const clientDataJSON = new TextEncoder().encode(
      JSON.stringify({
        type: "webauthn.get",
        challenge: bytesToBase64Url(challenge),
        origin: expectedOrigin,
      }),
    );
    const rpIdHash = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode("live.mcxross.xyz")),
    );
    const authData = new Uint8Array(37);
    authData.set(rpIdHash, 0);
    authData[32] = 0x05; // UP + UV flags set

    const clientDataHash = new Uint8Array(await crypto.subtle.digest("SHA-256", clientDataJSON));
    const signedData = new Uint8Array(authData.length + clientDataHash.length);
    signedData.set(authData, 0);
    signedData.set(clientDataHash, authData.length);

    const rawSig = new Uint8Array(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        ecKeyPair.privateKey,
        signedData,
      ),
    );
    const derSig = p1363ToDer(rawSig);
    expect(Array.from(derSignatureToP1363(derSig))).toEqual(Array.from(rawSig));

    const decrypted = await decryptSeedWithPasskeyAssertion(encrypted, {
      expectedChallenge: challenge,
      expectedOrigin,
      credentialIdB64: credIdB64,
      authenticatorData: authData,
      clientDataJSON,
      signature: derSig,
    });
    expect(Array.from(decrypted)).toEqual(Array.from(seed));

    // Wrong challenge must fail verification
    const wrongChallenge = crypto.getRandomValues(new Uint8Array(32));
    expect(
      await verifyPasskeyAssertion({
        record: encrypted,
        expectedChallenge: wrongChallenge,
        expectedOrigin,
        credentialIdB64: credIdB64,
        authenticatorData: authData,
        clientDataJSON,
        signature: derSig,
      }),
    ).toBe(false);

    // Wrong origin must fail verification
    expect(
      await verifyPasskeyAssertion({
        record: encrypted,
        expectedChallenge: challenge,
        expectedOrigin: "https://evil.example",
        credentialIdB64: credIdB64,
        authenticatorData: authData,
        clientDataJSON,
        signature: derSig,
      }),
    ).toBe(false);

    // Wrong rpIdHash must fail verification
    const badRpAuthData = new Uint8Array(authData);
    badRpAuthData[0] ^= 0xff;
    expect(
      await verifyPasskeyAssertion({
        record: encrypted,
        expectedChallenge: challenge,
        expectedOrigin,
        credentialIdB64: credIdB64,
        authenticatorData: badRpAuthData,
        clientDataJSON,
        signature: derSig,
      }),
    ).toBe(false);

    // UP set without User Verification (UV) must fail verification
    const upOnlyAuthData = new Uint8Array(authData);
    upOnlyAuthData[32] = 0x01;
    await expect(
      decryptSeedWithPasskeyAssertion(encrypted, {
        expectedChallenge: challenge,
        expectedOrigin,
        credentialIdB64: credIdB64,
        authenticatorData: upOnlyAuthData,
        clientDataJSON,
        signature: derSig,
      }),
    ).rejects.toThrow(/passkey verification failed/i);
  });

  it("auto-locks unlocked session seed once UNLOCKED_VAULT_TTL_MS elapses", async () => {
    const store: Record<string, unknown> = {};
    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: {
          async get(key: string) {
            return { [key]: store[key] };
          },
          async remove(key: string) {
            delete store[key];
          },
        },
      },
    };
    try {
      const seed = crypto.getRandomValues(new Uint8Array(32));
      const baseTime = 1_700_000_000_000;
      store[STORAGE_PIP_VAULT_SESSION_KEY] = {
        publicKey: "5jBL6Z9uM3Q98qg6tGY1UrvUsAMsAGCo9eAWxDczNxwi",
        seedB64: bytesToBase64(seed),
        unlockedAtMs: baseTime,
      };

      const fresh = await readUnlockedVaultSeed(baseTime + UNLOCKED_VAULT_TTL_MS - 1_000);
      expect(fresh?.publicKey).toBe("5jBL6Z9uM3Q98qg6tGY1UrvUsAMsAGCo9eAWxDczNxwi");

      const expired = await readUnlockedVaultSeed(baseTime + UNLOCKED_VAULT_TTL_MS + 1_000);
      expect(expired).toBeNull();
      expect(store[STORAGE_PIP_VAULT_SESSION_KEY]).toBeUndefined();
    } finally {
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });
});

describe("hybridExecutionPolicy (strict Option 1 fallback unless Option 2 is fully configured & funded)", () => {
  const MAIN_WALLET = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
  const PIP_WALLET = "5jBL6Z9uM3Q98qg6tGY1UrvUsAMsAGCo9eAWxDczNxwi";

  const readyStatus: PipWalletStatusSnapshot = {
    configured: true,
    unlocked: true,
    unlockMethod: "passkey_prf",
    publicKey: PIP_WALLET,
    solBalance: 0.02,
    usdcBalance: 25,
    mainWalletSolBalance: 0.05,
    mainWalletUsdcBalance: 100,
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

  it("blocks Phoenix 1-Click authorization upfront when Main Wallet is missing, lacks a Phoenix account, or has 0 SOL gas", () => {
    expect(checkPhoenixAuthorizationReadiness(readyStatus, "").needsMainWallet).toBe(true);

    const noTrader = checkPhoenixAuthorizationReadiness(
      { ...readyStatus, phoenixTraderExists: false, mainWalletSolBalance: 0.1 },
      MAIN_WALLET,
    );
    expect(noTrader.ready).toBe(false);
    expect(noTrader.needsPhoenixAccount).toBe(true);
    expect(noTrader.blocker).toMatch(/phoenix\.trade/i);

    const noSol = checkPhoenixAuthorizationReadiness(
      { ...readyStatus, phoenixTraderExists: true, mainWalletSolBalance: 0 },
      MAIN_WALLET,
    );
    expect(noSol.ready).toBe(false);
    expect(noSol.needsMainWalletSol).toBe(true);
    expect(noSol.blocker).toMatch(/0\.0000 SOL/i);

    const ready = checkPhoenixAuthorizationReadiness(
      { ...readyStatus, phoenixTraderExists: true, mainWalletSolBalance: 0.02 },
      MAIN_WALLET,
    );
    expect(ready.ready).toBe(true);
    expect(ready.blocker).toBeNull();
  });

  it("gates Jupiter Top-Up, Withdraw, and Order SOL gas readiness upfront and resolves Jupiter account status", () => {
    // Top-up works even when Session Key is locked (Main Wallet signs it!)
    const lockedStatus: PipWalletStatusSnapshot = {
      ...readyStatus,
      unlocked: false,
      solBalance: 0,
      usdcBalance: 0,
    };
    expect(
      checkJupiterTopUpReadiness(lockedStatus, MAIN_WALLET, {
        usdcAmount: 25,
        includeSolGas: true,
        solGasAmount: 0.005,
      }).ready,
    ).toBe(true);

    // Blocks top-up when Main Wallet lacks USDC or SOL gas + ATA rent
    expect(
      checkJupiterTopUpReadiness({ ...lockedStatus, mainWalletUsdcBalance: 10 }, MAIN_WALLET, {
        usdcAmount: 25,
        includeSolGas: true,
      }).ready,
    ).toBe(false);
    expect(
      checkJupiterTopUpReadiness({ ...lockedStatus, mainWalletSolBalance: 0.001 }, MAIN_WALLET, {
        usdcAmount: 25,
        includeSolGas: true,
        solGasAmount: 0.005,
      }).ready,
    ).toBe(false);

    // Withdraw requires unlocked Session Key + sufficient USDC/SOL
    expect(
      checkJupiterWithdrawReadiness(lockedStatus, MAIN_WALLET, {
        usdcAmount: 10,
        sweepSol: false,
      }).ready,
    ).toBe(false);
    expect(
      checkJupiterWithdrawReadiness(readyStatus, MAIN_WALLET, {
        usdcAmount: 25,
        sweepSol: true,
      }).ready,
    ).toBe(true);

    // Order gas gating: Option 2 bypasses Main Wallet SOL check; Option 1 blocks on 0 Main Wallet SOL
    expect(
      checkJupiterOrderGasReadiness({ ...readyStatus, mainWalletSolBalance: 0 }, MAIN_WALLET, 10)
        .ready,
    ).toBe(true);
    const noMainGas = checkJupiterOrderGasReadiness(
      { ...readyStatus, unlocked: false, mainWalletSolBalance: 0 },
      MAIN_WALLET,
      10,
    );
    expect(noMainGas.ready).toBe(false);
    expect(noMainGas.blocker).toMatch(/0\.001 SOL/i);

    // Jupiter account status states
    expect(resolveJupiterAccountStatus(readyStatus, MAIN_WALLET).state).toBe("one_click_ready");
    expect(
      resolveJupiterAccountStatus({ ...readyStatus, unlocked: false }, MAIN_WALLET).state,
    ).toBe("locked_funded");
    expect(
      resolveJupiterAccountStatus({ ...readyStatus, usdcBalance: 0, solBalance: 0 }, MAIN_WALLET)
        .state,
    ).toBe("wallet_confirm");
    expect(
      resolveJupiterAccountStatus(
        {
          ...readyStatus,
          usdcBalance: 0,
          solBalance: 0,
          mainWalletUsdcBalance: 0,
          mainWalletSolBalance: 0,
        },
        MAIN_WALLET,
      ).state,
    ).toBe("needs_funding");

    // Without a connected Main Wallet, Jupiter hides Top Up / Withdraw (no source/destination)
    const noMainJup = resolveJupiterAccountStatus({ ...readyStatus, phoenixOwnerWallet: null }, "");
    expect(noMainJup.state).toBe("one_click_ready");
    expect(noMainJup.canTopUp).toBe(false);
    expect(noMainJup.canWithdraw).toBe(false);
  });

  it("supports standalone imported Phoenix trader keypairs without a connected Main Wallet and resolves Phoenix venue status", () => {
    const standaloneKeyStatus: PipWalletStatusSnapshot = {
      ...readyStatus,
      phoenixOwnerWallet: null,
      phoenixTraderExists: null,
      phoenixKeySelfTraderExists: true,
      phoenixPositionAuthority: null,
      phoenixDelegated: false,
    };

    // Effective owner falls back to standalone imported key when Main Wallet is empty
    expect(resolveEffectivePhoenixOwner(standaloneKeyStatus, "")).toBe(PIP_WALLET);
    expect(resolveEffectivePhoenixOwner(standaloneKeyStatus, MAIN_WALLET)).toBe(MAIN_WALLET);
    expect(
      resolveEffectivePhoenixOwner(
        { ...standaloneKeyStatus, phoenixKeySelfTraderExists: false },
        "",
      ),
    ).toBeNull();

    // Standalone imported Phoenix key executes via Option 2 when unlocked + funded with SOL gas
    expect(resolvePhoenixExecutionRoute(standaloneKeyStatus, "").route).toBe("option2_local");
    expect(
      resolvePhoenixExecutionRoute({ ...standaloneKeyStatus, unlocked: false }, "").route,
    ).toBe("option1_wallet");
    expect(
      resolvePhoenixExecutionRoute({ ...standaloneKeyStatus, solBalance: 0.0001 }, "").route,
    ).toBe("option1_wallet");
    expect(
      resolvePhoenixExecutionRoute(
        { ...standaloneKeyStatus, phoenixKeySelfTraderExists: false },
        "",
      ).route,
    ).toBe("option1_wallet");

    // Same key imported & linked as Main Wallet also trades directly via Option 2
    expect(
      resolvePhoenixExecutionRoute(
        {
          ...readyStatus,
          phoenixOwnerWallet: PIP_WALLET,
          phoenixTraderExists: true,
          phoenixDelegated: false,
        },
        PIP_WALLET,
      ).route,
    ).toBe("option2_local");

    // Phoenix venue status summaries for Settings -> Venues -> Phoenix
    expect(resolvePhoenixAccountStatus(standaloneKeyStatus, "").state).toBe("one_click_standalone");
    expect(resolvePhoenixAccountStatus({ ...standaloneKeyStatus, unlocked: false }, "").state).toBe(
      "locked_ready",
    );
    expect(
      resolvePhoenixAccountStatus({ ...standaloneKeyStatus, phoenixKeySelfTraderExists: false }, "")
        .state,
    ).toBe("needs_owner_link");
    expect(resolvePhoenixAccountStatus(readyStatus, MAIN_WALLET).state).toBe("one_click_delegated");
    expect(
      resolvePhoenixAccountStatus({ ...readyStatus, phoenixDelegated: false }, MAIN_WALLET).state,
    ).toBe("needs_authorization");
    expect(
      resolvePhoenixAccountStatus(
        {
          ...DEFAULT_PIP_WALLET_STATUS,
          phoenixOwnerWallet: MAIN_WALLET,
          phoenixTraderExists: true,
        },
        MAIN_WALLET,
      ).state,
    ).toBe("wallet_confirm");
    expect(
      resolvePhoenixAccountStatus(
        {
          ...DEFAULT_PIP_WALLET_STATUS,
          phoenixOwnerWallet: MAIN_WALLET,
          phoenixTraderExists: false,
        },
        MAIN_WALLET,
      ).state,
    ).toBe("needs_account");
  });
});
