import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronsUpDown,
  ExternalLink,
  XCircle,
} from "lucide-react";
import {
  resolveEffectivePhoenixOwner,
  resolvePhoenixExecutionRoute,
} from "../background/hybridExecutionPolicy";
import { lookupAssetMetadata, useAssetCatalog } from "../shared/assetCatalog";
import type { BackgroundResponse, UiToBackgroundMessage } from "../shared/extensionMessages";
import { formatPrice } from "../shared/identicon";
import {
  computeAmountShortcuts,
  computeIntentBaseSize,
  estimateIntentLiquidationPrice,
  fitUntouchedAmountToBalance,
  formatIntentAmount,
  hasInsufficientFunds,
  intentLeverageStops,
  sanitizeAmountInput,
} from "../shared/intentTradeMath";
import { normalizeBaseSymbol } from "../shared/roomReducer";
import type { PipWalletStatusSnapshot } from "../shared/roomTypes";
import { readStoredUsd, saveStoredUsd, STORAGE_PERPS_AMOUNT_KEY } from "../shared/storageKeys";
import {
  DEFAULT_PERP_VENUE_ID,
  PERP_VENUES,
  getPerpVenue,
  type PerpVenueId,
} from "../venues/perpsRegistry";
import type { PhoenixMarketMeta } from "../venues/phoenix/phoenixApi";
import { AssetIcon } from "./AssetIcon";
import { ClampedPopover, useDismissOnOutside } from "./ClampedPopover";
import { PerpVenueIcon } from "./PerpVenueIcon";
import { SlideToConfirm } from "./SlideToConfirm";
import { AnimatedNumber, SpringReceiptCard } from "./motion";

export interface IntentMirrorSeed {
  id: number;
  symbol: string;
  isLong: boolean;
  leverage?: number;
  venue?: PerpVenueId;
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

const LEVERAGE_SCRUB_STEP_PX = 18;

function formatUsdBalance(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.00";
  return `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatCompactNotional(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "";
  if (usd >= 1000) return `$${(usd / 1000).toFixed(usd >= 10_000 ? 0 : 1)}K`;
  return `$${Math.round(usd)}`;
}

/**
 * Calovan Mobile 1:1 Perpetuals Intent Composer styled in Dark Liquid Glass.
 * Strictly for perpetual futures — defaults to Phoenix and supports an extensible perp venue registry.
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
  const [venue, setVenue] = useState<PerpVenueId>(DEFAULT_PERP_VENUE_ID);
  const [isLong, setIsLong] = useState(true);
  const [leverage, setLeverage] = useState(5);

  const [amountText, setAmountText] = useState(() => formatIntentAmount(100));
  const [amountFocused, setAmountFocused] = useState(false);
  const amountInputRef = useRef<HTMLInputElement | null>(null);
  const amountDirtyRef = useRef(false);

  useEffect(() => {
    let active = true;
    void readStoredUsd(STORAGE_PERPS_AMOUNT_KEY).then((saved) => {
      if (active && saved !== null && !amountDirtyRef.current) {
        setAmountText(formatIntentAmount(saved));
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const [openMenu, setOpenMenu] = useState<"market" | "venue" | "leverage" | null>(null);
  const activeMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const [freeCollateralUsd, setFreeCollateralUsd] = useState<number | null>(
    () => pipWallet.phoenixFreeCollateralUsd ?? null,
  );
  const [attemptedInsufficient, setAttemptedInsufficient] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<IntentOrderReceipt | null>(null);
  const assetCatalog = useAssetCatalog();
  const lastAppliedSeedRef = useRef<number | null>(null);

  const scrubRef = useRef<{ startY: number; startIndex: number; dragged: boolean } | null>(null);

  const activeVenue = useMemo(() => getPerpVenue(venue), [venue]);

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
    setVenue(mirrorSeed.venue ?? DEFAULT_PERP_VENUE_ID);
    setIsLong(mirrorSeed.isLong);
    if (mirrorSeed.leverage && Number.isFinite(mirrorSeed.leverage)) {
      const clamped = Math.max(1, Math.min(maxLeverage, Math.round(mirrorSeed.leverage)));
      setLeverage(clamped);
    }
    const cleanSym = normalizeBaseSymbol(mirrorSeed.symbol);
    if (cleanSym && cleanSym !== normalizeBaseSymbol(symbol)) {
      onSelectSymbol(cleanSym);
    }
  }, [mirrorSeed, maxLeverage, symbol, onSelectSymbol]);

  const effectivePhoenixOwner = useMemo(
    () => resolveEffectivePhoenixOwner(pipWallet, walletAddress),
    [pipWallet, walletAddress],
  );

  const loadPhoenixCollateral = useCallback(async () => {
    if (!effectivePhoenixOwner) {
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
  }, [effectivePhoenixOwner, onSendMessage]);

  useEffect(() => {
    if (pipWallet.phoenixFreeCollateralUsd !== undefined && pipWallet.phoenixFreeCollateralUsd !== null) {
      setFreeCollateralUsd(pipWallet.phoenixFreeCollateralUsd);
    }
  }, [pipWallet.phoenixFreeCollateralUsd]);

  useEffect(() => {
    void loadPhoenixCollateral();
  }, [loadPhoenixCollateral]);

  useDismissOnOutside(openMenu !== null, activeMenuWrapRef, () => setOpenMenu(null));

  const parsedAmountUsd = Number(amountText);
  const validAmountUsd = Number.isFinite(parsedAmountUsd) && parsedAmountUsd > 0;

  const computedSize = useMemo(() => {
    if (!validAmountUsd || markPrice <= 0) return null;
    return computeIntentBaseSize({
      amountUsd: parsedAmountUsd,
      leverage,
      entryPrice: markPrice,
      sizeDecimals,
    });
  }, [validAmountUsd, parsedAmountUsd, leverage, markPrice, sizeDecimals]);

  const estLiqPrice = useMemo(() => {
    if (markPrice <= 0) return null;
    return estimateIntentLiquidationPrice({
      entryPrice: markPrice,
      isLong,
      leverage,
    });
  }, [markPrice, isLong, leverage]);

  const routeDecision = useMemo(
    () => resolvePhoenixExecutionRoute(pipWallet, walletAddress),
    [pipWallet, walletAddress],
  );
  const isOneClick = routeDecision.route === "option2_local";

  const shortcuts = useMemo(
    () =>
      computeAmountShortcuts({
        availableUsd: freeCollateralUsd,
        fallbackPresets: [25, 50, 100],
        minUsd: 5,
      }).slice(0, 3),
    [freeCollateralUsd],
  );

  const updateAmount = (val: number) => {
    if (!Number.isFinite(val) || val <= 0) return;
    amountDirtyRef.current = true;
    setAmountText(formatIntentAmount(val));
    saveStoredUsd(STORAGE_PERPS_AMOUNT_KEY, val);
  };

  const handleAmountChange = (raw: string) => {
    amountDirtyRef.current = true;
    const cleaned = sanitizeAmountInput(raw);
    setAmountText(cleaned);
    const num = Number(cleaned);
    if (Number.isFinite(num) && num > 0) {
      saveStoredUsd(STORAGE_PERPS_AMOUNT_KEY, num);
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

  const hasMainWallet = Boolean(walletAddress.trim());
  const isStandaloneLocked =
    !hasMainWallet &&
    pipWallet.configured &&
    !pipWallet.unlocked &&
    pipWallet.phoenixKeySelfTraderExists === true;
  const canSignPerp = hasMainWallet || isOneClick;

  const knownFreeMargin = useMemo(() => {
    if (freeCollateralUsd !== null) return freeCollateralUsd;
    if (hasMainWallet && pipWallet.phoenixTraderExists === false) return 0;
    return null;
  }, [freeCollateralUsd, hasMainWallet, pipWallet.phoenixTraderExists]);

  const insufficientFunds = useMemo(
    () => validAmountUsd && hasInsufficientFunds(parsedAmountUsd, knownFreeMargin),
    [validAmountUsd, parsedAmountUsd, knownFreeMargin],
  );

  // If the account is funded (e.g. $15 free margin) and the user hasn't manually edited the
  // input yet, fit a stale/default amount ($25 / $100) into available free margin so the slider is ready.
  useEffect(() => {
    if (amountDirtyRef.current || amountFocused) return;
    const fitted = fitUntouchedAmountToBalance(parsedAmountUsd, knownFreeMargin);
    if (fitted !== null) {
      setAmountText(formatIntentAmount(fitted));
    }
  }, [parsedAmountUsd, knownFreeMargin, amountFocused]);

  useEffect(() => {
    setAttemptedInsufficient(false);
  }, [amountText, symbol, isLong, knownFreeMargin, insufficientFunds]);

  const validationError = useMemo(() => {
    if (!validAmountUsd) return "Enter a USD margin amount.";
    if (markPrice <= 0) return null;
    if (!computedSize) return "Below minimum lot size.";
    return null;
  }, [validAmountUsd, markPrice, computedSize]);

  const executePerpOrder = async () => {
    if (!canSignPerp || submitting || validationError || !computedSize) return;
    if (insufficientFunds) {
      setAttemptedInsufficient(true);
      return;
    }
    setOpenMenu(null);
    setSubmitting(true);
    setReceipt({
      status: "pending",
      title: "Placing order…",
      subtitle: isOneClick ? "Signing via 1-Click key" : "Confirm in your browser wallet",
    });

    try {
      const res = (await onSendMessage({
        type: "PHOENIX_EXECUTE_PIP_ORDER",
        order: {
          symbol,
          isLong,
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
            title: isLong ? `Long ${symbol} open` : `Short ${symbol} open`,
            subtitle: `${computedSize.sizeBase} ${symbol} (~${formatPrice(computedSize.notionalUsd)})`,
            signature: ex.signature,
            routeLabel:
              ex.route === "option2_local" ? "⚡ Executed with 1-Click" : "Signed via Wallet",
          });
          void loadPhoenixCollateral();
        } else {
          setReceipt({ status: "failed", title: "Order not placed", subtitle: ex.message });
          void loadPhoenixCollateral();
        }
      } else {
        setReceipt({
          status: "failed",
          title: "Order not placed",
          subtitle: res && !res.ok ? res.error : "Could not reach execution service.",
        });
        void loadPhoenixCollateral();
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

  if (receipt) {
    const failed = receipt.status === "failed";
    const pending = receipt.status === "pending";
    const statusIcon = pending ? (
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
    );

    return (
      <SpringReceiptCard status={receipt.status} icon={statusIcon}>
        <div style={{ fontSize: 16, fontWeight: 700 }}>{receipt.title}</div>
        {receipt.subtitle && (
          <div style={{ fontSize: 12, color: "#A5AEBB", lineHeight: 1.45, maxWidth: 310 }}>
            {receipt.subtitle}
          </div>
        )}
        {receipt.routeLabel && (
          <div style={{ fontSize: 11, color: "#64D9E7", fontWeight: 600 }}>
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
      </SpringReceiptCard>
    );
  }

  const sideColor = isLong ? "#C4F564" : "#FF766B";
  const notionalLabel = computedSize ? formatCompactNotional(computedSize.notionalUsd) : "";
  const slideLabel = canSignPerp
    ? `Slide to ${isLong ? "Long" : "Short"} ${symbol}${notionalLabel ? ` · ${notionalLabel}` : ""}`
    : isStandaloneLocked
      ? "Unlock Passkey to trade"
      : "Connect wallet to trade";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, position: "relative" }}>
      {/* 1. Liquid Glass Perps Intent Composer Card */}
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
          <span>Open</span>
          <span>a</span>

          {/* Side Token */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpenMenu(null);
              setIsLong((v) => !v);
            }}
            title="Click to flip direction"
            className={`cal-lg-token ${isLong ? "cal-lg-token--lime" : "cal-lg-token--coral"}`}
          >
            {isLong ? "long" : "short"}
            <ChevronDown size={13} />
          </button>

          <span>on</span>

          {/* Market Token */}
          <div
            ref={openMenu === "market" ? activeMenuWrapRef : undefined}
            style={{ position: "relative", display: "inline-flex" }}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setOpenMenu((prev) => (prev === "market" ? null : "market"));
              }}
              title="Switch perpetual market"
              className="cal-lg-token"
              style={{ color: "#F5F7FA" }}
            >
              <AssetIcon symbol={symbol} size={17} />
              <span>{symbol}</span>
              <ChevronDown size={13} color="#8B93A1" />
            </button>

            {openMenu === "market" && (
              <ClampedPopover
                className="cal-lg-popover cal-scroll"
                style={{
                  position: "absolute",
                  top: "calc(100% + 6px)",
                  left: 0,
                  zIndex: 40,
                  width: 204,
                  maxHeight: 205,
                  display: "flex",
                  flexDirection: "column",
                  gap: 2,
                }}
              >
                {marketOptions.map((m) => {
                  const selected = normalizeBaseSymbol(m) === normalizeBaseSymbol(symbol);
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
              </ClampedPopover>
            )}
          </div>

          <span>via</span>

          {/* Extensible Perps Venue Token */}
          <div
            ref={openMenu === "venue" ? activeMenuWrapRef : undefined}
            style={{ position: "relative", display: "inline-flex" }}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setOpenMenu((prev) => (prev === "venue" ? null : "venue"));
              }}
              title="Select perpetuals venue"
              className="cal-lg-token"
              style={{ fontSize: 17, fontWeight: 600 }}
            >
              <PerpVenueIcon venueId={activeVenue.id} size={15} />
              <span>{activeVenue.shortLabel}</span>
              <ChevronDown size={13} color="#8B93A1" />
            </button>

            {openMenu === "venue" && (
              <ClampedPopover
                className="cal-lg-popover"
                style={{
                  position: "absolute",
                  top: "calc(100% + 6px)",
                  left: 0,
                  zIndex: 40,
                  minWidth: 184,
                  display: "flex",
                  flexDirection: "column",
                  gap: 2,
                }}
              >
                {PERP_VENUES.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={!opt.enabled}
                    onClick={() => {
                      setVenue(opt.id);
                      setOpenMenu(null);
                    }}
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
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                      <PerpVenueIcon venueId={opt.id} size={13} />
                      <span>{opt.fullLabel}</span>
                    </span>
                    {venue === opt.id && <Check size={13} color="#C4F564" />}
                  </button>
                ))}
                <div
                  style={{
                    marginTop: 2,
                    padding: "6px 9px 3px",
                    borderTop: "1px solid rgba(255,255,255,0.08)",
                    fontSize: 10.5,
                    color: "#7C8594",
                    fontWeight: 500,
                  }}
                >
                  More perp venues coming soon
                </div>
              </ClampedPopover>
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
                aria-label="Margin amount in USD"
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

          <span>at</span>

          {/* Leverage Token */}
          <div
            ref={openMenu === "leverage" ? activeMenuWrapRef : undefined}
            style={{ position: "relative", display: "inline-flex" }}
          >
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
              <ClampedPopover
                className="cal-lg-popover cal-scroll"
                style={{
                  position: "absolute",
                  top: "calc(100% + 6px)",
                  left: 0,
                  zIndex: 40,
                  minWidth: 92,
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
              </ClampedPopover>
            )}
          </div>

          <span>leverage</span>
        </div>

        {/* Compact Sizing Chips + 1-Line Perp Estimate */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "6px 8px",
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
              marginLeft: "auto",
              whiteSpace: "nowrap",
            }}
          >
            {computedSize ? (
              <>
                <span>
                  <AnimatedNumber
                    value={Number(computedSize.sizeBase)}
                    format={(n) => n.toFixed(sizeDecimals)}
                  />{" "}
                  {symbol}
                </span>
                {estLiqPrice && (
                  <>
                    {" · Liq "}
                    <strong style={{ color: "#D6DCE6" }}>
                      <AnimatedNumber value={estLiqPrice} format={formatPrice} />
                    </strong>
                  </>
                )}
              </>
            ) : markPrice <= 0 && validAmountUsd ? (
              <span
                className="cal-shimmer cal-shimmer--soft"
                aria-hidden="true"
                style={{ width: 108, height: 12, borderRadius: 4, verticalAlign: "middle" }}
              />
            ) : (
              "—"
            )}
          </div>
        </div>
      </div>

      {/* Inline Validation Hint:
        - When unfunded ($0), stay quiet until the user tries to slide.
        - When funded (> $0) and the user explicitly enters an amount above free margin, show why it's disabled + 1-click Use max. */}
      {(validationError ||
        (insufficientFunds &&
          (attemptedInsufficient || (knownFreeMargin !== null && knownFreeMargin > 0)))) && (
        <div
          style={{
            fontSize: 11,
            color: insufficientFunds ? "#FF766B" : "#F5B942",
            textAlign: "center",
            marginTop: -4,
            marginBottom: -4,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            flexWrap: "wrap",
          }}
        >
          <span>
            {validationError ??
              (knownFreeMargin !== null && knownFreeMargin > 0
                ? `Amount exceeds ${formatUsdBalance(knownFreeMargin)} free margin on ${activeVenue.shortLabel}.`
                : `Insufficient funds (${formatUsdBalance(knownFreeMargin ?? 0)} free margin on ${activeVenue.shortLabel}).`)}
          </span>
          {!validationError && insufficientFunds && knownFreeMargin !== null && knownFreeMargin > 0 && (
            <button
              type="button"
              className="cal-btn-ghost"
              style={{
                padding: 0,
                fontSize: 11,
                fontWeight: 600,
                color: "#C4F564",
                textDecoration: "underline",
                cursor: "pointer",
              }}
              onClick={() => updateAmount(Number((knownFreeMargin * 0.98).toFixed(2)))}
            >
              Use max
            </button>
          )}
        </div>
      )}

      {/* 2. Liquid Glass Slide-to-Confirm (disabled when wallet is disconnected or funds are insufficient) */}
      <SlideToConfirm
        label={slideLabel}
        tint={sideColor}
        onTint={isLong ? "#070A06" : "#FFFFFF"}
        enabled={
          canSignPerp &&
          !validationError &&
          markPrice > 0 &&
          Boolean(computedSize) &&
          !insufficientFunds &&
          !submitting
        }
        working={submitting}
        onConfirm={() => void executePerpOrder()}
        onDisabledAttempt={() => {
          if (insufficientFunds) setAttemptedInsufficient(true);
        }}
      />

      {/* 3. Ultra-Minimal Perpetuals Footer (Zero Jupiter references) */}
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
        <span className="cal-tabular">
          {knownFreeMargin !== null
            ? `Free margin ${formatUsdBalance(knownFreeMargin)}`
            : `${activeVenue.shortLabel} · Market`}
        </span>

        {onOpenPhoenixPro && (
          <button
            type="button"
            className="cal-btn-ghost"
            onClick={() => onOpenPhoenixPro(symbol)}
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
            <span>{activeVenue.proLabel}</span>
            <ExternalLink size={11} />
          </button>
        )}
      </div>
    </div>
  );
};
