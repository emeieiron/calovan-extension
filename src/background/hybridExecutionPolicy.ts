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
