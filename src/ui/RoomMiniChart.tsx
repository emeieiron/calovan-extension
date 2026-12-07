import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlignJustify,
  Crosshair,
  Minus,
  MousePointer2,
  Ruler,
  Square,
  Target,
  Trash2,
  TrendingUp,
  Undo2,
  X,
} from "lucide-react";
import type { UiToBackgroundMessage } from "../shared/extensionMessages";
import {
  formatPrice,
  formatSignedPercent,
  roomParticipantDisplayLabel,
} from "../shared/identicon";
import {
  buildRoomChartGeometry,
  createSyncedDrawingFromGesture,
  hitTestSyncedDrawing,
  type ChartPoint,
} from "../shared/roomChartMath";
import {
  TIMEFRAME_LABELS,
  type ActiveRoomState,
  type ChartDrawTool,
  type ChartTimeframe,
  type PhoenixCandle,
  type SyncedChartDrawing,
} from "../shared/roomTypes";

interface RoomMiniChartProps {
  room: ActiveRoomState;
  candles: PhoenixCandle[];
  loadingCandles: boolean;
  markPrice: number;
  change24h: number | null;
  timeframe: ChartTimeframe;
  height?: number;
  onChangeTimeframe: (tf: ChartTimeframe) => void;
  onSendMessage: (msg: UiToBackgroundMessage) => Promise<void> | void;
}

type MiniToolId = ChartDrawTool | "LASER";

const ROOM_CHART_TIMEFRAMES: readonly ChartTimeframe[] = [
  "ONE_MINUTE",
  "FIVE_MINUTES",
  "FIFTEEN_MINUTES",
  "ONE_HOUR",
  "FOUR_HOURS",
];

const FIB_RATIOS = [0, 0.382, 0.5, 0.618, 1] as const;

const TOOL_ITEMS: ReadonlyArray<{
  id: MiniToolId;
  label: string;
  hint: string;
  icon: React.ReactNode;
  needsDrawPerm: boolean;
}> = [
  {
    id: "POINTER",
    label: "Select",
    hint: "Click a drawing to remove it",
    icon: <MousePointer2 size={12} />,
    needsDrawPerm: false,
  },
  {
    id: "LASER",
    label: "Laser",
    hint: "Move across chart to share live pointer",
    icon: <Crosshair size={12} />,
    needsDrawPerm: false,
  },
  {
    id: "LEVEL",
    label: "Level",
    hint: "Click chart to place a horizontal level",
    icon: <Minus size={12} />,
    needsDrawPerm: true,
  },
  {
    id: "TREND_LINE",
    label: "Trend",
    hint: "Drag on chart to draw a trendline",
    icon: <TrendingUp size={12} />,
    needsDrawPerm: true,
  },
  {
    id: "POSITION_SETUP",
    label: "Setup",
    hint: "Drag entry → target (up = Long, down = Short)",
    icon: <Target size={12} />,
    needsDrawPerm: true,
  },
  {
    id: "RECTANGLE",
    label: "Zone",
    hint: "Drag to draw a support / resistance zone",
    icon: <Square size={11} />,
    needsDrawPerm: true,
  },
  {
    id: "FIB_RETRACEMENT",
    label: "Fib",
    hint: "Drag swing high ↔ low for Fib levels",
    icon: <AlignJustify size={12} />,
    needsDrawPerm: true,
  },
  {
    id: "PRICE_RANGE",
    label: "Range",
    hint: "Drag to measure price & % move",
    icon: <Ruler size={12} />,
    needsDrawPerm: true,
  },
];

function formatAxisPrice(price: number): string {
  if (!Number.isFinite(price) || price <= 0) return "—";
  if (price >= 10_000) return price.toFixed(0);
  if (price >= 1_000) return price.toFixed(1);
  if (price >= 10) return price.toFixed(2);
  if (price >= 1) return price.toFixed(3);
  return price.toFixed(4);
}

function makeDrawingId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Compact live collaborative candlestick chart embedded in the Room tab.
 * Renders synced Calovan Mobile drawings (`horizontal_level`, `trend_line`, `position_setup`,
 * `rectangle`, `fib_retracement`, `price_range`) and live teammate laser pointers, and lets
 * desktop traders draw directly in Popup, Side Panel, PiP, or Overlay.
 */
export const RoomMiniChart: React.FC<RoomMiniChartProps> = ({
  room,
  candles,
  loadingCandles,
  markPrice,
  change24h,
  timeframe,
  height = 172,
  onChangeTimeframe,
  onSendMessage,
}) => {
  const canDraw = !room.hostOnlyDraw || room.isHost;
  const [tool, setTool] = useState<MiniToolId>("POINTER");
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ start: ChartPoint; end: ChartPoint } | null>(null);
  const [hoverPoint, setHoverPoint] = useState<ChartPoint | null>(null);
  const [chartWidth, setChartWidth] = useState(352);

  const canvasBoxRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const lastLaserSentRef = useRef(0);
  const laserActiveRef = useRef(false);

  const chartHeight = height;

  useEffect(() => {
    if (!canDraw && tool !== "POINTER" && tool !== "LASER") {
      setTool("POINTER");
      setDraft(null);
    }
  }, [canDraw, tool]);

  useEffect(() => {
    const el = canvasBoxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 80) setChartWidth(Math.round(rect.width));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Clear laser pointer if user switches away from LASER tool
  useEffect(() => {
    if (tool !== "LASER" && laserActiveRef.current) {
      laserActiveRef.current = false;
      void onSendMessage({
        type: "SEND_ROOM_COMMAND",
        command: { type: "pointer_move", timeMs: null, price: null },
      });
    }
  }, [tool, onSendMessage]);

  const maxCandles = chartWidth >= 480 ? 74 : 52;
  const visibleCandles = useMemo(() => candles.slice(-maxCandles), [candles, maxCandles]);

  const geom = useMemo(
    () =>
      buildRoomChartGeometry({
        candles: visibleCandles,
        drawings: room.drawings,
        markPrice,
        timeframe,
        width: chartWidth,
        height: chartHeight,
      }),
    [visibleCandles, room.drawings, markPrice, timeframe, chartWidth, chartHeight],
  );

  const draftDrawing = useMemo(() => {
    if (!draft || !geom || tool === "POINTER" || tool === "LASER") return null;
    return createSyncedDrawingFromGesture({
      tool,
      start: draft.start,
      end: draft.end,
      stepMs: geom.stepMs,
      authorId: room.participantId,
      id: "__draft__",
    });
  }, [draft, geom, tool, room.participantId]);

  const pointFromEvent = (e: React.PointerEvent<SVGSVGElement>): { x: number; y: number; pt: ChartPoint } | null => {
    if (!svgRef.current || !geom) return null;
    const rect = svgRef.current.getBoundingClientRect();
    const x = Math.max(geom.plotLeft, Math.min(geom.plotRight, e.clientX - rect.left));
    const y = Math.max(geom.plotTop, Math.min(geom.plotBottom, e.clientY - rect.top));
    return { x, y, pt: { timeMs: geom.xToTime(x), price: geom.yToPrice(y) } };
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || !geom) return;
    const hit = pointFromEvent(e);
    if (!hit) return;

    if (tool === "POINTER") {
      const found = hitTestSyncedDrawing(room.drawings, geom, hit.x, hit.y, 11);
      setSelectedDrawingId(found ? found.id : null);
      return;
    }

    if (tool === "LASER") {
      laserActiveRef.current = true;
      lastLaserSentRef.current = Date.now();
      setHoverPoint(hit.pt);
      void onSendMessage({
        type: "SEND_ROOM_COMMAND",
        command: { type: "pointer_move", timeMs: hit.pt.timeMs, price: hit.pt.price },
      });
      return;
    }

    if (!canDraw) return;
    setSelectedDrawingId(null);

    if (tool === "LEVEL") {
      const drawing = createSyncedDrawingFromGesture({
        tool: "LEVEL",
        start: hit.pt,
        end: hit.pt,
        stepMs: geom.stepMs,
        authorId: room.participantId,
        id: makeDrawingId("lvl"),
      });
      if (drawing) {
        void onSendMessage({ type: "UPSERT_DRAWING", drawing });
      }
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    setDraft({ start: hit.pt, end: hit.pt });
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!geom) return;
    const hit = pointFromEvent(e);
    if (!hit) return;
    setHoverPoint(hit.pt);

    if (tool === "LASER") {
      const now = Date.now();
      if (now - lastLaserSentRef.current >= 65) {
        lastLaserSentRef.current = now;
        laserActiveRef.current = true;
        void onSendMessage({
          type: "SEND_ROOM_COMMAND",
          command: { type: "pointer_move", timeMs: hit.pt.timeMs, price: hit.pt.price },
        });
      }
      return;
    }

    if (draft) {
      setDraft((prev) => (prev ? { ...prev, end: hit.pt } : null));
    }
  };

  const finishDraft = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draft || !geom || tool === "POINTER" || tool === "LASER") return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const drawing = createSyncedDrawingFromGesture({
      tool,
      start: draft.start,
      end: draft.end,
      stepMs: geom.stepMs,
      authorId: room.participantId,
      id: makeDrawingId(tool.slice(0, 3).toLowerCase()),
    });
    setDraft(null);
    if (drawing) {
      void onSendMessage({ type: "UPSERT_DRAWING", drawing });
    }
  };

  const handlePointerLeave = () => {
    setHoverPoint(null);
    if (tool === "LASER" && laserActiveRef.current) {
      laserActiveRef.current = false;
      void onSendMessage({
        type: "SEND_ROOM_COMMAND",
        command: { type: "pointer_move", timeMs: null, price: null },
      });
    }
  };

  const latestRemovableDrawing = useMemo(() => {
    for (let i = room.drawings.length - 1; i >= 0; i--) {
      const d = room.drawings[i];
      if (room.isHost || d.authorId === room.participantId) return d;
    }
    return null;
  }, [room.drawings, room.isHost, room.participantId]);

  const selectedDrawing = useMemo(
    () => room.drawings.find((d) => d.id === selectedDrawingId) ?? null,
    [room.drawings, selectedDrawingId],
  );
  const canDeleteSelected =
    selectedDrawing !== null && (room.isHost || selectedDrawing.authorId === room.participantId);

  const renderDrawing = (d: SyncedChartDrawing, isPreview = false) => {
    if (!geom) return null;
    const isSelected = !isPreview && d.id === selectedDrawingId;
    const dash = isPreview ? "4 3" : undefined;

    if (d.type === "horizontal_level") {
      const y = geom.priceToY(d.price);
      if (y < geom.plotTop - 12 || y > geom.plotBottom + 12) return null;
      return (
        <g key={d.id} opacity={isPreview ? 0.8 : 1}>
          <line
            x1={geom.plotLeft}
            y1={y}
            x2={geom.plotRight}
            y2={y}
            stroke={isSelected ? "#FFFFFF" : "#64D9E7"}
            strokeWidth={isSelected ? 1.75 : 1.15}
            strokeDasharray="4 3"
          />
          <rect
            x={geom.plotRight + 2}
            y={y - 7}
            width={50}
            height={14}
            rx={4}
            fill={isSelected ? "#FFFFFF" : "#0F2229"}
            stroke={isSelected ? "#FFFFFF" : "rgba(100,217,231,0.55)"}
            strokeWidth={0.75}
          />
          <text
            x={geom.plotRight + 27}
            y={y + 3}
            textAnchor="middle"
            fill={isSelected ? "#070A06" : "#64D9E7"}
            fontSize={8.5}
            fontWeight={700}
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          >
            {formatAxisPrice(d.price)}
          </text>
        </g>
      );
    }

    if (d.type === "trend_line") {
      const x1 = geom.timeToX(d.startTimeMs);
      const y1 = geom.priceToY(d.startPrice);
      const x2 = geom.timeToX(d.endTimeMs);
      const y2 = geom.priceToY(d.endPrice);
      const stroke = isSelected ? "#FFFFFF" : "#C4F564";
      return (
        <g key={d.id} opacity={isPreview ? 0.8 : 1}>
          <line
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={stroke}
            strokeWidth={isSelected ? 2 : 1.5}
            strokeDasharray={dash}
          />
          <circle cx={x1} cy={y1} r={2.5} fill={stroke} />
          <circle cx={x2} cy={y2} r={2.5} fill={stroke} />
        </g>
      );
    }

    if (d.type === "position_setup") {
      const x1 = Math.max(geom.plotLeft, Math.min(geom.timeToX(d.startTimeMs), geom.timeToX(d.endTimeMs)));
      const x2 = Math.min(geom.plotRight, Math.max(geom.timeToX(d.startTimeMs), geom.timeToX(d.endTimeMs)));
      const boxW = Math.max(22, x2 - x1);
      const yEntry = geom.priceToY(d.entryPrice);
      const yTarget = geom.priceToY(d.targetPrice);
      const yStop = geom.priceToY(d.stopPrice);
      const rewardTop = Math.min(yEntry, yTarget);
      const rewardH = Math.max(2, Math.abs(yTarget - yEntry));
      const riskTop = Math.min(yEntry, yStop);
      const riskH = Math.max(2, Math.abs(yStop - yEntry));
      const risk = Math.abs(d.entryPrice - d.stopPrice);
      const reward = Math.abs(d.targetPrice - d.entryPrice);
      const rr = risk > 1e-9 ? `${(reward / risk).toFixed(1)}R` : "";
      return (
        <g key={d.id} opacity={isPreview ? 0.82 : 1}>
          <rect
            x={x1}
            y={rewardTop}
            width={boxW}
            height={rewardH}
            fill="rgba(196,245,100,0.16)"
            stroke="rgba(196,245,100,0.52)"
            strokeWidth={isSelected ? 1.4 : 0.8}
            strokeDasharray={dash}
          />
          <rect
            x={x1}
            y={riskTop}
            width={boxW}
            height={riskH}
            fill="rgba(255,118,107,0.16)"
            stroke="rgba(255,118,107,0.5)"
            strokeWidth={isSelected ? 1.4 : 0.8}
            strokeDasharray={dash}
          />
          <line
            x1={x1}
            y1={yEntry}
            x2={x1 + boxW}
            y2={yEntry}
            stroke="#F5F7FA"
            strokeWidth={isSelected ? 1.6 : 1.1}
          />
          {rr && (
            <text
              x={x1 + boxW - 4}
              y={rewardTop + 10}
              textAnchor="end"
              fill="#C4F564"
              fontSize={8.5}
              fontWeight={700}
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            >
              {rr}
            </text>
          )}
        </g>
      );
    }

    if (d.type === "rectangle") {
      const x1 = Math.min(geom.timeToX(d.startTimeMs), geom.timeToX(d.endTimeMs));
      const x2 = Math.max(geom.timeToX(d.startTimeMs), geom.timeToX(d.endTimeMs));
      const y1 = Math.min(geom.priceToY(d.startPrice), geom.priceToY(d.endPrice));
      const y2 = Math.max(geom.priceToY(d.startPrice), geom.priceToY(d.endPrice));
      return (
        <rect
          key={d.id}
          x={x1}
          y={y1}
          width={Math.max(8, x2 - x1)}
          height={Math.max(4, y2 - y1)}
          rx={3}
          fill="rgba(100,217,231,0.12)"
          stroke={isSelected ? "#FFFFFF" : "rgba(100,217,231,0.55)"}
          strokeWidth={isSelected ? 1.5 : 1}
          strokeDasharray={dash}
          opacity={isPreview ? 0.8 : 1}
        />
      );
    }

    if (d.type === "fib_retracement") {
      const x1 = Math.min(geom.timeToX(d.startTimeMs), geom.timeToX(d.endTimeMs));
      const x2 = Math.max(geom.timeToX(d.startTimeMs), geom.timeToX(d.endTimeMs));
      const span = d.endPrice - d.startPrice;
      return (
        <g key={d.id} opacity={isPreview ? 0.8 : 1}>
          {FIB_RATIOS.map((ratio) => {
            const p = d.startPrice + span * ratio;
            const y = geom.priceToY(p);
            const highlight = ratio === 0.5 || ratio === 0.618;
            return (
              <g key={ratio}>
                <line
                  x1={x1}
                  y1={y}
                  x2={Math.max(x1 + 24, x2)}
                  y2={y}
                  stroke={
                    isSelected
                      ? "#FFFFFF"
                      : highlight
                        ? "rgba(245,185,66,0.85)"
                        : "rgba(100,217,231,0.5)"
                  }
                  strokeWidth={highlight ? 1.15 : 0.85}
                  strokeDasharray={ratio === 0 || ratio === 1 ? undefined : "3 2"}
                />
                <text
                  x={x1 + 2}
                  y={y - 2}
                  fill={highlight ? "#F5B942" : "#8B93A1"}
                  fontSize={7.5}
                  fontWeight={600}
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                >
                  {ratio}
                </text>
              </g>
            );
          })}
        </g>
      );
    }

    // price_range
    const x1 = Math.min(geom.timeToX(d.startTimeMs), geom.timeToX(d.endTimeMs));
    const x2 = Math.max(geom.timeToX(d.startTimeMs), geom.timeToX(d.endTimeMs));
    const y1 = Math.min(geom.priceToY(d.startPrice), geom.priceToY(d.endPrice));
    const y2 = Math.max(geom.priceToY(d.startPrice), geom.priceToY(d.endPrice));
    const diff = d.endPrice - d.startPrice;
    const pct = d.startPrice > 0 ? (diff / d.startPrice) * 100 : 0;
    const positive = diff >= 0;
    const accent = positive ? "#C4F564" : "#FF766B";
    return (
      <g key={d.id} opacity={isPreview ? 0.85 : 1}>
        <rect
          x={x1}
          y={y1}
          width={Math.max(12, x2 - x1)}
          height={Math.max(6, y2 - y1)}
          rx={3}
          fill={positive ? "rgba(196,245,100,0.12)" : "rgba(255,118,107,0.12)"}
          stroke={isSelected ? "#FFFFFF" : accent}
          strokeWidth={isSelected ? 1.5 : 1}
          strokeDasharray={dash ?? "3 2"}
        />
        <text
          x={(x1 + Math.max(x1 + 12, x2)) / 2}
          y={(y1 + y2) / 2 + 3}
          textAnchor="middle"
          fill={accent}
          fontSize={8.5}
          fontWeight={700}
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        >
          {pct >= 0 ? "+" : ""}
          {pct.toFixed(2)}%
        </text>
      </g>
    );
  };

  const priceTicks = useMemo(() => {
    if (!geom) return [];
    const count = 4;
    const ticks: number[] = [];
    for (let i = 0; i < count; i++) {
      ticks.push(geom.maxPrice - ((geom.maxPrice - geom.minPrice) * i) / (count - 1));
    }
    return ticks;
  }, [geom]);

  const activeToolMeta = TOOL_ITEMS.find((t) => t.id === tool);
  const livePointers = Object.values(room.laserPointers).filter(
    (p) => Date.now() - p.updatedAtMs < 8_000,
  );
  const isPositive = (change24h ?? 0) >= 0;

  return (
    <div
      className="cal-lg-card"
      style={{
        padding: "9px 10px 8px",
        display: "flex",
        flexDirection: "column",
        gap: 7,
      }}
    >
      {/* 1. Compact Price + Synced Timeframe Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
        }}
      >
        <div
          className="cal-tabular"
          style={{
            display: "flex",
            alignItems: markPrice > 0 ? "baseline" : "center",
            gap: 6,
            minWidth: 0,
            minHeight: 18,
          }}
        >
          {markPrice > 0 ? (
            <>
              <span style={{ fontSize: 13.5, fontWeight: 700, color: "#F5F7FA" }}>
                {formatPrice(markPrice)}
              </span>
              {change24h !== null ? (
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    color: isPositive ? "#C4F564" : "#FF766B",
                  }}
                >
                  {formatSignedPercent(change24h)}
                </span>
              ) : loadingCandles ? (
                <span
                  className="cal-shimmer cal-shimmer--soft"
                  aria-hidden="true"
                  style={{ width: 38, height: 10, borderRadius: 4 }}
                />
              ) : null}
            </>
          ) : (
            <>
              <span
                className="cal-shimmer"
                aria-hidden="true"
                style={{ width: 62, height: 14, borderRadius: 5 }}
              />
              <span
                className="cal-shimmer cal-shimmer--soft"
                aria-hidden="true"
                style={{ width: 38, height: 10, borderRadius: 4 }}
              />
            </>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
          {ROOM_CHART_TIMEFRAMES.map((tf) => {
            const active = tf === timeframe;
            return (
              <button
                key={tf}
                type="button"
                className="cal-tabular"
                onClick={() => onChangeTimeframe(tf)}
                style={{
                  height: 20,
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

      {/* 2. Interactive Candlestick + Synced Drawings SVG Canvas */}
      <div
        ref={canvasBoxRef}
        style={{
          position: "relative",
          width: "100%",
          height: chartHeight,
          borderRadius: 11,
          background: "rgba(0, 0, 0, 0.42)",
          border: "1px solid rgba(255, 255, 255, 0.06)",
          overflow: "hidden",
        }}
      >
        {!geom ? (
          <div
            role="status"
            aria-label={
              loadingCandles ? `Loading ${room.marketSymbol} chart` : "Waiting for live candles"
            }
            style={{
              position: "relative",
              width: "100%",
              height: "100%",
              display: "flex",
            }}
          >
            {/* Horizontal Price Grid matching the 4 real price ticks */}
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

            {/* Exact-Shape OHLC Candlestick Shimmer Columns */}
            <div
              aria-hidden="true"
              style={{
                flex: 1,
                position: "relative",
                display: "flex",
                alignItems: "stretch",
                justifyContent: "space-between",
                padding: "10px 8px 10px 8px",
                gap: 4,
              }}
            >
              {[
                { wickTop: 52, wickH: 28, bodyTop: 58, bodyH: 15 },
                { wickTop: 46, wickH: 30, bodyTop: 53, bodyH: 16 },
                { wickTop: 50, wickH: 26, bodyTop: 56, bodyH: 14 },
                { wickTop: 42, wickH: 32, bodyTop: 48, bodyH: 18 },
                { wickTop: 38, wickH: 28, bodyTop: 44, bodyH: 14 },
                { wickTop: 44, wickH: 26, bodyTop: 50, bodyH: 13 },
                { wickTop: 48, wickH: 30, bodyTop: 54, bodyH: 17 },
                { wickTop: 54, wickH: 24, bodyTop: 60, bodyH: 12 },
                { wickTop: 44, wickH: 32, bodyTop: 50, bodyH: 19 },
                { wickTop: 34, wickH: 30, bodyTop: 40, bodyH: 18 },
                { wickTop: 28, wickH: 26, bodyTop: 34, bodyH: 14 },
                { wickTop: 32, wickH: 28, bodyTop: 39, bodyH: 15 },
                { wickTop: 38, wickH: 24, bodyTop: 43, bodyH: 13 },
                { wickTop: 26, wickH: 30, bodyTop: 33, bodyH: 17 },
                { wickTop: 20, wickH: 28, bodyTop: 26, bodyH: 16 },
                { wickTop: 24, wickH: 26, bodyTop: 30, bodyH: 14 },
                { wickTop: 30, wickH: 24, bodyTop: 36, bodyH: 13 },
                { wickTop: 22, wickH: 30, bodyTop: 28, bodyH: 17 },
                { wickTop: 18, wickH: 26, bodyTop: 24, bodyH: 15 },
                { wickTop: 24, wickH: 24, bodyTop: 30, bodyH: 12 },
              ].map((c, idx) => (
                <div
                  key={idx}
                  style={{
                    flex: 1,
                    position: "relative",
                    minWidth: 5,
                  }}
                >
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

            {/* Right Price Axis Shimmer Ticks + Active Mark Pill */}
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
                  top: "calc(27% - 7px)",
                  width: 48,
                  height: 14,
                  borderRadius: 4,
                }}
              />
            </div>
          </div>
        ) : (
          <svg
            ref={svgRef}
            width="100%"
            height={chartHeight}
            viewBox={`0 0 ${geom.width} ${geom.height}`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishDraft}
            onPointerCancel={finishDraft}
            onPointerLeave={handlePointerLeave}
            style={{
              display: "block",
              touchAction: "none",
              cursor: tool === "POINTER" ? "default" : "crosshair",
              userSelect: "none",
            }}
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

            {/* OHLC Candlesticks */}
            {visibleCandles.map((c) => {
              const x = geom.timeToX(c.openTimeMs);
              const yHigh = geom.priceToY(c.high);
              const yLow = geom.priceToY(c.low);
              const yOpen = geom.priceToY(c.open);
              const yClose = geom.priceToY(c.close);
              const bull = c.close >= c.open;
              const color = bull ? "#C4F564" : "#FF766B";
              const bodyTop = Math.min(yOpen, yClose);
              const bodyH = Math.max(1.2, Math.abs(yClose - yOpen));
              return (
                <g key={c.openTimeMs}>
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

            {/* Synced Room Drawings (Calovan Mobile + Phoenix TV) */}
            {room.drawings.map((d) => renderDrawing(d, false))}

            {/* Live Drag Preview */}
            {draftDrawing && renderDrawing(draftDrawing, true)}

            {/* Live Mark Price Line + Pill (rendered above level badges so live price stays readable) */}
            {markPrice > 0 && (() => {
              const y = geom.priceToY(markPrice);
              if (y < geom.plotTop - 4 || y > geom.plotBottom + 4) return null;
              const lastBull =
                visibleCandles.length > 0
                  ? visibleCandles[visibleCandles.length - 1].close >=
                    visibleCandles[visibleCandles.length - 1].open
                  : true;
              const pillColor = lastBull ? "#C4F564" : "#FF766B";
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

            {/* Hover Crosshair Guide when actively drawing */}
            {hoverPoint && tool !== "POINTER" && (() => {
              const hx = geom.timeToX(hoverPoint.timeMs);
              const hy = geom.priceToY(hoverPoint.price);
              return (
                <g pointerEvents="none">
                  <line
                    x1={geom.plotLeft}
                    y1={hy}
                    x2={geom.plotRight}
                    y2={hy}
                    stroke="rgba(255,255,255,0.16)"
                    strokeWidth={0.75}
                    strokeDasharray="2 2"
                  />
                  {tool === "LASER" && (
                    <circle
                      cx={hx}
                      cy={hy}
                      r={4}
                      fill="#C4F564"
                      stroke="#000000"
                      strokeWidth={1.2}
                    />
                  )}
                </g>
              );
            })()}

            {/* Remote Teammate Live Laser Pointers */}
            {livePointers.map((lp) => {
              if (lp.participantId === room.participantId) return null;
              const px = geom.timeToX(lp.timeMs);
              const py = geom.priceToY(lp.price);
              if (px < geom.plotLeft - 8 || px > geom.plotRight + 8) return null;
              const owner = room.participants.find((p) => p.id === lp.participantId);
              const label = roomParticipantDisplayLabel(owner, lp.participantId).slice(0, 10);
              return (
                <g key={lp.participantId} pointerEvents="none">
                  <circle cx={px} cy={py} r={7} fill="rgba(100,217,231,0.22)" />
                  <circle cx={px} cy={py} r={3.2} fill="#64D9E7" stroke="#000000" strokeWidth={1} />
                  <text
                    x={px + 7}
                    y={py + 3}
                    fill="#64D9E7"
                    fontSize={8.5}
                    fontWeight={700}
                  >
                    {label}
                  </text>
                </g>
              );
            })}
          </svg>
        )}

        {/* Selected Drawing Delete Pill Overlay */}
        {selectedDrawing && canDeleteSelected && (
          <div
            style={{
              position: "absolute",
              top: 6,
              left: 6,
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "2px 4px 2px 8px",
              borderRadius: 999,
              background: "rgba(12,14,18,0.92)",
              border: "1px solid rgba(255,255,255,0.18)",
              fontSize: 10,
              color: "#D6DCE6",
            }}
          >
            <span>{selectedDrawing.type.replace("_", " ")}</span>
            <button
              type="button"
              title="Delete selected drawing"
              onClick={() => {
                void onSendMessage({ type: "REMOVE_DRAWING", drawingId: selectedDrawing.id });
                setSelectedDrawingId(null);
              }}
              style={{
                border: "none",
                background: "rgba(255,118,107,0.18)",
                color: "#FF766B",
                borderRadius: 999,
                height: 18,
                padding: "0 6px",
                fontSize: 10,
                fontWeight: 700,
                display: "inline-flex",
                alignItems: "center",
                gap: 3,
              }}
            >
              <Trash2 size={9} />
              Delete
            </button>
            <button
              type="button"
              onClick={() => setSelectedDrawingId(null)}
              style={{
                border: "none",
                background: "transparent",
                color: "#8B93A1",
                display: "inline-flex",
                padding: 2,
              }}
            >
              <X size={10} />
            </button>
          </div>
        )}
      </div>

      {/* 3. Slim Mobile-Synced Drawing Toolbar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 4,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 3, flexWrap: "nowrap" }}>
          {TOOL_ITEMS.map((item) => {
            const disabled = item.needsDrawPerm && !canDraw;
            const active = tool === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={disabled}
                title={disabled ? "Host-only drawing enabled" : `${item.label} — ${item.hint}`}
                aria-label={item.label}
                aria-pressed={active}
                onClick={() => {
                  setSelectedDrawingId(null);
                  setDraft(null);
                  setTool(item.id);
                }}
                className={`cal-lg-icon-btn ${active ? "cal-lg-icon-btn--active" : ""}`}
                style={{
                  width: 26,
                  height: 26,
                  opacity: disabled ? 0.35 : 1,
                  cursor: disabled ? "not-allowed" : "pointer",
                }}
              >
                {item.icon}
              </button>
            );
          })}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
          {room.drawings.length > 0 && (
            <span
              className="cal-tabular"
              style={{ fontSize: 10, color: "#7C8594", marginRight: 2 }}
              title={`${room.drawings.length} synced chart drawing(s)`}
            >
              {room.drawings.length}
            </span>
          )}
          <button
            type="button"
            className="cal-lg-icon-btn"
            style={{ width: 26, height: 26 }}
            disabled={!latestRemovableDrawing}
            title="Undo latest drawing"
            onClick={() => {
              if (!latestRemovableDrawing) return;
              void onSendMessage({ type: "REMOVE_DRAWING", drawingId: latestRemovableDrawing.id });
              if (selectedDrawingId === latestRemovableDrawing.id) setSelectedDrawingId(null);
            }}
          >
            <Undo2 size={11} />
          </button>
          {canDraw && room.drawings.length > 0 && (
            <button
              type="button"
              className="cal-lg-icon-btn"
              style={{ width: 26, height: 26, color: "#FF766B" }}
              title="Clear all room drawings"
              onClick={() => {
                setSelectedDrawingId(null);
                void onSendMessage({
                  type: "SEND_ROOM_COMMAND",
                  command: { type: "clear_drawings" },
                });
              }}
            >
              <Trash2 size={11} />
            </button>
          )}
        </div>
      </div>

      {/* Contextual 1-line micro-hint only when a drawing/laser tool is actively selected */}
      {tool !== "POINTER" && activeToolMeta && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            fontSize: 10,
            color: "#8B93A1",
            padding: "0 2px",
          }}
        >
          <span>{activeToolMeta.hint}</span>
          <button
            type="button"
            className="cal-btn-ghost"
            style={{ padding: "0 4px", fontSize: 10, color: "#64D9E7" }}
            onClick={() => {
              setDraft(null);
              setTool("POINTER");
            }}
          >
            Done
          </button>
        </div>
      )}
    </div>
  );
};
