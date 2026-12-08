/**
 * Pure Intent Trading math & input helpers ported directly from Calovan Mobile
 * (`IntentTradeSheet.kt`, `OrderEntry.kt`, and `SlideToConfirm.kt`).
 */

const STANDARD_LEVERAGE_STOPS = [1, 2, 3, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100];

/** Exact Calovan leverage stop progression clamped to market `maxLeverage`. */
export function intentLeverageStops(maxLeverage: number): number[] {
  const clampedMax = Math.max(1, Math.min(100, Math.floor(maxLeverage || 1)));
  const below = STANDARD_LEVERAGE_STOPS.filter((s) => s < clampedMax);
  return [...below, clampedMax];
}

/** Strips non-numeric characters while allowing at most one decimal point. */
export function sanitizeAmountInput(raw: string): string {
  let dotSeen = false;
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch >= "0" && ch <= "9") {
      out += ch;
    } else if (ch === "." && !dotSeen) {
      dotSeen = true;
      out += ch;
    }
  }
  return out;
}

export function trimTrailingZeros(numberStr: string): string {
  if (!numberStr.includes(".")) return numberStr;
  return numberStr.replace(/0+$/, "").replace(/\.$/, "");
}

/** Formats USD intent amounts matching Calovan (`>= $100` integer, `< $100` up to 2 decimals). */
export function formatIntentAmount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "";
  if (value >= 100) {
    return String(Math.floor(value));
  }
  return trimTrailingZeros(value.toFixed(2));
}

export interface ComputedIntentSize {
  sizeBase: string;
  sizeNum: number;
  notionalUsd: number;
}

/**
 * Translates USD margin amount + leverage + entry price into floored base-asset size
 * matching Calovan's `IntentTradeSheet.kt` sizing formula.
 */
export function computeIntentBaseSize(params: {
  amountUsd: number;
  leverage: number;
  entryPrice: number;
  sizeDecimals: number;
}): ComputedIntentSize | null {
  const { amountUsd, leverage, entryPrice, sizeDecimals } = params;
  if (
    !Number.isFinite(amountUsd) ||
    amountUsd <= 0 ||
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0
  ) {
    return null;
  }
  const effLeverage = Math.max(1, Math.floor(leverage || 1));
  const notionalUsd = amountUsd * effLeverage;
  const raw = notionalUsd / entryPrice;
  const decimals = Math.max(0, Math.min(8, Math.floor(sizeDecimals)));
  const factor = Math.pow(10, decimals);
  const floored = Math.floor(raw * factor + 1e-9) / factor;
  if (!Number.isFinite(floored) || floored <= 0) return null;
  const sizeBase = trimTrailingZeros(floored.toFixed(decimals));
  if (!sizeBase || Number(sizeBase) <= 0) return null;
  return {
    sizeBase,
    sizeNum: floored,
    notionalUsd: floored * entryPrice,
  };
}

/**
 * Estimates liquidation price matching Calovan's `OrderEntry.kt`:
 * - Long: `entry * (1 - 1/leverage + 0.005)`
 * - Short: `entry * (1 + 1/leverage - 0.005)`
 */
export function estimateIntentLiquidationPrice(params: {
  entryPrice: number;
  isLong: boolean;
  leverage: number;
}): number | null {
  const { entryPrice, isLong, leverage } = params;
  if (!Number.isFinite(entryPrice) || entryPrice <= 0) return null;
  const effLev = Math.max(1, Math.floor(leverage || 1));
  const liq = isLong
    ? entryPrice * (1 - 1 / effLev + 0.005)
    : entryPrice * (1 + 1 / effLev - 0.005);
  return Number.isFinite(liq) && liq > 0 ? liq : null;
}

export interface IntentAmountShortcut {
  label: string;
  amountUsd: number;
}

/**
 * Builds Calovan's `AmountShortcutRow` chips:
 * - When available USD balance is known and positive: `25%`, `50%`, `Max` (98% headroom).
 * - Otherwise: clean USD presets (e.g. `$25`, `$50`, `$100`, `$250`).
 */
export function computeAmountShortcuts(params: {
  availableUsd: number | null;
  fallbackPresets: number[];
  minUsd?: number;
}): IntentAmountShortcut[] {
  const minUsd = params.minUsd ?? 1;
  const avail = params.availableUsd;
  if (avail !== null && Number.isFinite(avail) && avail >= minUsd) {
    const raw: IntentAmountShortcut[] = [
      { label: "25%", amountUsd: Math.max(minUsd, Number((avail * 0.25).toFixed(2))) },
      { label: "50%", amountUsd: Math.max(minUsd, Number((avail * 0.5).toFixed(2))) },
      { label: "Max", amountUsd: Math.max(minUsd, Number((avail * 0.98).toFixed(2))) },
    ];
    return raw.filter((s) => s.amountUsd <= avail + 1e-6);
  }
  return params.fallbackPresets
    .filter((v) => v >= minUsd)
    .map((v) => ({ label: `$${v}`, amountUsd: v }));
}

/** Smooth hyperbolic rubber-band curve matching Calovan's `SlideToConfirm.kt`. */
export function rubberBand(distance: number, limit: number): number {
  if (distance <= 0 || limit <= 0) return 0;
  return (limit * distance) / (distance + limit);
}

/**
 * Returns true when a requested USD margin/stake exceeds known available funds.
 * Returns false when balance is unknown (`null`) so unconnected users can still trigger wallet connect.
 */
export function hasInsufficientFunds(
  requiredUsd: number,
  availableUsd: number | null,
): boolean {
  if (availableUsd === null || !Number.isFinite(availableUsd)) return false;
  if (!Number.isFinite(requiredUsd) || requiredUsd <= 0) return false;
  return requiredUsd > Math.max(0, availableUsd) + 1e-6;
}

/**
 * Resolves the spendable USDC balance across the user's linked main wallet and/or unlocked
 * 1-Click session key for Jupiter Predictions so unfunded accounts disable the slider upfront.
 */
export function resolvePredictAvailableBalance(params: {
  walletAddress: string;
  walletUsdcBalance: number | null;
  pipWalletConfigured: boolean;
  pipWalletUnlocked: boolean;
  pipWalletUsdcBalance: number | null;
}): number | null {
  const hasMainWallet = params.walletAddress.trim().length > 0;
  const hasActivePip = params.pipWalletConfigured && params.pipWalletUnlocked;

  if (hasMainWallet && hasActivePip) {
    if (params.walletUsdcBalance !== null && params.pipWalletUsdcBalance !== null) {
      return Math.max(params.walletUsdcBalance, params.pipWalletUsdcBalance);
    }
    return null;
  }
  if (hasMainWallet) {
    return params.walletUsdcBalance;
  }
  if (hasActivePip) {
    return params.pipWalletUsdcBalance;
  }
  return null;
}

/**
 * Resolves the total spendable USDC balance to display in the header Wallet pill.
 * Returns `null` when no wallet is connected or balances have not hydrated yet.
 */
export function resolveHeaderWalletUsdBalance(params: {
  walletAddress: string;
  phoenixOwnerWallet: string | null;
  mainWalletUsdcBalance: number | null;
  pipWalletConfigured: boolean;
  pipWalletPublicKey: string | null;
  pipWalletUsdcBalance: number | null;
}): number | null {
  const cleanMain = params.walletAddress.trim();
  const hasMainBalance =
    Boolean(cleanMain) &&
    params.phoenixOwnerWallet === cleanMain &&
    params.mainWalletUsdcBalance !== null &&
    Number.isFinite(params.mainWalletUsdcBalance);
  const hasDistinctPip =
    params.pipWalletConfigured &&
    Boolean(params.pipWalletPublicKey) &&
    params.pipWalletPublicKey !== cleanMain &&
    params.pipWalletUsdcBalance !== null &&
    Number.isFinite(params.pipWalletUsdcBalance);

  if (hasMainBalance && hasDistinctPip) {
    return Number((params.mainWalletUsdcBalance! + params.pipWalletUsdcBalance!).toFixed(2));
  }
  if (hasMainBalance) {
    return Number(params.mainWalletUsdcBalance!.toFixed(2));
  }
  if (params.pipWalletConfigured && params.pipWalletUsdcBalance !== null && Number.isFinite(params.pipWalletUsdcBalance)) {
    return Number(params.pipWalletUsdcBalance.toFixed(2));
  }
  return null;
}

/**
 * Formats a compact, fixed-budget USD balance string for the header wallet chip so
 * large balances never cause header overflow on narrow overlay/sidebar surfaces.
 */
export function formatHeaderWalletUsdBalance(balance: number): string {
  if (!Number.isFinite(balance) || balance <= 0) return "$0.00";
  if (balance >= 1_000_000) return `$${(balance / 1_000_000).toFixed(1)}M`;
  if (balance >= 10_000) return `$${(balance / 1_000).toFixed(1)}K`;
  return `$${balance.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
