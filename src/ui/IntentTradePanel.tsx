import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronsUpDown,
  Clock,
  ExternalLink,
  XCircle,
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

export type IntentVenue = "phoenix" | "jupiter5m";

export interface IntentMirrorSeed {
  id: number;
  symbol: string;
  isLong: boolean;
  leverage?: number;
  venue?: IntentVenue;
}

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
  mirrorSeed?: IntentMirrorSeed | null;
  onSelectSymbol: (nextSymbol: string) => void;
  onOpenPhoenixPro?: (symbol: string) => void;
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

function formatCompactNotional(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "";
  if (usd >= 1000) return `$${(usd / 1000).toFixed(usd >= 10_000 ? 0 : 1)}K`;
  return `$${Math.round(usd)}`;
}

/**
 * Calovan Mobile 1:1 Intent Composer styled in Dark Liquid Glass.
 * Single execution engine for both Phoenix Perps and Jupiter 5m Predictions.
 */
export const IntentTradePanel: React.FC<IntentTradePanelProps> = ({
  symbol,
  markPrice,
  markets,
  marketOptions,
  walletAddress,
  pipWallet,
  mirrorSeed,
  onSelectSymbol,
  onOpenPhoenixPro,
  onSendMessage,
}) => {
  const [venue, setVenue] = useState<IntentVenue>("phoenix");
  const [isPositiveSide, setIsPositiveSide] = useState(true);
  const [leverage, setLeverage] = useState(5);

  const [amountText, setAmountText] = useState(() =>
    formatIntentAmount(readStoredUsd(STORAGE_PHOENIX_AMOUNT_KEY, 100)),
  );
  const [amountFocused, setAmountFocused] = useState(false);
  const amountInputRef = useRef<HTMLInputElement | null>(null);

  const [openMenu, setOpenMenu] = useState<"market" | "venue" | "leverage" | null>(null);
  const [freeCollateralUsd, setFreeCollateralUsd] = useState<number | null>(null);

  const [jupRounds, setJupRounds] = useState<Jupiter5mRound[]>([]);
  const [jupQuote, setJupQuote] = useState<JupiterOrderQuote | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<IntentOrderReceipt | null>(null);
  const assetCatalog = useAssetCatalog();
  const lastAppliedSeedRef = useRef<number | null>(null);

  const scrubRef = useRef<{ startY: number; startIndex: number; dragged: boolean } | null>(null);

  const activeMarketMeta = useMemo(() => {
    const norm = normalizeBaseSymbol(symbol);
    return markets.find((m) => normalizeBaseSymbol(m.symbol) === norm) ?? null;
  }, [markets, symbol]);

  const maxLeverage = Math.max(1, Math.min(100, activeMarketMeta?.maxLeverage ?? 25));
  const sizeDecimals = activeMarketMeta?.baseLotsDecimals ?? 2;
  const leverageStops = useMemo(() => intentLeverageStops(maxLeverage), [maxLeverage]);

  useEffect(() => {
    setLeverage((prev) => Math.min(prev, maxLeverage));
  }, [maxLeverage]);

  // Apply Mirror-via-Intent seeds from Room setups & positions seamlessly
  useEffect(() => {
    if (!mirrorSeed || mirrorSeed.id === lastAppliedSeedRef.current) return;
    lastAppliedSeedRef.current = mirrorSeed.id;
    setReceipt(null);
    setOpenMenu(null);
    setVenue(mirrorSeed.venue ?? "phoenix");
    setIsPositiveSide(mirrorSeed.isLong);
    if (mirrorSeed.leverage && Number.isFinite(mirrorSeed.leverage)) {
      const clamped = Math.max(1, Math.min(maxLeverage, Math.round(mirrorSeed.leverage)));
      setLeverage(clamped);
    }
    const cleanSym = normalizeBaseSymbol(mirrorSeed.symbol);
    if (cleanSym && cleanSym !== normalizeBaseSymbol(symbol)) {
      onSelectSymbol(cleanSym);
    }
  }, [mirrorSeed, maxLeverage, symbol, onSelectSymbol]);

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

  useEffect(() => {
    if (venue === "jupiter5m" && activeJupRound && jupRemainingSec === 0) {
      const t = window.setTimeout(() => void loadJupRounds(), 1_200);
      return () => window.clearTimeout(t);
    }
  }, [venue, activeJupRound, jupRemainingSec, loadJupRounds]);

  const parsedAmountUsd = Number(amountText);
  const validAmountUsd = Number.isFinite(parsedAmountUsd) && parsedAmountUsd > 0;

  const activeJupMarketId = activeJupRound
    ? isPositiveSide
      ? activeJupRound.upMarketId
      : activeJupRound.downMarketId
    : "";

  useEffect(() => {
    if (
      venue !== "jupiter5m" ||
      !activeJupMarketId ||
      !validAmountUsd ||
      parsedAmountUsd < JUPITER_MIN_DEPOSIT_USD
    ) {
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

  const isOneClick = routeDecision.route === "option2_local";

  const shortcuts = useMemo(() => {
    if (venue === "phoenix") {
      return computeAmountShortcuts({
        availableUsd: freeCollateralUsd,
        fallbackPresets: [25, 50, 100],
        minUsd: 5,
      }).slice(0, 3);
    }
    return computeAmountShortcuts({
      availableUsd: isOneClick ? pipWallet.usdcBalance : null,
      fallbackPresets: [5, 10, 25],
      minUsd: JUPITER_MIN_DEPOSIT_USD,
    }).slice(0, 3);
  }, [venue, freeCollateralUsd, isOneClick, pipWallet.usdcBalance]);

  const updateAmount = (val: number) => {
    if (!Number.isFinite(val) || val <= 0) return;
    setAmountText(formatIntentAmount(val));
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
    const dy = scrub.startY - e.clientY;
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
    if (!validAmountUsd) return "Enter a USD amount.";
    if (venue === "phoenix") {
      if (markPrice <= 0) return "Waiting for live mark price…";
      if (!computedSize) return "Below minimum lot size.";
      return null;
    }
    if (!activeJupRound) return "Loading 5m round…";
    if (jupRemainingSec <= 2) return "Rolling into next 5m round…";
    if (parsedAmountUsd < JUPITER_MIN_DEPOSIT_USD) {
      return `Min $${JUPITER_MIN_DEPOSIT_USD} USDC for 5m predictions.`;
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
      title: "Placing order…",
      subtitle: isOneClick ? "Signing via 1-Click key" : "Confirm in your browser wallet",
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
              title: isPositiveSide ? `Long ${symbol} open` : `Short ${symbol} open`,
              subtitle: `${computedSize.sizeBase} ${symbol} (~${formatPrice(computedSize.notionalUsd)})`,
              signature: ex.signature,
              routeLabel:
                ex.route === "option2_local" ? "⚡ Executed with 1-Click" : "Signed via Wallet",
            });
            void loadPhoenixCollateral();
          } else {
            setReceipt({ status: "failed", title: "Order not placed", subtitle: ex.message });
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
              title: `Predicted ${isPositiveSide ? "UP" : "DOWN"} · ${activeJupRound.symbol}`,
              subtitle: `$${parsedAmountUsd.toFixed(2)} · Est. payout ${formatPrice(jb.quote.payoutUsd)}`,
              signature: jb.signature,
              routeLabel:
                jb.route === "option2_local" ? "⚡ Placed with 1-Click" : "Signed via Wallet",
            });
          } else {
            setReceipt({ status: "failed", title: "Prediction not placed", subtitle: jb.message });
          }
        } else {
          setReceipt({
            status: "failed",
            title: "Prediction not placed",
            subtitle: res && !res.ok ? res.error : "Could not reach Jupiter API.",
          });
        }
      }
    } catch (err) {
      setReceipt({
        status: "failed",
        title: "Order not placed",
        subtitle: err instanceof Error ? err.message : "Unexpected error.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  // Receipt screen
  if (receipt) {
    const failed = receipt.status === "failed";
    const pending = receipt.status === "pending";
    return (
      <div
        className="cal-lg-card"
        style={{
          padding: "22px 16px 16px",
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
              width: 42,
              height: 42,
              borderRadius: 999,
              border: "2.5px solid rgba(255,255,255,0.14)",
              borderTopColor: "#C4F564",
              animation: "calovan-spin 0.9s linear infinite",
            }}
          />
        ) : failed ? (
          <XCircle size={40} color="#FF766B" strokeWidth={1.8} />
        ) : (
          <CheckCircle2 size={40} color="#C4F564" strokeWidth={1.8} />
        )}

        <div style={{ fontSize: 16, fontWeight: 700 }}>{receipt.title}</div>
        {receipt.subtitle && (
          <div style={{ fontSize: 12, color: "#A5AEBB", lineHeight: 1.45, maxWidth: 310 }}>
            {receipt.subtitle}
          </div>
        )}
        {receipt.routeLabel && (
          <div style={{ fontSize: 11, color: "#64D9E7", fontWeight: 600 }}>{receipt.routeLabel}</div>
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
            Solscan ({receipt.signature.slice(0, 8)}…)
            <ExternalLink size={11} />
          </a>
        )}
        <button
          type="button"
          disabled={pending}
          onClick={() => setReceipt(null)}
          className={failed ? "cal-pill-btn cal-btn-primary" : "cal-pill-btn cal-btn-outline"}
          style={{ width: "100%", height: 36, fontSize: 12, marginTop: 4 }}
        >
          {failed ? "Try again" : "Done"}
        </button>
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

  const notionalLabel = computedSize ? formatCompactNotional(computedSize.notionalUsd) : "";
  const slideLabel =
    venue === "phoenix"
      ? `Slide to ${isPositiveSide ? "Long" : "Short"} ${displayMarket}${notionalLabel ? ` · ${notionalLabel}` : ""}`
      : `Slide to Predict ${isPositiveSide ? "UP" : "DOWN"} · $${validAmountUsd ? Math.round(parsedAmountUsd) : "—"}`;

  return (
    <div
      onClick={() => {
        if (openMenu) setOpenMenu(null);
      }}
      style={{ display: "flex", flexDirection: "column", gap: 12, position: "relative" }}
    >
      {/* 1. Liquid Glass Intent Composer Card */}
      <div
        className="cal-lg-card"
        style={{
          padding: "16px 14px 13px",
          display: "flex",
          flexDirection: "column",
          gap: 14,
          position: "relative",
        }}
      >
        <div
          className="cal-tabular"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "8px 6px",
            fontSize: 19,
            lineHeight: 1.45,
            fontWeight: 500,
            color: "rgba(245, 247, 250, 0.9)",
            letterSpacing: "-0.02em",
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

          {/* Side Token */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpenMenu(null);
              setIsPositiveSide((v) => !v);
            }}
            title="Click to flip direction"
            className={`cal-lg-token ${isPositiveSide ? "cal-lg-token--lime" : "cal-lg-token--coral"}`}
          >
            {venue === "phoenix"
              ? isPositiveSide
                ? "long"
                : "short"
              : isPositiveSide
                ? "UP"
                : "DOWN"}
            <ChevronDown size={13} />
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
              className="cal-lg-token"
              style={{ color: "#F5F7FA" }}
            >
              <AssetIcon symbol={displayMarket} size={17} />
              <span>{displayMarket}</span>
              <ChevronDown size={13} color="#8B93A1" />
            </button>

            {openMenu === "market" && (
              <div
                className="cal-lg-popover cal-scroll"
                onClick={(e) => e.stopPropagation()}
                style={{
                  position: "absolute",
                  top: "calc(100% + 6px)",
                  left: 0,
                  zIndex: 40,
                  minWidth: 168,
                  maxHeight: 205,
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
                        borderRadius: 9,
                        border: "none",
                        background: selected ? "rgba(255,255,255,0.11)" : "transparent",
                        color: selected ? "#FFFFFF" : "#A5AEBB",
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
                        <AssetIcon symbol={m} size={17} />
                        <span style={{ color: selected ? "#FFFFFF" : "#D6DCE6", flexShrink: 0 }}>
                          {m}
                        </span>
                        {subtitle && (
                          <span
                            style={{
                              fontSize: 10,
                              color: "#7C8594",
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

          {/* Venue Token */}
          <div style={{ position: "relative", display: "inline-flex" }}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setOpenMenu((prev) => (prev === "venue" ? null : "venue"));
              }}
              title="Switch venue between Phoenix Perps and Jupiter 5m"
              className={`cal-lg-token ${venue === "jupiter5m" ? "cal-lg-token--cyan" : ""}`}
              style={{ fontSize: 17, fontWeight: 600 }}
            >
              <span>{venue === "phoenix" ? "Phoenix" : "Jupiter 5m"}</span>
              <ChevronDown size={13} color="#8B93A1" />
            </button>

            {openMenu === "venue" && (
              <div
                className="cal-lg-popover"
                onClick={(e) => e.stopPropagation()}
                style={{
                  position: "absolute",
                  top: "calc(100% + 6px)",
                  left: 0,
                  zIndex: 40,
                  minWidth: 152,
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
                      borderRadius: 9,
                      border: "none",
                      background: venue === opt.id ? "rgba(255,255,255,0.11)" : "transparent",
                      color: venue === opt.id ? "#FFFFFF" : "#A5AEBB",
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

          {/* Amount Token */}
          <div
            onClick={(e) => {
              e.stopPropagation();
              amountInputRef.current?.focus();
            }}
            className="cal-lg-token"
            style={{
              borderColor: amountFocused ? "rgba(196,245,100,0.62)" : undefined,
              gap: 2,
              cursor: "text",
            }}
          >
            <span style={{ color: "#8B93A1", fontWeight: 600 }}>$</span>
            <span
              className="cal-tabular"
              style={{
                display: "inline-grid",
                alignItems: "center",
                fontSize: 18,
                fontWeight: 700,
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  gridArea: "1 / 1",
                  visibility: "hidden",
                  whiteSpace: "pre",
                  paddingRight: 2,
                }}
              >
                {amountText || "0"}
              </span>
              <input
                ref={amountInputRef}
                type="text"
                size={1}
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
                  window.setTimeout(() => setAmountFocused(false), 140);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
                }}
                placeholder="0"
                className="cal-tabular"
                style={{
                  gridArea: "1 / 1",
                  width: "100%",
                  minWidth: 14,
                  maxWidth: 96,
                  background: "transparent",
                  border: "none",
                  outline: "none",
                  color: "#FFFFFF",
                  fontSize: 18,
                  fontWeight: 700,
                  padding: 0,
                  caretColor: "#C4F564",
                }}
              />
            </span>
          </div>

          {venue === "phoenix" ? (
            <>
              <span>at</span>

              {/* Leverage Token */}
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
                  title="Click or drag vertically to adjust leverage"
                  className="cal-lg-token cal-lg-token--cyan"
                  style={{ cursor: "ns-resize", touchAction: "none" }}
                >
                  <span>{leverage}×</span>
                  <ChevronsUpDown size={12} color="#64D9E7" />
                </button>

                {openMenu === "leverage" && (
                  <div
                    className="cal-lg-popover cal-scroll"
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      position: "absolute",
                      top: "calc(100% + 6px)",
                      left: 0,
                      zIndex: 40,
                      minWidth: 88,
                      maxHeight: 190,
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
                            background: selected ? "rgba(255,255,255,0.12)" : "transparent",
                            color: selected ? "#FFFFFF" : "#A5AEBB",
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
                className="cal-lg-token cal-tabular"
                style={{
                  cursor: "default",
                  fontSize: 15,
                  color: jupRemainingSec <= 45 ? "#FF766B" : "#64D9E7",
                  borderColor:
                    jupRemainingSec <= 45 ? "rgba(255,118,107,0.38)" : "rgba(100,217,231,0.36)",
                }}
              >
                <Clock size={12} />
                {activeJupRound ? formatCountdown(jupRemainingSec) : "05:00"}
              </span>
            </>
          )}
        </div>

        {/* Compact Sizing Chips + 1-Line Estimate */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingTop: 10,
            borderTop: "1px solid rgba(255, 255, 255, 0.08)",
          }}
        >
          <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
            {shortcuts.map((s) => (
              <button
                key={s.label}
                type="button"
                className="cal-lg-chip cal-tabular"
                style={{ padding: "3px 9px", fontSize: 11, color: "#B7C0CE" }}
                onMouseDown={(e) => {
                  e.preventDefault();
                  updateAmount(s.amountUsd);
                }}
              >
                {s.label}
              </button>
            ))}
          </div>

          <div
            className="cal-tabular"
            style={{
              fontSize: 11,
              color: "#8B93A1",
              textAlign: "right",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {venue === "phoenix" ? (
              computedSize ? (
                <>
                  <span>
                    {computedSize.sizeBase} {displayMarket}
                  </span>
                  {estLiqPrice && (
                    <>
                      {" · Liq "}
                      <strong style={{ color: "#D6DCE6" }}>{formatPrice(estLiqPrice)}</strong>
                    </>
                  )}
                </>
              ) : (
                "Waiting for quote…"
              )
            ) : jupQuote && jupQuote.payoutUsd > 0 ? (
              <>
                Payout <strong style={{ color: "#C4F564" }}>{formatPrice(jupQuote.payoutUsd)}</strong>
                {jupQuote.multiplier ? ` (${jupQuote.multiplier.toFixed(2)}×)` : ""}
              </>
            ) : activeJupRound ? (
              `${isPositiveSide ? "UP" : "DOWN"} ${formatCents(
                isPositiveSide ? activeJupRound.upPriceUsd : activeJupRound.downPriceUsd,
              )}`
            ) : (
              "Loading round…"
            )}
          </div>
        </div>
      </div>

      {/* Inline Validation Hint (only when invalid) */}
      {validationError && (
        <div
          style={{
            fontSize: 11,
            color: "#F5B942",
            textAlign: "center",
            marginTop: -4,
            marginBottom: -4,
          }}
        >
          {validationError}
        </div>
      )}

      {/* 2. Liquid Glass Slide-to-Confirm */}
      <SlideToConfirm
        label={slideLabel}
        tint={sideColor}
        onTint={isPositiveSide ? "#070A06" : "#FFFFFF"}
        enabled={!validationError && !submitting}
        working={submitting}
        onConfirm={() => void executeIntent()}
      />

      {/* 3. Ultra-Minimal Footer */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          fontSize: 11,
          color: "#7C8594",
          padding: "0 4px",
        }}
      >
        <button
          type="button"
          className="cal-btn-ghost"
          style={{ padding: 0, fontSize: 11, color: "#7C8594" }}
          onClick={() => switchVenue(venue === "phoenix" ? "jupiter5m" : "phoenix")}
        >
          Switch <strong style={{ color: "#C8D0DC" }}>via</strong> for{" "}
          {venue === "phoenix" ? "Jupiter 5m" : "Phoenix Perps"}
        </button>

        {onOpenPhoenixPro && (
          <button
            type="button"
            className="cal-btn-ghost"
            onClick={() => onOpenPhoenixPro(displayMarket)}
            style={{
              padding: 0,
              fontSize: 11,
              fontWeight: 600,
              color: "#64D9E7",
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
            }}
          >
            <span>Phoenix Pro</span>
            <ExternalLink size={11} />
          </button>
        )}
      </div>
    </div>
  );
};
