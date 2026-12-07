import type { PipWalletStatusSnapshot } from "../shared/roomTypes";

export type HybridExecutionRoute = "option2_local" | "option1_wallet";

export interface HybridRouteDecision {
  route: HybridExecutionRoute;
  reason: string;
}

/** Minimum SOL required on the local PiP Quick/Session Wallet to pay Solana tx fees under Option 2. */
export const MIN_OPTION2_SOL_GAS = 0.001;

/** Minimum SOL required on the user's Main Wallet to pay the one-time DelegateTrader Solana fee. */
export const MIN_DELEGATE_TX_SOL_GAS = 0.00005;

/** Minimum SOL required on the Main Wallet to submit Jupiter Prediction order/claim txs under Option 1. */
export const MIN_MAIN_WALLET_JUPITER_SOL_GAS = 0.0005;

/** Default SOL gas bundled during an atomic 1-Click Top-Up (~1,000 Solana transactions). */
export const DEFAULT_SESSION_TOPUP_SOL_GAS = 0.005;

/** Session SOL threshold below which Top-Up defaults to bundling 0.005 SOL gas. */
export const LOW_SESSION_SOL_THRESHOLD = 0.002;

/** Approximate SOL rent for creating a new USDC Associated Token Account on first top-up. */
export const USDC_ATA_RENT_SOL = 0.00205;

/** Minimum Jupiter Prediction deposit in USD. */
export const JUPITER_MIN_STAKE_USD = 5;

export interface PhoenixAuthorizationReadiness {
  ready: boolean;
  blocker: string | null;
  needsMainWallet: boolean;
  needsPhoenixAccount: boolean;
  needsMainWalletSol: boolean;
}

/**
 * Checks upfront whether the user's Main Wallet can submit Phoenix's one-time on-chain
 * `DelegateTrader` permission transaction without failing simulation in Phantom/Backpack.
 */
export function checkPhoenixAuthorizationReadiness(
  status: PipWalletStatusSnapshot,
  mainWallet: string,
  options: { revoke?: boolean } = {},
): PhoenixAuthorizationReadiness {
  const owner = mainWallet.trim();
  if (!owner) {
    return {
      ready: false,
      blocker: "Connect your Main Wallet first to sign this one-time permission.",
      needsMainWallet: true,
      needsPhoenixAccount: false,
      needsMainWalletSol: false,
    };
  }

  const sameOwner = status.phoenixOwnerWallet === owner;
  if (!options.revoke && sameOwner && status.phoenixTraderExists === false) {
    return {
      ready: false,
      blocker:
        "Make your first USDC deposit on phoenix.trade before authorizing — Phoenix requires an initialized trader account on-chain.",
      needsMainWallet: false,
      needsPhoenixAccount: true,
      needsMainWalletSol: false,
    };
  }

  if (
    sameOwner &&
    status.mainWalletSolBalance !== null &&
    status.mainWalletSolBalance < MIN_DELEGATE_TX_SOL_GAS
  ) {
    const have = `${status.mainWalletSolBalance.toFixed(4)} SOL`;
    return {
      ready: false,
      blocker: `Main wallet has ${have} — add ~0.001 SOL to your Main Wallet to pay the one-time Solana network fee.`,
      needsMainWallet: false,
      needsPhoenixAccount: false,
      needsMainWalletSol: true,
    };
  }

  return {
    ready: true,
    blocker: null,
    needsMainWallet: false,
    needsPhoenixAccount: false,
    needsMainWalletSol: false,
  };
}

/**
 * Decides whether a Phoenix Perps order from PiP executes via:
 * - Option 2 (`option2_local`): Instant <300ms local signing via the encrypted Phoenix delegated session key
 * - Option 1 (`option1_wallet`): Zero-custody companion wallet signer (Phantom/Solflare/Backpack)
 *
 * Strictly enforces the user's hybrid fallback rule:
 * if a delegated Phoenix key is NOT configured, unlocked, authorized on-chain for `mainWallet`,
 * and funded with minimal SOL gas, automatically defaults to Option 1.
 */
export function resolvePhoenixExecutionRoute(
  status: PipWalletStatusSnapshot,
  mainWallet: string,
): HybridRouteDecision {
  const owner = mainWallet.trim();
  if (!status.configured || !status.publicKey) {
    return {
      route: "option1_wallet",
      reason: "No PiP delegated session key configured — defaulting to Wallet Signer (Option 1).",
    };
  }

  if (!status.unlocked) {
    return {
      route: "option1_wallet",
      reason: "PiP session key is locked — defaulting to Wallet Signer (Option 1).",
    };
  }

  if (!owner || status.phoenixOwnerWallet !== owner || !status.phoenixDelegated) {
    return {
      route: "option1_wallet",
      reason:
        "Phoenix delegated key is not authorized on-chain for your wallet — defaulting to Wallet Signer (Option 1).",
    };
  }

  if (status.solBalance !== null && status.solBalance < MIN_OPTION2_SOL_GAS) {
    return {
      route: "option1_wallet",
      reason: `PiP session key needs at least ${MIN_OPTION2_SOL_GAS} SOL for tx gas — defaulting to Wallet Signer (Option 1).`,
    };
  }

  return {
    route: "option2_local",
    reason: "1-Click Phoenix delegated session key active (zero popups).",
  };
}

/**
 * Decides whether a Jupiter 5-minute prediction bet from PiP executes via:
 * - Option 2 (`option2_local`): Instant <300ms local signing via topped-up PiP Quick Wallet
 * - Option 1 (`option1_wallet`): Zero-custody companion wallet signer (Phantom/Solflare/Backpack)
 *
 * Strictly enforces the user's hybrid fallback rule:
 * if the PiP Quick Wallet is NOT configured, unlocked, topped up with enough USDC for `depositUsd`,
 * and funded with minimal SOL gas, automatically defaults to Option 1.
 */
export function resolveJupiterExecutionRoute(
  status: PipWalletStatusSnapshot,
  depositUsd: number,
): HybridRouteDecision {
  if (!status.configured || !status.publicKey) {
    return {
      route: "option1_wallet",
      reason: "No PiP Quick Wallet configured — defaulting to Wallet Signer (Option 1).",
    };
  }

  if (!status.unlocked) {
    return {
      route: "option1_wallet",
      reason: "PiP Quick Wallet is locked — defaulting to Wallet Signer (Option 1).",
    };
  }

  if (status.usdcBalance === null || status.usdcBalance + 1e-6 < depositUsd) {
    const have = status.usdcBalance !== null ? `$${status.usdcBalance.toFixed(2)}` : "$0.00";
    return {
      route: "option1_wallet",
      reason: `PiP wallet has ${have} USDC (need $${depositUsd.toFixed(2)}) — defaulting to Wallet Signer (Option 1).`,
    };
  }

  if (status.solBalance === null || status.solBalance < MIN_OPTION2_SOL_GAS) {
    return {
      route: "option1_wallet",
      reason: `PiP wallet needs ~0.005 SOL for gas — defaulting to Wallet Signer (Option 1).`,
    };
  }

  return {
    route: "option2_local",
    reason: `1-Click PiP Quick Wallet active ($${status.usdcBalance.toFixed(2)} USDC available).`,
  };
}

export interface JupiterTransferReadiness {
  ready: boolean;
  blocker: string | null;
  requiredMainSol?: number;
}

/**
 * Checks upfront whether the user's Main Wallet can fund their 1-Click Session Key with USDC/SOL
 * without failing simulation in Phantom/Solflare/Backpack. Works even when the Session Key is locked!
 */
export function checkJupiterTopUpReadiness(
  status: PipWalletStatusSnapshot,
  mainWallet: string,
  params: {
    usdcAmount: number;
    includeSolGas: boolean;
    solGasAmount?: number;
    assumeNeedsUsdcAtaRent?: boolean;
  },
): JupiterTransferReadiness {
  const owner = mainWallet.trim();
  if (!owner) {
    return {
      ready: false,
      blocker: "Connect your Main Wallet first to fund your 1-Click Session Key.",
    };
  }
  if (!status.configured || !status.publicKey) {
    return {
      ready: false,
      blocker: "Create a 1-Click Session Key first.",
    };
  }
  if (status.publicKey === owner) {
    return {
      ready: false,
      blocker: "Session Key cannot be the same address as your Main Wallet.",
    };
  }

  const usdc = Number.isFinite(params.usdcAmount) && params.usdcAmount > 0 ? params.usdcAmount : 0;
  const solGas =
    params.includeSolGas &&
    Number.isFinite(params.solGasAmount ?? DEFAULT_SESSION_TOPUP_SOL_GAS) &&
    (params.solGasAmount ?? DEFAULT_SESSION_TOPUP_SOL_GAS) > 0
      ? (params.solGasAmount ?? DEFAULT_SESSION_TOPUP_SOL_GAS)
      : 0;

  if (usdc <= 0 && solGas <= 0) {
    return {
      ready: false,
      blocker: "Enter a USDC amount or include SOL gas to top up.",
    };
  }

  const sameOwner = status.phoenixOwnerWallet === owner;
  if (
    usdc > 0 &&
    sameOwner &&
    status.mainWalletUsdcBalance !== null &&
    status.mainWalletUsdcBalance + 1e-6 < usdc
  ) {
    return {
      ready: false,
      blocker: `Main wallet has $${status.mainWalletUsdcBalance.toFixed(2)} USDC (need $${usdc.toFixed(2)}).`,
    };
  }

  const needsAtaRent =
    usdc > 0 &&
    (params.assumeNeedsUsdcAtaRent ?? (status.usdcBalance === null || status.usdcBalance === 0));
  const requiredMainSol = Number(
    (solGas + (needsAtaRent ? USDC_ATA_RENT_SOL : 0) + MIN_DELEGATE_TX_SOL_GAS).toFixed(5),
  );

  if (
    sameOwner &&
    status.mainWalletSolBalance !== null &&
    status.mainWalletSolBalance + 1e-6 < requiredMainSol
  ) {
    return {
      ready: false,
      requiredMainSol,
      blocker: `Main wallet has ${status.mainWalletSolBalance.toFixed(4)} SOL — needs ~${requiredMainSol.toFixed(4)} SOL for this top-up.`,
    };
  }

  return { ready: true, blocker: null, requiredMainSol };
}

/**
 * Checks upfront whether the unlocked 1-Click Session Key can locally sign a Withdraw transaction
 * back to the user's Main Wallet.
 */
export function checkJupiterWithdrawReadiness(
  status: PipWalletStatusSnapshot,
  mainWallet: string,
  params: {
    usdcAmount: number;
    sweepSol: boolean;
  },
): JupiterTransferReadiness {
  const owner = mainWallet.trim();
  if (!owner) {
    return {
      ready: false,
      blocker: "Connect your Main Wallet first as the withdrawal destination.",
    };
  }
  if (!status.configured || !status.publicKey) {
    return {
      ready: false,
      blocker: "No 1-Click Session Key configured.",
    };
  }
  if (!status.unlocked) {
    return {
      ready: false,
      blocker: "Unlock your 1-Click Session Key with Passkey to withdraw.",
    };
  }
  if (status.publicKey === owner) {
    return {
      ready: false,
      blocker: "Session Key cannot withdraw to itself.",
    };
  }

  const usdc = Number.isFinite(params.usdcAmount) && params.usdcAmount > 0 ? params.usdcAmount : 0;
  if (usdc <= 0 && !params.sweepSol) {
    return {
      ready: false,
      blocker: "Enter a USDC amount or select SOL sweep to withdraw.",
    };
  }

  if (usdc > 0 && status.usdcBalance !== null && status.usdcBalance + 1e-6 < usdc) {
    return {
      ready: false,
      blocker: `Session key has $${status.usdcBalance.toFixed(2)} USDC available.`,
    };
  }

  if (status.solBalance !== null && status.solBalance < MIN_DELEGATE_TX_SOL_GAS) {
    return {
      ready: false,
      blocker: `Session key has ${status.solBalance.toFixed(4)} SOL — needs ~0.0001 SOL to pay the withdrawal fee.`,
    };
  }

  if (
    params.sweepSol &&
    usdc <= 0 &&
    status.solBalance !== null &&
    status.solBalance <= MIN_DELEGATE_TX_SOL_GAS * 2
  ) {
    return {
      ready: false,
      blocker: "Session key has no excess SOL to sweep.",
    };
  }

  return { ready: true, blocker: null };
}

export interface JupiterOrderGasReadiness {
  ready: boolean;
  route: HybridExecutionRoute;
  blocker: string | null;
}

/**
 * Checks upfront whether the selected execution route (1-Click Option 2 or Main Wallet Option 1)
 * has enough SOL gas to sign a Jupiter Prediction order without failing wallet simulation.
 */
export function checkJupiterOrderGasReadiness(
  status: PipWalletStatusSnapshot,
  mainWallet: string,
  depositUsd: number,
  mainWalletSolOverride?: number | null,
): JupiterOrderGasReadiness {
  const decision = resolveJupiterExecutionRoute(status, depositUsd);
  if (decision.route === "option2_local") {
    return { ready: true, route: "option2_local", blocker: null };
  }

  const owner = mainWallet.trim();
  const knownMainSol =
    mainWalletSolOverride !== undefined && mainWalletSolOverride !== null
      ? mainWalletSolOverride
      : owner && status.phoenixOwnerWallet === owner
        ? status.mainWalletSolBalance
        : null;

  if (owner && knownMainSol !== null && knownMainSol < MIN_MAIN_WALLET_JUPITER_SOL_GAS) {
    return {
      ready: false,
      route: "option1_wallet",
      blocker: "Main wallet needs ~0.001 SOL for Solana network fees.",
    };
  }

  return { ready: true, route: "option1_wallet", blocker: null };
}

export type JupiterAccountBadgeState =
  "one_click_ready" | "locked_funded" | "wallet_confirm" | "needs_funding";

export interface JupiterAccountStatusSummary {
  state: JupiterAccountBadgeState;
  badge: string;
  description: string;
  sessionUsdc: number;
  sessionSol: number;
  canWithdraw: boolean;
}

/**
 * Computes the compact Jupiter Predictions readiness summary displayed inside Settings.
 */
export function resolveJupiterAccountStatus(
  status: PipWalletStatusSnapshot,
  mainWallet: string,
): JupiterAccountStatusSummary {
  const sessionUsdc = status.usdcBalance ?? 0;
  const sessionSol = status.solBalance ?? 0;
  const owner = mainWallet.trim();
  const sameOwner = Boolean(owner) && status.phoenixOwnerWallet === owner;
  const mainUsdc = sameOwner ? (status.mainWalletUsdcBalance ?? 0) : 0;
  const mainSol = sameOwner ? (status.mainWalletSolBalance ?? 0) : 0;

  const sessionFunded = sessionUsdc >= JUPITER_MIN_STAKE_USD && sessionSol >= MIN_OPTION2_SOL_GAS;
  const canWithdraw =
    status.configured &&
    status.unlocked &&
    (sessionUsdc > 0.005 || sessionSol >= MIN_OPTION2_SOL_GAS);

  if (status.configured && status.unlocked && sessionFunded) {
    return {
      state: "one_click_ready",
      badge: "Ready · 1-Click",
      description: `Session key holds $${sessionUsdc.toFixed(2)} USDC & ${sessionSol.toFixed(4)} SOL — zero wallet popups on Predict.`,
      sessionUsdc,
      sessionSol,
      canWithdraw,
    };
  }

  if (status.configured && !status.unlocked && sessionFunded) {
    return {
      state: "locked_funded",
      badge: "Funded · Locked",
      description: `Session key holds $${sessionUsdc.toFixed(2)} USDC & ${sessionSol.toFixed(4)} SOL. Unlock with Passkey above for 1-Click Predict.`,
      sessionUsdc,
      sessionSol,
      canWithdraw: false,
    };
  }

  if (
    sameOwner &&
    mainUsdc >= JUPITER_MIN_STAKE_USD &&
    mainSol >= MIN_MAIN_WALLET_JUPITER_SOL_GAS
  ) {
    return {
      state: "wallet_confirm",
      badge: "Wallet confirm",
      description:
        "No setup needed — Predict works directly with your Main Wallet, or top up this key with USDC + SOL gas for 1-Click trades.",
      sessionUsdc,
      sessionSol,
      canWithdraw,
    };
  }

  const solHint =
    status.configured && sessionSol < MIN_OPTION2_SOL_GAS
      ? `Top up USDC + ${DEFAULT_SESSION_TOPUP_SOL_GAS} SOL gas from your Main Wallet to enable 1-Click Predict (no separate account registration needed).`
      : "Jupiter Predictions requires ≥ $5 USDC and ~0.001 SOL gas. Top up from your Main Wallet for 1-Click trades.";

  return {
    state: "needs_funding",
    badge: sessionSol > 0 || sessionUsdc > 0 ? "Top up needed" : "Not funded",
    description: solHint,
    sessionUsdc,
    sessionSol,
    canWithdraw,
  };
}
