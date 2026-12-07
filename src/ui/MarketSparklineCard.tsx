import React, { useMemo } from "react";
import { lookupAssetMetadata, useAssetCatalog } from "../shared/assetCatalog";
import { formatPrice, formatSignedPercent } from "../shared/identicon";
import type { PhoenixCandle } from "../shared/roomTypes";
import { AssetIcon } from "./AssetIcon";

interface MarketSparklineCardProps {
  symbol: string;
  markPrice: number;
  change24h: number | null;
  candles: PhoenixCandle[];
  connected: boolean;
}

/**
 * Compact Liquid Glass asset price & live sparkline card (matches Calovan Mobile 1:1).
 */
export const MarketSparklineCard: React.FC<MarketSparklineCardProps> = ({
  symbol,
  markPrice,
  change24h,
  candles,
  connected,
}) => {
  const catalog = useAssetCatalog();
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

  return (
    <div
      className="cal-lg-card"
      style={{
        padding: "11px 13px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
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

        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ fontSize: 14, fontWeight: 700, letterSpacing: "-0.01em" }}>
              {symbol}
            </span>
            {subtitle && (
              <span
                style={{
                  fontSize: 11,
                  color: "#8B93A1",
                  fontWeight: 500,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {subtitle}
              </span>
            )}
            <span
              className={connected ? "cal-dot-live" : "cal-dot-offline"}
              style={{ width: 5, height: 5 }}
            />
          </div>
          <div
            className="cal-tabular"
            style={{ display: "flex", alignItems: "baseline", gap: 7, marginTop: 1 }}
          >
            <span style={{ fontSize: 19, fontWeight: 700, letterSpacing: "-0.02em" }}>
              {markPrice > 0 ? formatPrice(markPrice) : "—"}
            </span>
            {change24h !== null && (
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  color: strokeColor,
                }}
              >
                {formatSignedPercent(change24h)}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Live Sparkline */}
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
          <svg width="112" height="40" viewBox="0 0 112 40" aria-hidden="true">
            <line
              x1="4"
              y1="20"
              x2="108"
              y2="20"
              stroke="rgba(255,255,255,0.14)"
              strokeDasharray="3 4"
              strokeWidth="1.5"
            />
          </svg>
        )}
      </div>
    </div>
  );
};
