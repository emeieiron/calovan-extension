import { describe, expect, it } from "vitest";
import {
  computeAmountShortcuts,
  computeIntentBaseSize,
  estimateIntentLiquidationPrice,
  fitUntouchedAmountToBalance,
  formatIntentAmount,
  hasInsufficientFunds,
  intentLeverageStops,
  formatHeaderWalletUsdBalance,
  resolveHeaderWalletBreakdown,
  resolveHeaderWalletUsdBalance,
  resolvePredictAvailableBalance,
  rubberBand,
  sanitizeAmountInput,
} from "../src/shared/intentTradeMath";
import { extractPhoenixFreeCollateral } from "../src/venues/phoenix/phoenixApi";

describe("intentTradeMath (Calovan Intent Trading sizing, leverage stops, liquidation & shortcuts)", () => {
  it("generates exact Calovan leverage stops clamped to market maxLeverage", () => {
    expect(intentLeverageStops(25)).toEqual([1, 2, 3, 5, 10, 15, 20, 25]);
    expect(intentLeverageStops(12)).toEqual([1, 2, 3, 5, 10, 12]);
    expect(intentLeverageStops(1)).toEqual([1]);
    expect(intentLeverageStops(200)).toEqual([
      1, 2, 3, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100,
    ]);
  });

  it("sanitizes decimal USD input and formats intent amounts matching Calovan", () => {
    expect(sanitizeAmountInput("$12a.3.45")).toBe("12.345");
    expect(sanitizeAmountInput("..5")).toBe(".5");
    expect(formatIntentAmount(100.9)).toBe("100");
    expect(formatIntentAmount(250)).toBe("250");
    expect(formatIntentAmount(12.5)).toBe("12.5");
    expect(formatIntentAmount(12.0)).toBe("12");
    expect(formatIntentAmount(0)).toBe("");
  });

  it("computes floored base-asset order size from USD margin, leverage, and entry price", () => {
    const exact = computeIntentBaseSize({
      amountUsd: 100,
      leverage: 5,
      entryPrice: 62.5,
      sizeDecimals: 2,
    });
    expect(exact).toEqual({ sizeBase: "8", sizeNum: 8, notionalUsd: 500 });

    const floored = computeIntentBaseSize({
      amountUsd: 100,
      leverage: 2,
      entryPrice: 62.61,
      sizeDecimals: 2,
    });
    expect(floored?.sizeBase).toBe("3.19");
    expect(floored?.sizeNum).toBe(3.19);

    expect(
      computeIntentBaseSize({
        amountUsd: 0.01,
        leverage: 1,
        entryPrice: 50_000,
        sizeDecimals: 2,
      }),
    ).toBeNull();
  });

  it("estimates liquidation price matching Calovan OrderEntry math", () => {
    expect(
      estimateIntentLiquidationPrice({ entryPrice: 100, isLong: true, leverage: 10 }),
    ).toBeCloseTo(90.5, 6);
    expect(
      estimateIntentLiquidationPrice({ entryPrice: 100, isLong: false, leverage: 10 }),
    ).toBeCloseTo(109.5, 6);
    expect(
      estimateIntentLiquidationPrice({ entryPrice: 0, isLong: true, leverage: 5 }),
    ).toBeNull();
  });

  it("produces percentage shortcuts when collateral is known and USD presets otherwise", () => {
    const withBalance = computeAmountShortcuts({
      availableUsd: 200,
      fallbackPresets: [25, 50, 100],
      minUsd: 5,
    });
    expect(withBalance).toEqual([
      { label: "25%", amountUsd: 50 },
      { label: "50%", amountUsd: 100 },
      { label: "Max", amountUsd: 196 },
    ]);

    const fallback = computeAmountShortcuts({
      availableUsd: null,
      fallbackPresets: [25, 50, 100, 250],
      minUsd: 5,
    });
    expect(fallback).toEqual([
      { label: "$25", amountUsd: 25 },
      { label: "$50", amountUsd: 50 },
      { label: "$100", amountUsd: 100 },
      { label: "$250", amountUsd: 250 },
    ]);
  });

  it("computes bounded rubber-band drag displacement and extracts Phoenix free collateral", () => {
    expect(rubberBand(0, 20)).toBe(0);
    expect(rubberBand(20, 20)).toBe(10);
    expect(rubberBand(10_000, 20)).toBeLessThan(20);

    const summary = extractPhoenixFreeCollateral([
      {
        subaccountIndex: 0,
        margin: {
          effectiveCollateral: { ui: "420.50" },
          initialMargin: { ui: "120.25" },
        },
      },
    ]);
    expect(summary).toEqual({ freeCollateralUsd: 300.25, effectiveCollateralUsd: 420.5 });
  });

  it("flags insufficient funds only when balance is known and below required margin", () => {
    expect(hasInsufficientFunds(50, null)).toBe(false);
    expect(hasInsufficientFunds(50, 0)).toBe(true);
    expect(hasInsufficientFunds(50, 49.99)).toBe(true);
    expect(hasInsufficientFunds(50, 50)).toBe(false);
    expect(hasInsufficientFunds(50, 120)).toBe(false);
    expect(hasInsufficientFunds(0, 0)).toBe(false);
  });

  it("resolves spendable Predict USDC balance across main wallet and active 1-Click session key", () => {
    // Unconnected account stays unknown (null) so user can slide to trigger wallet connect
    expect(
      resolvePredictAvailableBalance({
        walletAddress: "",
        walletUsdcBalance: null,
        pipWalletConfigured: false,
        pipWalletUnlocked: false,
        pipWalletUsdcBalance: null,
      }),
    ).toBeNull();

    // Linked main wallet with $0 USDC resolves immediately to 0 (disables unfunded slider upfront)
    expect(
      resolvePredictAvailableBalance({
        walletAddress: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
        walletUsdcBalance: 0,
        pipWalletConfigured: false,
        pipWalletUnlocked: false,
        pipWalletUsdcBalance: null,
      }),
    ).toBe(0);

    // Active 1-Click session wallet alone with $0 USDC resolves immediately to 0
    expect(
      resolvePredictAvailableBalance({
        walletAddress: "",
        walletUsdcBalance: null,
        pipWalletConfigured: true,
        pipWalletUnlocked: true,
        pipWalletUsdcBalance: 0,
      }),
    ).toBe(0);

    // Both linked main wallet and unlocked 1-Click wallet present: uses max spendable balance
    expect(
      resolvePredictAvailableBalance({
        walletAddress: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
        walletUsdcBalance: 0,
        pipWalletConfigured: true,
        pipWalletUnlocked: true,
        pipWalletUsdcBalance: 0,
      }),
    ).toBe(0);
    expect(
      resolvePredictAvailableBalance({
        walletAddress: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
        walletUsdcBalance: 0,
        pipWalletConfigured: true,
        pipWalletUnlocked: true,
        pipWalletUsdcBalance: 42.5,
      }),
    ).toBe(42.5);
    expect(
      resolvePredictAvailableBalance({
        walletAddress: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
        walletUsdcBalance: 120,
        pipWalletConfigured: true,
        pipWalletUnlocked: true,
        pipWalletUsdcBalance: 0,
      }),
    ).toBe(120);

    // Locked 1-Click key does not override an unfunded linked main wallet
    expect(
      resolvePredictAvailableBalance({
        walletAddress: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
        walletUsdcBalance: 0,
        pipWalletConfigured: true,
        pipWalletUnlocked: false,
        pipWalletUsdcBalance: 50,
      }),
    ).toBe(0);
  });

  it("resolves header Wallet pill USD balance cleanly across unconnected, main, and 1-Click accounts", () => {
    expect(
      resolveHeaderWalletUsdBalance({
        walletAddress: "",
        phoenixOwnerWallet: null,
        mainWalletUsdcBalance: null,
        pipWalletConfigured: false,
        pipWalletPublicKey: null,
        pipWalletUsdcBalance: null,
      }),
    ).toBeNull();

    expect(
      resolveHeaderWalletUsdBalance({
        walletAddress: "3wof2CW87d97TXJSDpbD5jBkheTqA83TZRuJosg1iKuT",
        phoenixOwnerWallet: "3wof2CW87d97TXJSDpbD5jBkheTqA83TZRuJosg1iKuT",
        mainWalletUsdcBalance: 0,
        pipWalletConfigured: true,
        pipWalletPublicKey: "8jtn2CW87d97TXJSDpbD5jBkheTqA83TZRuJosg1ZNDf",
        pipWalletUsdcBalance: 0,
      }),
    ).toBe(0);

    expect(
      resolveHeaderWalletUsdBalance({
        walletAddress: "3wof2CW87d97TXJSDpbD5jBkheTqA83TZRuJosg1iKuT",
        phoenixOwnerWallet: "3wof2CW87d97TXJSDpbD5jBkheTqA83TZRuJosg1iKuT",
        mainWalletUsdcBalance: 120.5,
        pipWalletConfigured: true,
        pipWalletPublicKey: "8jtn2CW87d97TXJSDpbD5jBkheTqA83TZRuJosg1ZNDf",
        pipWalletUsdcBalance: 24.25,
      }),
    ).toBe(144.75);

    // Sums connected wallet SPL USDC + Phoenix deposited collateral (e.g. $0.03 + $15.00 = $15.03)
    expect(
      resolveHeaderWalletBreakdown({
        walletAddress: "3wof2CW87d97TXJSDpbD5jBkheTqA83TZRuJosg1iKuT",
        phoenixOwnerWallet: "3wof2CW87d97TXJSDpbD5jBkheTqA83TZRuJosg1iKuT",
        mainWalletUsdcBalance: 0.03,
        pipWalletConfigured: false,
        pipWalletPublicKey: null,
        pipWalletUsdcBalance: null,
        phoenixCollateralUsd: 15.0,
      }),
    ).toEqual({
      totalUsd: 15.03,
      walletUsdcUsd: 0.03,
      pipSessionUsdcUsd: null,
      phoenixCollateralUsd: 15,
    });

    // Sums wallet + distinct 1-Click session key + Phoenix deposited collateral without double-counting
    expect(
      resolveHeaderWalletBreakdown({
        walletAddress: "3wof2CW87d97TXJSDpbD5jBkheTqA83TZRuJosg1iKuT",
        phoenixOwnerWallet: "3wof2CW87d97TXJSDpbD5jBkheTqA83TZRuJosg1iKuT",
        mainWalletUsdcBalance: 0.03,
        pipWalletConfigured: true,
        pipWalletPublicKey: "8jtn2CW87d97TXJSDpbD5jBkheTqA83TZRuJosg1ZNDf",
        pipWalletUsdcBalance: 10.0,
        phoenixCollateralUsd: 15.0,
      }),
    ).toEqual({
      totalUsd: 25.03,
      walletUsdcUsd: 0.03,
      pipSessionUsdcUsd: 10,
      phoenixCollateralUsd: 15,
    });

    // Does not double-count when imported 1-Click key equals main wallet address
    expect(
      resolveHeaderWalletBreakdown({
        walletAddress: "3wof2CW87d97TXJSDpbD5jBkheTqA83TZRuJosg1iKuT",
        phoenixOwnerWallet: "3wof2CW87d97TXJSDpbD5jBkheTqA83TZRuJosg1iKuT",
        mainWalletUsdcBalance: 0.03,
        pipWalletConfigured: true,
        pipWalletPublicKey: "3wof2CW87d97TXJSDpbD5jBkheTqA83TZRuJosg1iKuT",
        pipWalletUsdcBalance: 0.03,
        phoenixCollateralUsd: 15.0,
      }),
    ).toEqual({
      totalUsd: 15.03,
      walletUsdcUsd: 0.03,
      pipSessionUsdcUsd: null,
      phoenixCollateralUsd: 15,
    });

    // Ignores stale Phoenix collateral belonging to a different wallet address
    expect(
      resolveHeaderWalletUsdBalance({
        walletAddress: "3wof2CW87d97TXJSDpbD5jBkheTqA83TZRuJosg1iKuT",
        phoenixOwnerWallet: "8jtn2CW87d97TXJSDpbD5jBkheTqA83TZRuJosg1ZNDf",
        mainWalletUsdcBalance: 0.03,
        pipWalletConfigured: false,
        pipWalletPublicKey: null,
        pipWalletUsdcBalance: null,
        phoenixCollateralUsd: 15.0,
      }),
    ).toBeNull();

    expect(formatHeaderWalletUsdBalance(0)).toBe("$0.00");
    expect(formatHeaderWalletUsdBalance(15.03)).toBe("$15.03");
    expect(formatHeaderWalletUsdBalance(1234.56)).toBe("$1,234.56");
    expect(formatHeaderWalletUsdBalance(15_400)).toBe("$15.4K");
    expect(formatHeaderWalletUsdBalance(1_250_000)).toBe("$1.3M");
  });

  it("fits untouched default/saved margin amounts into positive free margin without clobbering valid or unfunded states", () => {
    expect(fitUntouchedAmountToBalance(25, 15)).toBe(7.5);
    expect(fitUntouchedAmountToBalance(100, 15)).toBe(7.5);
    expect(fitUntouchedAmountToBalance(25, 6)).toBe(5.88);
    expect(fitUntouchedAmountToBalance(10, 15)).toBeNull();
    expect(fitUntouchedAmountToBalance(15, 15)).toBeNull();
    expect(fitUntouchedAmountToBalance(25, 0)).toBeNull();
    expect(fitUntouchedAmountToBalance(25, null)).toBeNull();
  });
});
