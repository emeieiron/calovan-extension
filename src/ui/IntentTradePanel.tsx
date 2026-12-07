import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronsUpDown,
  Clock,
  ExternalLink,
  ShieldCheck,
  XCircle,
  Zap,
} from "lucide-react";
import {
  resolveJupiterExecutionRoute,
  resolvePhoenixExecutionRoute,
} from "../background/hybridExecutionPolicy";
import { lookupAssetMetadata, useAssetCatalog } from "../shared/assetCatalog";
import type {
  BackgroundResponse,
  UiToBackgroundMessage,
} from "../shared/extensionMessages";
import { formatPrice } from "../shared/identicon";
import {
  computeAmountShortcuts,
  computeIntentBaseSize,
  estimateIntentLiquidationPrice,
  formatIntentAmount,
  intentLeverageStops,
  sanitizeAmountInput,
} from "../shared/intentTradeMath";
import { normalizeBaseSymbol } from "../shared/roomReducer";
import type { PipWalletStatusSnapshot } from "../shared/roomTypes";
import {
  JUPITER_MIN_DEPOSIT_USD,
  type Jupiter5mRound,
  type JupiterOrderQuote,
} from "../venues/jupiter/jupiterPredictionApi";
import type { PhoenixMarketMeta } from "../venues/phoenix/phoenixApi";
import { AssetIcon } from "./AssetIcon";
import { SlideToConfirm } from "./SlideToConfirm";

type IntentVenue = "phoenix" | "jupiter5m";

interface IntentOrderReceipt {
  status: "pending" | "success" | "failed";
  title: string;
  subtitle?: string;
  signature?: string | null;
  routeLabel?: string;
}

interface IntentTradePanelProps {
  symbol: string;
  markPrice: number;
  markets: PhoenixMarketMeta[];
  marketOptions: string[];
  walletAddress: string;
  pipWallet: PipWalletStatusSnapshot;
  onSelectSymbol: (nextSymbol: string) => void;
  onOpenWalletSetup: () => void;
  onSendMessage: (
    msg: UiToBackgroundMessage,
  ) => Promise<BackgroundResponse | undefined> | Promise<unknown> | void;
}

const STORAGE_PHOENIX_AMOUNT_KEY = "calovan_intent_phoenix_usd_v1";
const STORAGE_JUPITER_AMOUNT_KEY = "calovan_intent_jup_usd_v1";
const LEVERAGE_SCRUB_STEP_PX = 18;

function readStoredUsd(key: string, fallback: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    const val = raw ? Number(raw) : NaN;
    if (Number.isFinite(val) && val > 0) return val;
  } catch {}
  return fallback;
}

function saveStoredUsd(key: string, value: number): void {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {}
}

function formatCountdown(remainingSec: number): string {
  const s = Math.max(0, Math.floor(remainingSec));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatCents(priceUsd: number): string {
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) return "—";
  return `${Math.round(priceUsd * 100)}¢`;
}

const TOKEN_PILL_STYLE: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 5,
  padding: "2px 9px",
  borderRadius: 11,
  background: "#1B1B1B",
  border: "1px solid #2A2A2A",
  fontSize: 20,
  lineHeight: 1.35,
  fontWeight: 600,
  cursor: "pointer",
  userSelect: "none",
  verticalAlign: "middle",
};

/**
 * Calovan's signature Intent Trading composer for PiP:
 * - Phoenix Perps: "Open a [long] on [SOL] via [Phoenix] with [$100] at [5×] leverage"
 * - Jupiter 5m:    "Predict [UP] on [SOL] via [Jupiter 5m] with [$10] in [03:42]"
 *
 * Every token edits in place, leverage supports both dropdown and vertical pointer scrubbing,
 * amount focus reveals balance-aware 25%/50%/Max shortcuts, and SlideToConfirm routes
 * automatically through Hybrid Option 2 (1-click) or Option 1 (Wallet Signer fallback).
 */
export const IntentTradePanel: React.FC<IntentTradePanelProps> = ({
  symbol,
  markPrice,
  markets,
  marketOptions,
  walletAddress,
  pipWallet,
  onSelectSymbol,
  onOpenWalletSetup,
  onSendMessage,
}) => {
  const [venue, setVenue] = useState<IntentVenue>("phoenix");
  const [isPositiveSide, setIsPositiveSide] = useState(true); // Long (Phoenix) or UP (Jupiter 5m)
  const [leverage, setLeverage] = useState(5);

  const [amountText, setAmountText] = useState(() =>
    formatIntentAmount(readStoredUsd(STORAGE_PHOENIX_AMOUNT_KEY, 100)),
  );
  const [amountFocused, setAmountFocused] = useState(false);
  const amountInputRef = useRef<HTMLInputElement | null>(null);

  const [openMenu, setOpenMenu] = useState<"market" | "venue" | "leverage" | null>(null);
  const [freeCollateralUsd, setFreeCollateralUsd] = useState<number | null>(null);

  // Jupiter 5m live state (loaded lazily when venue === "jupiter5m")
  const [jupRounds, setJupRounds] = useState<Jupiter5mRound[]>([]);
  const [jupQuote, setJupQuote] = useState<JupiterOrderQuote | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<IntentOrderReceipt | null>(null);
  const assetCatalog = useAssetCatalog();

  // Vertical leverage scrubbing refs (mirrors IntentTradeSheet.kt detectVerticalDragGestures)
  const scrubRef = useRef<{ startY: number; startIndex: number; dragged: boolean } | null>(null);

  const activeMarketMeta = useMemo(() => {
    const norm = normalizeBaseSymbol(symbol);
    return markets.find((m) => normalizeBaseSymbol(m.symbol) === norm) ?? null;
  }, [markets, symbol]);

  const maxLeverage = Math.max(1, Math.min(100, activeMarketMeta?.maxLeverage ?? 25));
  const sizeDecimals = activeMarketMeta?.baseLotsDecimals ?? 2;
  const leverageStops = useMemo(() => intentLeverageStops(maxLeverage), [maxLeverage]);

  // Clamp leverage whenever market changes
  useEffect(() => {
    setLeverage((prev) => Math.min(prev, maxLeverage));
  }, [maxLeverage]);

  // Load real Phoenix free collateral for 25% / 50% / Max shortcuts
  const loadPhoenixCollateral = useCallback(async () => {
    if (!walletAddress.trim()) {
      setFreeCollateralUsd(null);
      return;
    }
    try {
      const res = (await onSendMessage({
        type: "PHOENIX_FETCH_COLLATERAL",
      })) as BackgroundResponse | undefined;
      if (res?.ok && res.phoenixCollateral) {
        setFreeCollateralUsd(res.phoenixCollateral.freeCollateralUsd);
      }
    } catch {}
  }, [walletAddress, onSendMessage]);

  useEffect(() => {
    void loadPhoenixCollateral();
  }, [loadPhoenixCollateral]);

  // Load Jupiter 5m rounds & countdown clock when Jupiter venue is selected
  const loadJupRounds = useCallback(async () => {
    try {
      const res = (await onSendMessage({
        type: "JUPITER_FETCH_5M_ROUNDS",
      })) as BackgroundResponse | undefined;
      if (res?.ok && res.jupiterRounds) {
        setJupRounds(res.jupiterRounds);
      }
    } catch {}
  }, [onSendMessage]);

  useEffect(() => {
    if (venue !== "jupiter5m") return;
    void loadJupRounds();
    const poll = window.setInterval(() => void loadJupRounds(), 4_000);
    const tick = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1_000);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(tick);
    };
  }, [venue, loadJupRounds]);

  // Swap persisted default amount cleanly when switching between Phoenix Perps & Jupiter 5m
  const switchVenue = (nextVenue: IntentVenue) => {
    setOpenMenu(null);
    if (nextVenue === venue) return;
    setVenue(nextVenue);
    const key =
      nextVenue === "phoenix" ? STORAGE_PHOENIX_AMOUNT_KEY : STORAGE_JUPITER_AMOUNT_KEY;
    const fallback = nextVenue === "phoenix" ? 100 : 10;
    setAmountText(formatIntentAmount(readStoredUsd(key, fallback)));
  };

  const activeJupRound = useMemo(() => {
    const norm = normalizeBaseSymbol(symbol);
    return jupRounds.find((r) => r.symbol === norm) ?? jupRounds[0] ?? null;
  }, [jupRounds, symbol]);

  const jupRemainingSec = activeJupRound
    ? Math.max(0, activeJupRound.closeTimeSec - nowSec)
    : 0;

  // Refresh Jupiter rounds on rollover
  useEffect(() => {
    if (venue === "jupiter5m" && activeJupRound && jupRemainingSec === 0) {
      const t = window.setTimeout(() => void loadJupRounds(), 1_200);
      return () => window.clearTimeout(t);
    }
  }, [venue, activeJupRound, jupRemainingSec, loadJupRounds]);

  const parsedAmountUsd = Number(amountText);
  const validAmountUsd = Number.isFinite(parsedAmountUsd) && parsedAmountUsd > 0;

  // Debounced live Jupiter quote when venue === "jupiter5m"
  const activeJupMarketId = activeJupRound
    ? isPositiveSide
      ? activeJupRound.upMarketId
      : activeJupRound.downMarketId
    : "";

  useEffect(() => {
    if (venue !== "jupiter5m" || !activeJupMarketId || !validAmountUsd || parsedAmountUsd < JUPITER_MIN_DEPOSIT_USD) {
      setJupQuote(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void Promise.resolve(
        onSendMessage({
          type: "JUPITER_QUOTE_5M_ORDER",
          marketId: activeJupMarketId,
          depositUsd: parsedAmountUsd,
        }),
      ).then((res) => {
        if (cancelled) return;
        const typed = res as BackgroundResponse | undefined;
        if (typed?.ok && typed.jupiterQuote) {
          setJupQuote(typed.jupiterQuote);
        }
      });
    }, 260);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [venue, activeJupMarketId, parsedAmountUsd, validAmountUsd, onSendMessage]);

  const computedSize = useMemo(() => {
    if (venue !== "phoenix" || !validAmountUsd || markPrice <= 0) return null;
    return computeIntentBaseSize({
      amountUsd: parsedAmountUsd,
      leverage,
      entryPrice: markPrice,
      sizeDecimals,
    });
  }, [venue, validAmountUsd, parsedAmountUsd, leverage, markPrice, sizeDecimals]);

  const estLiqPrice = useMemo(() => {
    if (venue !== "phoenix" || markPrice <= 0) return null;
    return estimateIntentLiquidationPrice({
      entryPrice: markPrice,
      isLong: isPositiveSide,
      leverage,
    });
  }, [venue, markPrice, isPositiveSide, leverage]);

  const routeDecision = useMemo(() => {
    if (venue === "phoenix") {
      return resolvePhoenixExecutionRoute(pipWallet, walletAddress);
    }
    return resolveJupiterExecutionRoute(
      pipWallet,
      validAmountUsd ? parsedAmountUsd : JUPITER_MIN_DEPOSIT_USD,
    );
  }, [venue, pipWallet, walletAddress, validAmountUsd, parsedAmountUsd]);

  const isOption2 = routeDecision.route === "option2_local";

  const shortcuts = useMemo(() => {
    if (venue === "phoenix") {
      return computeAmountShortcuts({
        availableUsd: freeCollateralUsd,
        fallbackPresets: [25, 50, 100, 250],
        minUsd: 5,
      });
    }
    return computeAmountShortcuts({
      availableUsd: isOption2 ? pipWallet.usdcBalance : null,
      fallbackPresets: [5, 10, 25, 50],
      minUsd: JUPITER_MIN_DEPOSIT_USD,
    });
  }, [venue, freeCollateralUsd, isOption2, pipWallet.usdcBalance]);

  const updateAmount = (val: number) => {
    if (!Number.isFinite(val) || val <= 0) return;
    const formatted = formatIntentAmount(val);
    setAmountText(formatted);
    saveStoredUsd(
      venue === "phoenix" ? STORAGE_PHOENIX_AMOUNT_KEY : STORAGE_JUPITER_AMOUNT_KEY,
      val,
    );
  };

  const handleAmountChange = (raw: string) => {
    const cleaned = sanitizeAmountInput(raw);
    setAmountText(cleaned);
    const num = Number(cleaned);
    if (Number.isFinite(num) && num > 0) {
      saveStoredUsd(
        venue === "phoenix" ? STORAGE_PHOENIX_AMOUNT_KEY : STORAGE_JUPITER_AMOUNT_KEY,
        num,
      );
    }
  };

  // Vertical drag scrubbing on the Leverage pill (matches Calovan IntentTradeSheet.kt)
  const handleLeveragePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const idx = Math.max(
      0,
      leverageStops.reduce((best, s, i) => (s <= leverage ? i : best), 0),
    );
    scrubRef.current = { startY: e.clientY, startIndex: idx, dragged: false };
  };

  const handleLeveragePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const scrub = scrubRef.current;
    if (!scrub) return;
    const dy = scrub.startY - e.clientY; // drag up increases leverage
    if (Math.abs(dy) >= 6) scrub.dragged = true;
    const deltaSteps = Math.trunc(dy / LEVERAGE_SCRUB_STEP_PX);
    const nextIdx = Math.max(0, Math.min(leverageStops.length - 1, scrub.startIndex + deltaSteps));
    const nextLev = leverageStops[nextIdx];
    if (nextLev !== leverage) setLeverage(nextLev);
  };

  const handleLeveragePointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const scrub = scrubRef.current;
    scrubRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (scrub && !scrub.dragged) {
      setOpenMenu((prev) => (prev === "leverage" ? null : "leverage"));
    }
  };

  const validationError = useMemo(() => {
    if (!validAmountUsd) return "Enter a USD amount to trade.";
    if (venue === "phoenix") {
      if (markPrice <= 0) return "Waiting for live Phoenix mark price…";
      if (!computedSize) return "Amount is below minimum Phoenix lot size.";
      return null;
    }
    if (!activeJupRound) return "Loading live Jupiter 5-minute round…";
    if (jupRemainingSec <= 2) return "Rolling into the next 5-minute round…";
    if (parsedAmountUsd < JUPITER_MIN_DEPOSIT_USD) {
      return `Jupiter 5m predictions require at least $${JUPITER_MIN_DEPOSIT_USD} USDC.`;
    }
    return null;
  }, [
    validAmountUsd,
    venue,
    markPrice,
    computedSize,
    activeJupRound,
    jupRemainingSec,
    parsedAmountUsd,
  ]);

  const executeIntent = async () => {
    if (submitting || validationError) return;
    setOpenMenu(null);
    setSubmitting(true);
    setReceipt({
      status: "pending",
      title: "Placing your order…",
      subtitle: isOption2
        ? "Signing locally via 1-Click PiP key"
        : "Waiting for browser wallet approval (Option 1)",
    });

    try {
      if (venue === "phoenix" && computedSize) {
        const res = (await onSendMessage({
          type: "PHOENIX_EXECUTE_PIP_ORDER",
          order: {
            symbol,
            isLong: isPositiveSide,
            orderType: "market",
            sizeBase: computedSize.sizeBase,
            markPriceUsd: markPrice,
          },
        })) as BackgroundResponse | undefined;

        if (res?.ok && res.phoenixExecution) {
          const ex = res.phoenixExecution;
          if (ex.status === "submitted") {
            setReceipt({
              status: "success",
              title: isPositiveSide ? `Long on ${symbol} is open` : `Short on ${symbol} is open`,
              subtitle: `${computedSize.sizeBase} ${symbol} (~${formatPrice(computedSize.notionalUsd)})`,
              signature: ex.signature,
              routeLabel:
                ex.route === "option2_local"
                  ? "⚡ Executed via Phoenix Session Key"
                  : "🔐 Signed via Wallet Signer (Option 1)",
            });
            void loadPhoenixCollateral();
          } else {
            setReceipt({
              status: "failed",
              title: "Order not placed",
              subtitle: ex.message,
            });
          }
        } else {
          setReceipt({
            status: "failed",
            title: "Order not placed",
            subtitle: res && !res.ok ? res.error : "Could not reach execution service.",
          });
        }
        return;
      }

      if (venue === "jupiter5m" && activeJupRound && activeJupMarketId) {
        const res = (await onSendMessage({
          type: "JUPITER_PLACE_5M_BET",
          marketId: activeJupMarketId,
          symbol: activeJupRound.symbol,
          isUp: isPositiveSide,
          depositUsd: parsedAmountUsd,
          jupiterUrl: activeJupRound.jupiterUrl,
        })) as BackgroundResponse | undefined;

        if (res?.ok && res.jupiterBet) {
          const jb = res.jupiterBet;
          if (jb.status === "submitted") {
            setReceipt({
              status: "success",
              title: `Predicted ${isPositiveSide ? "UP" : "DOWN"} on ${activeJupRound.symbol}`,
              subtitle: `$${parsedAmountUsd.toFixed(2)} USDC · Est. payout ${formatPrice(jb.quote.payoutUsd)}`,
              signature: jb.signature,
              routeLabel:
                jb.route === "option2_local"
                  ? "⚡ Placed via 1-Click PiP Wallet"
                  : "🔐 Signed via Wallet Signer (Option 1)",
            });
          } else {
            setReceipt({
              status: "failed",
              title: "Prediction not placed",
              subtitle: jb.message,
            });
          }
        } else {
          setReceipt({
            status: "failed",
            title: "Prediction not placed",
            subtitle: res && !res.ok ? res.error : "Could not reach Jupiter Prediction API.",
          });
        }
      }
    } catch (err) {
      setReceipt({
        status: "failed",
        title: "Order not placed",
        subtitle: err instanceof Error ? err.message : "Unexpected execution error.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  // Order Receipt Screen (exact match to Calovan's IntentTradeResultContent)
  if (receipt) {
    const failed = receipt.status === "failed";
    const pending = receipt.status === "pending";
    return (
      <div
        className="cal-card"
        style={{
          padding: "20px 14px 16px",
          background: "#0D0D0D",
          borderColor: "#1F1F1F",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          textAlign: "center",
          gap: 10,
        }}
      >
        {pending ? (
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 999,
              border: "2.5px solid #2A2A2A",
              borderTopColor: "#C4F564",
              animation: "calovan-spin 0.9s linear infinite",
            }}
          />
        ) : failed ? (
          <XCircle size={42} color="#FF766B" strokeWidth={1.8} />
        ) : (
          <CheckCircle2 size={42} color="#C4F564" strokeWidth={1.8} />
        )}

        <div style={{ fontSize: 16, fontWeight: 700, color: "#F5F5F5" }}>{receipt.title}</div>

        {receipt.subtitle && (
          <div style={{ fontSize: 12, color: "#A3A3A3", lineHeight: 1.45, maxWidth: 320 }}>
            {receipt.subtitle}
          </div>
        )}

        {receipt.routeLabel && (
          <div style={{ fontSize: 10, color: "#64D9E7", fontWeight: 600 }}>
            {receipt.routeLabel}
          </div>
        )}

        {receipt.signature && (
          <a
            href={`https://solscan.io/tx/${encodeURIComponent(receipt.signature)}`}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              fontSize: 11,
              color: "#C4F564",
              textDecoration: "none",
              fontWeight: 600,
            }}
          >
            View on Solscan ({receipt.signature.slice(0, 8)}…)
            <ExternalLink size={11} />
          </a>
        )}

        <div style={{ width: "100%", marginTop: 6 }}>
          <button
            type="button"
            disabled={pending}
            onClick={() => setReceipt(null)}
            className={failed ? "cal-pill-btn cal-btn-primary" : "cal-pill-btn cal-btn-outline"}
            style={{
              width: "100%",
              height: 36,
              fontSize: 12,
              fontWeight: 700,
              opacity: pending ? 0.5 : 1,
            }}
          >
            {failed ? "Try again" : "Done"}
          </button>
        </div>
        <style>{`@keyframes calovan-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  const displayMarket = venue === "jupiter5m" && activeJupRound ? activeJupRound.symbol : symbol;
  const sideColor = isPositiveSide ? "#C4F564" : "#FF766B";
  const availableMarkets =
    venue === "jupiter5m" && jupRounds.length > 0
      ? jupRounds.map((r) => r.symbol)
      : marketOptions;

  const slideLabel =
    venue === "phoenix"
      ? isPositiveSide
        ? "Slide to long"
        : "Slide to short"
      : isPositiveSide
        ? "Slide to predict UP"
        : "Slide to predict DOWN";

  const amountWidthCh = Math.max(2, Math.min(8, (amountText || "0").length + 0.6));

  return (
    <div
      className="cal-card"
      onClick={() => {
        if (openMenu) setOpenMenu(null);
      }}
      style={{
        padding: "14px 12px 12px",
        background: "#0D0D0D",
        borderColor: "#1F1F1F",
        display: "flex",
        flexDirection: "column",
        gap: 14,
        position: "relative",
      }}
    >
      {/* 1. Calovan Interactive Sentence Composer */}
      <div
        className="cal-tabular"
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "7px 6px",
          fontSize: 20,
          lineHeight: 1.4,
          fontWeight: 500,
          color: "#F5F5F5",
        }}
      >
        {venue === "phoenix" ? (
          <>
            <span>Open</span>
            <span>a</span>
          </>
        ) : (
          <span>Predict</span>
        )}

        {/* Side Token (long/short or UP/DOWN) */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setOpenMenu(null);
            setIsPositiveSide((v) => !v);
          }}
          title="Click to flip direction"
          style={{
            ...TOKEN_PILL_STYLE,
            color: sideColor,
            transition: "color 150ms ease",
          }}
        >
          {venue === "phoenix"
            ? isPositiveSide
              ? "long"
              : "short"
            : isPositiveSide
              ? "UP"
              : "DOWN"}
        </button>

        <span>on</span>

        {/* Market Token */}
        <div style={{ position: "relative", display: "inline-flex" }}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpenMenu((prev) => (prev === "market" ? null : "market"));
            }}
            title="Switch market"
            style={{
              ...TOKEN_PILL_STYLE,
              color: "#F5F5F5",
            }}
          >
            <AssetIcon symbol={displayMarket} size={18} />
            <span>{displayMarket}</span>
            <ChevronDown size={13} color="#8B8D89" />
          </button>

          {openMenu === "market" && (
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                position: "absolute",
                top: "calc(100% + 6px)",
                left: 0,
                zIndex: 30,
                minWidth: 164,
                maxHeight: 200,
                overflowY: "auto",
                background: "#151515",
                border: "1px solid #2D2D2D",
                borderRadius: 12,
                padding: 4,
                boxShadow: "0 12px 28px rgba(0,0,0,0.65)",
                display: "flex",
                flexDirection: "column",
                gap: 2,
              }}
            >
              {availableMarkets.map((m) => {
                const selected = normalizeBaseSymbol(m) === normalizeBaseSymbol(displayMarket);
                const meta = lookupAssetMetadata(assetCatalog, m);
                const subtitle =
                  meta?.name && meta.name.toUpperCase() !== m.toUpperCase() ? meta.name : null;
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      onSelectSymbol(m);
                      setOpenMenu(null);
                    }}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: "6px 8px",
                      borderRadius: 8,
                      border: "none",
                      background: selected ? "#242424" : "transparent",
                      color: selected ? "#F5F5F5" : "#A3A3A3",
                      fontSize: 12,
                      fontWeight: 600,
                      textAlign: "left",
                    }}
                  >
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 7,
                        minWidth: 0,
                        overflow: "hidden",
                      }}
                    >
                      <AssetIcon symbol={m} size={18} />
                      <span style={{ color: selected ? "#F5F5F5" : "#D4D4D4", flexShrink: 0 }}>
                        {m}
                      </span>
                      {subtitle && (
                        <span
                          style={{
                            fontSize: 10,
                            color: "#8B8D89",
                            fontWeight: 500,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {subtitle}
                        </span>
                      )}
                    </span>
                    {selected && <Check size={13} color="#C4F564" style={{ flexShrink: 0 }} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <span>via</span>

        {/* Venue Token (Phoenix vs Jupiter 5m) */}
        <div style={{ position: "relative", display: "inline-flex" }}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpenMenu((prev) => (prev === "venue" ? null : "venue"));
            }}
            title="Switch venue between Phoenix Perps and Jupiter 5m Predictions"
            style={{
              ...TOKEN_PILL_STYLE,
              color: venue === "phoenix" ? "#F5F5F5" : "#64D9E7",
            }}
          >
            <span>{venue === "phoenix" ? "Phoenix" : "Jupiter 5m"}</span>
            <ChevronDown size={13} color="#8B8D89" />
          </button>

          {openMenu === "venue" && (
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                position: "absolute",
                top: "calc(100% + 6px)",
                left: 0,
                zIndex: 30,
                minWidth: 150,
                background: "#151515",
                border: "1px solid #2D2D2D",
                borderRadius: 12,
                padding: 4,
                boxShadow: "0 12px 28px rgba(0,0,0,0.65)",
                display: "flex",
                flexDirection: "column",
                gap: 2,
              }}
            >
              {[
                { id: "phoenix" as const, label: "Phoenix Perps" },
                { id: "jupiter5m" as const, label: "Jupiter 5m" },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => switchVenue(opt.id)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "7px 9px",
                    borderRadius: 8,
                    border: "none",
                    background: venue === opt.id ? "#242424" : "transparent",
                    color: venue === opt.id ? "#F5F5F5" : "#A3A3A3",
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                >
                  <span>{opt.label}</span>
                  {venue === opt.id && <Check size={13} color="#C4F564" />}
                </button>
              ))}
            </div>
          )}
        </div>

        <span>with</span>

        {/* Inline Editable USD Amount Token */}
        <div
          onClick={(e) => {
            e.stopPropagation();
            amountInputRef.current?.focus();
          }}
          style={{
            ...TOKEN_PILL_STYLE,
            background: amountFocused ? "#262626" : "#1B1B1B",
            borderColor: amountFocused ? "#C4F564" : "#2A2A2A",
            gap: 2,
            cursor: "text",
          }}
        >
          <span style={{ color: "#737373" }}>$</span>
          <input
            ref={amountInputRef}
            type="text"
            inputMode="decimal"
            aria-label="Intent amount in USD"
            value={amountText}
            onChange={(e) => handleAmountChange(e.target.value)}
            onFocus={(e) => {
              setOpenMenu(null);
              setAmountFocused(true);
              e.currentTarget.select();
            }}
            onBlur={() => {
              // Brief delay so clicking shortcut chips fires before blur hides the row
              window.setTimeout(() => setAmountFocused(false), 160);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === "Escape") {
                e.currentTarget.blur();
              }
            }}
            placeholder="0"
            className="cal-tabular"
            style={{
              width: `${amountWidthCh}ch`,
              minWidth: 24,
              maxWidth: 110,
              background: "transparent",
              border: "none",
              outline: "none",
              color: "#F5F5F5",
              fontSize: 20,
              fontWeight: 600,
              padding: 0,
              caretColor: "#C4F564",
            }}
          />
        </div>

        {venue === "phoenix" ? (
          <>
            <span>at</span>

            {/* Scrubbable + Clickable Leverage Token */}
            <div style={{ position: "relative", display: "inline-flex" }}>
              <button
                type="button"
                onClick={(e) => e.stopPropagation()}
                onPointerDown={handleLeveragePointerDown}
                onPointerMove={handleLeveragePointerMove}
                onPointerUp={handleLeveragePointerUp}
                onWheel={(e) => {
                  e.preventDefault();
                  const curIdx = Math.max(
                    0,
                    leverageStops.reduce((best, s, i) => (s <= leverage ? i : best), 0),
                  );
                  const dir = e.deltaY < 0 ? 1 : -1;
                  const nextIdx = Math.max(0, Math.min(leverageStops.length - 1, curIdx + dir));
                  setLeverage(leverageStops[nextIdx]);
                }}
                title="Click to pick or drag vertically to scrub leverage"
                style={{
                  ...TOKEN_PILL_STYLE,
                  color: "#F5F5F5",
                  cursor: "ns-resize",
                  touchAction: "none",
                }}
              >
                <span>{leverage}×</span>
                <ChevronsUpDown size={13} color="#737373" />
              </button>

              {openMenu === "leverage" && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    position: "absolute",
                    top: "calc(100% + 6px)",
                    left: 0,
                    zIndex: 30,
                    minWidth: 92,
                    maxHeight: 190,
                    overflowY: "auto",
                    background: "#151515",
                    border: "1px solid #2D2D2D",
                    borderRadius: 12,
                    padding: 4,
                    boxShadow: "0 12px 28px rgba(0,0,0,0.65)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 2,
                  }}
                >
                  {[...leverageStops].reverse().map((stop) => {
                    const selected = stop === leverage;
                    return (
                      <button
                        key={stop}
                        type="button"
                        className="cal-tabular"
                        onClick={() => {
                          setLeverage(stop);
                          setOpenMenu(null);
                        }}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          padding: "5px 8px",
                          borderRadius: 8,
                          border: "none",
                          background: selected ? "#242424" : "transparent",
                          color: selected ? "#F5F5F5" : "#A3A3A3",
                          fontSize: 12,
                          fontWeight: 600,
                        }}
                      >
                        <span>{stop}×</span>
                        {selected && <Check size={12} color="#C4F564" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <span>leverage</span>
          </>
        ) : (
          <>
            <span>in</span>
            <span
              className="cal-tabular"
              style={{
                ...TOKEN_PILL_STYLE,
                cursor: "default",
                fontSize: 16,
                color: jupRemainingSec <= 45 ? "#FF766B" : "#64D9E7",
              }}
            >
              <Clock size={13} />
              {activeJupRound ? formatCountdown(jupRemainingSec) : "05:00"}
            </span>
          </>
        )}
      </div>

      {/* 2. Contextual Amount Shortcuts (when Amount token is focused) OR Route Strip */}
      {amountFocused ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 6,
          }}
        >
          <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
            {shortcuts.map((s) => (
              <button
                key={s.label}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  updateAmount(s.amountUsd);
                }}
                style={{
                  height: 26,
                  padding: "0 11px",
                  borderRadius: 999,
                  border: "1px solid #2A2A2A",
                  background: "#1B1B1B",
                  color: "#F5F5F5",
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                {s.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="cal-btn-ghost"
            onMouseDown={(e) => {
              e.preventDefault();
              amountInputRef.current?.blur();
              setAmountFocused(false);
            }}
            style={{ fontSize: 11, fontWeight: 700, color: "#C4F564", padding: "3px 6px" }}
          >
            Done
          </button>
        </div>
      ) : (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 6,
            padding: "5px 8px",
            borderRadius: 8,
            background: "#131313",
            border: `1px solid ${isOption2 ? "rgba(196,245,100,0.3)" : "#222222"}`,
            fontSize: 10,
          }}
        >
          <button
            type="button"
            className="cal-btn-ghost"
            onClick={onOpenWalletSetup}
            title={routeDecision.reason}
            style={{
              padding: 0,
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              fontSize: 10,
              fontWeight: 700,
              color: isOption2 ? "#C4F564" : "#64D9E7",
            }}
          >
            {isOption2 ? <Zap size={11} /> : <ShieldCheck size={11} />}
            {isOption2
              ? venue === "phoenix"
                ? "1-Click Session Key"
                : `1-Click PiP Wallet ($${(pipWallet.usdcBalance ?? 0).toFixed(2)})`
              : "Wallet Signer (Option 1)"}
          </button>
          {!isOption2 && (
            <button
              type="button"
              className="cal-btn-ghost"
              onClick={onOpenWalletSetup}
              style={{ fontSize: 10, padding: "1px 4px", color: "#A3A3A3" }}
            >
              {pipWallet.configured && !pipWallet.unlocked
                ? "Unlock →"
                : venue === "jupiter5m" && pipWallet.configured
                  ? "Top up USDC →"
                  : "Enable 1-Click →"}
            </button>
          )}
        </div>
      )}

      {/* Validation Notice (matches Calovan's inline notice above SlideToConfirm) */}
      {validationError && !amountFocused && (
        <div
          style={{
            fontSize: 11,
            color: "#A3A3A3",
            textAlign: "center",
            marginTop: -4,
            marginBottom: -4,
          }}
        >
          {validationError}
        </div>
      )}

      {/* 3. Calovan Slide-to-Confirm */}
      <SlideToConfirm
        label={slideLabel}
        tint={sideColor}
        onTint={isPositiveSide ? "#0A0A0A" : "#FFFFFF"}
        enabled={!validationError && !submitting}
        working={submitting}
        onConfirm={() => void executeIntent()}
      />

      {/* 4. Calovan Telemetry Footer */}
      <div
        className="cal-tabular"
        style={{
          fontSize: 11,
          color: "#737373",
          textAlign: "center",
          marginTop: -4,
        }}
      >
        {venue === "phoenix" ? (
          [
            markPrice > 0 ? `Mark ${formatPrice(markPrice)}` : null,
            computedSize ? `Size ${computedSize.sizeBase} ${symbol}` : null,
            estLiqPrice ? `Liq. ${formatPrice(estLiqPrice)}` : null,
          ]
            .filter(Boolean)
            .join("  ·  ") || "Waiting for Phoenix quote…"
        ) : (
          [
            jupQuote && jupQuote.payoutUsd > 0
              ? `Payout ${formatPrice(jupQuote.payoutUsd)} (${jupQuote.multiplier ? `${jupQuote.multiplier.toFixed(2)}×` : "—"})`
              : activeJupRound
                ? `${isPositiveSide ? "UP" : "DOWN"} ${formatCents(isPositiveSide ? activeJupRound.upPriceUsd : activeJupRound.downPriceUsd)}`
                : null,
            jupQuote ? `Avg ${formatCents(jupQuote.avgPriceUsd)}` : null,
            activeJupRound ? `Vol ${formatPrice(activeJupRound.volumeUsd)}` : null,
          ]
            .filter(Boolean)
            .join("  ·  ") || "Loading Jupiter 5m quote…"
        )}
      </div>
    </div>
  );
};
