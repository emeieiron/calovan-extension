import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Chart } from "klinecharts";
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
import { formatPrice, formatSignedPercent, roomParticipantDisplayLabel } from "../shared/identicon";
import {
  createSyncedDrawingFromGesture,
  moveSyncedDrawing,
  type ChartPoint,
  type DrawingDragHandle,
} from "../shared/roomChartMath";
import {
  TIMEFRAME_LABELS,
  TIMEFRAME_MS,
  type ActiveRoomState,
  type ChartDrawTool,
  type ChartTimeframe,
  type PhoenixCandle,
  type SyncedChartDrawing,
} from "../shared/roomTypes";
import { KLineCandlestickCanvas } from "./KLineCandlestickCanvas";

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
    label: "Move",
    hint: "Drag a drawing to move it, or drag chart to pan",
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

interface KLineOverlayGeometry {
  paneLeft: number;
  paneTop: number;
  width: number;
  height: number;
  plotLeft: number;
  plotRight: number;
  plotTop: number;
  plotBottom: number;
  stepMs: number;
  timeToX: (timeMs: number) => number;
  priceToY: (price: number) => number;
  pixelToPoint: (x: number, y: number) => ChartPoint | null;
}

function buildKLineOverlayGeometry(
  chart: Chart | null,
  timeframe: ChartTimeframe,
): KLineOverlayGeometry | null {
  if (!chart) return null;
  if (chart.getDataList().length === 0) return null;
  const mainBox = chart.getSize("candle_pane", "main");
  const rootBox = chart.getSize("candle_pane", "root");
  if (!mainBox || !rootBox || mainBox.width <= 40 || mainBox.height <= 30) return null;

  const stepMs = TIMEFRAME_MS[timeframe] ?? 300_000;
  const plotLeft = mainBox.left - rootBox.left;
  const plotTop = mainBox.top - rootBox.top;
  const timeToX = (timeMs: number): number => {
    const res = chart.convertToPixel({ timestamp: timeMs }, { paneId: "candle_pane" });
    const coord = Array.isArray(res) ? res[0] : res;
    return typeof coord?.x === "number" && Number.isFinite(coord.x) ? plotLeft + coord.x : -9999;
  };
  const priceToY = (price: number): number => {
    const res = chart.convertToPixel({ value: price }, { paneId: "candle_pane" });
    const coord = Array.isArray(res) ? res[0] : res;
    return typeof coord?.y === "number" && Number.isFinite(coord.y) ? plotTop + coord.y : -9999;
  };
  const pixelToPoint = (x: number, y: number): ChartPoint | null => {
    const localX = Math.max(0, Math.min(mainBox.width, x - plotLeft));
    const localY = Math.max(0, Math.min(mainBox.height, y - plotTop));
    const res = chart.convertFromPixel([{ x: localX, y: localY }], { paneId: "candle_pane" });
    const pt = Array.isArray(res) ? res[0] : res;
    if (
      typeof pt?.timestamp !== "number" ||
      !Number.isFinite(pt.timestamp) ||
      typeof pt?.value !== "number" ||
      !Number.isFinite(pt.value) ||
      pt.value <= 0
    ) {
      return null;
    }
    return { timeMs: Math.round(pt.timestamp), price: pt.value };
  };

  return {
    paneLeft: rootBox.left,
    paneTop: rootBox.top,
    width: rootBox.width,
    height: rootBox.height,
    plotLeft,
    plotRight: plotLeft + mainBox.width,
    plotTop,
    plotBottom: plotTop + mainBox.height,
    stepMs,
    timeToX,
    priceToY,
    pixelToPoint,
  };
}

/**
 * Compact live collaborative candlestick chart embedded in the Room tab.
 * Backed by KLineCharts HTML5 Canvas (native pan, zoom, and historical backfill)
 * with synchronized Calovan Mobile drawings and live teammate laser pointers.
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
  const clipId = useId();
  const [tool, setTool] = useState<MiniToolId>("POINTER");
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ start: ChartPoint; end: ChartPoint } | null>(null);
  const [dragEdit, setDragEdit] = useState<{
    origin: SyncedChartDrawing;
    current: SyncedChartDrawing;
    handle: DrawingDragHandle;
    anchor: ChartPoint;
    startClientX: number;
    startClientY: number;
    moved: boolean;
  } | null>(null);
  const [hoverPoint, setHoverPoint] = useState<ChartPoint | null>(null);
  const [viewportTick, setViewportTick] = useState(0);

  const chartRef = useRef<Chart | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragEditRef = useRef<{
    origin: SyncedChartDrawing;
    current: SyncedChartDrawing;
    handle: DrawingDragHandle;
    anchor: ChartPoint;
    startClientX: number;
    startClientY: number;
    moved: boolean;
  } | null>(null);
  dragEditRef.current = dragEdit;
  const lastLaserSentRef = useRef(0);
  const laserActiveRef = useRef(false);

  const chartHeight = height;

  useEffect(() => {
    if (!canDraw && tool !== "POINTER" && tool !== "LASER") {
      setTool("POINTER");
      setDraft(null);
    }
  }, [canDraw, tool]);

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

  const handleChartReady = useCallback((chart: Chart | null) => {
    chartRef.current = chart;
    setViewportTick((t) => t + 1);
  }, []);

  const handleViewportChange = useCallback(() => {
    setViewportTick((t) => t + 1);
  }, []);

  const geom = useMemo(
    () => buildKLineOverlayGeometry(chartRef.current, timeframe),
    // Re-evaluate projection whenever KLineChart scrolls, zooms, resizes, or loads bars
    [timeframe, viewportTick],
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

  // Allow Escape to cancel an active drawing tool or clear selection (works in Document PiP portals too)
  useEffect(() => {
    const targetWin = svgRef.current?.ownerDocument?.defaultView ?? window;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (draft) setDraft(null);
      if (dragEdit) setDragEdit(null);
      if (tool !== "POINTER") setTool("POINTER");
      else if (selectedDrawingId) setSelectedDrawingId(null);
    };
    targetWin.addEventListener("keydown", onKeyDown);
    return () => targetWin.removeEventListener("keydown", onKeyDown);
  }, [draft, dragEdit, tool, selectedDrawingId]);

  const pointFromCoords = useCallback(
    (clientX: number, clientY: number): { x: number; y: number; pt: ChartPoint } | null => {
      if (!svgRef.current || !geom) return null;
      const rect = svgRef.current.getBoundingClientRect();
      const x = Math.max(geom.plotLeft, Math.min(geom.plotRight, clientX - rect.left));
      const y = Math.max(geom.plotTop, Math.min(geom.plotBottom, clientY - rect.top));
      const pt = geom.pixelToPoint(x, y);
      if (!pt) return null;
      return { x, y, pt };
    },
    [geom],
  );

  const pointFromEvent = (
    e: React.PointerEvent<SVGElement>,
  ): { x: number; y: number; pt: ChartPoint } | null => pointFromCoords(e.clientX, e.clientY);

  // Track active drawing drags on window so moving works smoothly even across pointer-events transitions
  const isDraggingDrawing = dragEdit !== null;
  useEffect(() => {
    if (!isDraggingDrawing) return;

    const onWindowMove = (e: PointerEvent) => {
      const active = dragEditRef.current;
      if (!active) return;
      const hit = pointFromCoords(e.clientX, e.clientY);
      if (!hit) return;
      const dist = Math.hypot(e.clientX - active.startClientX, e.clientY - active.startClientY);
      if (!active.moved && dist < 3) return;
      const updated = moveSyncedDrawing({
        origin: active.origin,
        handle: active.handle,
        anchor: active.anchor,
        current: hit.pt,
        bumpRevision: false,
      });
      setDragEdit((prev) => (prev ? { ...prev, current: updated, moved: true } : null));
    };

    const onWindowUp = () => {
      const active = dragEditRef.current;
      if (!active) return;
      if (active.moved) {
        const committed: SyncedChartDrawing = {
          ...active.current,
          revision: active.origin.revision + 1,
          updatedAtMs: Date.now(),
        };
        void onSendMessage({ type: "UPSERT_DRAWING", drawing: committed });
      }
      setDragEdit(null);
    };

    const targetWin = svgRef.current?.ownerDocument?.defaultView ?? window;
    targetWin.addEventListener("pointermove", onWindowMove);
    targetWin.addEventListener("pointerup", onWindowUp);
    targetWin.addEventListener("pointercancel", onWindowUp);
    return () => {
      targetWin.removeEventListener("pointermove", onWindowMove);
      targetWin.removeEventListener("pointerup", onWindowUp);
      targetWin.removeEventListener("pointercancel", onWindowUp);
    };
  }, [isDraggingDrawing, pointFromCoords, onSendMessage]);

  const canModifyDrawing = (d: SyncedChartDrawing): boolean =>
    canDraw && (room.isHost || d.authorId === room.participantId);

  const startDrawingDrag = (
    e: React.PointerEvent<SVGElement>,
    drawing: SyncedChartDrawing,
    handle: DrawingDragHandle,
  ) => {
    if (e.button !== 0 || tool !== "POINTER" || !geom) return;
    e.stopPropagation();
    e.preventDefault();
    setSelectedDrawingId(drawing.id);
    if (!canModifyDrawing(drawing)) return;
    const hit = pointFromEvent(e);
    if (!hit) return;
    setDragEdit({
      origin: drawing,
      current: drawing,
      handle,
      anchor: hit.pt,
      startClientX: e.clientX,
      startClientY: e.clientY,
      moved: false,
    });
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || !geom || tool === "POINTER") return;
    const hit = pointFromEvent(e);
    if (!hit) return;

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
        setSelectedDrawingId(drawing.id);
        setTool("POINTER");
        setHoverPoint(null);
        // Allow immediate drag-adjustment right after placing without a second click
        setDragEdit({
          origin: drawing,
          current: drawing,
          handle: "body",
          anchor: hit.pt,
          startClientX: e.clientX,
          startClientY: e.clientY,
          moved: false,
        });
      }
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    setDraft({ start: hit.pt, end: hit.pt });
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!geom || dragEdit) return;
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

  const finishPointerGesture = (e: React.PointerEvent<SVGSVGElement>) => {
    if (dragEdit) return;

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
      setSelectedDrawingId(drawing.id);
    }
    // Automatically fall back to Move/Select mode so the next drag moves the tool instead of stacking duplicates
    setTool("POINTER");
    setHoverPoint(null);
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

  const renderDrawing = (rawDrawing: SyncedChartDrawing, isPreview = false) => {
    if (!geom) return null;
    const d =
      !isPreview && dragEdit && dragEdit.origin.id === rawDrawing.id
        ? dragEdit.current
        : rawDrawing;
    const isSelected = !isPreview && d.id === selectedDrawingId;
    const isDraggingThis = !isPreview && dragEdit?.origin.id === d.id;
    const dash = isPreview ? "4 3" : undefined;
    const editable = !isPreview && tool === "POINTER" && canModifyDrawing(d);

    const bindDrag = (handle: DrawingDragHandle, cursor: string) =>
      !isPreview && tool === "POINTER"
        ? {
            style: {
              pointerEvents: "all" as const,
              cursor: isDraggingThis ? "grabbing" : editable ? cursor : "pointer",
            },
            onMouseDown: (e: React.MouseEvent<SVGElement>) => {
              e.stopPropagation();
            },
            onPointerDown: (e: React.PointerEvent<SVGElement>) => startDrawingDrag(e, d, handle),
          }
        : {};

    if (d.type === "horizontal_level") {
      const y = geom.priceToY(d.price);
      if (y < geom.plotTop - 12 || y > geom.plotBottom + 12) return null;
      const midX = (geom.plotLeft + geom.plotRight) / 2;
      return (
        <g key={d.id} opacity={isPreview ? 0.8 : 1} {...bindDrag("body", "ns-resize")}>
          <line
            x1={geom.plotLeft}
            y1={y}
            x2={geom.plotRight}
            y2={y}
            stroke="transparent"
            strokeWidth={12}
          />
          <line
            x1={geom.plotLeft}
            y1={y}
            x2={geom.plotRight}
            y2={y}
            stroke={isSelected ? "#FFFFFF" : "#64D9E7"}
            strokeWidth={isSelected ? 1.75 : 1.15}
            strokeDasharray="4 3"
          />
          {isSelected && (
            <circle cx={midX} cy={y} r={3.5} fill="#FFFFFF" stroke="#070A06" strokeWidth={1} />
          )}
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
        <g key={d.id} opacity={isPreview ? 0.8 : 1} clipPath={`url(#${clipId})`}>
          <g {...bindDrag("body", "grab")}>
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={12} />
            <line
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke={stroke}
              strokeWidth={isSelected ? 2 : 1.5}
              strokeDasharray={dash}
            />
          </g>
          <circle
            cx={x1}
            cy={y1}
            r={isSelected ? 4.5 : 2.5}
            fill={stroke}
            stroke={isSelected ? "#070A06" : undefined}
            strokeWidth={isSelected ? 1.2 : 0}
            {...bindDrag("start", "move")}
          />
          <circle
            cx={x2}
            cy={y2}
            r={isSelected ? 4.5 : 2.5}
            fill={stroke}
            stroke={isSelected ? "#070A06" : undefined}
            strokeWidth={isSelected ? 1.2 : 0}
            {...bindDrag("end", "move")}
          />
        </g>
      );
    }

    if (d.type === "position_setup") {
      const x1 = Math.min(geom.timeToX(d.startTimeMs), geom.timeToX(d.endTimeMs));
      const x2 = Math.max(geom.timeToX(d.startTimeMs), geom.timeToX(d.endTimeMs));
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
      const midX = x1 + boxW / 2;
      return (
        <g key={d.id} opacity={isPreview ? 0.82 : 1} clipPath={`url(#${clipId})`}>
          <g {...bindDrag("body", "grab")}>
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
          </g>
          {/* Independent Target / Entry / Stop drag edges */}
          <line
            x1={x1}
            y1={yTarget}
            x2={x1 + boxW}
            y2={yTarget}
            stroke="transparent"
            strokeWidth={10}
            {...bindDrag("target", "ns-resize")}
          />
          <line
            x1={x1}
            y1={yStop}
            x2={x1 + boxW}
            y2={yStop}
            stroke="transparent"
            strokeWidth={10}
            {...bindDrag("stop", "ns-resize")}
          />
          <g {...bindDrag("entry", "ns-resize")}>
            <line
              x1={x1}
              y1={yEntry}
              x2={x1 + boxW}
              y2={yEntry}
              stroke="transparent"
              strokeWidth={10}
            />
            <line
              x1={x1}
              y1={yEntry}
              x2={x1 + boxW}
              y2={yEntry}
              stroke="#F5F7FA"
              strokeWidth={isSelected ? 1.6 : 1.1}
            />
          </g>
          {isSelected && (
            <>
              <circle
                cx={midX}
                cy={yTarget}
                r={3.8}
                fill="#C4F564"
                stroke="#070A06"
                strokeWidth={1}
                {...bindDrag("target", "ns-resize")}
              />
              <circle
                cx={midX}
                cy={yStop}
                r={3.8}
                fill="#FF766B"
                stroke="#070A06"
                strokeWidth={1}
                {...bindDrag("stop", "ns-resize")}
              />
            </>
          )}
          {rr && (
            <text
              x={x1 + boxW - 4}
              y={rewardTop + 10}
              textAnchor="end"
              fill="#C4F564"
              fontSize={8.5}
              fontWeight={700}
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              pointerEvents="none"
            >
              {rr}
            </text>
          )}
        </g>
      );
    }

    if (d.type === "rectangle") {
      const xStart = geom.timeToX(d.startTimeMs);
      const yStart = geom.priceToY(d.startPrice);
      const xEnd = geom.timeToX(d.endTimeMs);
      const yEnd = geom.priceToY(d.endPrice);
      const x1 = Math.min(xStart, xEnd);
      const x2 = Math.max(xStart, xEnd);
      const y1 = Math.min(yStart, yEnd);
      const y2 = Math.max(yStart, yEnd);
      return (
        <g key={d.id} clipPath={`url(#${clipId})`}>
          <rect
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
            {...bindDrag("body", "grab")}
          />
          {isSelected && (
            <>
              <circle
                cx={xStart}
                cy={yStart}
                r={4}
                fill="#64D9E7"
                stroke="#070A06"
                strokeWidth={1}
                {...bindDrag("start", "move")}
              />
              <circle
                cx={xEnd}
                cy={yEnd}
                r={4}
                fill="#64D9E7"
                stroke="#070A06"
                strokeWidth={1}
                {...bindDrag("end", "move")}
              />
            </>
          )}
        </g>
      );
    }

    if (d.type === "fib_retracement") {
      const xStart = geom.timeToX(d.startTimeMs);
      const yStart = geom.priceToY(d.startPrice);
      const xEnd = geom.timeToX(d.endTimeMs);
      const yEnd = geom.priceToY(d.endPrice);
      const x1 = Math.min(xStart, xEnd);
      const x2 = Math.max(xStart, xEnd);
      const span = d.endPrice - d.startPrice;
      return (
        <g key={d.id} opacity={isPreview ? 0.8 : 1} clipPath={`url(#${clipId})`}>
          <g {...bindDrag("body", "grab")}>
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
                    stroke="transparent"
                    strokeWidth={8}
                  />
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
                    pointerEvents="none"
                  >
                    {ratio}
                  </text>
                </g>
              );
            })}
          </g>
          {isSelected && (
            <>
              <circle
                cx={xStart}
                cy={yStart}
                r={4}
                fill="#F5B942"
                stroke="#070A06"
                strokeWidth={1}
                {...bindDrag("start", "move")}
              />
              <circle
                cx={xEnd}
                cy={yEnd}
                r={4}
                fill="#F5B942"
                stroke="#070A06"
                strokeWidth={1}
                {...bindDrag("end", "move")}
              />
            </>
          )}
        </g>
      );
    }

    // price_range
    const xStart = geom.timeToX(d.startTimeMs);
    const yStart = geom.priceToY(d.startPrice);
    const xEnd = geom.timeToX(d.endTimeMs);
    const yEnd = geom.priceToY(d.endPrice);
    const x1 = Math.min(xStart, xEnd);
    const x2 = Math.max(xStart, xEnd);
    const y1 = Math.min(yStart, yEnd);
    const y2 = Math.max(yStart, yEnd);
    const diff = d.endPrice - d.startPrice;
    const pct = d.startPrice > 0 ? (diff / d.startPrice) * 100 : 0;
    const positive = diff >= 0;
    const accent = positive ? "#C4F564" : "#FF766B";
    return (
      <g key={d.id} opacity={isPreview ? 0.85 : 1} clipPath={`url(#${clipId})`}>
        <g {...bindDrag("body", "grab")}>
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
            pointerEvents="none"
          >
            {pct >= 0 ? "+" : ""}
            {pct.toFixed(2)}%
          </text>
        </g>
        {isSelected && (
          <>
            <circle
              cx={xStart}
              cy={yStart}
              r={4}
              fill={accent}
              stroke="#070A06"
              strokeWidth={1}
              {...bindDrag("start", "move")}
            />
            <circle
              cx={xEnd}
              cy={yEnd}
              r={4}
              fill={accent}
              stroke="#070A06"
              strokeWidth={1}
              {...bindDrag("end", "move")}
            />
          </>
        )}
      </g>
    );
  };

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

      {/* 2. Interactive KLineCharts Canvas + Synced Room Drawings Overlay */}
      <KLineCandlestickCanvas
        symbol={room.marketSymbol}
        timeframe={timeframe}
        candles={candles}
        loadingCandles={loadingCandles}
        markPrice={markPrice}
        height={chartHeight}
        interactive={tool === "POINTER" && dragEdit === null}
        showTooltip={tool === "POINTER" && dragEdit === null}
        onChartReady={handleChartReady}
        onViewportChange={handleViewportChange}
        overlay={
          <>
            {geom && (
              <svg
                ref={svgRef}
                width={geom.width}
                height={geom.height}
                viewBox={`0 0 ${geom.width} ${geom.height}`}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={finishPointerGesture}
                onPointerCancel={finishPointerGesture}
                onPointerLeave={handlePointerLeave}
                style={{
                  position: "absolute",
                  top: geom.paneTop,
                  left: geom.paneLeft,
                  width: geom.width,
                  height: geom.height,
                  zIndex: 3,
                  pointerEvents: tool === "POINTER" && !dragEdit ? "none" : "all",
                  touchAction: tool === "POINTER" && !dragEdit ? "auto" : "none",
                  cursor: dragEdit
                    ? dragEdit.origin.type === "horizontal_level" ||
                      dragEdit.handle === "target" ||
                      dragEdit.handle === "stop" ||
                      dragEdit.handle === "entry"
                      ? "ns-resize"
                      : "grabbing"
                    : tool === "POINTER"
                      ? "default"
                      : "crosshair",
                  userSelect: "none",
                }}
              >
                <defs>
                  <clipPath id={clipId}>
                    <rect
                      x={geom.plotLeft}
                      y={geom.plotTop}
                      width={Math.max(0, geom.plotRight - geom.plotLeft)}
                      height={Math.max(0, geom.plotBottom - geom.plotTop)}
                    />
                  </clipPath>
                </defs>

                {/* Synced Room Drawings (Calovan Mobile + Phoenix TV) */}
                {room.drawings.map((d) => renderDrawing(d, false))}

                {/* Live Drag Preview */}
                {draftDrawing && renderDrawing(draftDrawing, true)}

                {/* Hover Crosshair Guide when actively drawing */}
                {hoverPoint &&
                  tool !== "POINTER" &&
                  (() => {
                    const hx = geom.timeToX(hoverPoint.timeMs);
                    const hy = geom.priceToY(hoverPoint.price);
                    return (
                      <g pointerEvents="none" clipPath={`url(#${clipId})`}>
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
                    <g key={lp.participantId} pointerEvents="none" clipPath={`url(#${clipId})`}>
                      <circle cx={px} cy={py} r={7} fill="rgba(100,217,231,0.22)" />
                      <circle
                        cx={px}
                        cy={py}
                        r={3.2}
                        fill="#64D9E7"
                        stroke="#000000"
                        strokeWidth={1}
                      />
                      <text x={px + 7} y={py + 3} fill="#64D9E7" fontSize={8.5} fontWeight={700}>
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
                  bottom: 26,
                  left: 8,
                  zIndex: 6,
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
          </>
        }
      />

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
                  setDragEdit(null);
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
    </div>
  );
};
