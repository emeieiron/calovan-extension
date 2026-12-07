import React, { useEffect, useMemo, useRef, useState } from "react";
import { formatPrice } from "../shared/identicon";
import { buildRoomChartGeometry } from "../shared/roomChartMath";
import {
  TIMEFRAME_LABELS,
  type ChartTimeframe,
  type PhoenixCandle,
} from "../shared/roomTypes";
import type { PhoenixOrderBook } from "../venues/phoenix/phoenixMarketStream";
import { AssetIcon } from "./AssetIcon";

const PERPS_CHART_TIMEFRAMES: readonly ChartTimeframe[] = [
  "ONE_MINUTE",
  "FIVE_MINUTES",
  "FIFTEEN_MINUTES",
  "ONE_HOUR",
  "FOUR_HOURS",
];

function formatAxisPrice(price: number): string {
  if (!Number.isFinite(price) || price <= 0) return "—";
  if (price >= 10_000) return price.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (price >= 100) return price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (price >= 1) return price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 });
  return price.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 5 });
}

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
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [chartWidth, setChartWidth] = useState(500);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 120) setChartWidth(w);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const maxCandles = chartWidth >= 600 ? 78 : 58;
  const visibleCandles = useMemo(() => candles.slice(-maxCandles), [candles, maxCandles]);

  const geom = useMemo(
    () =>
      buildRoomChartGeometry({
        candles: visibleCandles,
        drawings: [],
        markPrice,
        timeframe,
        width: chartWidth,
        height,
      }),
    [visibleCandles, markPrice, timeframe, chartWidth, height],
  );

  const priceTicks = useMemo(() => {
    if (!geom) return [];
    const count = 4;
    const ticks: number[] = [];
    for (let i = 0; i < count; i++) {
      ticks.push(geom.maxPrice - ((geom.maxPrice - geom.minPrice) * i) / (count - 1));
    }
    return ticks;
  }, [geom]);

  const hoveredCandle =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < visibleCandles.length
      ? visibleCandles[hoverIdx]
      : null;

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!geom || visibleCandles.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const x = ((e.clientX - rect.left) / rect.width) * geom.width;
    if (x < geom.plotLeft || x > geom.plotRight) {
      setHoverIdx(null);
      return;
    }
    const timeMs = geom.xToTime(x);
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < visibleCandles.length; i++) {
      const dist = Math.abs(visibleCandles[i].openTimeMs - timeMs);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    setHoverIdx(bestIdx);
  };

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
            const idx = marketOptions.findIndex(
              (m) => m.toUpperCase() === symbol.toUpperCase(),
            );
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
                  style={{ height: 24, padding: "0 7px 0 5px", fontSize: 10.5, flexShrink: 0, gap: 4 }}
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

      {/* Candlestick Canvas */}
      <div
        ref={boxRef}
        style={{
          position: "relative",
          width: "100%",
          height,
          borderRadius: 11,
          background: "rgba(0, 0, 0, 0.48)",
          border: "1px solid rgba(255, 255, 255, 0.06)",
          overflow: "hidden",
        }}
      >
        {/* Hover OHLC Readout */}
        {hoveredCandle && (
          <div
            className="cal-tabular"
            style={{
              position: "absolute",
              top: 6,
              left: 8,
              zIndex: 2,
              pointerEvents: "none",
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "3px 7px",
              borderRadius: 6,
              background: "rgba(10, 11, 14, 0.85)",
              border: "1px solid rgba(255, 255, 255, 0.08)",
              fontSize: 9.5,
              color: "#9AA2B1",
            }}
          >
            <span>
              O <strong style={{ color: "#E6ECF5" }}>{formatAxisPrice(hoveredCandle.open)}</strong>
            </span>
            <span>
              H <strong style={{ color: "#C4F564" }}>{formatAxisPrice(hoveredCandle.high)}</strong>
            </span>
            <span>
              L <strong style={{ color: "#FF766B" }}>{formatAxisPrice(hoveredCandle.low)}</strong>
            </span>
            <span>
              C{" "}
              <strong
                style={{
                  color: hoveredCandle.close >= hoveredCandle.open ? "#C4F564" : "#FF766B",
                }}
              >
                {formatAxisPrice(hoveredCandle.close)}
              </strong>
            </span>
          </div>
        )}

        {!geom ? (
          <div
            role="status"
            aria-label={loadingCandles ? `Loading ${symbol} chart` : "Waiting for candles"}
            style={{
              position: "relative",
              width: "100%",
              height: "100%",
              display: "flex",
            }}
          >
            {[14, 38, 62, 86].map((topPct) => (
              <div
                key={topPct}
                aria-hidden="true"
                style={{
                  position: "absolute",
                  left: 6,
                  right: 56,
                  top: `${topPct}%`,
                  height: 1,
                  background: "rgba(255,255,255,0.045)",
                }}
              />
            ))}
            <div
              aria-hidden="true"
              style={{
                flex: 1,
                display: "flex",
                alignItems: "stretch",
                justifyContent: "space-between",
                padding: "10px 8px",
                gap: 4,
              }}
            >
              {[
                { wickTop: 56, wickH: 24, bodyTop: 62, bodyH: 12 },
                { wickTop: 48, wickH: 28, bodyTop: 54, bodyH: 15 },
                { wickTop: 50, wickH: 24, bodyTop: 56, bodyH: 12 },
                { wickTop: 44, wickH: 30, bodyTop: 50, bodyH: 17 },
                { wickTop: 38, wickH: 26, bodyTop: 44, bodyH: 14 },
                { wickTop: 42, wickH: 24, bodyTop: 48, bodyH: 13 },
                { wickTop: 48, wickH: 28, bodyTop: 54, bodyH: 15 },
                { wickTop: 52, wickH: 22, bodyTop: 58, bodyH: 11 },
                { wickTop: 42, wickH: 30, bodyTop: 48, bodyH: 18 },
                { wickTop: 34, wickH: 28, bodyTop: 40, bodyH: 16 },
                { wickTop: 28, wickH: 26, bodyTop: 34, bodyH: 14 },
                { wickTop: 32, wickH: 28, bodyTop: 38, bodyH: 15 },
                { wickTop: 36, wickH: 24, bodyTop: 42, bodyH: 12 },
                { wickTop: 26, wickH: 28, bodyTop: 32, bodyH: 16 },
                { wickTop: 22, wickH: 26, bodyTop: 28, bodyH: 15 },
                { wickTop: 26, wickH: 24, bodyTop: 32, bodyH: 13 },
                { wickTop: 30, wickH: 22, bodyTop: 35, bodyH: 12 },
                { wickTop: 22, wickH: 28, bodyTop: 28, bodyH: 16 },
                { wickTop: 18, wickH: 24, bodyTop: 24, bodyH: 14 },
                { wickTop: 24, wickH: 22, bodyTop: 29, bodyH: 12 },
                { wickTop: 28, wickH: 24, bodyTop: 33, bodyH: 13 },
                { wickTop: 22, wickH: 26, bodyTop: 28, bodyH: 14 },
                { wickTop: 18, wickH: 24, bodyTop: 24, bodyH: 13 },
                { wickTop: 22, wickH: 22, bodyTop: 27, bodyH: 11 },
              ].map((c, idx) => (
                <div key={idx} style={{ flex: 1, position: "relative", minWidth: 5 }}>
                  <span
                    className="cal-shimmer cal-shimmer--soft"
                    style={{
                      position: "absolute",
                      left: "50%",
                      transform: "translateX(-50%)",
                      top: `${c.wickTop}%`,
                      width: 1.5,
                      height: `${c.wickH}%`,
                      borderRadius: 1,
                    }}
                  />
                  <span
                    className="cal-shimmer"
                    style={{
                      position: "absolute",
                      left: "50%",
                      transform: "translateX(-50%)",
                      top: `${c.bodyTop}%`,
                      width: 6,
                      height: `${c.bodyH}%`,
                      borderRadius: 1.5,
                    }}
                  />
                </div>
              ))}
            </div>
            <div
              aria-hidden="true"
              style={{
                width: 56,
                position: "relative",
                flexShrink: 0,
                borderLeft: "1px solid rgba(255,255,255,0.04)",
              }}
            >
              {[14, 38, 62, 86].map((topPct) => (
                <span
                  key={topPct}
                  className="cal-shimmer cal-shimmer--soft"
                  style={{
                    position: "absolute",
                    left: 6,
                    top: `calc(${topPct}% - 4px)`,
                    width: 38,
                    height: 8,
                    borderRadius: 3,
                  }}
                />
              ))}
              <span
                className="cal-shimmer cal-shimmer--lime"
                style={{
                  position: "absolute",
                  left: 3,
                  top: "calc(26% - 7px)",
                  width: 48,
                  height: 14,
                  borderRadius: 4,
                }}
              />
            </div>
          </div>
        ) : (
          <svg
            width="100%"
            height={height}
            viewBox={`0 0 ${geom.width} ${geom.height}`}
            onPointerMove={handlePointerMove}
            onPointerLeave={() => setHoverIdx(null)}
            style={{ display: "block", cursor: "crosshair", userSelect: "none" }}
          >
            {/* Horizontal Price Grid + Right Axis */}
            {priceTicks.map((tick, i) => {
              const y = geom.priceToY(tick);
              return (
                <g key={i}>
                  <line
                    x1={geom.plotLeft}
                    y1={y}
                    x2={geom.plotRight}
                    y2={y}
                    stroke="rgba(255,255,255,0.05)"
                    strokeWidth={1}
                  />
                  <text
                    x={geom.plotRight + 4}
                    y={y + 3}
                    fill="#6E7582"
                    fontSize={8.5}
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {formatAxisPrice(tick)}
                  </text>
                </g>
              );
            })}

            {/* Candlesticks */}
            {visibleCandles.map((c, idx) => {
              const x = geom.timeToX(c.openTimeMs);
              const yHigh = geom.priceToY(c.high);
              const yLow = geom.priceToY(c.low);
              const yOpen = geom.priceToY(c.open);
              const yClose = geom.priceToY(c.close);
              const bull = c.close >= c.open;
              const color = bull ? "#C4F564" : "#FF766B";
              const bodyTop = Math.min(yOpen, yClose);
              const bodyH = Math.max(1.2, Math.abs(yClose - yOpen));
              const isHovered = hoverIdx === idx;
              return (
                <g key={c.openTimeMs}>
                  {isHovered && (
                    <>
                      <line
                        x1={x}
                        y1={geom.plotTop}
                        x2={x}
                        y2={geom.plotBottom}
                        stroke="rgba(255,255,255,0.16)"
                        strokeWidth={1}
                        strokeDasharray="2 2"
                      />
                      <line
                        x1={geom.plotLeft}
                        y1={yClose}
                        x2={geom.plotRight}
                        y2={yClose}
                        stroke="rgba(255,255,255,0.12)"
                        strokeWidth={1}
                        strokeDasharray="2 2"
                      />
                    </>
                  )}
                  <line
                    x1={x}
                    y1={yHigh}
                    x2={x}
                    y2={yLow}
                    stroke={color}
                    strokeWidth={1}
                    opacity={0.78}
                  />
                  <rect
                    x={x - geom.candleWidth / 2}
                    y={bodyTop}
                    width={geom.candleWidth}
                    height={bodyH}
                    rx={0.6}
                    fill={color}
                  />
                </g>
              );
            })}

            {/* Live Mark Price Line + Pill */}
            {markPrice > 0 &&
              (() => {
                const y = geom.priceToY(markPrice);
                if (y < geom.plotTop - 4 || y > geom.plotBottom + 4) return null;
                const last = visibleCandles[visibleCandles.length - 1];
                const pillColor = !last || last.close >= last.open ? "#C4F564" : "#FF766B";
                return (
                  <g pointerEvents="none">
                    <line
                      x1={geom.plotLeft}
                      y1={y}
                      x2={geom.plotRight}
                      y2={y}
                      stroke={pillColor}
                      strokeWidth={0.85}
                      strokeDasharray="2 2"
                      opacity={0.65}
                    />
                    <rect
                      x={geom.plotRight + 2}
                      y={y - 7}
                      width={50}
                      height={14}
                      rx={4}
                      fill={pillColor}
                    />
                    <text
                      x={geom.plotRight + 27}
                      y={y + 3}
                      textAnchor="middle"
                      fill="#070A06"
                      fontSize={8.5}
                      fontWeight={700}
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    >
                      {formatAxisPrice(markPrice)}
                    </text>
                  </g>
                );
              })()}
          </svg>
        )}
      </div>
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

  const renderRow = (
    price: number,
    size: number,
    side: "ask" | "bid",
    key: string,
  ) => {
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
            background:
              side === "ask" ? "rgba(255, 118, 107, 0.13)" : "rgba(196, 245, 100, 0.12)",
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
