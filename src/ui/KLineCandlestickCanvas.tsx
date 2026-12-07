import React, { useEffect, useRef, useState } from "react";
import {
  dispose,
  init,
  type Chart,
  type DeepPartial,
  type KLineData,
  type Period,
  type Styles,
} from "klinecharts";
import { ArrowRight } from "lucide-react";
import type { ChartTimeframe, PhoenixCandle } from "../shared/roomTypes";
import { fetchPhoenixCandles, inferPhoenixPricePrecision } from "../venues/phoenix/phoenixApi";

const INITIAL_HISTORY_BARS = 200;
const PAGE_HISTORY_BARS = 200;
const MIN_FULL_PAGE_FOR_MORE = 10;

const KLINE_PERIOD_MAP: Record<ChartTimeframe, Period> = {
  ONE_MINUTE: { type: "minute", span: 1 },
  FIVE_MINUTES: { type: "minute", span: 5 },
  FIFTEEN_MINUTES: { type: "minute", span: 15 },
  THIRTY_MINUTES: { type: "minute", span: 30 },
  ONE_HOUR: { type: "hour", span: 1 },
  TWO_HOURS: { type: "hour", span: 2 },
  FOUR_HOURS: { type: "hour", span: 4 },
  EIGHT_HOURS: { type: "hour", span: 8 },
  TWELVE_HOURS: { type: "hour", span: 12 },
  ONE_DAY: { type: "day", span: 1 },
  ONE_WEEK: { type: "week", span: 1 },
  ONE_MONTH: { type: "month", span: 1 },
};

export function toKLinePeriod(timeframe: ChartTimeframe): Period {
  return KLINE_PERIOD_MAP[timeframe] ?? { type: "minute", span: 5 };
}

export function toKLineData(candle: PhoenixCandle): KLineData {
  return {
    timestamp: candle.openTimeMs,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume,
  };
}

export function mergeKLineBars(primary: PhoenixCandle[], secondary: PhoenixCandle[]): KLineData[] {
  const byTs = new Map<number, KLineData>();
  for (const c of primary) {
    if (Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0) {
      byTs.set(c.openTimeMs, toKLineData(c));
    }
  }
  for (const c of secondary) {
    if (Number.isFinite(c.openTimeMs) && Number.isFinite(c.close) && c.close > 0) {
      byTs.set(c.openTimeMs, toKLineData(c));
    }
  }
  return Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export function resolveChartPricePrecision(symbol: string, referencePrice: number): number {
  if (Number.isFinite(referencePrice) && referencePrice > 0) {
    return inferPhoenixPricePrecision(referencePrice);
  }
  const upper = symbol.trim().toUpperCase();
  if (upper === "BTC") return 1;
  if (upper === "ETH" || upper === "BNB" || upper === "MSTR") return 2;
  if (upper === "DOGE") return 5;
  return 3;
}

const CALOVAN_KLINE_STYLES: DeepPartial<Styles> = {
  grid: {
    show: true,
    horizontal: {
      show: true,
      size: 1,
      color: "rgba(255, 255, 255, 0.05)",
      style: "solid",
    },
    vertical: {
      show: false,
    },
  },
  candle: {
    type: "candle_solid",
    bar: {
      compareRule: "current_open",
      upColor: "#C4F564",
      downColor: "#FF766B",
      noChangeColor: "#8B93A1",
      upBorderColor: "#C4F564",
      downBorderColor: "#FF766B",
      noChangeBorderColor: "#8B93A1",
      upWickColor: "#C4F564",
      downWickColor: "#FF766B",
      noChangeWickColor: "#8B93A1",
    },
    priceMark: {
      show: true,
      high: { show: false },
      low: { show: false },
      last: {
        show: true,
        compareRule: "current_open",
        upColor: "#C4F564",
        downColor: "#FF766B",
        noChangeColor: "#C4F564",
        line: {
          show: true,
          style: "dashed",
          dashedValue: [2, 2],
          size: 1,
        },
        text: {
          show: true,
          style: "fill",
          color: "#070A06",
          size: 9.5,
          family: "ui-monospace, SFMono-Regular, Menlo, monospace",
          weight: 700,
          paddingLeft: 5,
          paddingRight: 5,
          paddingTop: 2,
          paddingBottom: 2,
          borderRadius: 4,
        },
      },
    },
    tooltip: {
      showRule: "follow_cross",
      showType: "standard",
      offsetLeft: 6,
      offsetTop: 4,
      title: {
        show: false,
      },
      legend: {
        size: 9.5,
        family: "ui-monospace, SFMono-Regular, Menlo, monospace",
        weight: 600,
        color: "#9AA2B1",
        marginLeft: 4,
        marginTop: 2,
        marginRight: 6,
        marginBottom: 2,
        template: ({ current }) => {
          if (!current) return [];
          const bull = current.close >= current.open;
          const prec = inferPhoenixPricePrecision(current.close);
          const fmt = (n: number) => n.toFixed(prec);
          return [
            { title: "O ", value: { text: fmt(current.open), color: "#E6ECF5" } },
            { title: "H ", value: { text: fmt(current.high), color: "#C4F564" } },
            { title: "L ", value: { text: fmt(current.low), color: "#FF766B" } },
            {
              title: "C ",
              value: { text: fmt(current.close), color: bull ? "#C4F564" : "#FF766B" },
            },
          ];
        },
      },
    },
  },
  xAxis: {
    show: true,
    size: 20,
    axisLine: {
      show: true,
      color: "rgba(255, 255, 255, 0.06)",
      size: 1,
    },
    tickLine: {
      show: false,
    },
    tickText: {
      show: true,
      color: "#6E7582",
      size: 9,
      family: "ui-monospace, SFMono-Regular, Menlo, monospace",
      weight: 500,
      marginStart: 3,
      marginEnd: 4,
    },
  },
  yAxis: {
    show: true,
    size: "auto",
    axisLine: {
      show: false,
    },
    tickLine: {
      show: false,
    },
    tickText: {
      show: true,
      color: "#6E7582",
      size: 9,
      family: "ui-monospace, SFMono-Regular, Menlo, monospace",
      weight: 500,
      marginStart: 5,
      marginEnd: 6,
    },
  },
  crosshair: {
    show: true,
    horizontal: {
      show: true,
      line: {
        show: true,
        style: "dashed",
        dashedValue: [2, 2],
        size: 1,
        color: "rgba(255, 255, 255, 0.22)",
      },
      text: {
        show: true,
        style: "fill",
        color: "#E6ECF5",
        size: 9,
        family: "ui-monospace, SFMono-Regular, Menlo, monospace",
        weight: 600,
        backgroundColor: "#1B1F27",
        borderColor: "rgba(255, 255, 255, 0.14)",
        borderSize: 1,
        borderRadius: 4,
        paddingLeft: 5,
        paddingRight: 5,
        paddingTop: 2,
        paddingBottom: 2,
      },
    },
    vertical: {
      show: true,
      line: {
        show: true,
        style: "dashed",
        dashedValue: [2, 2],
        size: 1,
        color: "rgba(255, 255, 255, 0.22)",
      },
      text: {
        show: true,
        style: "fill",
        color: "#E6ECF5",
        size: 9,
        family: "ui-monospace, SFMono-Regular, Menlo, monospace",
        weight: 600,
        backgroundColor: "#1B1F27",
        borderColor: "rgba(255, 255, 255, 0.14)",
        borderSize: 1,
        borderRadius: 4,
        paddingLeft: 5,
        paddingRight: 5,
        paddingTop: 2,
        paddingBottom: 2,
      },
    },
  },
};

export interface KLineCandlestickCanvasProps {
  symbol: string;
  timeframe: ChartTimeframe;
  candles: PhoenixCandle[];
  loadingCandles: boolean;
  markPrice: number;
  height: number;
  interactive?: boolean;
  showTooltip?: boolean;
  loadHistory?: (params: {
    symbol: string;
    timeframe: ChartTimeframe;
    toMs?: number;
    limit: number;
  }) => Promise<PhoenixCandle[]>;
  onChartReady?: (chart: Chart | null) => void;
  onViewportChange?: (chart: Chart) => void;
  overlay?: React.ReactNode;
}

const SHIMMER_CANDLES = [
  { wickTop: 54, wickH: 26, bodyTop: 60, bodyH: 13 },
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
] as const;

/**
 * Interactive KLineChart v10 HTML5 Canvas candlestick chart with native drag-pan,
 * trackpad horizontal scroll, wheel zoom, automatic historical pagination (`forward`),
 * real-time bar updates, and optional synced overlay support for collaborative rooms.
 */
export const KLineCandlestickCanvas: React.FC<KLineCandlestickCanvasProps> = ({
  symbol,
  timeframe,
  candles,
  loadingCandles,
  markPrice,
  height,
  interactive = true,
  showTooltip = true,
  loadHistory,
  onChartReady,
  onViewportChange,
  overlay,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<Chart | null>(null);
  const liveBarCbRef = useRef<((bar: KLineData) => void) | null>(null);
  const loadGenRef = useRef(0);
  const mountedRef = useRef(true);
  const initializedKeyRef = useRef<string>("");

  // Keep latest props accessible inside KLineChart DataLoader callbacks without re-creating the chart
  const latestPropsRef = useRef({
    symbol,
    timeframe,
    candles,
    markPrice,
    loadHistory,
    onViewportChange,
  });
  latestPropsRef.current = {
    symbol,
    timeframe,
    candles,
    markPrice,
    loadHistory,
    onViewportChange,
  };

  const [hasBars, setHasBars] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [scrolledBack, setScrolledBack] = useState(false);
  const [yAxisWidth, setYAxisWidth] = useState(56);

  // Initialize KLineChart instance once on mount
  useEffect(() => {
    mountedRef.current = true;
    const host = containerRef.current;
    if (!host) return;

    const chart = init(host, {
      locale: "en-US",
      styles: CALOVAN_KLINE_STYLES,
      layout: {
        barSpaceLimit: { min: 2, max: 36 },
        yAxis: {
          position: "right",
          inside: false,
          scrollZoomEnabled: true,
        },
      },
      zoomAnchor: "cursor",
    });

    if (!chart) return;
    chartRef.current = chart;
    chart.setBarSpace(7);
    chart.setOffsetRightDistance(34);
    chart.setScrollEnabled(interactive);
    chart.setZoomEnabled(interactive);

    const notifyViewport = () => {
      if (!mountedRef.current) return;
      const list = chart.getDataList();
      const vr = chart.getVisibleRange();
      setScrolledBack(list.length > 0 && list.length - vr.to >= 6);
      const yBox = chart.getSize("candle_pane", "yAxis");
      if (yBox && yBox.width > 0) {
        setYAxisWidth(Math.round(yBox.width));
      }
      latestPropsRef.current.onViewportChange?.(chart);
    };

    chart.subscribeAction("onScroll", notifyViewport);
    chart.subscribeAction("onZoom", notifyViewport);
    chart.subscribeAction("onVisibleRangeChange", notifyViewport);

    const fetcher = async (params: {
      sym: string;
      tf: ChartTimeframe;
      toMs?: number;
      limit: number;
    }): Promise<PhoenixCandle[]> => {
      if (latestPropsRef.current.loadHistory) {
        return latestPropsRef.current.loadHistory({
          symbol: params.sym,
          timeframe: params.tf,
          toMs: params.toMs,
          limit: params.limit,
        });
      }
      return fetchPhoenixCandles(params.sym, params.tf, params.limit, {
        toMs: params.toMs,
        includePartial: params.toMs === undefined,
      });
    };

    const initialSym = latestPropsRef.current.symbol;
    const initialTf = latestPropsRef.current.timeframe;
    const initialRefPrice =
      latestPropsRef.current.markPrice ||
      latestPropsRef.current.candles[latestPropsRef.current.candles.length - 1]?.close ||
      0;

    initializedKeyRef.current = `${initialSym}:${initialTf}`;
    chart.setSymbol({
      ticker: initialSym,
      pricePrecision: resolveChartPricePrecision(initialSym, initialRefPrice),
      volumePrecision: 2,
    });
    chart.setPeriod(toKLinePeriod(initialTf));

    chart.setDataLoader({
      getBars: async ({ type, timestamp, callback }) => {
        const { symbol: curSym, timeframe: curTf, candles: seedCandles } = latestPropsRef.current;

        if (type === "init") {
          const gen = ++loadGenRef.current;
          try {
            const fetched = await fetcher({
              sym: curSym,
              tf: curTf,
              limit: INITIAL_HISTORY_BARS,
            });
            if (!mountedRef.current || gen !== loadGenRef.current) return;
            const seedForSameSym =
              latestPropsRef.current.symbol === curSym ? latestPropsRef.current.candles : [];
            const merged = mergeKLineBars(fetched, seedForSameSym);
            setHasBars(merged.length > 0);
            callback(merged, { forward: merged.length > 0, backward: false });
            notifyViewport();
          } catch {
            if (!mountedRef.current || gen !== loadGenRef.current) return;
            const fallback = mergeKLineBars(seedCandles, latestPropsRef.current.candles);
            setHasBars(fallback.length > 0);
            callback(fallback, { forward: fallback.length > 0, backward: false });
            notifyViewport();
          }
          return;
        }

        if (type === "forward" && typeof timestamp === "number" && Number.isFinite(timestamp)) {
          const gen = loadGenRef.current;
          setLoadingOlder(true);
          try {
            const olderRaw = await fetcher({
              sym: curSym,
              tf: curTf,
              toMs: timestamp - 1,
              limit: PAGE_HISTORY_BARS,
            });
            if (!mountedRef.current || gen !== loadGenRef.current) return;
            const older = olderRaw.filter((c) => c.openTimeMs < timestamp).map(toKLineData);
            callback(older, {
              forward: older.length >= MIN_FULL_PAGE_FOR_MORE,
              backward: false,
            });
            notifyViewport();
          } catch {
            if (!mountedRef.current || gen !== loadGenRef.current) return;
            callback([], { forward: false, backward: false });
          } finally {
            if (mountedRef.current) setLoadingOlder(false);
          }
          return;
        }

        callback([], { forward: false, backward: false });
      },
      subscribeBar: ({ callback }) => {
        liveBarCbRef.current = callback;
      },
      unsubscribeBar: () => {
        liveBarCbRef.current = null;
      },
    });

    onChartReady?.(chart);

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            chart.resize();
            notifyViewport();
          })
        : null;
    ro?.observe(host);

    return () => {
      mountedRef.current = false;
      liveBarCbRef.current = null;
      ro?.disconnect();
      onChartReady?.(null);
      chartRef.current = null;
      dispose(host);
    };
  }, []);

  // Sync interactive pan/zoom lock (disabled while a Room drawing tool is active)
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setScrollEnabled(interactive);
    chart.setZoomEnabled(interactive);
  }, [interactive]);

  // Toggle built-in OHLC crosshair tooltip (hidden if caller renders its own readout)
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setStyles({
      candle: {
        tooltip: {
          showRule: showTooltip ? "follow_cross" : "none",
        },
      },
    });
  }, [showTooltip]);

  // Resize when explicit height changes
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.resize();
    latestPropsRef.current.onViewportChange?.(chart);
  }, [height]);

  // Reload chart data cleanly when symbol or timeframe changes
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const nextKey = `${symbol}:${timeframe}`;
    if (initializedKeyRef.current === nextKey) return;
    const prevKey = initializedKeyRef.current;
    const [prevSym, prevTf] = prevKey.split(":");
    initializedKeyRef.current = nextKey;

    setHasBars(false);
    setScrolledBack(false);
    setLoadingOlder(false);
    const refPrice = markPrice || candles[candles.length - 1]?.close || 0;

    if (prevSym !== symbol) {
      chart.setSymbol({
        ticker: symbol,
        pricePrecision: resolveChartPricePrecision(symbol, refPrice),
        volumePrecision: 2,
      });
    }
    if (prevTf !== timeframe) {
      chart.setPeriod(toKLinePeriod(timeframe));
    }
  }, [symbol, timeframe, markPrice, candles]);

  // Bridge real-time candle / markPrice updates into KLineChart without resetting scrollback
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const existing = chart.getDataList();
    if (existing.length === 0 && candles.length > 0 && !hasBars) {
      // Seed arrived after an initial empty load -> reload once with seed bars
      chart.resetData();
      return;
    }

    const cb = liveBarCbRef.current;
    if (!cb || existing.length === 0) return;

    const lastLoaded = existing[existing.length - 1];
    const latestStreamCandle = candles.length > 0 ? candles[candles.length - 1] : null;

    if (latestStreamCandle && latestStreamCandle.openTimeMs >= lastLoaded.timestamp) {
      const nextClose =
        markPrice > 0 && latestStreamCandle.openTimeMs === lastLoaded.timestamp
          ? markPrice
          : latestStreamCandle.close;
      cb({
        timestamp: latestStreamCandle.openTimeMs,
        open: latestStreamCandle.open,
        high: Math.max(latestStreamCandle.high, nextClose),
        low: Math.min(latestStreamCandle.low, nextClose),
        close: nextClose,
        volume: latestStreamCandle.volume,
      });
      latestPropsRef.current.onViewportChange?.(chart);
    } else if (markPrice > 0 && Number.isFinite(markPrice) && markPrice !== lastLoaded.close) {
      cb({
        ...lastLoaded,
        high: Math.max(lastLoaded.high, markPrice),
        low: Math.min(lastLoaded.low, markPrice),
        close: markPrice,
      });
      latestPropsRef.current.onViewportChange?.(chart);
    }
  }, [candles, markPrice, hasBars]);

  const showSkeleton = !hasBars;

  return (
    <div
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
      {/* KLineCharts HTML5 Canvas Host */}
      <div
        ref={containerRef}
        data-calovan-kline-chart="true"
        style={{
          width: "100%",
          height: "100%",
          opacity: showSkeleton ? 0 : 1,
          transition: "opacity 140ms ease",
        }}
      />

      {/* Exact-Shape OHLC Shimmer Overlay while initial bars load */}
      {showSkeleton && (
        <div
          role="status"
          aria-label={loadingCandles ? `Loading ${symbol} chart` : `Waiting for ${symbol} candles`}
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            pointerEvents: "none",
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
            {SHIMMER_CANDLES.map((c, idx) => (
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
      )}

      {/* Optional Synchronized Overlay (Room Drawings & Laser Pointers) */}
      {overlay}

      {/* Non-intrusive Backfill Pill while loading older candles */}
      {loadingOlder && (
        <div
          style={{
            position: "absolute",
            top: 6,
            left: 8,
            zIndex: 4,
            pointerEvents: "none",
            padding: "2px 7px",
            borderRadius: 999,
            background: "rgba(15, 17, 22, 0.86)",
            border: "1px solid rgba(255, 255, 255, 0.1)",
            fontSize: 9.5,
            fontWeight: 600,
            color: "#9AA2B1",
          }}
        >
          Loading history…
        </div>
      )}

      {/* Jump-Back-To-Live Button whenever user pans back into history */}
      {scrolledBack && !showSkeleton && (
        <button
          type="button"
          title="Jump to latest candle"
          onClick={() => chartRef.current?.scrollToRealTime(220)}
          style={{
            position: "absolute",
            right: yAxisWidth + 8,
            bottom: 26,
            zIndex: 5,
            height: 22,
            padding: "0 8px",
            borderRadius: 999,
            border: "1px solid rgba(196, 245, 100, 0.42)",
            background: "rgba(12, 16, 12, 0.88)",
            color: "#C4F564",
            fontSize: 10,
            fontWeight: 700,
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            cursor: "pointer",
          }}
        >
          <span>Latest</span>
          <ArrowRight size={10} />
        </button>
      )}
    </div>
  );
};
