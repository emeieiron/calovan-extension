import React, { useMemo } from "react";
import { formatPrice } from "../shared/identicon";
import { TIMEFRAME_LABELS, type ChartTimeframe, type PhoenixCandle } from "../shared/roomTypes";
import type { PhoenixOrderBook } from "../venues/phoenix/phoenixMarketStream";
import { AssetIcon } from "./AssetIcon";
import { KLineCandlestickCanvas } from "./KLineCandlestickCanvas";

const PERPS_CHART_TIMEFRAMES: readonly ChartTimeframe[] = [
  "ONE_MINUTE",
  "FIVE_MINUTES",
  "FIFTEEN_MINUTES",
  "ONE_HOUR",
  "FOUR_HOURS",
];

function formatBookSize(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return "0";
  if (size >= 10_000) return `${(size / 1_000).toFixed(1)}K`;
  if (size >= 100) return size.toFixed(1);
  if (size >= 1) return size.toFixed(2);
  return size.toFixed(3);
}

function inferBookPriceDecimals(prices: number[]): number {
  let maxObserved = 0;
  let refPrice = 0;
  for (const p of prices) {
    if (!Number.isFinite(p) || p <= 0) continue;
    if (refPrice === 0) refPrice = p;
    const str = p.toFixed(6).replace(/0+$/, "");
    const dot = str.indexOf(".");
    if (dot >= 0) {
      maxObserved = Math.max(maxObserved, str.length - dot - 1);
    }
  }
  if (refPrice >= 10_000) return Math.min(1, maxObserved);
  if (refPrice >= 1_000) return Math.min(2, Math.max(1, maxObserved));
  if (refPrice >= 100) return Math.min(2, Math.max(2, maxObserved));
  if (refPrice >= 1) return Math.min(4, Math.max(2, maxObserved));
  return Math.min(5, Math.max(4, maxObserved));
}

function formatBookPrice(price: number, decimals: number): string {
  if (!Number.isFinite(price) || price <= 0) return "—";
  return price.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

interface PerpsChartCardProps {
  symbol: string;
  marketOptions: string[];
  candles: PhoenixCandle[];
  loadingCandles: boolean;
  markPrice: number;
  timeframe: ChartTimeframe;
  height?: number;
  onSelectSymbol: (nextSymbol: string) => void;
  onChangeTimeframe: (tf: ChartTimeframe) => void;
}

/**
 * Interactive Phoenix Perps OHLC Candlestick chart rendered when Side Panel / PiP has
 * comfortable width (>= 500px), turning empty vertical/horizontal space into a real trading view.
 */
export const PerpsChartCard: React.FC<PerpsChartCardProps> = ({
  symbol,
  marketOptions,
  candles,
  loadingCandles,
  markPrice,
  timeframe,
  height = 190,
  onSelectSymbol,
  onChangeTimeframe,
}) => {
  return (
    <div
      className="cal-lg-card"
      style={{
        padding: "9px 11px 10px",
        display: "flex",
        flexDirection: "column",
        gap: 8,
      }}
    >
      {/* Quick Market Pills (left) + Timeframe Switcher (right) */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 4,
            overflowX: "auto",
            scrollbarWidth: "none",
            minWidth: 0,
            flex: 1,
            paddingRight: 16,
            WebkitMaskImage:
              "linear-gradient(to right, #000 0%, #000 calc(100% - 22px), transparent 100%)",
            maskImage:
              "linear-gradient(to right, #000 0%, #000 calc(100% - 22px), transparent 100%)",
          }}
        >
          {(() => {
            // Keep selected market visible first if it's beyond index 3 so it never hides behind the scroll fade
            const idx = marketOptions.findIndex((m) => m.toUpperCase() === symbol.toUpperCase());
            const ordered =
              idx >= 3
                ? [marketOptions[idx], ...marketOptions.filter((_, i) => i !== idx)]
                : marketOptions;
            return ordered.slice(0, 10).map((mkt) => {
              const active = mkt.toUpperCase() === symbol.toUpperCase();
              return (
                <button
                  key={mkt}
                  type="button"
                  className={`cal-lg-chip ${active ? "cal-lg-chip--lime" : ""}`}
                  style={{
                    height: 24,
                    padding: "0 7px 0 5px",
                    fontSize: 10.5,
                    flexShrink: 0,
                    gap: 4,
                  }}
                  onClick={() => onSelectSymbol(mkt)}
                >
                  <AssetIcon symbol={mkt} size={13} />
                  <span>{mkt}</span>
                </button>
              );
            });
          })()}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
          {PERPS_CHART_TIMEFRAMES.map((tf) => {
            const active = tf === timeframe;
            return (
              <button
                key={tf}
                type="button"
                className="cal-tabular"
                onClick={() => onChangeTimeframe(tf)}
                style={{
                  height: 22,
                  padding: "0 6px",
                  borderRadius: 6,
                  border: active ? "1px solid rgba(255,255,255,0.22)" : "1px solid transparent",
                  background: active ? "rgba(255,255,255,0.08)" : "transparent",
                  color: active ? "#FFFFFF" : "#7C8594",
                  fontSize: 10,
                  fontWeight: active ? 700 : 600,
                }}
              >
                {TIMEFRAME_LABELS[tf]}
              </button>
            );
          })}
        </div>
      </div>

      {/* Interactive KLineCharts HTML5 Canvas with Scrollback & Historical Pagination */}
      <KLineCandlestickCanvas
        symbol={symbol}
        timeframe={timeframe}
        candles={candles}
        loadingCandles={loadingCandles}
        markPrice={markPrice}
        height={height}
      />
    </div>
  );
};

interface PerpsOrderBookCardProps {
  symbol: string;
  book: PhoenixOrderBook | null;
  markPrice: number;
  connected: boolean;
  layout?: "vertical" | "split";
}

/**
 * Compact live Phoenix L2 Order Book rendered beside IntentTradePanel (medium-wide)
 * or horizontally below the Perps chart (desktop-wide).
 */
export const PerpsOrderBookCard: React.FC<PerpsOrderBookCardProps> = ({
  symbol,
  book,
  markPrice,
  connected,
  layout = "vertical",
}) => {
  const depthCount = layout === "split" ? 8 : 6;
  const rowHeight = layout === "split" ? 26 : 24;
  const asks = (book?.asks ?? []).slice(0, depthCount);
  const bids = (book?.bids ?? []).slice(0, depthCount);
  const loadingBook = asks.length === 0 && bids.length === 0;

  const priceDecimals = useMemo(
    () => inferBookPriceDecimals([...bids.map((b) => b.price), ...asks.map((a) => a.price)]),
    [bids, asks],
  );

  const maxSize = useMemo(() => {
    let max = 0;
    for (const r of asks) if (r.size > max) max = r.size;
    for (const r of bids) if (r.size > max) max = r.size;
    return max || 1;
  }, [asks, bids]);

  const displayAsks = layout === "vertical" ? [...asks].reverse() : asks;
  const midPrice = book?.midPrice ?? (markPrice > 0 ? markPrice : null);

  const renderRow = (price: number, size: number, side: "ask" | "bid", key: string) => {
    const pct = Math.max(8, Math.min(100, Math.round((size / maxSize) * 100)));
    return (
      <div
        key={key}
        className="cal-tabular"
        style={{
          position: "relative",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          height: rowHeight,
          padding: "0 7px",
          borderRadius: 5,
          overflow: "hidden",
          fontSize: 11,
        }}
      >
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            right: 0,
            width: `${pct}%`,
            background: side === "ask" ? "rgba(255, 118, 107, 0.13)" : "rgba(196, 245, 100, 0.12)",
            pointerEvents: "none",
          }}
        />
        <span
          style={{
            position: "relative",
            fontWeight: 600,
            color: side === "ask" ? "#FF766B" : "#C4F564",
          }}
        >
          {formatBookPrice(price, priceDecimals)}
        </span>
        <span style={{ position: "relative", color: "#C2C9D4", fontWeight: 500 }}>
          {formatBookSize(size)}
        </span>
      </div>
    );
  };

  const renderSkeletonRows = (side: "ask" | "bid", count: number) =>
    Array.from({ length: count }).map((_, idx) => (
      <div
        key={`${side}-sk-${idx}`}
        aria-hidden="true"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          height: rowHeight,
          padding: "0 7px",
        }}
      >
        <span
          className={`cal-shimmer ${side === "ask" ? "cal-shimmer--coral" : "cal-shimmer--lime"}`}
          style={{ width: 54, height: 10, borderRadius: 4 }}
        />
        <span
          className="cal-shimmer cal-shimmer--soft"
          style={{ width: 36 + (idx % 3) * 8, height: 10, borderRadius: 4 }}
        />
      </div>
    ));

  return (
    <div
      className="cal-lg-card"
      style={{
        padding: layout === "split" ? "11px 12px 11px" : "10px 10px 10px",
        display: "flex",
        flexDirection: "column",
        gap: 7,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
          padding: "0 2px",
        }}
      >
        <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.07em", color: "#8B93A1" }}>
          ORDER BOOK
        </span>
        {book?.spreadBps !== null && book?.spreadBps !== undefined ? (
          <span className="cal-tabular" style={{ fontSize: 10, color: "#7C8594" }}>
            {book.spreadBps.toFixed(1)} bps
          </span>
        ) : (
          <span
            className="cal-shimmer cal-shimmer--soft"
            aria-hidden="true"
            style={{ width: 38, height: 9, borderRadius: 4 }}
          />
        )}
      </div>

      {layout === "split" ? (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: 10,
            minHeight: depthCount * (rowHeight + 3) + 20,
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                padding: "0 7px 3px",
                fontSize: 9.5,
                color: "#6E7582",
              }}
            >
              <span>Bid</span>
              <span>Size ({symbol})</span>
            </div>
            {loadingBook
              ? renderSkeletonRows("bid", depthCount)
              : bids.map((b, i) => renderRow(b.price, b.size, "bid", `b-${i}`))}
          </div>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 3,
              paddingLeft: 10,
              borderLeft: "1px solid rgba(255,255,255,0.06)",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                padding: "0 7px 3px",
                fontSize: 9.5,
                color: "#6E7582",
              }}
            >
              <span>Ask</span>
              <span>Size ({symbol})</span>
            </div>
            {loadingBook
              ? renderSkeletonRows("ask", depthCount)
              : displayAsks.map((a, i) => renderRow(a.price, a.size, "ask", `a-${i}`))}
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              padding: "0 7px 2px",
              fontSize: 9.5,
              color: "#6E7582",
            }}
          >
            <span>Price</span>
            <span>Size ({symbol})</span>
          </div>

          {loadingBook
            ? renderSkeletonRows("ask", depthCount)
            : displayAsks.map((a, i) => renderRow(a.price, a.size, "ask", `a-${i}`))}

          {/* Mid Price Divider */}
          <div
            className="cal-tabular"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "6px 7px",
              margin: "3px 0",
              borderTop: "1px solid rgba(255,255,255,0.07)",
              borderBottom: "1px solid rgba(255,255,255,0.07)",
            }}
          >
            {midPrice ? (
              <span style={{ fontSize: 12.5, fontWeight: 700, color: "#F5F7FA" }}>
                {formatPrice(midPrice)}
              </span>
            ) : (
              <span
                className="cal-shimmer"
                aria-hidden="true"
                style={{ width: 58, height: 13, borderRadius: 4 }}
              />
            )}
            <span
              className={connected ? "cal-dot-live" : "cal-dot-offline"}
              style={{ width: 5, height: 5 }}
            />
          </div>

          {loadingBook
            ? renderSkeletonRows("bid", depthCount)
            : bids.map((b, i) => renderRow(b.price, b.size, "bid", `b-${i}`))}
        </div>
      )}
    </div>
  );
};
