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
 * Resolves the effective Phoenix Trader PDA owner address:
 * - Prefers the connected/linked Main Wallet when present.
 * - Falls back to the imported local keypair when no Main Wallet is connected and the
 *   imported keypair itself owns an initialized on-chain Phoenix Trader account.
 */
export function resolveEffectivePhoenixOwner(
  status: PipWalletStatusSnapshot,
  mainWallet: string,
): string | null {
  const owner = mainWallet.trim();
  if (owner) return owner;
  if (status.configured && status.publicKey && status.phoenixKeySelfTraderExists === true) {
    return status.publicKey;
  }
  return null;
}

/**
 * Decides whether a Phoenix order from PiP executes via:
 * - Option 2 (`option2_local`): Instant <300ms local signing via either:
 *   (a) an unlocked Phoenix delegated session key authorized on-chain for `mainWallet`, OR
 *   (b) an unlocked standalone imported Phoenix trader keypair that owns its own Trader PDA.
 * - Option 1 (`option1_wallet`): Zero-custody companion wallet signer (Phantom/Solflare/Backpack)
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

  if (status.solBalance !== null && status.solBalance < MIN_OPTION2_SOL_GAS) {
    return {
      route: "option1_wallet",
      reason: `PiP session key needs at least ${MIN_OPTION2_SOL_GAS} SOL for tx gas — defaulting to Wallet Signer (Option 1).`,
    };
  }

  if (owner) {
    const isDelegatedOwner = status.phoenixOwnerWallet === owner && status.phoenixDelegated;
    const isDirectSelfKey =
      owner === status.publicKey &&
      status.phoenixOwnerWallet === owner &&
      status.phoenixTraderExists === true;

    if (isDelegatedOwner) {
      return {
        route: "option2_local",
        reason: "1-Click Phoenix delegated session key active (zero popups).",
      };
    }
    if (isDirectSelfKey) {
      return {
        route: "option2_local",
        reason: "1-Click Phoenix direct trader key active (zero popups).",
      };
    }
    return {
      route: "option1_wallet",
      reason:
        "Phoenix delegated key is not authorized on-chain for your wallet — defaulting to Wallet Signer (Option 1).",
    };
  }

  if (status.phoenixKeySelfTraderExists === true) {
    return {
      route: "option2_local",
      reason: "1-Click Phoenix standalone imported trader key active (zero popups).",
    };
  }

  return {
    route: "option1_wallet",
    reason:
      "Connect or link your Phoenix owner wallet — imported key does not own a Phoenix trader account directly.",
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

export type PhoenixAccountBadgeState =
  | "one_click_delegated"
  | "one_click_standalone"
  | "locked_ready"
  | "needs_authorization"
  | "needs_owner_link"
  | "wallet_confirm"
  | "needs_account";

export interface PhoenixAccountStatusSummary {
  state: PhoenixAccountBadgeState;
  badge: string;
  description: string;
  canAuthorize: boolean;
  canRevoke: boolean;
  needsOwnerAddress: boolean;
  isStandaloneKey: boolean;
}

/**
 * Computes the Phoenix venue readiness summary displayed inside Settings -> Venues -> Phoenix.
 */
export function resolvePhoenixAccountStatus(
  status: PipWalletStatusSnapshot,
  mainWallet: string,
): PhoenixAccountStatusSummary {
  const owner = mainWallet.trim();
  const sameOwner = Boolean(owner) && status.phoenixOwnerWallet === owner;
  const solLow =
    status.configured && status.solBalance !== null && status.solBalance < MIN_OPTION2_SOL_GAS;

  // Imported key without a Main Wallet connected
  if (!owner) {
    if (status.configured && status.publicKey && status.phoenixKeySelfTraderExists === true) {
      if (!status.unlocked) {
        return {
          state: "locked_ready",
          badge: "Key locked",
          description:
            "Imported key owns a Phoenix trader account. Unlock with Passkey above for 1-Click trades.",
          canAuthorize: false,
          canRevoke: false,
          needsOwnerAddress: false,
          isStandaloneKey: true,
        };
      }
      if (solLow) {
        return {
          state: "needs_account",
          badge: "Low SOL gas",
          description: `Add ≥ ${MIN_OPTION2_SOL_GAS} SOL to this key to pay Solana fees for Phoenix trades.`,
          canAuthorize: false,
          canRevoke: false,
          needsOwnerAddress: false,
          isStandaloneKey: true,
        };
      }
      return {
        state: "one_click_standalone",
        badge: "1-Click · Direct",
        description: "Signing directly with your imported Phoenix trader keypair (zero popups).",
        canAuthorize: false,
        canRevoke: false,
        needsOwnerAddress: false,
        isStandaloneKey: true,
      };
    }

    return {
      state: "needs_owner_link",
      badge: "Link owner",
      description:
        "No Phoenix trader account found on this key directly. Connect your Main Wallet or paste a read-only owner address above if this is a delegated key.",
      canAuthorize: false,
      canRevoke: false,
      needsOwnerAddress: true,
      isStandaloneKey: false,
    };
  }

  // Main Wallet connected and identical to imported keypair
  if (status.configured && status.publicKey === owner) {
    if (sameOwner && status.phoenixTraderExists === false) {
      return {
        state: "needs_account",
        badge: "No account",
        description:
          "Deposit USDC on phoenix.trade first to initialize your on-chain Phoenix trader account.",
        canAuthorize: false,
        canRevoke: false,
        needsOwnerAddress: false,
        isStandaloneKey: true,
      };
    }
    if (!status.unlocked) {
      return {
        state: "locked_ready",
        badge: "Key locked",
        description: "Unlock your Passkey key above for 1-Click Phoenix trades.",
        canAuthorize: false,
        canRevoke: false,
        needsOwnerAddress: false,
        isStandaloneKey: true,
      };
    }
    if (solLow) {
      return {
        state: "needs_account",
        badge: "Low SOL gas",
        description: `Add ≥ ${MIN_OPTION2_SOL_GAS} SOL to this key for Solana network fees.`,
        canAuthorize: false,
        canRevoke: false,
        needsOwnerAddress: false,
        isStandaloneKey: true,
      };
    }
    return {
      state: "one_click_standalone",
      badge: "1-Click · Direct",
      description: "Signing directly with your imported Phoenix trader keypair (zero popups).",
      canAuthorize: false,
      canRevoke: false,
      needsOwnerAddress: false,
      isStandaloneKey: true,
    };
  }

  // Main Wallet connected, no local session key yet
  if (!status.configured) {
    if (sameOwner && status.phoenixTraderExists === false) {
      return {
        state: "needs_account",
        badge: "No account",
        description:
          "Deposit USDC on phoenix.trade first to initialize your Phoenix trader account.",
        canAuthorize: false,
        canRevoke: false,
        needsOwnerAddress: false,
        isStandaloneKey: false,
      };
    }
    return {
      state: "wallet_confirm",
      badge: "Main Wallet",
      description:
        "Orders sign in your browser wallet. Create or import a 1-Click key above for zero-popup trade-only delegation.",
      canAuthorize: false,
      canRevoke: false,
      needsOwnerAddress: false,
      isStandaloneKey: false,
    };
  }

  // Main Wallet connected + distinct 1-Click Session Key configured
  if (sameOwner && status.phoenixDelegated) {
    if (!status.unlocked) {
      return {
        state: "locked_ready",
        badge: "Delegated · Locked",
        description:
          "Trade-only permission is active on-chain. Unlock your Passkey key above for 1-Click trades.",
        canAuthorize: false,
        canRevoke: true,
        needsOwnerAddress: false,
        isStandaloneKey: false,
      };
    }
    if (solLow) {
      return {
        state: "needs_account",
        badge: "Low SOL gas",
        description: `Delegated on-chain, but your 1-Click key needs ≥ ${MIN_OPTION2_SOL_GAS} SOL for Solana fees.`,
        canAuthorize: false,
        canRevoke: true,
        needsOwnerAddress: false,
        isStandaloneKey: false,
      };
    }
    return {
      state: "one_click_delegated",
      badge: "1-Click · Delegated",
      description:
        "Trade-only delegation active (cannot withdraw funds). Funds remain in your Phoenix account.",
      canAuthorize: false,
      canRevoke: true,
      needsOwnerAddress: false,
      isStandaloneKey: false,
    };
  }

  return {
    state: "needs_authorization",
    badge: "Main Wallet",
    description:
      "One-time on-chain trade permission lets your 1-Click key place Phoenix orders without popups. Cannot withdraw funds — Main Wallet pays a tiny SOL fee once.",
    canAuthorize: true,
    canRevoke: false,
    needsOwnerAddress: false,
    isStandaloneKey: false,
  };
}

export type JupiterAccountBadgeState =
  "one_click_ready" | "locked_funded" | "wallet_confirm" | "needs_funding";

export interface JupiterAccountStatusSummary {
  state: JupiterAccountBadgeState;
  badge: string;
  description: string;
  sessionUsdc: number;
  sessionSol: number;
  canTopUp: boolean;
  canWithdraw: boolean;
}

/**
 * Computes the compact Jupiter venue readiness summary displayed inside Settings -> Venues -> Jupiter.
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
  const hasDistinctMainWallet = Boolean(owner) && status.publicKey !== owner;

  const sessionFunded = sessionUsdc >= JUPITER_MIN_STAKE_USD && sessionSol >= MIN_OPTION2_SOL_GAS;
  const canTopUp = status.configured && hasDistinctMainWallet;
  const canWithdraw =
    status.configured &&
    status.unlocked &&
    hasDistinctMainWallet &&
    (sessionUsdc > 0.005 || sessionSol >= MIN_OPTION2_SOL_GAS);

  if (status.configured && status.unlocked && sessionFunded) {
    return {
      state: "one_click_ready",
      badge: `1-Click · $${sessionUsdc.toFixed(sessionUsdc % 1 === 0 ? 0 : 2)}`,
      description: `1-Click key holds $${sessionUsdc.toFixed(2)} USDC & ${sessionSol.toFixed(4)} SOL — zero wallet popups on Jupiter.`,
      sessionUsdc,
      sessionSol,
      canTopUp,
      canWithdraw,
    };
  }

  if (status.configured && !status.unlocked && sessionFunded) {
    return {
      state: "locked_funded",
      badge: "Funded · Locked",
      description: `1-Click key holds $${sessionUsdc.toFixed(2)} USDC & ${sessionSol.toFixed(4)} SOL. Unlock with Passkey above for 1-Click trades.`,
      sessionUsdc,
      sessionSol,
      canTopUp,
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
      badge: "Main Wallet",
      description: status.configured
        ? "No setup needed — Jupiter signs directly from your Main Wallet, or top up your 1-Click key for instant trades."
        : "No setup needed — Jupiter signs directly from your Main Wallet. Create a 1-Click key above to fund instant trades.",
      sessionUsdc,
      sessionSol,
      canTopUp,
      canWithdraw,
    };
  }

  const solHint = !owner
    ? `Send ≥ $${JUPITER_MIN_STAKE_USD} USDC and ~${MIN_OPTION2_SOL_GAS} SOL to your imported key, or connect a Main Wallet above to Top Up.`
    : status.configured && sessionSol < MIN_OPTION2_SOL_GAS
      ? `Jupiter has no on-chain delegation — top up USDC + ${DEFAULT_SESSION_TOPUP_SOL_GAS} SOL gas from Main Wallet to enable 1-Click trades.`
      : `Requires ≥ $${JUPITER_MIN_STAKE_USD} USDC and ~${MIN_OPTION2_SOL_GAS} SOL gas. ${
          status.configured
            ? "Top up from your Main Wallet for 1-Click trades."
            : "Fund your Main Wallet, or create a 1-Click key above."
        }`;

  return {
    state: "needs_funding",
    badge: sessionSol > 0 || sessionUsdc > 0 ? "Top up needed" : "Not funded",
    description: solHint,
    sessionUsdc,
    sessionSol,
    canTopUp,
    canWithdraw,
  };
}
