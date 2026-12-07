import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { lookupAssetMetadata, useAssetCatalogState } from "../shared/assetCatalog";
import { formatPrice, formatSignedPercent } from "../shared/identicon";
import { normalizeBaseSymbol } from "../shared/roomReducer";
import type { PhoenixCandle } from "../shared/roomTypes";
import type { PhoenixMarketMeta } from "../venues/phoenix/phoenixApi";
import type { PhoenixMarketStats, PhoenixOrderBook } from "../venues/phoenix/phoenixMarketStream";
import { AssetIcon } from "./AssetIcon";
import { ClampedPopover, useDismissOnOutside } from "./ClampedPopover";

interface MarketSparklineCardProps {
  symbol: string;
  markPrice: number;
  change24h: number | null;
  candles: PhoenixCandle[];
  connected: boolean;
  loading?: boolean;
  stats?: PhoenixMarketStats | null;
  book?: PhoenixOrderBook | null;
  wide?: boolean;
  markets?: PhoenixMarketMeta[];
  marketOptions?: string[];
  onSelectSymbol?: (nextSymbol: string) => void;
}

function formatCompactUsd(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return "—";
  if (val >= 1_000_000_000) return `$${(val / 1_000_000_000).toFixed(2)}B`;
  if (val >= 1_000_000) return `$${(val / 1_000_000).toFixed(val >= 100_000_000 ? 0 : 1)}M`;
  if (val >= 1_000) return `$${(val / 1_000).toFixed(val >= 100_000 ? 0 : 1)}K`;
  return `$${Math.round(val)}`;
}

/**
 * Compact Liquid Glass asset price & live sparkline card (matches Calovan Mobile 1:1).
 * In wide layouts (`wide=true`, where the full interactive chart sits below), displays
 * live Phoenix 24h volume, open interest, funding rate, and spread telemetry instead of empty space.
 */
export const MarketSparklineCard: React.FC<MarketSparklineCardProps> = ({
  symbol,
  markPrice,
  change24h,
  candles,
  connected,
  loading = false,
  stats = null,
  book = null,
  wide = false,
  markets = [],
  marketOptions = [],
  onSelectSymbol,
}) => {
  const { assets: catalog, loading: catalogLoading } = useAssetCatalogState();
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const pickerWrapRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const canPickMarket = Boolean(onSelectSymbol && marketOptions.length > 0);
  const closeMenu = () => {
    setMenuOpen(false);
    setSearchQuery("");
  };
  useDismissOnOutside(menuOpen, pickerWrapRef, closeMenu);

  useEffect(() => {
    if (!menuOpen) return;
    const id = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(id);
  }, [menuOpen]);

  const maxLevBySymbol = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of markets) {
      const sym = normalizeBaseSymbol(m.symbol);
      if (sym && Number.isFinite(m.maxLeverage) && m.maxLeverage > 0) {
        map.set(sym, Math.round(m.maxLeverage));
      }
    }
    return map;
  }, [markets]);

  const filteredMarkets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return marketOptions;
    return marketOptions.filter((m) => {
      if (m.toLowerCase().includes(q)) return true;
      const assetMeta = lookupAssetMetadata(catalog, m);
      return Boolean(assetMeta?.name && assetMeta.name.toLowerCase().includes(q));
    });
  }, [marketOptions, searchQuery, catalog]);

  const meta = lookupAssetMetadata(catalog, symbol);
  const subtitle =
    meta?.name && meta.name.toUpperCase() !== symbol.toUpperCase() ? meta.name : null;

  const isPositive = (change24h ?? 0) >= 0;
  const strokeColor = isPositive ? "#C4F564" : "#FF766B";

  const spark = useMemo(() => {
    const closes = candles
      .slice(-36)
      .map((c) => c.close)
      .filter((v) => Number.isFinite(v) && v > 0);
    if (closes.length < 2) return null;

    const min = Math.min(...closes);
    const max = Math.max(...closes);
    const span = max - min || Math.max(min * 0.002, 1e-6);
    const w = 112;
    const h = 40;
    const padY = 5;

    const coords = closes.map((val, idx) => {
      const x = 2 + (idx / (closes.length - 1)) * (w - 6);
      const y = padY + (1 - (val - min) / span) * (h - padY * 2);
      return { x, y };
    });

    const line = coords
      .map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
      .join(" ");
    const last = coords[coords.length - 1];
    const first = coords[0];
    const area = `${line} L${last.x.toFixed(1)} ${h} L${first.x.toFixed(1)} ${h} Z`;
    return { line, area, last, w, h };
  }, [candles]);

  const gradId = `cal-spark-${symbol.replace(/[^a-zA-Z0-9]/g, "")}`;

  const assetIdentityContent = (
    <>
      <div
        style={{
          width: 34,
          height: 34,
          borderRadius: 12,
          background: "rgba(255, 255, 255, 0.06)",
          border: "1px solid rgba(255, 255, 255, 0.12)",
          boxShadow: "inset 0 1px 0 rgba(255, 255, 255, 0.16)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
      >
        <AssetIcon symbol={symbol} size={20} />
      </div>

      <div style={{ minWidth: 0, flexShrink: 0, textAlign: "left" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 5, whiteSpace: "nowrap" }}>
          <span style={{ fontSize: 14, fontWeight: 700, letterSpacing: "-0.01em" }}>
            {symbol}
          </span>
          {canPickMarket && (
            <ChevronDown
              size={13}
              color="#8B93A1"
              style={{
                flexShrink: 0,
                transform: menuOpen ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 160ms ease",
              }}
            />
          )}
          {subtitle ? (
            <span
              style={{
                fontSize: 11,
                color: "#8B93A1",
                fontWeight: 500,
                maxWidth: 105,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {subtitle}
            </span>
          ) : catalogLoading ? (
            <span
              className="cal-shimmer cal-shimmer--soft"
              aria-hidden="true"
              style={{ width: 44, height: 10, borderRadius: 4, flexShrink: 0 }}
            />
          ) : null}
          <span
            className={connected ? "cal-dot-live" : "cal-dot-offline"}
            style={{ width: 5, height: 5 }}
          />
        </div>
        <div
          className="cal-tabular"
          style={{
            display: "flex",
            alignItems: markPrice > 0 ? "baseline" : "center",
            gap: 7,
            marginTop: 1,
            minHeight: 24,
            whiteSpace: "nowrap",
          }}
        >
          {markPrice > 0 ? (
            <>
              <span style={{ fontSize: 19, fontWeight: 700, letterSpacing: "-0.02em" }}>
                {formatPrice(markPrice)}
              </span>
              {change24h !== null ? (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: strokeColor,
                  }}
                >
                  {formatSignedPercent(change24h)}
                </span>
              ) : loading ? (
                <span
                  className="cal-shimmer cal-shimmer--soft"
                  aria-hidden="true"
                  style={{ width: 42, height: 11, borderRadius: 4 }}
                />
              ) : null}
            </>
          ) : (
            <>
              <span
                className="cal-shimmer"
                aria-hidden="true"
                style={{ width: 76, height: 19, borderRadius: 6 }}
              />
              <span
                className="cal-shimmer cal-shimmer--soft"
                aria-hidden="true"
                style={{ width: 42, height: 11, borderRadius: 4 }}
              />
            </>
          )}
        </div>
      </div>
    </>
  );

  return (
    <div
      className="cal-lg-card"
      style={{
        padding: "11px 13px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: wide ? "wrap" : "nowrap",
        gap: wide ? "8px 14px" : 10,
        zIndex: menuOpen ? 35 : undefined,
      }}
    >
      <div
        ref={pickerWrapRef}
        style={{ position: "relative", display: "flex", alignItems: "center", minWidth: 0, flexShrink: 0 }}
      >
        {canPickMarket ? (
          <button
            type="button"
            className={`cal-market-picker-trigger${menuOpen ? " is-open" : ""}`}
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            title="Switch perpetual market"
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((prev) => {
                if (prev) setSearchQuery("");
                return !prev;
              });
            }}
          >
            {assetIdentityContent}
          </button>
        ) : (
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flexShrink: 0 }}>
            {assetIdentityContent}
          </div>
        )}

        {canPickMarket && menuOpen && (
          <ClampedPopover
            role="listbox"
            className="cal-lg-popover"
            style={{
              position: "absolute",
              top: "calc(100% + 8px)",
              left: -8,
              zIndex: 50,
              width: 228,
              display: "flex",
              flexDirection: "column",
              gap: 4,
            }}
          >
            {marketOptions.length > 6 && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "5px 8px",
                  borderRadius: 9,
                  background: "rgba(255,255,255,0.05)",
                  border: "1px solid rgba(255,255,255,0.09)",
                }}
              >
                <Search size={12} color="#7C8594" style={{ flexShrink: 0 }} />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && filteredMarkets.length > 0) {
                      e.preventDefault();
                      onSelectSymbol?.(filteredMarkets[0]);
                      closeMenu();
                    }
                  }}
                  placeholder="Search markets…"
                  aria-label="Search perpetual markets"
                  style={{
                    width: "100%",
                    background: "transparent",
                    border: "none",
                    outline: "none",
                    color: "#F5F7FA",
                    fontSize: 11.5,
                    fontWeight: 500,
                    padding: 0,
                  }}
                />
              </div>
            )}

            <div
              className="cal-scroll"
              style={{
                maxHeight: 224,
                display: "flex",
                flexDirection: "column",
                gap: 2,
              }}
            >
              {filteredMarkets.length === 0 ? (
                <div
                  style={{
                    padding: "10px 8px",
                    fontSize: 11.5,
                    color: "#7C8594",
                    textAlign: "center",
                  }}
                >
                  No markets match “{searchQuery.trim()}”
                </div>
              ) : (
                filteredMarkets.map((m) => {
                  const normM = normalizeBaseSymbol(m);
                  const selected = normM === normalizeBaseSymbol(symbol);
                  const itemMeta = lookupAssetMetadata(catalog, m);
                  const itemSubtitle =
                    itemMeta?.name && itemMeta.name.toUpperCase() !== m.toUpperCase()
                      ? itemMeta.name
                      : null;
                  const maxLev = maxLevBySymbol.get(normM);
                  return (
                    <button
                      key={m}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        onSelectSymbol?.(m);
                        closeMenu();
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
                        {itemSubtitle && (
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
                            {itemSubtitle}
                          </span>
                        )}
                      </span>
                      <span
                        className="cal-tabular"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 5,
                          flexShrink: 0,
                        }}
                      >
                        {maxLev ? (
                          <span style={{ fontSize: 10, color: "#6E7582", fontWeight: 600 }}>
                            {maxLev}×
                          </span>
                        ) : null}
                        {selected && <Check size={13} color="#C4F564" />}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </ClampedPopover>
        )}
      </div>

      {/* Live Telemetry Strip (Wide) or Live Sparkline (Compact) */}
      {wide ? (
        <div
          className="cal-tabular"
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px 16px",
            flexWrap: "wrap",
            justifyContent: "flex-end",
            marginLeft: "auto",
            minWidth: 0,
          }}
        >
          {[
            {
              label: "24h Vol",
              value: stats && stats.dayVolumeUsd > 0 ? formatCompactUsd(stats.dayVolumeUsd) : null,
              color: "#E6ECF5",
            },
            {
              label: "Open Int.",
              value:
                stats && stats.openInterest > 0
                  ? formatCompactUsd(stats.openInterest * (markPrice || stats.markPrice || 1))
                  : null,
              color: "#E6ECF5",
            },
            {
              label: "1h Funding",
              value:
                stats?.fundingRate1hPercent !== null && stats?.fundingRate1hPercent !== undefined
                  ? `${stats.fundingRate1hPercent >= 0 ? "+" : ""}${stats.fundingRate1hPercent.toFixed(4)}%`
                  : null,
              color:
                stats?.fundingRate1hPercent !== null && stats?.fundingRate1hPercent !== undefined
                  ? stats.fundingRate1hPercent >= 0
                    ? "#C4F564"
                    : "#FF766B"
                  : "#E6ECF5",
            },
            ...(book?.spreadBps !== null && book?.spreadBps !== undefined
              ? [
                  {
                    label: "Spread",
                    value: `${book.spreadBps.toFixed(1)} bps`,
                    color: "#B9C1CE",
                  },
                ]
              : []),
          ].map((metric) => (
            <div
              key={metric.label}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-end",
                gap: 2,
                flexShrink: 0,
                whiteSpace: "nowrap",
              }}
            >
              <span style={{ fontSize: 9.5, fontWeight: 600, color: "#7C8594" }}>
                {metric.label}
              </span>
              {metric.value ? (
                <span style={{ fontSize: 12, fontWeight: 700, color: metric.color }}>
                  {metric.value}
                </span>
              ) : loading || !stats ? (
                <span
                  className="cal-shimmer cal-shimmer--soft"
                  aria-hidden="true"
                  style={{ width: 46, height: 12, borderRadius: 4 }}
                />
              ) : (
                <span style={{ fontSize: 12, fontWeight: 600, color: "#6E7582" }}>—</span>
              )}
            </div>
          ))}
        </div>
      ) : (
      <div style={{ width: 112, height: 40, flexShrink: 0, display: "flex", alignItems: "center" }}>
        {spark ? (
          <svg
            width={spark.w}
            height={spark.h}
            viewBox={`0 0 ${spark.w} ${spark.h}`}
            style={{ overflow: "visible" }}
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={strokeColor} stopOpacity="0.32" />
                <stop offset="100%" stopColor={strokeColor} stopOpacity="0" />
              </linearGradient>
            </defs>
            <path d={spark.area} fill={`url(#${gradId})`} />
            <path
              d={spark.line}
              fill="none"
              stroke={strokeColor}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle
              cx={spark.last.x}
              cy={spark.last.y}
              r="3"
              fill={strokeColor}
              style={{ filter: `drop-shadow(0 0 5px ${strokeColor})` }}
            />
          </svg>
        ) : (
          <div
            aria-hidden="true"
            style={{
              position: "relative",
              width: 112,
              height: 40,
              overflow: "hidden",
              borderRadius: 6,
            }}
          >
            <div
              className="cal-shimmer"
              style={{
                position: "absolute",
                inset: 0,
                clipPath:
                  "polygon(0% 70%, 12% 56%, 22% 64%, 35% 44%, 47% 52%, 60% 32%, 74% 46%, 86% 24%, 97% 30%, 100% 30%, 100% 100%, 0% 100%)",
                WebkitMaskImage:
                  "linear-gradient(to bottom, rgba(0,0,0,0.92) 0%, rgba(0,0,0,0.34) 70%, transparent 100%)",
                maskImage:
                  "linear-gradient(to bottom, rgba(0,0,0,0.92) 0%, rgba(0,0,0,0.34) 70%, transparent 100%)",
              }}
            />
            <svg
              width="112"
              height="40"
              viewBox="0 0 112 40"
              style={{ position: "relative", display: "block" }}
            >
              <path
                d="M2 28 L13 22.4 L25 25.6 L39 17.6 L53 20.8 L67 12.8 L83 18.4 L96 9.6 L108 12"
                fill="none"
                stroke="rgba(255,255,255,0.16)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="108" cy="12" r="2.75" fill="rgba(255,255,255,0.22)" />
            </svg>
          </div>
        )}
      </div>
      )}
    </div>
  );
};
